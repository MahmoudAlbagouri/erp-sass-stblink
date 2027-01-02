// src/modules/zatca/zatca-source.ts
// يترجم فاتورتنا أو مرتجعنا إلى مستند الهيئة، ويذكر ما ينقصه بالعربي.
import { NotFoundException } from '@nestjs/common';
import type { EntityManager } from 'typeorm';
import {
  isBusinessCustomer,
  TAX_EXEMPTIONS,
} from '../../common/constants/zatca';
import type { NationalAddress } from '../../common/entities/national-address';
import {
  settleTax,
  type ZatcaDocument,
  type ZatcaLine,
  type ZatcaParty,
} from './core';
import type { ZatcaSource } from './entities/zatca.entity';

const VAT_NUMBER = /^3\d{13}3$/;

/** UNTDID 4461 */
const PAYMENT_CODES: Record<string, string> = {
  cash: '10',
  card: '48',
  bank: '42',
  bank_transfer: '42',
  transfer: '42',
  cheque: '20',
  check: '20',
};

export interface SellerRow {
  sellerName: string | null;
  taxNumber: string | null;
  commercialRegister: string | null;
  industry: string | null;
  vatRegistered: boolean;
  nationalAddress: NationalAddress | null;
  companyName: string;
  country: string | null;
  currency: string;
}

const ADDRESS_LABELS: Record<keyof NationalAddress, string> = {
  street: 'الشارع',
  buildingNumber: 'رقم المبنى',
  district: 'الحي',
  city: 'المدينة',
  postalCode: 'الرمز البريدي',
};

export function missingAddress(address?: NationalAddress | null): string[] {
  return (Object.keys(ADDRESS_LABELS) as (keyof NationalAddress)[])
    .filter((key) => !address?.[key]?.trim())
    .map((key) => ADDRESS_LABELS[key]);
}

export async function sellerRow(
  manager: EntityManager,
  tenantId: string,
): Promise<SellerRow> {
  const [row] = await manager.query<SellerRow[]>(
    `SELECT s."sellerName", s."taxNumber", s."commercialRegister", s."industry",
            COALESCE(s."vatRegistered", false) AS "vatRegistered",
            s."nationalAddress", t."companyName", t."country", t."currency"
       FROM tenants t LEFT JOIN sales_settings s ON s."tenantId" = t."id"
      WHERE t."id" = $1`,
    [tenantId],
  );
  if (!row) throw new NotFoundException('الشركة غير موجودة');
  return row;
}

/** ما ينقص بيانات البائع (فارغة = جاهزة للربط) */
export function missingSeller(
  seller: SellerRow,
  address = seller.nationalAddress,
): string[] {
  const missing: string[] = [];
  if (!seller.sellerName?.trim()) {
    missing.push('اسم المنشأة كما في شهادة الضريبة');
  }
  if (!VAT_NUMBER.test(seller.taxNumber ?? '')) {
    missing.push('رقم ضريبي صحيح (15 رقماً يبدأ وينتهي بـ 3)');
  }
  if (!/^[A-Za-z0-9]+$/.test(seller.commercialRegister ?? '')) {
    missing.push('السجل التجاري');
  }
  missing.push(...missingAddress(address).map((m) => `عنوان المنشأة: ${m}`));
  return missing;
}

function partyAddress(address: NationalAddress): ZatcaParty['address'] {
  return {
    street: address.street!,
    buildingNumber: address.buildingNumber!,
    district: address.district!,
    city: address.city!,
    postalCode: address.postalCode!,
    country: 'SA',
  };
}

/** عنوان الفرع إن اكتمل، وإلا عنوان المنشأة */
export function sellerParty(
  seller: SellerRow,
  branchAddress?: NationalAddress | null,
): ZatcaParty {
  const address = missingAddress(branchAddress).length
    ? seller.nationalAddress
    : branchAddress;
  return {
    name: seller.sellerName ?? seller.companyName,
    taxNumber: seller.taxNumber,
    idScheme: 'CRN',
    idNumber: seller.commercialRegister,
    address:
      address && !missingAddress(address).length ? partyAddress(address) : null,
  };
}

interface HeaderRow {
  number: string;
  issuedAt: Date;
  pricesIncludeTax: boolean;
  invoiceType: string;
  reference: string | null;
  reason: string | null;
  branchAddress: NationalAddress | null;
  customerId: string | null;
  customerName: string | null;
  customerTaxNumber: string | null;
  idScheme: string | null;
  idNumber: string | null;
  customerAddress: NationalAddress | null;
  method: string | null;
}

interface LineRow {
  name: string;
  quantity: string;
  discount: string;
  taxRate: string;
  taxCategory: string;
  exemptionCode: string | null;
  subtotal: string;
  taxAmount: string;
  total: string;
}

/** كل شيء عدا ما يُعطى وقت التوقيع (المعرّف والعدّاد والبصمة السابقة) */
export type DocumentDraft = Omit<
  ZatcaDocument,
  'uuid' | 'counter' | 'previousHash'
>;

export interface SourceDocument {
  draft: DocumentDraft;
  /** بيانات إلزامية ناقصة: لا يُوقَّع المستند قبل استكمالها */
  missing: string[];
}

const CUSTOMER_COLUMNS = `c."name" AS "customerName", c."taxNumber" AS "customerTaxNumber",
  c."idScheme", c."idNumber", c."nationalAddress" AS "customerAddress"`;

