// src/modules/reports/inventory-reports.service.ts
import { Injectable } from '@nestjs/common';
import Decimal from 'decimal.js';
import { DataSource } from 'typeorm';
import { dayKeyInZone } from '../../common/utils/timezone.util';
import {
  type ReportContext,
  SqlParams,
  categoryFilter,
  quantity,
  totalsOf,
  warehouseFilter,
} from './report-context';
import type {
  ReportBody,
  ReportCell,
  ReportColumn,
  ReportDefinition,
} from './report.types';

/** حركات «خروج فعلي» يُقاس بها الركود (لا التسويات ولا فروق الجرد) */
const OUTGOING = `('sale','consumption','production_issue','transfer_out','purchase_return','farm_input')`;
/** تحويلات بين مخازن الشركة: تُلغي بعضها في تقرير الشركة كلها */
const TRANSFERS = `('transfer_out','transfer_in')`;

const DEFAULT_STAGNANT_DAYS = 90;
const DEFAULT_EXPIRY_DAYS = 60;

/** قيمة = كمية × متوسط تكلفة (decimal.js) */
const valueOf = (qty: unknown, cost: unknown): number =>
  new Decimal((qty as Decimal.Value | null) ?? 0)
    .mul((cost as Decimal.Value | null) ?? 0)
    .toDecimalPlaces(3)
    .toNumber();

/**
 * تقارير المخزون — الأرصدة بوحدة الأساس لكل صنف، والقيمة بمتوسط التكلفة الحالي
 * (تكلفة واحدة للصنف في الشركة كلها). الحركة من دفتر الحركات الذي لا يُعدَّل.
 */
@Injectable()
export class InventoryReportsService {
  constructor(private readonly dataSource: DataSource) {}

  definitions(): ReportDefinition[] {
    return [
      {
        key: 'valuation',
        title: 'تقييم المخزون',
        description: 'رصيد كل صنف الآن وقيمته بمتوسط التكلفة',
        filters: ['branch', 'warehouse', 'category'],
        kind: 'snapshot',
        run: (ctx) => this.valuation(ctx),
      },
      {
        key: 'movement-summary',
        title: 'حركة الأصناف خلال فترة',
        description: 'رصيد أول المدة، الوارد، المنصرف، ورصيد آخر المدة لكل صنف',
        filters: ['period', 'branch', 'warehouse', 'category'],
        kind: 'period',
        run: (ctx) => this.movementSummary(ctx),
      },
      {
        key: 'stagnant',
        title: 'الأصناف الراكدة',
        description:
          'أصناف لها رصيد ولم يخرج منها شيء منذ عدد أيام (الافتراضي 90)',
        filters: ['days', 'branch', 'warehouse', 'category'],
        kind: 'snapshot',
        days: { label: 'بلا خروج منذ (يوم)', default: DEFAULT_STAGNANT_DAYS },
        run: (ctx) => this.stagnant(ctx),
      },
      {
        key: 'reorder',
        title: 'أصناف تحت حد الطلب',
        description: 'كل صنف نزل رصيده في مخزن عن حده الأدنى، والكمية الناقصة',
        filters: ['branch', 'warehouse', 'category'],
        kind: 'snapshot',
        run: (ctx) => this.reorder(ctx),
      },
      {
        key: 'expiry',
        title: 'الصلاحية',
        description:
          'الدفعات المنتهية والتي تنتهي خلال عدد أيام (الافتراضي 60) بقيمتها',
        filters: ['days', 'branch', 'warehouse', 'category'],
        kind: 'snapshot',
        days: { label: 'تنتهي خلال (يوم)', default: DEFAULT_EXPIRY_DAYS },
        run: (ctx) => this.expiry(ctx),
      },
    ];
  }

  private query<T>(sql: string, p: SqlParams): Promise<T[]> {
    return this.dataSource.query<T[]>(sql, p.values);
  }

  private body(
    columns: ReportColumn[],
    rows: Record<string, ReportCell>[],
    sumKeys: string[],
  ): ReportBody {
    return {
      columns,
      rows,
      totals: sumKeys.length ? totalsOf(rows, sumKeys) : null,
    };
  }

