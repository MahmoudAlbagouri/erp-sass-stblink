// src/modules/inventory/product-entry.service.ts
import { Injectable } from '@nestjs/common';
import Decimal from 'decimal.js';
import { DataSource } from 'typeorm';
import { Product, ProductType } from '../catalog/entities/product.entity';
import { ProductsService } from '../catalog/products.service';
import { ResolveStockProductsDto } from './dto/inventory.dto';
import { reservedQuantities } from './stock-reservations';
import { StockService } from './stock.service';
import { WarehousesService } from './warehouses.service';

export interface ResolvedProducts {
  products: (Product & {
    avgCost: number;
    /** رصيده في المخزن المطلوب (null = لم يُحدَّد مخزن) */
    quantity: number | null;
    /** الرصيد بعد المحجوز لأوامر بيع مؤكدة */
    availableQuantity: number | null;
  })[];
  matches: {
    code: string;
    productId: string | null;
    /** وحدة الباركود (باركود الكرتونة ← الكرتونة)، null = وحدة الأساس */
    unitId: string | null;
    /** الاسم لأكثر من صنف: يختار المستخدم */
    ambiguous: boolean;
  }[];
}

/**
 * تعريف أصناف كثيرة بطلب واحد لشاشات الإدخال (فاتورة، أمر، عرض، تحويل، جرد):
 * لصق من Excel، نسخ مستند سابق، أو تعديل مسودة بوحدات أصنافها. قراءة فقط.
 */
@Injectable()
export class ProductEntryService {
  constructor(
    private readonly dataSource: DataSource,
    private readonly products: ProductsService,
    private readonly warehouses: WarehousesService,
    private readonly stock: StockService,
  ) {}

  /**
   * الباركود أولاً، ثم كود الصنف، ثم اسمه كاملاً (المخزني الفعّال وحده). ومع
   * `warehouseId` رصيد كل صنف والمتاح منه للبيع في ذلك المخزن.
   */
  async resolve(
    dto: ResolveStockProductsDto,
    tenantId: string,
  ): Promise<ResolvedProducts> {
    if (dto.warehouseId) {
      await this.warehouses.findOne(dto.warehouseId, tenantId);
    }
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
    const [products, costs, quantities, reserved] = await Promise.all([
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
      dto.warehouseId
        ? this.stock.getQuantities(tenantId, dto.warehouseId, ids)
        : null,
      dto.warehouseId
        ? reservedQuantities(
            this.dataSource.manager,
            tenantId,
            dto.warehouseId,
            ids,
            {},
          )
        : null,
    ]);
    const costOf = new Map(costs.map((row) => [row.productId, row.avgCost]));
    return {
      products: products.map((product) => {
        const quantity = quantities ? (quantities.get(product.id) ?? 0) : null;
        return Object.assign(product, {
          avgCost: costOf.get(product.id) ?? 0,
          quantity,
          availableQuantity:
            quantity === null
              ? null
              : new Decimal(quantity)
                  .minus(reserved?.get(product.id) ?? 0)
                  .toDecimalPlaces(4)
                  .toNumber(),
        });
      }),
      matches,
    };
  }
}
