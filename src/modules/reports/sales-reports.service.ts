// src/modules/reports/sales-reports.service.ts
import { Injectable } from '@nestjs/common';
import Decimal from 'decimal.js';
import { DataSource } from 'typeorm';
import { CUSTOMER_BALANCE_SQL } from '../sales/customers.service';
import {
  type ReportContext,
  SqlParams,
  categoryFilter,
  minus,
  money,
  percent,
  quantity,
  totalsOf,
  warehouseFilter,
} from './report-context';
import { agingBuckets, agingColumns, agingRow } from './report-aging';
import type {
  ReportBody,
  ReportCell,
  ReportColumn,
  ReportDefinition,
} from './report.types';

/** عميل بلا ملف (بيع نقدي من الكاشير) */
const CASH_CUSTOMER = 'عميل نقدي';
/** مفتاح تجميع العميل النقدي: الربط الكامل (FULL JOIN) لا يقبل NULL */
const NO_ID = `'00000000-0000-0000-0000-000000000000'::uuid`;

export const SALES_METHOD_LABELS: Record<string, string> = {
  cash: 'نقدي',
  card: 'شبكة / بطاقة',
  bank_transfer: 'تحويل بنكي',
  cheque: 'شيك',
  courier: 'تحصيل عبر التوصيل',
};

/** تكلفة ما رُدّ في مرتجع: كمياته بتكلفة سطر الفاتورة وقت بيعها */
const RETURN_COST_SQL = `(SELECT COALESCE(SUM(rl."baseQuantity" * il."unitCost"), 0)
   FROM sales_return_lines rl
   JOIN sales_invoice_lines il ON il."id" = rl."invoiceLineId"
  WHERE rl."returnId" = r."id")`;

/** نصيب السطر الباقي بعد ما رُدّ منه (المرتجع يُخصم من فترة بيعه) */
const KEPT = `(1 - l."returnedQuantity" / NULLIF(l."quantity", 0))`;

/**
 * تقارير المبيعات والعملاء. المبالغ من المستندات الصادرة وحدها (لا مسودة ولا
 * ملغى)، والتكلفة كما نُسخت على سطر الفاتورة لحظة البيع — فلا يتغير ربح شهر
 * مضى إن تغيّر متوسط التكلفة بعده. أعمدة التكلفة والربح لمن يملك صلاحيتها.
 */
@Injectable()
export class SalesReportsService {
  constructor(private readonly dataSource: DataSource) {}

  definitions(): ReportDefinition[] {
    return [
      {
        key: 'by-period',
        title: 'المبيعات حسب الفترة',
        description: 'المبيعات والمرتجعات والصافي يوماً بيوم أو شهراً بشهر',
        filters: ['period', 'groupBy', 'branch', 'warehouse', 'customer'],
        kind: 'period',
        run: (ctx) => this.byPeriod(ctx),
      },
      {
        key: 'by-product',
        title: 'المبيعات حسب الصنف',
        description: 'الكمية المباعة وقيمتها لكل صنف بعد ما رُدّ منه، وربحه',
        filters: ['period', 'branch', 'warehouse', 'category', 'customer'],
        kind: 'period',
        run: (ctx) => this.byProduct(ctx),
      },
      {
        key: 'by-customer',
        title: 'المبيعات حسب العميل',
        description:
          'فواتير كل عميل في الفترة: قيمتها، مرتجعها، المدفوع والمتبقي',
        filters: ['period', 'branch', 'warehouse'],
        kind: 'period',
        run: (ctx) => this.byCustomer(ctx),
      },
      {
        key: 'by-seller',
        title: 'المبيعات حسب البائع',
        description: 'فواتير كل كاشير أو مستخدم: عددها وقيمتها ومتوسط الفاتورة',
        filters: ['period', 'branch', 'warehouse'],
        kind: 'period',
        run: (ctx) => this.bySeller(ctx),
      },
      {
        key: 'by-branch',
        title: 'المبيعات حسب الفرع',
        description: 'مبيعات كل فرع ومرتجعاته وصافيه وربحه',
        filters: ['period'],
        kind: 'period',
        run: (ctx) => this.byBranch(ctx),
      },
      {
        key: 'by-method',
        title: 'المقبوضات حسب طريقة الدفع',
        description: 'ما قُبض وما رُدّ نقداً وشبكة وتحويلاً في الفترة',
        filters: ['period', 'branch'],
        kind: 'period',
        run: (ctx) => this.byMethod(ctx),
      },
      {
        key: 'collections',
        title: 'سجل المقبوضات',
        description: 'كل سند قبض وردّ مبلغ في الفترة',
        filters: ['period', 'branch', 'customer'],
        kind: 'period',
        run: (ctx) => this.collections(ctx),
      },
      {
        key: 'returns',
        title: 'مرتجعات المبيعات',
        description: 'كل مرتجع في الفترة بفاتورته وسببه وما رُدّ للعميل',
        filters: ['period', 'branch', 'warehouse', 'customer'],
        kind: 'period',
        run: (ctx) => this.returns(ctx),
      },
      {
        key: 'customer-aging',
        title: 'أعمار ديون العملاء',
        description: 'المتبقي على كل عميل موزعاً على أيام تأخره عن الاستحقاق',
        filters: ['branch', 'warehouse', 'customer'],
        kind: 'snapshot',
        run: (ctx) => this.customerAging(ctx),
      },
    ];
  }