  private async valuation(ctx: ReportContext): Promise<ReportBody> {
    const p = new SqlParams();
    const rows = await this.query<Record<string, string | null>>(
      `SELECT pr."sku", pr."name", MAX(c."name") AS "category", MAX(u."name") AS "unit",
              SUM(sl."quantity") AS "quantity", COALESCE(MAX(it."avgCost"), 0) AS "avgCost"
         FROM stock_levels sl
         JOIN products pr ON pr."id" = sl."productId"
         LEFT JOIN product_categories c ON c."id" = pr."categoryId"
         LEFT JOIN units u ON u."id" = pr."baseUnitId"
         LEFT JOIN inventory_items it
                ON it."tenantId" = sl."tenantId" AND it."productId" = sl."productId"
        WHERE sl."tenantId" = ${p.add(ctx.tenantId)}
              ${warehouseFilter(ctx, p, 'sl."warehouseId"')}${categoryFilter(ctx, p, 'pr')}
        GROUP BY pr."id", pr."sku", pr."name"
       HAVING SUM(sl."quantity") <> 0
        ORDER BY SUM(sl."quantity") * COALESCE(MAX(it."avgCost"), 0) DESC`,
      p,
    );
    const columns: ReportColumn[] = [
      { key: 'sku', label: 'الكود', type: 'code', thermal: 'hidden' },
      { key: 'name', label: 'الصنف', type: 'text', thermal: 'primary' },
      { key: 'category', label: 'التصنيف', type: 'text', thermal: 'hidden' },
      { key: 'quantity', label: 'الرصيد', type: 'number' },
      { key: 'unit', label: 'الوحدة', type: 'text', thermal: 'hidden' },
      { key: 'avgCost', label: 'متوسط التكلفة', type: 'money' },
      { key: 'value', label: 'القيمة', type: 'money' },
    ];
    return this.body(
      columns,
      rows.map((r) => ({
        sku: r.sku,
        name: r.name,
        category: r.category,
        quantity: quantity(r.quantity),
        unit: r.unit,
        avgCost: quantity(r.avgCost),
        value: valueOf(r.quantity, r.avgCost),
      })),
      ['value'],
    );
  }

  private async movementSummary(ctx: ReportContext): Promise<ReportBody> {
    const p = new SqlParams();
    const start = p.add(ctx.start);
    const end = p.add(ctx.end);
    // تقرير الشركة كلها: التحويل بين مخازنها ليس وارداً ولا منصرفاً
    const moving = ctx.warehouses
      ? `m."occurredAt" >= ${start} AND m."occurredAt" < ${end}`
      : `m."occurredAt" >= ${start} AND m."occurredAt" < ${end} AND m."type" NOT IN ${TRANSFERS}`;
    const rows = await this.query<Record<string, string | null>>(
      `SELECT pr."sku", pr."name", MAX(u."name") AS "unit",
              COALESCE(SUM(m."quantity") FILTER (WHERE m."occurredAt" < ${start}), 0) AS "opening",
              COALESCE(SUM(m."quantity") FILTER (WHERE ${moving} AND m."quantity" > 0), 0) AS "in",
              COALESCE(-SUM(m."quantity") FILTER (WHERE ${moving} AND m."quantity" < 0), 0) AS "out",
              COALESCE(SUM(m."quantity"), 0) AS "closing"
         FROM stock_movements m
         JOIN products pr ON pr."id" = m."productId"
         LEFT JOIN units u ON u."id" = pr."baseUnitId"
        WHERE m."tenantId" = ${p.add(ctx.tenantId)} AND m."occurredAt" < ${end}
              ${warehouseFilter(ctx, p, 'm."warehouseId"')}${categoryFilter(ctx, p, 'pr')}
        GROUP BY pr."id", pr."sku", pr."name"
       HAVING COALESCE(SUM(m."quantity") FILTER (WHERE m."occurredAt" < ${start}), 0) <> 0
           OR COUNT(*) FILTER (WHERE m."occurredAt" >= ${start}) > 0
        ORDER BY pr."name"`,
      p,
    );
    const columns: ReportColumn[] = [
      { key: 'sku', label: 'الكود', type: 'code', thermal: 'hidden' },
      { key: 'name', label: 'الصنف', type: 'text', thermal: 'primary' },
      { key: 'unit', label: 'الوحدة', type: 'text', thermal: 'hidden' },
      { key: 'opening', label: 'أول المدة', type: 'number' },
      { key: 'in', label: 'وارد', type: 'number' },
      { key: 'out', label: 'منصرف', type: 'number' },
      { key: 'closing', label: 'آخر المدة', type: 'number' },
    ];
    return this.body(
      columns,
      rows.map((r) => ({
        sku: r.sku,
        name: r.name,
        unit: r.unit,
        opening: quantity(r.opening),
        in: quantity(r.in),
        out: quantity(r.out),
        closing: quantity(r.closing),
      })),
      // كميات بوحدات مختلفة لا تُجمع
      [],
    );
  }

