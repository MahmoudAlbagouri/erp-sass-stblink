// src/modules/reports/purchasing-reports.service.ts
import { Injectable } from '@nestjs/common';
import Decimal from 'decimal.js';
import { DataSource } from 'typeorm';
import { SUPPLIER_BALANCE_SQL } from '../purchasing/suppliers.service';
import { agingBuckets, agingColumns, agingRow } from './report-aging';
import {
  type ReportContext,
  SqlParams,
  categoryFilter,
  minus,
  money,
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

export const PURCHASE_METHOD_LABELS: Record<string, string> = {
  cash: 'نقدي',
  bank_transfer: 'تحويل بنكي',
  card: 'بطاقة',
  cheque: 'شيك',
};

/** نصيب السطر الباقي بعد ما رُدّ منه للمورد */
const KEPT = `(1 - l."returnedQuantity" / NULLIF(l."quantity", 0))`;

/**
 * تقارير المشتريات والموردين — من الفواتير والمرتجعات المعتمدة والسداد غير
 * الملغى. تكلفة الصنف هنا ما دُفع فيه فعلاً (قبل الضريبة وبعد الخصم).
 */
@Injectable()
export class PurchasingReportsService {
  constructor(private readonly dataSource: DataSource) {}

  definitions(): ReportDefinition[] {
    return [
      {
        key: 'by-period',
        title: 'المشتريات حسب الفترة',
        description: 'المشتريات والمرتجعات والصافي يوماً بيوم أو شهراً بشهر',
        filters: ['period', 'groupBy', 'branch', 'warehouse', 'supplier'],
        kind: 'period',
        run: (ctx) => this.byPeriod(ctx),
      },
      {
        key: 'by-supplier',
        title: 'المشتريات حسب المورد',
        description:
          'فواتير كل مورد في الفترة: قيمتها، مرتجعها، المدفوع والمتبقي',
        filters: ['period', 'branch', 'warehouse'],
        kind: 'period',
        run: (ctx) => this.bySupplier(ctx),
      },
      {
        key: 'by-product',
        title: 'المشتريات حسب الصنف',
        description:
          'الكمية المشتراة لكل صنف بعد ما رُدّ منها، وقيمتها ومتوسط تكلفتها',
        filters: ['period', 'branch', 'warehouse', 'category', 'supplier'],
        kind: 'period',
        run: (ctx) => this.byProduct(ctx),
      },
      {
        key: 'payments',
        title: 'سجل سداد الموردين',
        description: 'كل سند صرف لمورد في الفترة',
        filters: ['period', 'branch', 'supplier'],
        kind: 'period',
        run: (ctx) => this.payments(ctx),
      },
      {
        key: 'returns',
        title: 'مرتجعات المشتريات',
        description: 'كل مرتجع للمورد في الفترة بفاتورته وسببه',
        filters: ['period', 'branch', 'warehouse', 'supplier'],
        kind: 'period',
        run: (ctx) => this.returns(ctx),
      },
      {
        key: 'supplier-aging',
        title: 'أعمار مستحقات الموردين',
        description: 'المتبقي لكل مورد موزعاً على أيام تأخره عن الاستحقاق',
        filters: ['branch', 'warehouse', 'supplier'],
        kind: 'snapshot',
        run: (ctx) => this.supplierAging(ctx),
      },
    ];
  }

  // ─── شروط مشتركة ───────────────────────────────────────────────────────────

  private invoiceWhere(ctx: ReportContext, p: SqlParams, alias = 'i'): string {
    return (
      `${alias}."tenantId" = ${p.add(ctx.tenantId)} AND ${alias}."status" = 'posted'
       AND ${alias}."invoiceDate" BETWEEN ${p.add(ctx.from)}::date AND ${p.add(ctx.to)}::date` +
      warehouseFilter(ctx, p, `${alias}."warehouseId"`) +
      (ctx.query.supplierId
        ? ` AND ${alias}."supplierId" = ${p.add(ctx.query.supplierId)}`
        : '')
    );
  }

  private returnWhere(ctx: ReportContext, p: SqlParams, alias = 'r'): string {
    return (
      `${alias}."tenantId" = ${p.add(ctx.tenantId)} AND ${alias}."status" = 'posted'
       AND ${alias}."returnDate" BETWEEN ${p.add(ctx.from)}::date AND ${p.add(ctx.to)}::date` +
      warehouseFilter(ctx, p, `${alias}."warehouseId"`) +
      (ctx.query.supplierId
        ? ` AND ${alias}."supplierId" = ${p.add(ctx.query.supplierId)}`
        : '')
    );
  }

  private query<T>(sql: string, p: SqlParams): Promise<T[]> {
    return this.dataSource.query<T[]>(sql, p.values);
  }

  private body(
    columns: ReportColumn[],
    rows: Record<string, ReportCell>[],
    sumKeys: string[],
  ): ReportBody {
    return { columns, rows, totals: totalsOf(rows, sumKeys) };
  }

  // ─── التقارير ──────────────────────────────────────────────────────────────

  private async byPeriod(ctx: ReportContext): Promise<ReportBody> {
    const monthly = ctx.query.groupBy === 'month';
    const format = monthly ? 'YYYY-MM' : 'YYYY-MM-DD';
    const p = new SqlParams();
    const rows = await this.query<Record<string, string | null>>(
      `WITH inv AS (
         SELECT to_char(i."invoiceDate", '${format}') AS "period", COUNT(*) AS "invoices",
                SUM(i."total") AS "purchases", SUM(i."taxTotal") AS "tax"
           FROM purchase_invoices i WHERE ${this.invoiceWhere(ctx, p)} GROUP BY 1),
       ret AS (
         SELECT to_char(r."returnDate", '${format}') AS "period", SUM(r."total") AS "returns",
                SUM(r."taxTotal") AS "returnTax"
           FROM purchase_returns r WHERE ${this.returnWhere(ctx, p)} GROUP BY 1)
       SELECT COALESCE(inv."period", ret."period") AS "period", inv."invoices",
              inv."purchases", inv."tax", ret."returns", ret."returnTax"
         FROM inv FULL JOIN ret ON ret."period" = inv."period"
        ORDER BY 1`,
      p,
    );
    const columns: ReportColumn[] = [
      {
        key: 'period',
        label: monthly ? 'الشهر' : 'اليوم',
        type: monthly ? 'code' : 'date',
        thermal: 'primary',
      },
      { key: 'invoices', label: 'الفواتير', type: 'number' },
      { key: 'purchases', label: 'المشتريات', type: 'money' },
      { key: 'returns', label: 'المرتجعات', type: 'money' },
      { key: 'net', label: 'الصافي', type: 'money' },
      {
        key: 'tax',
        label: 'ضريبة المشتريات',
        type: 'money',
        thermal: 'hidden',
      },
    ];
    return this.body(
      columns,
      rows.map((r) => ({
        period: r.period,
        invoices: Number(r.invoices ?? 0),
        purchases: money(r.purchases),
        returns: money(r.returns),
        net: minus(r.purchases, r.returns),
        tax: minus(r.tax, r.returnTax),
      })),
      ['invoices', 'purchases', 'returns', 'net', 'tax'],
    );
  }

  private async bySupplier(ctx: ReportContext): Promise<ReportBody> {
    const p = new SqlParams();
    const rows = await this.query<Record<string, string | null>>(
      `WITH inv AS (
         SELECT i."supplierId", COUNT(*) AS "invoices", SUM(i."total") AS "purchases",
                SUM(i."paidAmount") AS "paid",
                SUM(i."total" - i."returnedAmount" - i."paidAmount") AS "remaining"
           FROM purchase_invoices i WHERE ${this.invoiceWhere(ctx, p)} GROUP BY 1),
       ret AS (
         SELECT r."supplierId", SUM(r."total") AS "returns"
           FROM purchase_returns r WHERE ${this.returnWhere(ctx, p)} GROUP BY 1)
       SELECT s."code", s."name", inv."invoices", inv."purchases", inv."paid",
              inv."remaining", ret."returns"
         FROM inv FULL JOIN ret ON ret."supplierId" = inv."supplierId"
         JOIN suppliers s ON s."id" = COALESCE(inv."supplierId", ret."supplierId")
        ORDER BY inv."purchases" DESC NULLS LAST`,
      p,
    );
    const columns: ReportColumn[] = [
      { key: 'code', label: 'الكود', type: 'code', thermal: 'hidden' },
      { key: 'name', label: 'المورد', type: 'text', thermal: 'primary' },
      { key: 'invoices', label: 'الفواتير', type: 'number' },
      { key: 'purchases', label: 'المشتريات', type: 'money' },
      { key: 'returns', label: 'المرتجعات', type: 'money' },
      { key: 'net', label: 'الصافي', type: 'money' },
      { key: 'paid', label: 'المدفوع', type: 'money', thermal: 'hidden' },
      { key: 'remaining', label: 'المتبقي', type: 'money' },
    ];
    return this.body(
      columns,
      rows.map((r) => ({
        code: r.code,
        name: r.name,
        invoices: Number(r.invoices ?? 0),
        purchases: money(r.purchases),
        returns: money(r.returns),
        net: minus(r.purchases, r.returns),
        paid: money(r.paid),
        remaining: money(r.remaining),
      })),
      ['invoices', 'purchases', 'returns', 'net', 'paid', 'remaining'],
    );
  }

  private async byProduct(ctx: ReportContext): Promise<ReportBody> {
    const p = new SqlParams();
    const rows = await this.query<Record<string, string | null>>(
      `SELECT pr."sku", pr."name", MAX(c."name") AS "category", MAX(u."name") AS "unit",
              SUM(l."baseQuantity" * ${KEPT}) AS "quantity",
              SUM(l."subtotal" * ${KEPT}) AS "amount"
         FROM purchase_invoice_lines l
         JOIN purchase_invoices i ON i."id" = l."invoiceId"
         JOIN products pr ON pr."id" = l."productId"
         LEFT JOIN product_categories c ON c."id" = pr."categoryId"
         LEFT JOIN units u ON u."id" = pr."baseUnitId"
        WHERE ${this.invoiceWhere(ctx, p)}${categoryFilter(ctx, p, 'pr')}
        GROUP BY pr."id", pr."sku", pr."name"
       HAVING SUM(l."baseQuantity" * ${KEPT}) <> 0
        ORDER BY "amount" DESC NULLS LAST`,
      p,
    );
    const columns: ReportColumn[] = [
      { key: 'sku', label: 'الكود', type: 'code', thermal: 'hidden' },
      { key: 'name', label: 'الصنف', type: 'text', thermal: 'primary' },
      { key: 'category', label: 'التصنيف', type: 'text', thermal: 'hidden' },
      { key: 'quantity', label: 'الكمية', type: 'number' },
      { key: 'unit', label: 'الوحدة', type: 'text', thermal: 'hidden' },
      { key: 'amount', label: 'القيمة قبل الضريبة', type: 'money' },
      { key: 'avgCost', label: 'متوسط تكلفة الوحدة', type: 'money' },
    ];
    return this.body(
      columns,
      rows.map((r) => {
        const qty = new Decimal(r.quantity ?? 0);
        return {
          sku: r.sku,
          name: r.name,
          category: r.category,
          quantity: quantity(r.quantity),
          unit: r.unit,
          amount: money(r.amount),
          avgCost: qty.isZero()
            ? null
            : new Decimal(r.amount ?? 0).div(qty).toDecimalPlaces(4).toNumber(),
        };
      }),
      ['amount'],
    );
  }

  private async payments(ctx: ReportContext): Promise<ReportBody> {
    const p = new SqlParams();
    // كقائمة السداد: الدفعة على الحساب (بلا فاتورة) للشركة كلها، وسداد فاتورة
    // يتبع مخزنها؛ فلتر الفرع يقصره على سندات الفرع وفواتيره
    let scope = '';
    if (ctx.query.branchId && ctx.branches && ctx.warehouses) {
      scope = ` AND (sp."branchId" = ANY(${p.add(ctx.branches)}::uuid[])
                 OR inv."warehouseId" = ANY(${p.add(ctx.warehouses)}::uuid[]))`;
    } else if (ctx.warehouses) {
      scope = ` AND (sp."invoiceId" IS NULL
                 OR inv."warehouseId" = ANY(${p.add(ctx.warehouses)}::uuid[]))`;
    }
    const rows = await this.query<Record<string, string | null>>(
      `SELECT to_char(sp."paymentDate", 'YYYY-MM-DD') AS "date", sp."number", sp."method",
              sp."reference", sp."amount", s."name" AS "supplier", inv."number" AS "invoice"
         FROM supplier_payments sp
         JOIN suppliers s ON s."id" = sp."supplierId"
         LEFT JOIN purchase_invoices inv ON inv."id" = sp."invoiceId"
        WHERE sp."tenantId" = ${p.add(ctx.tenantId)} AND sp."status" = 'posted'
          AND sp."paymentDate" BETWEEN ${p.add(ctx.from)}::date AND ${p.add(ctx.to)}::date
          ${scope}
          ${ctx.query.supplierId ? `AND sp."supplierId" = ${p.add(ctx.query.supplierId)}` : ''}
        ORDER BY sp."paymentDate", sp."createdAt"`,
      p,
    );
    const columns: ReportColumn[] = [
      { key: 'date', label: 'التاريخ', type: 'date' },
      { key: 'number', label: 'رقم السند', type: 'code', thermal: 'primary' },
      { key: 'supplier', label: 'المورد', type: 'text', thermal: 'primary' },
      { key: 'method', label: 'طريقة الدفع', type: 'text' },
      { key: 'invoice', label: 'الفاتورة', type: 'code', thermal: 'hidden' },
      { key: 'reference', label: 'المرجع', type: 'code', thermal: 'hidden' },
      { key: 'amount', label: 'المبلغ', type: 'money' },
    ];
    return this.body(
      columns,
      rows.map((r) => ({
        date: r.date,
        number: r.number,
        supplier: r.supplier,
        method: PURCHASE_METHOD_LABELS[r.method ?? ''] ?? r.method,
        invoice: r.invoice,
        reference: r.reference,
        amount: money(r.amount),
      })),
      ['amount'],
    );
  }

  private async returns(ctx: ReportContext): Promise<ReportBody> {
    const p = new SqlParams();
    const rows = await this.query<Record<string, string | null>>(
      `SELECT to_char(r."returnDate", 'YYYY-MM-DD') AS "date", r."number", r."reason",
              r."total", inv."number" AS "invoice", s."name" AS "supplier"
         FROM purchase_returns r
         JOIN purchase_invoices inv ON inv."id" = r."invoiceId"
         JOIN suppliers s ON s."id" = r."supplierId"
        WHERE ${this.returnWhere(ctx, p)}
        ORDER BY r."returnDate", r."number"`,
      p,
    );
    const columns: ReportColumn[] = [
      { key: 'date', label: 'التاريخ', type: 'date' },
      { key: 'number', label: 'رقم المرتجع', type: 'code', thermal: 'primary' },
      { key: 'invoice', label: 'الفاتورة', type: 'code', thermal: 'hidden' },
      { key: 'supplier', label: 'المورد', type: 'text' },
      { key: 'reason', label: 'السبب', type: 'text', thermal: 'hidden' },
      { key: 'total', label: 'قيمة المرتجع', type: 'money' },
    ];
    return this.body(
      columns,
      rows.map((r) => ({
        date: r.date,
        number: r.number,
        invoice: r.invoice,
        supplier: r.supplier,
        reason: r.reason,
        total: money(r.total),
      })),
      ['total'],
    );
  }

  private async supplierAging(ctx: ReportContext): Promise<ReportBody> {
    const p = new SqlParams();
    const tenant = p.add(ctx.tenantId);
    const today = p.add(ctx.today);
    const open = `SELECT i."supplierId", ${agingBuckets(today, 'i')}
        FROM purchase_invoices i
       WHERE i."tenantId" = ${tenant} AND i."status" = 'posted'
         AND i."total" - i."returnedAmount" - i."paidAmount" > 0
         ${warehouseFilter(ctx, p, 'i."warehouseId"')}
       GROUP BY i."supplierId"`;
    const supplier = ctx.query.supplierId
      ? ` AND "supplier"."id" = ${p.add(ctx.query.supplierId)}`
      : '';
    const whole = ctx.warehouses === null;
    const rows = await this.query<Record<string, string | null>>(
      whole
        ? `WITH open AS (${open})
           SELECT "supplier"."code", "supplier"."name", "supplier"."phone", open.*,
                  ${SUPPLIER_BALANCE_SQL} AS "balance"
             FROM suppliers "supplier"
             LEFT JOIN open ON open."supplierId" = "supplier"."id"
            WHERE "supplier"."tenantId" = ${tenant}
              AND "supplier"."deletedAt" IS NULL${supplier}
              AND (open."supplierId" IS NOT NULL OR ${SUPPLIER_BALANCE_SQL} <> 0)
            ORDER BY "balance" DESC`
        : `WITH open AS (${open})
           SELECT "supplier"."code", "supplier"."name", "supplier"."phone", open.*
             FROM open JOIN suppliers "supplier" ON "supplier"."id" = open."supplierId"
            WHERE TRUE${supplier}
            ORDER BY open."open" DESC`,
      p,
    );
    const columns = agingColumns('المورد', whole);
    return this.body(
      columns,
      rows.map((r) => agingRow(r, whole)),
      columns.filter((c) => c.type === 'money').map((c) => c.key),
    );
  }
}