  // ─── شروط مشتركة ───────────────────────────────────────────────────────────

  private invoiceWhere(ctx: ReportContext, p: SqlParams, alias = 'i'): string {
    return (
      `${alias}."tenantId" = ${p.add(ctx.tenantId)} AND ${alias}."status" = 'issued'
       AND ${alias}."invoiceDate" BETWEEN ${p.add(ctx.from)}::date AND ${p.add(ctx.to)}::date` +
      warehouseFilter(ctx, p, `${alias}."warehouseId"`) +
      (ctx.query.customerId
        ? ` AND ${alias}."customerId" = ${p.add(ctx.query.customerId)}`
        : '')
    );
  }

  private returnWhere(ctx: ReportContext, p: SqlParams, alias = 'r'): string {
    return (
      `${alias}."tenantId" = ${p.add(ctx.tenantId)} AND ${alias}."status" = 'issued'
       AND ${alias}."returnDate" BETWEEN ${p.add(ctx.from)}::date AND ${p.add(ctx.to)}::date` +
      warehouseFilter(ctx, p, `${alias}."warehouseId"`) +
      (ctx.query.customerId
        ? ` AND ${alias}."customerId" = ${p.add(ctx.query.customerId)}`
        : '')
    );
  }

  /** شرط فرع السند (سندات القبض بفرعها) */
  private branchFilter(ctx: ReportContext, p: SqlParams, column: string) {
    return ctx.branches
      ? ` AND ${column} = ANY(${p.add(ctx.branches)}::uuid[])`
      : '';
  }

  private query<T>(sql: string, p: SqlParams): Promise<T[]> {
    return this.dataSource.query<T[]>(sql, p.values);
  }

  /** أعمدة التكلفة والربح (لمن يراها) */
  private profitColumns(ctx: ReportContext): ReportColumn[] {
    return ctx.profit
      ? [
          { key: 'cost', label: 'التكلفة', type: 'money', thermal: 'hidden' },
          { key: 'profit', label: 'الربح', type: 'money' },
        ]
      : [];
  }

  private body(
    columns: ReportColumn[],
    rows: Record<string, ReportCell>[],
    sumKeys: string[],
  ): ReportBody {
    const keys = sumKeys.filter((key) => columns.some((c) => c.key === key));
    return { columns, rows, totals: keys.length ? totalsOf(rows, keys) : null };
  }

  // ─── التقارير ──────────────────────────────────────────────────────────────