  private async stagnant(ctx: ReportContext): Promise<ReportBody> {
    const days = ctx.query.days ?? DEFAULT_STAGNANT_DAYS;
    const p = new SqlParams();
    const tenant = p.add(ctx.tenantId);
    const cutoff = new Date(Date.now() - days * 86_400_000);
    const rows = await this.query<Record<string, string | Date | null>>(
      `WITH stock AS (
         SELECT sl."productId", SUM(sl."quantity") AS "quantity"
           FROM stock_levels sl
          WHERE sl."tenantId" = ${tenant} ${warehouseFilter(ctx, p, 'sl."warehouseId"')}
          GROUP BY sl."productId" HAVING SUM(sl."quantity") > 0),
       last_out AS (
         SELECT m."productId", MAX(m."occurredAt") AS "at"
           FROM stock_movements m
          WHERE m."tenantId" = ${tenant} AND m."quantity" < 0 AND m."type" IN ${OUTGOING}
                ${warehouseFilter(ctx, p, 'm."warehouseId"')}
          GROUP BY m."productId")
       SELECT pr."sku", pr."name", c."name" AS "category", u."name" AS "unit",
              s."quantity", COALESCE(it."avgCost", 0) AS "avgCost", lo."at" AS "lastOut"
         FROM stock s
         JOIN products pr ON pr."id" = s."productId"
         LEFT JOIN product_categories c ON c."id" = pr."categoryId"
         LEFT JOIN units u ON u."id" = pr."baseUnitId"
         LEFT JOIN inventory_items it ON it."tenantId" = ${tenant} AND it."productId" = s."productId"
         LEFT JOIN last_out lo ON lo."productId" = s."productId"
        WHERE (lo."at" IS NULL OR lo."at" < ${p.add(cutoff)})${categoryFilter(ctx, p, 'pr')}
        ORDER BY s."quantity" * COALESCE(it."avgCost", 0) DESC`,
      p,
    );
    const columns: ReportColumn[] = [
      { key: 'sku', label: 'الكود', type: 'code', thermal: 'hidden' },
      { key: 'name', label: 'الصنف', type: 'text', thermal: 'primary' },
      { key: 'category', label: 'التصنيف', type: 'text', thermal: 'hidden' },
      { key: 'quantity', label: 'الرصيد', type: 'number' },
      { key: 'unit', label: 'الوحدة', type: 'text', thermal: 'hidden' },
      { key: 'value', label: 'القيمة', type: 'money' },
      { key: 'lastOut', label: 'آخر خروج', type: 'date' },
      { key: 'idleDays', label: 'أيام الركود', type: 'number' },
    ];
    const todayStart = Date.parse(`${ctx.today}T00:00:00Z`);
    return this.body(
      columns,
      rows.map((r) => {
        const lastOut =
          r.lastOut instanceof Date ? dayKeyInZone(r.lastOut, ctx.zone) : null;
        return {
          sku: r.sku as string,
          name: r.name as string,
          category: r.category as string | null,
          quantity: quantity(r.quantity),
          unit: r.unit as string | null,
          value: valueOf(r.quantity, r.avgCost),
          lastOut,
          idleDays: lastOut
            ? Math.round(
                (todayStart - Date.parse(`${lastOut}T00:00:00Z`)) / 86_400_000,
              )
            : null,
        };
      }),
      ['value'],
    );
  }

