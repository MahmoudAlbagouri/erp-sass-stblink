// src/modules/purchasing/purchase-entry.service.ts
import { BadRequestException, Injectable } from '@nestjs/common';
import Decimal from 'decimal.js';
import { DataSource } from 'typeorm';
import { moneyDecimalsOf, roundMoney } from '../../common/utils/money.util';
import { vatRegisteredOf } from '../../common/utils/vat.util';
import { scopedWarehouseIds } from '../branches/branch-scope';
import { Product, ProductType } from '../catalog/entities/product.entity';
import { ProductsService } from '../catalog/products.service';
import {
  ResolvePurchaseProductsDto,
  SupplierReferenceQueryDto,
} from './dto/purchasing.dto';
import { PurchaseInvoiceStatus } from './entities/purchase-invoice.entity';
import {
  PurchaseInvoicesService,
  PurchaseReferenceMatch,
} from './purchase-invoices.service';
import { SuppliersService } from './suppliers.service';

/** أقصى أصناف تُعرض للمورد (الأكثر تكراراً أولاً) */
const SUPPLIER_ITEMS_LIMIT = 300;

/** آخر شراء لصنف من مورد */
export interface SupplierItem {
  productId: string;
  name: string;
  sku: string;
  unitId: string;
  unitName: string | null;
  factor: number;
  /** سعر الوحدة كما كُتب في الفاتورة */
  unitPrice: number;
  /** هل السعر المكتوب شامل الضريبة */
  pricesIncludeTax: boolean;
  taxRate: number;
  /** ضريبة اختيرت يدوياً للسطر (null = ضريبة الصنف) */
  taxRateId: string | null;
  /** وحدة الأساس قبل الضريبة وبعد الخصم: للمقارنة بين فاتورتين */
  netBasePrice: number;
  quantity: number;
  invoiceDate: string;
  invoiceNumber: string | null;
  /** عدد الفواتير التي اشتُري فيها */
  timesBought: number;
}

export interface SupplierItems {
  /** غير المسجّلة: متوسط التكلفة عندها شامل الضريبة */
  vatRegistered: boolean;
  items: SupplierItem[];
}

export interface ResolvedProducts {
  products: (Product & { avgCost: number })[];
  matches: {
    code: string;
    productId: string | null;
    /** وحدة الباركود (باركود الكرتونة ← الكرتونة)، null = وحدة الأساس */
    unitId: string | null;
    /** الاسم لأكثر من صنف: يختار المستخدم */
    ambiguous: boolean;
  }[];
}

export interface PriceReviewItem {
  productId: string;
  name: string;
  sku: string;
  unitName: string | null;
  salePrice: number;
  /** تكلفة الشراء السابقة لوحدة الأساس. null = أول شراء */
  previousCost: number | null;
  newCost: number;
  /** نسبة تغيّر التكلفة % */
  changePercent: number | null;
  /** يُباع بأقل من تكلفته الجديدة */
  belowCost: boolean;
  /** سعر البيع الذي يحافظ على نسبة الربح السابقة */
  suggestedPrice: number | null;
  /** له أسعار خاصة لوحدات أخرى (كرتونة) لا يغيّرها هذا التعديل */
  hasUnitPrices: boolean;
}

/**
 * ما تحتاجه شاشة إدخال فاتورة الشراء: آخر أسعار المورد، فحص تكرار رقم
 * فاتورته، تعريف أصناف دفعة واحدة، ومراجعة أسعار البيع بعد الاعتماد.
 * قراءة فقط: لا يحفظ شيئاً.
 */
@Injectable()
export class PurchaseEntryService {
  constructor(
    private readonly dataSource: DataSource,
    private readonly suppliers: SuppliersService,
    private readonly invoices: PurchaseInvoicesService,
    private readonly products: ProductsService,
  ) {}

