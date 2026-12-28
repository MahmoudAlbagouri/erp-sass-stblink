// src/modules/sales/sales-entry.service.ts
import { Injectable } from '@nestjs/common';
import { DataSource } from 'typeorm';
import { scopedWarehouseIds } from '../branches/branch-scope';
import { ProductType } from '../catalog/entities/product.entity';
import { CustomersService } from './customers.service';
import { SalesInvoiceStatus } from './entities/sales-invoice.entity';

/** أقصى أصناف تُعرض للعميل (الأكثر تكراراً أولاً) */
const CUSTOMER_ITEMS_LIMIT = 300;

/** آخر بيع لصنف إلى عميل */
export interface CustomerItem {
  productId: string;
  name: string;
  sku: string;
  unitId: string;
  unitName: string;
  factor: number;
  /** سعر الوحدة كما كُتب في الفاتورة */
  unitPrice: number;
  /** هل السعر المكتوب شامل الضريبة */
  pricesIncludeTax: boolean;
  taxRate: number;
  /** وحدة الأساس قبل الضريبة وبعد الخصم: للمقارنة بين فاتورتين */
  netBasePrice: number;
  quantity: number;
  invoiceDate: string;
  invoiceNumber: string | null;
  /** عدد الفواتير التي بيع له فيها */
  timesSold: number;
}

/** ما تحتاجه شاشات إدخال مستندات البيع في المكتب (قراءة فقط) */
@Injectable()
export class SalesEntryService {
  constructor(
    private readonly dataSource: DataSource,
    private readonly customers: CustomersService,
  ) {}

  async customerItems(
    customerId: string,
    tenantId: string,
  ): Promise<CustomerItem[]> {
    await this.customers.findOne(customerId, tenantId);
    // المقيَّد بفروع يرى أسعار فواتير مخازن فروعه وحدها، كقائمة الفواتير
    return this.dataSource.query<CustomerItem[]>(
      `WITH sold AS (
         SELECT l.*, i."invoiceDate", i."issuedAt", i."number",
                i."pricesIncludeTax",
                ROW_NUMBER() OVER (
                  PARTITION BY l."productId"
                  ORDER BY i."invoiceDate" DESC, i."issuedAt" DESC, l."sortOrder" DESC
                ) AS "rank"
           FROM sales_invoice_lines l
           JOIN sales_invoices i ON i."id" = l."invoiceId"
          WHERE i."tenantId" = $1 AND i."customerId" = $2
            AND i."status" = $3 AND i."deletedAt" IS NULL
            AND ($4::uuid[] IS NULL OR i."warehouseId" = ANY($4::uuid[]))
       ), counts AS (
         SELECT "productId", COUNT(DISTINCT "invoiceId")::int AS "times"
           FROM sold GROUP BY "productId"
       )
       SELECT s."productId", p."name", p."sku", s."unitId", s."unitName",
              s."factor"::float8 AS "factor",
              s."unitPrice"::float8 AS "unitPrice", s."pricesIncludeTax",
              s."taxRate"::float8 AS "taxRate",
              ROUND(s."subtotal" / NULLIF(s."baseQuantity", 0), 6)::float8
                AS "netBasePrice",
              s."quantity"::float8 AS "quantity",
              s."invoiceDate"::text AS "invoiceDate",
              s."number" AS "invoiceNumber", c."times" AS "timesSold"
         FROM sold s
         JOIN counts c ON c."productId" = s."productId"
         JOIN products p ON p."id" = s."productId"
          AND p."deletedAt" IS NULL AND p."isActive" AND p."type" = $5
        WHERE s."rank" = 1
        ORDER BY c."times" DESC, s."invoiceDate" DESC, p."name"
        LIMIT ${CUSTOMER_ITEMS_LIMIT}`,
      [
        tenantId,
        customerId,
        SalesInvoiceStatus.ISSUED,
        scopedWarehouseIds() ?? null,
        ProductType.STOCKED,
      ],
    );
  }
}