  private async reorder(ctx: ReportContext): Promise<ReportBody> {
    const p = new SqlParams();
    const rows = await this.query<Record<string, string | null>>(
      `SELECT pr."sku", pr."name", w."name" AS "warehouse", u."name" AS "unit",
              sl."quantity", sl."minQuantity", sl."minQuantity" - sl."quantity" AS "shortage",
              COALESCE(it."lastCost", 0) AS "lastCost"
         FROM stock_levels sl
         JOIN products pr ON pr."id" = sl."productId"
         JOIN warehouses w ON w."id" = sl."warehouseId"
         LEFT JOIN units u ON u."id" = pr."baseUnitId"
         LEFT JOIN inventory_items it
                ON it."tenantId" = sl."tenantId" AND it."productId" = sl."productId"
        WHERE sl."tenantId" = ${p.add(ctx.tenantId)} AND sl."minQuantity" IS NOT NULL
          AND sl."quantity" <= sl."minQuantity"
              ${warehouseFilter(ctx, p, 'sl."warehouseId"')}${categoryFilter(ctx, p, 'pr')}
        ORDER BY w."name", pr."name"`,
      p,
    );
    const columns: ReportColumn[] = [
      { key: 'sku', label: 'الكود', type: 'code', thermal: 'hidden' },
      { key: 'name', label: 'الصنف', type: 'text', thermal: 'primary' },
      { key: 'warehouse', label: 'المخزن', type: 'text' },
      { key: 'quantity', label: 'الرصيد', type: 'number' },
      { key: 'minQuantity', label: 'الحد الأدنى', type: 'number' },
      { key: 'shortage', label: 'الناقص', type: 'number' },
      { key: 'unit', label: 'الوحدة', type: 'text', thermal: 'hidden' },
      {
        key: 'shortageValue',
        label: 'قيمة الناقص بآخر سعر',
        type: 'money',
        thermal: 'hidden',
      },
    ];
    return this.body(
      columns,
      rows.map((r) => ({
        sku: r.sku,
        name: r.name,
        warehouse: r.warehouse,
        quantity: quantity(r.quantity),
        minQuantity: quantity(r.minQuantity),
        shortage: quantity(r.shortage),
        unit: r.unit,
        shortageValue: valueOf(r.shortage, r.lastCost),
      })),
      ['shortageValue'],
    );
  }

  private async expiry(ctx: ReportContext): Promise<ReportBody> {
    const days = ctx.query.days ?? DEFAULT_EXPIRY_DAYS;
    const p = new SqlParams();
    const today = p.add(ctx.today);
    const rows = await this.query<Record<string, string | null>>(
      `SELECT pr."sku", pr."name", l."lotNumber", w."name" AS "warehouse", u."name" AS "unit",
              to_char(l."expiryDate", 'YYYY-MM-DD') AS "expiryDate",
              l."expiryDate" - ${today}::date AS "daysLeft",
              ll."quantity", COALESCE(it."avgCost", 0) AS "avgCost"
         FROM stock_lot_levels ll
         JOIN stock_lots l ON l."id" = ll."lotId"
         JOIN products pr ON pr."id" = ll."productId"
         JOIN warehouses w ON w."id" = ll."warehouseId"
         LEFT JOIN units u ON u."id" = pr."baseUnitId"
         LEFT JOIN inventory_items it
                ON it."tenantId" = ll."tenantId" AND it."productId" = ll."productId"
        WHERE ll."tenantId" = ${p.add(ctx.tenantId)} AND ll."quantity" > 0
          AND l."expiryDate" IS NOT NULL
          AND l."expiryDate" <= ${today}::date + ${p.add(days)}::int
              ${warehouseFilter(ctx, p, 'll."warehouseId"')}${categoryFilter(ctx, p, 'pr')}
        ORDER BY l."expiryDate", pr."name"`,
      p,
    );
    const columns: ReportColumn[] = [
      { key: 'sku', label: 'الكود', type: 'code', thermal: 'hidden' },
      { key: 'name', label: 'الصنف', type: 'text', thermal: 'primary' },
      { key: 'lotNumber', label: 'الدفعة', type: 'code' },
      { key: 'warehouse', label: 'المخزن', type: 'text', thermal: 'hidden' },
      { key: 'expiryDate', label: 'تاريخ الانتهاء', type: 'date' },
      { key: 'daysLeft', label: 'الأيام المتبقية', type: 'number' },
      { key: 'quantity', label: 'الكمية', type: 'number' },
      { key: 'unit', label: 'الوحدة', type: 'text', thermal: 'hidden' },
      { key: 'value', label: 'القيمة', type: 'money' },
    ];
    return this.body(
      columns,
      rows.map((r) => ({
        sku: r.sku,
        name: r.name,
        lotNumber: r.lotNumber,
        warehouse: r.warehouse,
        expiryDate: r.expiryDate,
        daysLeft: Number(r.daysLeft),
        quantity: quantity(r.quantity),
        unit: r.unit,
        value: valueOf(r.quantity, r.avgCost),
      })),
      ['value'],
    );
  }
}