  async supplierItems(
    supplierId: string,
    tenantId: string,
    productId?: string,
  ): Promise<SupplierItems> {
    await this.suppliers.findOne(supplierId, tenantId);
    const [vatRegistered, items] = await Promise.all([
      vatRegisteredOf(this.dataSource.manager, tenantId),
      // المقيَّد بفروع يرى أسعار فواتير مخازن فروعه وحدها، كقائمة الفواتير
      this.dataSource.query<SupplierItem[]>(
        `WITH bought AS (
           SELECT l.*, i."invoiceDate", i."postedAt", i."number",
                  i."pricesIncludeTax",
                  ROW_NUMBER() OVER (
                    PARTITION BY l."productId"
                    ORDER BY i."invoiceDate" DESC, i."postedAt" DESC, l."sortOrder" DESC
                  ) AS "rank"
             FROM purchase_invoice_lines l
             JOIN purchase_invoices i ON i."id" = l."invoiceId"
            WHERE i."tenantId" = $1 AND i."supplierId" = $2
              AND i."status" = $3 AND i."deletedAt" IS NULL
              AND ($4::uuid IS NULL OR l."productId" = $4::uuid)
              AND ($5::uuid[] IS NULL OR i."warehouseId" = ANY($5::uuid[]))
         ), counts AS (
           SELECT "productId", COUNT(DISTINCT "invoiceId")::int AS "times"
             FROM bought GROUP BY "productId"
         )
         SELECT b."productId", p."name", p."sku", b."unitId",
                u."name" AS "unitName", b."factor"::float8 AS "factor",
                b."unitPrice"::float8 AS "unitPrice", b."pricesIncludeTax",
                b."taxRate"::float8 AS "taxRate", b."taxRateId",
                ROUND(b."subtotal" / NULLIF(b."baseQuantity", 0), 6)::float8
                  AS "netBasePrice",
                b."quantity"::float8 AS "quantity",
                b."invoiceDate"::text AS "invoiceDate",
                b."number" AS "invoiceNumber", c."times" AS "timesBought"
           FROM bought b
           JOIN counts c ON c."productId" = b."productId"
           JOIN products p ON p."id" = b."productId"
            AND p."deletedAt" IS NULL AND p."isActive"
           LEFT JOIN units u ON u."id" = b."unitId"
          WHERE b."rank" = 1
          ORDER BY c."times" DESC, b."invoiceDate" DESC, p."name"
          LIMIT ${SUPPLIER_ITEMS_LIMIT}`,
        [
          tenantId,
          supplierId,
          PurchaseInvoiceStatus.POSTED,
          productId ?? null,
          scopedWarehouseIds() ?? null,
        ],
      ),
    ]);
    return { vatRegistered, items };
  }

  /** `reference` يعود كما أُرسل: الشاشة تتجاهل رداً لرقم تغيّر بعده */
  async checkReference(
    supplierId: string,
    query: SupplierReferenceQueryDto,
    tenantId: string,
  ): Promise<{ reference: string; duplicate: PurchaseReferenceMatch | null }> {
    return {
      reference: query.reference,
      duplicate: await this.invoices.findByReference(
        tenantId,
        supplierId,
        query.reference,
        query.excludeId,
      ),
    };
  }

  /** الباركود أولاً، ثم كود الصنف، ثم اسمه كاملاً. المخزني الفعّال وحده */
  async resolveProducts(
    dto: ResolvePurchaseProductsDto,
    tenantId: string,
  ): Promise<ResolvedProducts> {
    const codes = [
      ...new Set((dto.codes ?? []).map((c) => c.trim()).filter(Boolean)),
    ];
    const found = codes.length
      ? await this.dataSource.query<
          {
            code: string;
            productId: string;
            unitId: string | null;
            priority: number;
          }[]
        >(
          `WITH wanted AS (SELECT unnest($2::text[]) AS code),
                sellable AS (
                  SELECT "id", "name", "sku" FROM products
                   WHERE "tenantId" = $1 AND "deletedAt" IS NULL
                     AND "isActive" AND "type" = $3
                )
           SELECT w.code, p."id" AS "productId", b."unitId", 1 AS priority
             FROM wanted w
             JOIN product_barcodes b ON b."barcode" = w.code AND b."tenantId" = $1
             JOIN sellable p ON p."id" = b."productId"
           UNION ALL
           SELECT w.code, p."id", NULL::uuid, 2
             FROM wanted w JOIN sellable p ON LOWER(p."sku") = LOWER(w.code)
           UNION ALL
           SELECT w.code, p."id", NULL::uuid, 3
             FROM wanted w JOIN sellable p ON LOWER(TRIM(p."name")) = LOWER(w.code)`,
          [tenantId, codes, ProductType.STOCKED],
        )
      : [];

    const matches = codes.map((code) => {
      const own = found.filter((row) => row.code === code);
      const best = Math.min(...own.map((row) => row.priority));
      const top = own.filter((row) => row.priority === best);
      const single = top.length === 1 ? top[0] : null;
      return {
        code,
        productId: single?.productId ?? null,
        unitId: single?.unitId ?? null,
        ambiguous: top.length > 1,
      };
    });

    const ids = [
      ...new Set([
        ...(dto.productIds ?? []),
        ...matches.flatMap((m) => (m.productId ? [m.productId] : [])),
      ]),
    ];
    const [products, costs] = await Promise.all([
      this.products.findByIds(ids, tenantId, undefined, [
        'baseUnit',
        'units',
        'units.unit',
        'taxRate',
        'barcodes',
      ]),
      this.dataSource.query<{ productId: string; avgCost: number }[]>(
        `SELECT "productId", "avgCost"::float8 AS "avgCost" FROM inventory_items
          WHERE "tenantId" = $1 AND "productId" = ANY($2::uuid[])`,
        [tenantId, ids],
      ),
    ]);
    const costOf = new Map(costs.map((row) => [row.productId, row.avgCost]));
    return {
      products: products.map((product) =>
        Object.assign(product, { avgCost: costOf.get(product.id) ?? 0 }),
      ),
      matches,
    };
  }