  private async byPeriod(ctx: ReportContext): Promise<ReportBody> {
    const monthly = ctx.query.groupBy === 'month';
    // صيغة ثابتة من اختيارين لا من مدخل المستخدم
    const format = monthly ? 'YYYY-MM' : 'YYYY-MM-DD';
    const p = new SqlParams();
    const rows = await this.query<Record<string, string | null>>(
      `WITH inv AS (
         SELECT to_char(i."invoiceDate", '${format}') AS "period", COUNT(*) AS "invoices",
                SUM(i."total") AS "sales", SUM(i."subtotal") AS "salesNet",
                SUM(i."costTotal") AS "cost"
           FROM sales_invoices i WHERE ${this.invoiceWhere(ctx, p)} GROUP BY 1),
       ret AS (
         SELECT to_char(r."returnDate", '${format}') AS "period", SUM(r."total") AS "returns",
                SUM(r."subtotal") AS "returnsNet", SUM(${RETURN_COST_SQL}) AS "returnCost"
           FROM sales_returns r WHERE ${this.returnWhere(ctx, p)} GROUP BY 1)
       SELECT COALESCE(inv."period", ret."period") AS "period", inv."invoices",
              inv."sales", inv."salesNet", inv."cost",
              ret."returns", ret."returnsNet", ret."returnCost"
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
      { key: 'sales', label: 'المبيعات', type: 'money' },
      { key: 'returns', label: 'المرتجعات', type: 'money' },
      { key: 'net', label: 'الصافي', type: 'money' },
      {
        key: 'netBeforeTax',
        label: 'الصافي قبل الضريبة',
        type: 'money',
        thermal: 'hidden',
      },
      ...this.profitColumns(ctx),
    ];
    return this.body(
      columns,
      rows.map((r) => this.netRow(ctx, r, { period: r.period })),
      ['invoices', 'sales', 'returns', 'net', 'netBeforeTax', 'cost', 'profit'],
    );
  }

  /** سطر مبيعات − مرتجعات: الصافي شاملاً وقبل الضريبة، والتكلفة والربح */
  private netRow(
    ctx: ReportContext,
    r: Record<string, string | null>,
    head: Record<string, ReportCell>,
  ): Record<string, ReportCell> {
    const netBeforeTax = minus(r.salesNet, r.returnsNet);
    const cost = minus(r.cost, r.returnCost);
    return {
      ...head,
      invoices: Number(r.invoices ?? 0),
      sales: money(r.sales),
      returns: money(r.returns),
      net: minus(r.sales, r.returns),
      netBeforeTax,
      ...(ctx.profit ? { cost, profit: minus(netBeforeTax, cost) } : {}),
    };
  }

  private async byProduct(ctx: ReportContext): Promise<ReportBody> {
    const p = new SqlParams();
    const rows = await this.query<Record<string, string | null>>(
      `SELECT l."productId", MAX(l."productName") AS "name", MAX(l."sku") AS "sku",
              MAX(c."name") AS "category", MAX(u."name") AS "unit",
              SUM(l."baseQuantity" * ${KEPT}) AS "quantity",
              SUM(l."subtotal" * ${KEPT}) AS "sales",
              SUM(l."unitCost" * l."baseQuantity" * ${KEPT}) AS "cost"
         FROM sales_invoice_lines l
         JOIN sales_invoices i ON i."id" = l."invoiceId"
         LEFT JOIN products p ON p."id" = l."productId"
         LEFT JOIN product_categories c ON c."id" = p."categoryId"
         LEFT JOIN units u ON u."id" = p."baseUnitId"
        WHERE ${this.invoiceWhere(ctx, p)}${categoryFilter(ctx, p, 'p')}
        GROUP BY l."productId"
       HAVING SUM(l."baseQuantity" * ${KEPT}) <> 0
        ORDER BY "sales" DESC NULLS LAST`,
      p,
    );
    const columns: ReportColumn[] = [
      { key: 'sku', label: 'الكود', type: 'code', thermal: 'hidden' },
      { key: 'name', label: 'الصنف', type: 'text', thermal: 'primary' },
      { key: 'category', label: 'التصنيف', type: 'text', thermal: 'hidden' },
      { key: 'quantity', label: 'الكمية', type: 'number' },
      { key: 'unit', label: 'الوحدة', type: 'text', thermal: 'hidden' },
      { key: 'sales', label: 'صافي المبيعات قبل الضريبة', type: 'money' },
      ...this.profitColumns(ctx),
      ...(ctx.profit
        ? [
            {
              key: 'margin',
              label: 'هامش الربح',
              type: 'percent',
            } as ReportColumn,
          ]
        : []),
    ];
    return this.body(
      columns,
      rows.map((r) => {
        const sales = money(r.sales);
        const cost = money(r.cost);
        const profit = minus(sales, cost);
        return {
          sku: r.sku,
          name: r.name,
          category: r.category,
          quantity: quantity(r.quantity),
          unit: r.unit,
          sales,
          ...(ctx.profit
            ? { cost, profit, margin: percent(profit, sales) }
            : {}),
        };
      }),
      ['sales', 'cost', 'profit'],
    );
  }

  private async byCustomer(ctx: ReportContext): Promise<ReportBody> {
    const p = new SqlParams();
    const rows = await this.query<Record<string, string | null>>(
      `WITH inv AS (
         SELECT COALESCE(i."customerId", ${NO_ID}) AS "key", COUNT(*) AS "invoices",
                SUM(i."total") AS "sales", SUM(i."paidAmount") AS "paid",
                SUM(i."total" - i."returnedAmount" - i."paidAmount") AS "remaining"
           FROM sales_invoices i WHERE ${this.invoiceWhere(ctx, p)} GROUP BY 1),
       ret AS (
         SELECT COALESCE(r."customerId", ${NO_ID}) AS "key", SUM(r."total") AS "returns"
           FROM sales_returns r WHERE ${this.returnWhere(ctx, p)} GROUP BY 1)
       SELECT COALESCE(inv."key", ret."key") AS "key", cu."code", cu."name", cu."phone",
              inv."invoices", inv."sales", inv."paid", inv."remaining", ret."returns"
         FROM inv FULL JOIN ret ON ret."key" = inv."key"
         LEFT JOIN customers cu ON cu."id" = COALESCE(inv."key", ret."key")
        ORDER BY inv."sales" DESC NULLS LAST`,
      p,
    );
    const columns: ReportColumn[] = [
      { key: 'code', label: 'الكود', type: 'code', thermal: 'hidden' },
      { key: 'name', label: 'العميل', type: 'text', thermal: 'primary' },
      { key: 'invoices', label: 'الفواتير', type: 'number' },
      { key: 'sales', label: 'المبيعات', type: 'money' },
      { key: 'returns', label: 'المرتجعات', type: 'money' },
      { key: 'net', label: 'الصافي', type: 'money' },
      { key: 'paid', label: 'المدفوع', type: 'money', thermal: 'hidden' },
      { key: 'remaining', label: 'المتبقي', type: 'money' },
    ];
    return this.body(
      columns,
      rows.map((r) => ({
        code: r.code,
        name: r.name ?? CASH_CUSTOMER,
        invoices: Number(r.invoices ?? 0),
        sales: money(r.sales),
        returns: money(r.returns),
        net: minus(r.sales, r.returns),
        paid: money(r.paid),
        remaining: money(r.remaining),
      })),
      ['invoices', 'sales', 'returns', 'net', 'paid', 'remaining'],
    );
  }

  private async bySeller(ctx: ReportContext): Promise<ReportBody> {
    const p = new SqlParams();
    // الكاشير كما سُجّل اسمه على ورديته، وإلا مستخدم المكتب الذي أصدر الفاتورة
    const rows = await this.query<Record<string, string | null>>(
      `SELECT COALESCE(s."cashierName", us."username", 'غير محدد') AS "seller",
              COUNT(*) AS "invoices", SUM(i."total") AS "sales"
         FROM sales_invoices i
         LEFT JOIN pos_shifts s ON s."id" = i."shiftId"
         LEFT JOIN users us ON us."id" = COALESCE(i."issuedById", i."createdById")
        WHERE ${this.invoiceWhere(ctx, p)}
        GROUP BY 1 ORDER BY "sales" DESC`,
      p,
    );
    const columns: ReportColumn[] = [
      { key: 'seller', label: 'البائع', type: 'text', thermal: 'primary' },
      { key: 'invoices', label: 'الفواتير', type: 'number' },
      { key: 'sales', label: 'المبيعات', type: 'money' },
      { key: 'average', label: 'متوسط الفاتورة', type: 'money' },
    ];
    return this.body(
      columns,
      rows.map((r) => {
        const count = Number(r.invoices ?? 0);
        return {
          seller: r.seller,
          invoices: count,
          sales: money(r.sales),
          average: count ? money(new Decimal(r.sales ?? 0).div(count)) : 0,
        };
      }),
      ['invoices', 'sales'],
    );
  }

  private async byBranch(ctx: ReportContext): Promise<ReportBody> {
    const p = new SqlParams();
    const rows = await this.query<Record<string, string | null>>(
      `WITH inv AS (
         SELECT w."branchId", COUNT(*) AS "invoices", SUM(i."total") AS "sales",
                SUM(i."subtotal") AS "salesNet", SUM(i."costTotal") AS "cost"
           FROM sales_invoices i JOIN warehouses w ON w."id" = i."warehouseId"
          WHERE ${this.invoiceWhere(ctx, p)} GROUP BY 1),
       ret AS (
         SELECT w."branchId", SUM(r."total") AS "returns", SUM(r."subtotal") AS "returnsNet",
                SUM(${RETURN_COST_SQL}) AS "returnCost"
           FROM sales_returns r JOIN warehouses w ON w."id" = r."warehouseId"
          WHERE ${this.returnWhere(ctx, p)} GROUP BY 1)
       SELECT b."name" AS "branch", inv."invoices", inv."sales", inv."salesNet", inv."cost",
              ret."returns", ret."returnsNet", ret."returnCost"
         FROM inv FULL JOIN ret ON ret."branchId" = inv."branchId"
         LEFT JOIN branches b ON b."id" = COALESCE(inv."branchId", ret."branchId")
        ORDER BY inv."sales" DESC NULLS LAST`,
      p,
    );
    const columns: ReportColumn[] = [
      { key: 'branch', label: 'الفرع', type: 'text', thermal: 'primary' },
      { key: 'invoices', label: 'الفواتير', type: 'number' },
      { key: 'sales', label: 'المبيعات', type: 'money' },
      { key: 'returns', label: 'المرتجعات', type: 'money' },
      { key: 'net', label: 'الصافي', type: 'money' },
      {
        key: 'netBeforeTax',
        label: 'الصافي قبل الضريبة',
        type: 'money',
        thermal: 'hidden',
      },
      ...this.profitColumns(ctx),
    ];
    return this.body(
      columns,
      rows.map((r) => this.netRow(ctx, r, { branch: r.branch })),
      ['invoices', 'sales', 'returns', 'net', 'netBeforeTax', 'cost', 'profit'],
    );
  }

  private async byMethod(ctx: ReportContext): Promise<ReportBody> {
    const p = new SqlParams();
    const rows = await this.query<Record<string, string | null>>(
      `SELECT p."method", COUNT(*) AS "count",
              COALESCE(SUM(p."amount") FILTER (WHERE p."direction" = 'in'), 0) AS "received",
              COALESCE(SUM(p."amount") FILTER (WHERE p."direction" = 'out'), 0) AS "refunded"
         FROM customer_payments p
        WHERE p."tenantId" = ${p.add(ctx.tenantId)} AND p."status" = 'posted'
          AND p."paymentDate" BETWEEN ${p.add(ctx.from)}::date AND ${p.add(ctx.to)}::date
          ${this.branchFilter(ctx, p, 'p."branchId"')}
        GROUP BY p."method" ORDER BY "received" DESC`,
      p,
    );
    const columns: ReportColumn[] = [
      { key: 'method', label: 'طريقة الدفع', type: 'text', thermal: 'primary' },
      { key: 'count', label: 'السندات', type: 'number' },
      { key: 'received', label: 'المقبوض', type: 'money' },
      { key: 'refunded', label: 'المردود', type: 'money' },
      { key: 'net', label: 'الصافي', type: 'money' },
    ];
    return this.body(
      columns,
      rows.map((r) => ({
        method: SALES_METHOD_LABELS[r.method ?? ''] ?? r.method,
        count: Number(r.count ?? 0),
        received: money(r.received),
        refunded: money(r.refunded),
        net: minus(r.received, r.refunded),
      })),
      ['count', 'received', 'refunded', 'net'],
    );
  }

  private async collections(ctx: ReportContext): Promise<ReportBody> {
    const p = new SqlParams();
    const rows = await this.query<Record<string, string | null>>(
      `SELECT to_char(p."paymentDate", 'YYYY-MM-DD') AS "date", p."number", p."method",
              p."reference", p."direction", p."amount", cu."name" AS "customer",
              inv."number" AS "invoice"
         FROM customer_payments p
         LEFT JOIN customers cu ON cu."id" = p."customerId"
         LEFT JOIN sales_invoices inv ON inv."id" = p."invoiceId"
        WHERE p."tenantId" = ${p.add(ctx.tenantId)} AND p."status" = 'posted'
          AND p."paymentDate" BETWEEN ${p.add(ctx.from)}::date AND ${p.add(ctx.to)}::date
          ${this.branchFilter(ctx, p, 'p."branchId"')}
          ${ctx.query.customerId ? `AND p."customerId" = ${p.add(ctx.query.customerId)}` : ''}
        ORDER BY p."paymentDate", p."createdAt"`,
      p,
    );
    const columns: ReportColumn[] = [
      { key: 'date', label: 'التاريخ', type: 'date' },
      { key: 'number', label: 'رقم السند', type: 'code', thermal: 'primary' },
      { key: 'customer', label: 'العميل', type: 'text', thermal: 'primary' },
      { key: 'method', label: 'طريقة الدفع', type: 'text' },
      { key: 'invoice', label: 'الفاتورة', type: 'code', thermal: 'hidden' },
      { key: 'reference', label: 'المرجع', type: 'code', thermal: 'hidden' },
      { key: 'received', label: 'مقبوض', type: 'money' },
      { key: 'refunded', label: 'مردود', type: 'money' },
    ];
    return this.body(
      columns,
      rows.map((r) => {
        const incoming = r.direction === 'in';
        return {
          date: r.date,
          number: r.number,
          customer: r.customer ?? CASH_CUSTOMER,
          method: SALES_METHOD_LABELS[r.method ?? ''] ?? r.method,
          invoice: r.invoice,
          reference: r.reference,
          received: incoming ? money(r.amount) : null,
          refunded: incoming ? null : money(r.amount),
        };
      }),
      ['received', 'refunded'],
    );
  }

  private async returns(ctx: ReportContext): Promise<ReportBody> {
    const p = new SqlParams();
    const rows = await this.query<Record<string, string | null>>(
      `SELECT to_char(r."returnDate", 'YYYY-MM-DD') AS "date", r."number", r."reason",
              r."total", r."refundedAmount", inv."number" AS "invoice", cu."name" AS "customer"
         FROM sales_returns r
         JOIN sales_invoices inv ON inv."id" = r."invoiceId"
         LEFT JOIN customers cu ON cu."id" = r."customerId"
        WHERE ${this.returnWhere(ctx, p)}
        ORDER BY r."returnDate", r."number"`,
      p,
    );
    const columns: ReportColumn[] = [
      { key: 'date', label: 'التاريخ', type: 'date' },
      { key: 'number', label: 'رقم المرتجع', type: 'code', thermal: 'primary' },
      { key: 'invoice', label: 'الفاتورة', type: 'code', thermal: 'hidden' },
      { key: 'customer', label: 'العميل', type: 'text' },
      { key: 'reason', label: 'السبب', type: 'text', thermal: 'hidden' },
      { key: 'total', label: 'قيمة المرتجع', type: 'money' },
      { key: 'refunded', label: 'رُدّ للعميل', type: 'money' },
    ];
    return this.body(
      columns,
      rows.map((r) => ({
        date: r.date,
        number: r.number,
        invoice: r.invoice,
        customer: r.customer ?? CASH_CUSTOMER,
        reason: r.reason,
        total: money(r.total),
        refunded: money(r.refundedAmount),
      })),
      ['total', 'refunded'],
    );
  }

  private async customerAging(ctx: ReportContext): Promise<ReportBody> {
    const p = new SqlParams();
    const tenant = p.add(ctx.tenantId);
    const today = p.add(ctx.today);
    const open = `SELECT i."customerId", ${agingBuckets(today, 'i')}
        FROM sales_invoices i
       WHERE i."tenantId" = ${tenant} AND i."status" = 'issued'
         AND i."customerId" IS NOT NULL
         AND i."total" - i."returnedAmount" - i."paidAmount" > 0
         ${warehouseFilter(ctx, p, 'i."warehouseId"')}
       GROUP BY i."customerId"`;
    const customer = ctx.query.customerId
      ? ` AND "customer"."id" = ${p.add(ctx.query.customerId)}`
      : '';
    // رصيد العميل كله (افتتاحي ودفعات غير موزعة) للشركة كلها فقط: مستخدم الفرع
    // أو فلتر الفرع يرى فواتير فروعه وحدها
    const whole = ctx.warehouses === null;
    const rows = await this.query<Record<string, string | null>>(
      whole
        ? `WITH open AS (${open})
           SELECT "customer"."code", "customer"."name", "customer"."phone", open.*,
                  ${CUSTOMER_BALANCE_SQL} AS "balance"
             FROM customers "customer"
             LEFT JOIN open ON open."customerId" = "customer"."id"
            WHERE "customer"."tenantId" = ${tenant}
              AND "customer"."deletedAt" IS NULL${customer}
              AND (open."customerId" IS NOT NULL OR ${CUSTOMER_BALANCE_SQL} <> 0)
            ORDER BY "balance" DESC`
        : `WITH open AS (${open})
           SELECT "customer"."code", "customer"."name", "customer"."phone", open.*
             FROM open JOIN customers "customer" ON "customer"."id" = open."customerId"
            WHERE TRUE${customer}
            ORDER BY open."open" DESC`,
      p,
    );
    const columns = agingColumns('العميل', whole);
    return this.body(
      columns,
      rows.map((r) => agingRow(r, whole)),
      columns.filter((c) => c.type === 'money').map((c) => c.key),
    );
  }
}