export async function loadSource(
  manager: EntityManager,
  tenantId: string,
  sourceType: ZatcaSource,
  sourceId: string,
): Promise<SourceDocument> {
  const isInvoice = sourceType === 'invoice';
  const [header] = await manager.query<HeaderRow[]>(
    isInvoice
      ? `SELECT i."number", i."issuedAt", i."pricesIncludeTax", i."invoiceType",
                NULL AS "reference", NULL AS "reason", i."customerId",
                b."nationalAddress" AS "branchAddress", ${CUSTOMER_COLUMNS},
                (SELECT p."method" FROM customer_payments p
                  WHERE p."invoiceId" = i."id" AND p."direction" = 'in'
                  ORDER BY p."amount" DESC LIMIT 1) AS "method"
           FROM sales_invoices i
           LEFT JOIN customers c ON c."id" = i."customerId"
           LEFT JOIN warehouses w ON w."id" = i."warehouseId"
           LEFT JOIN branches b ON b."id" = w."branchId"
          WHERE i."id" = $1 AND i."tenantId" = $2`
      : `SELECT r."number", r."issuedAt", i."pricesIncludeTax", i."invoiceType",
                i."number" AS "reference", r."reason", r."customerId",
                b."nationalAddress" AS "branchAddress", ${CUSTOMER_COLUMNS},
                (SELECT p."method" FROM customer_payments p
                  WHERE p."salesReturnId" = r."id" LIMIT 1) AS "method"
           FROM sales_returns r
           JOIN sales_invoices i ON i."id" = r."invoiceId"
           LEFT JOIN customers c ON c."id" = r."customerId"
           LEFT JOIN warehouses w ON w."id" = r."warehouseId"
           LEFT JOIN branches b ON b."id" = w."branchId"
          WHERE r."id" = $1 AND r."tenantId" = $2`,
    [sourceId, tenantId],
  );
  if (!header) throw new NotFoundException('المستند غير موجود');
  const rows = await manager.query<LineRow[]>(
    isInvoice
      ? `SELECT "productName" AS "name", "quantity", "discount", "taxRate",
                "taxCategory", "exemptionCode", "subtotal", "taxAmount", "total"
           FROM sales_invoice_lines WHERE "invoiceId" = $1 ORDER BY "sortOrder"`
      : `SELECT r."productName" AS "name", r."quantity", 0 AS "discount",
                l."taxRate", l."taxCategory", l."exemptionCode",
                r."subtotal", r."taxAmount", r."total"
           FROM sales_return_lines r
           JOIN sales_invoice_lines l ON l."id" = r."invoiceLineId"
          WHERE r."returnId" = $1 ORDER BY l."sortOrder"`,
    [sourceId],
  );

  const seller = await sellerRow(manager, tenantId);
  const standard = header.invoiceType === 'standard';
  const party = sellerParty(seller, header.branchAddress);
  const missing = missingSeller(seller, party.address ?? null);

  const lines = rows.map((row): ZatcaLine => {
    const exemption = row.exemptionCode
      ? TAX_EXEMPTIONS[row.exemptionCode]
      : undefined;
    if (row.taxCategory !== 'S' && !exemption) {
      missing.push(`سبب الإعفاء الضريبي للصنف «${row.name}»`);
    }
    return {
      name: row.name,
      quantity: Number(row.quantity),
      discount: Number(row.discount),
      taxRate: Number(row.taxRate),
      taxCategory: row.taxCategory,
      exemptionCode: row.exemptionCode,
      exemptionReason: exemption?.en,
      subtotal: Number(row.subtotal),
      taxAmount: Number(row.taxAmount),
      total: Number(row.total),
    };
  });

  let buyer: ZatcaParty | null = null;
  if (header.customerName) {
    const addressMissing = missingAddress(header.customerAddress);
    buyer = {
      name: header.customerName,
      taxNumber: header.customerTaxNumber,
      ...(header.customerTaxNumber
        ? {}
        : { idScheme: header.idScheme, idNumber: header.idNumber }),
      address: addressMissing.length
        ? null
        : partyAddress(header.customerAddress!),
    };
    if (standard) {
      if (
        header.customerTaxNumber &&
        !VAT_NUMBER.test(header.customerTaxNumber)
      ) {
        missing.push('رقم ضريبي صحيح للعميل (يبدأ وينتهي بـ 3)');
      }
      missing.push(...addressMissing.map((m) => `عنوان العميل: ${m}`));
    } else if (!header.customerTaxNumber && !header.idNumber) {
      // المبسطة لا تحتاج المشتري: الاسم وحده لا يضيف شيئاً
      buyer = null;
    }
  }
  if (
    standard &&
    !isBusinessCustomer({
      taxNumber: header.customerTaxNumber,
      idScheme: header.idScheme,
      idNumber: header.idNumber,
    })
  ) {
    missing.push('الرقم الضريبي للعميل أو سجله التجاري');
  }

  return {
    missing,
    draft: {
      kind: isInvoice ? 'invoice' : 'credit',
      standard,
      number: header.number,
      issuedAt: new Date(header.issuedAt),
      seller: party,
      buyer,
      // فاتورة جهاز لم يُحدَّث قد تحمل ضريبة مقرَّبة لكل سطر
      lines: settleTax(lines, true),
      pricesIncludeTax: header.pricesIncludeTax,
      paymentCode: PAYMENT_CODES[header.method ?? ''] ?? '1',
      reference: header.reference,
      reason: isInvoice ? null : header.reason || 'إرجاع بضاعة',
    },
  };
}