  /**
   * يقارن تكلفة كل صنف في الفاتورة بتكلفة شرائه السابقة (من أي مورد)، ويعيد
   * ما زادت تكلفته أو صار يُباع بخسارة. التعديل نفسه من مسار الصنف بصلاحيته.
   */
  async priceReview(
    invoiceId: string,
    tenantId: string,
  ): Promise<PriceReviewItem[]> {
    const invoice = await this.invoices.findOne(invoiceId, tenantId);
    if (invoice.status !== PurchaseInvoiceStatus.POSTED) {
      throw new BadRequestException('مراجعة الأسعار بعد اعتماد الفاتورة');
    }

    // الصنف في أكثر من سطر: متوسط تكلفته في الفاتورة
    const bought = new Map<string, { value: Decimal; quantity: Decimal }>();
    for (const line of invoice.lines ?? []) {
      const row = bought.get(line.productId) ?? {
        value: new Decimal(0),
        quantity: new Decimal(0),
      };
      bought.set(line.productId, {
        value: row.value.plus(
          new Decimal(line.unitCost).mul(line.baseQuantity),
        ),
        quantity: row.quantity.plus(line.baseQuantity),
      });
    }
    const ids = [...bought.keys()];

    const { manager } = this.dataSource;
    const [products, previousRows, vatRegistered, decimals] = await Promise.all(
      [
        this.products.findByIds(ids, tenantId, undefined, [
          'baseUnit',
          'units',
          'taxRate',
        ]),
        manager.query<{ productId: string; unitCost: string }[]>(
          `SELECT DISTINCT ON (l."productId") l."productId", l."unitCost"
             FROM purchase_invoice_lines l
             JOIN purchase_invoices i ON i."id" = l."invoiceId"
            WHERE i."tenantId" = $1 AND i."status" = $2 AND i."deletedAt" IS NULL
              AND l."productId" = ANY($3::uuid[]) AND i."id" <> $4
              AND (i."invoiceDate", i."postedAt") < ($5::date, $6::timestamptz)
            ORDER BY l."productId", i."invoiceDate" DESC, i."postedAt" DESC,
                     l."sortOrder" DESC`,
          [
            tenantId,
            PurchaseInvoiceStatus.POSTED,
            ids,
            invoiceId,
            invoice.invoiceDate,
            invoice.postedAt,
          ],
        ),
        vatRegisteredOf(manager, tenantId),
        moneyDecimalsOf(manager, tenantId),
      ],
    );
    const previousOf = new Map(
      previousRows.map((row) => [row.productId, new Decimal(row.unitCost)]),
    );

    return products
      .flatMap((product): PriceReviewItem[] => {
        const row = bought.get(product.id)!;
        // بلا سعر بيع ثابت (خامة، سعر مفتوح): لا شيء يُراجع
        if (!product.salePrice || product.openPrice || row.quantity.isZero()) {
          return [];
        }
        const cost = row.value.div(row.quantity);
        const previous = previousOf.get(product.id);
        const known = previous?.gt(0) ? previous : null;
        const increased = !!known && cost.gt(known);

        // المسجّلة: ما يبقى لها من السعر الشامل هو ما قبل الضريبة
        const net =
          vatRegistered && product.priceIncludesTax
            ? new Decimal(product.salePrice).div(
                new Decimal(product.taxRate?.rate ?? 0).div(100).plus(1),
              )
            : new Decimal(product.salePrice);
        const belowCost = net.lt(cost);
        if (!increased && !belowCost) return [];

        return [
          {
            productId: product.id,
            name: product.name,
            sku: product.sku,
            unitName: product.baseUnit?.name ?? null,
            salePrice: product.salePrice,
            previousCost: known?.toNumber() ?? null,
            newCost: cost.toDecimalPlaces(4).toNumber(),
            changePercent: known
              ? cost
                  .minus(known)
                  .div(known)
                  .mul(100)
                  .toDecimalPlaces(1)
                  .toNumber()
              : null,
            belowCost,
            suggestedPrice: increased
              ? roundMoney(cost.div(known).mul(product.salePrice), decimals)
              : null,
            hasUnitPrices: (product.units ?? []).some(
              (unit) => unit.salePrice != null,
            ),
          },
        ];
      })
      .sort((a, b) => (b.changePercent ?? 0) - (a.changePercent ?? 0));
  }
}
