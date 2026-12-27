// src/modules/reports/delivery-reports.service.ts
import { Injectable } from '@nestjs/common';
import Decimal from 'decimal.js';
import { DataSource } from 'typeorm';
import {
  DELIVERY_FAIL_REASON_LABELS,
  type DeliveryFailReason,
} from '../../common/constants/commerce-reasons';
import {
  type ReportContext,
  SqlParams,
  money,
  percent,
  totalsOf,
  warehouseFilter,
} from './report-context';
import type {
  ReportBody,
  ReportCell,
  ReportColumn,
  ReportDefinition,
} from './report.types';

const AGENT_TYPE: Record<string, string> = {
  driver: 'طيار',
  carrier: 'شركة شحن',
};

/**
 * سُلّم في الموعد: قبل الموعد المتفق عليه إن وُجد، وإلا خلال وقت المنطقة
 * المنسوخ على الأوردر من لحظة خروجه. أوردر بلا موعد ولا وقت منطقة لا يُحسب
 * (لا "مخطط" يقاس عليه).
 */
const ON_TIME_KNOWN = `(o."promisedAt" IS NOT NULL OR o."expectedMinutes" IS NOT NULL)`;
const ON_TIME = `(CASE
  WHEN o."promisedAt" IS NOT NULL THEN o."deliveredAt" <= o."promisedAt"
  ELSE o."deliveredAt" <= o."dispatchedAt" + make_interval(mins => o."expectedMinutes")
END)`;
/** دقائق الرحلة من الخروج حتى التسليم */
const TRIP_MINUTES = `EXTRACT(EPOCH FROM (o."deliveredAt" - o."dispatchedAt")) / 60`;
/** تسليم بلا إثبات كود (لا كود، أو كود غير مطابق سُجّل بلا إنترنت) */
const UNPROVEN = `o."proof" IN ('no_code', 'code_mismatch')`;

/**
 * تقارير التوصيل والشحن — من الأوردرات بأوقاتها الفعلية: أداء كل طيار وشركة
 * شحن، أسباب عدم التسليم، أداء المناطق، أعمار المال مع الجهات، والحركة يوماً
 * بيوم. الأوردر يُنسب لفترة خروجه (أو فشله لأسباب الفشل)، ويتبع مخزنه في
 * نطاق الفروع.
 */
@Injectable()
export class DeliveryReportsService {
  constructor(private readonly dataSource: DataSource) {}

  definitions(): ReportDefinition[] {
    return [
      {
        key: 'by-agent',
        title: 'أداء الطيارين وشركات الشحن',
        description:
          'ما خرج مع كل جهة في الفترة: المسلَّم ولم يُسلَّم، نسبة النجاح والتسليم في الموعد، متوسط مدة التوصيل، المحصّل وتكلفتها',
        filters: ['period', 'branch', 'warehouse'],
        kind: 'period',
        run: (ctx) => this.byAgent(ctx),
      },
      {
        key: 'fail-reasons',
        title: 'أسباب عدم التسليم',
        description:
          'الأوردرات التي لم تُسلَّم في الفترة حسب السبب: عددها ونصيبها وقيمة بضاعتها',
        filters: ['period', 'branch', 'warehouse'],
        kind: 'period',
        run: (ctx) => this.failReasons(ctx),
      },
      {
        key: 'by-zone',
        title: 'أداء مناطق التوصيل',
        description:
          'لكل منطقة: الأوردرات ونسبة النجاح ومدة التوصيل والتسليم في الموعد، ورسوم العملاء مقابل تكلفة الجهات',
        filters: ['period', 'branch', 'warehouse'],
        kind: 'period',
        run: (ctx) => this.byZone(ctx),
      },
      {
        key: 'by-period',
        title: 'التوصيل حسب الفترة',
        description:
          'الأوردرات الجديدة والمسلَّمة والراجعة والملغاة يوماً بيوم أو شهراً بشهر',
        filters: ['period', 'groupBy', 'branch', 'warehouse'],
        kind: 'period',
        run: (ctx) => this.byPeriod(ctx),
      },
      {
        key: 'cash-aging',
        title: 'أعمار المال مع جهات التوصيل',
        description:
          'ما حصّلته كل جهة ولم يُسوَّ موزعاً على أيام بقائه معها، وبضاعة راجعة لم تُستلم بعد',
        filters: ['branch', 'warehouse'],
        kind: 'snapshot',
        run: (ctx) => this.cashAging(ctx),
      },
    ];
  }

  // ─── مشترك ─────────────────────────────────────────────────────────────────

  /** أوردرات خرجت في الفترة (بلحظة خروجها) */
  private dispatchedWhere(ctx: ReportContext, p: SqlParams): string {
    return (
      `o."tenantId" = ${p.add(ctx.tenantId)} AND o."deletedAt" IS NULL
       AND o."dispatchedAt" >= ${p.add(ctx.start)} AND o."dispatchedAt" < ${p.add(ctx.end)}` +
      warehouseFilter(ctx, p, 'o."warehouseId"')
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

  /** أعمدة الأداء المشتركة بين الجهات والمناطق */
  private static performanceSelect = `
    COUNT(*) AS "dispatched",
    COUNT(*) FILTER (WHERE o."status" = 'delivered') AS "delivered",
    COUNT(*) FILTER (WHERE o."status" = 'failed') AS "failed",
    COUNT(*) FILTER (WHERE o."status" = 'out_for_delivery') AS "pending",
    COUNT(*) FILTER (WHERE o."status" = 'delivered' AND ${ON_TIME_KNOWN}) AS "timed",
    COUNT(*) FILTER (WHERE o."status" = 'delivered' AND ${ON_TIME_KNOWN} AND ${ON_TIME}) AS "onTime",
    AVG(${TRIP_MINUTES}) FILTER (WHERE o."status" = 'delivered') AS "avgMinutes"`;

  private static performanceCells(
    row: Record<string, string | null>,
  ): Record<string, ReportCell> {
    const delivered = Number(row.delivered ?? 0);
    const failed = Number(row.failed ?? 0);
    return {
      dispatched: Number(row.dispatched ?? 0),
      delivered,
      failed,
      pending: Number(row.pending ?? 0),
      successRate: percent(delivered, delivered + failed),
      onTimeRate:
        Number(row.timed ?? 0) > 0
          ? percent(row.onTime ?? 0, row.timed ?? 0)
          : null,
      avgMinutes:
        row.avgMinutes === null
          ? null
          : new Decimal(row.avgMinutes ?? 0).toDecimalPlaces(0).toNumber(),
    };
  }

  private static performanceColumns: ReportColumn[] = [
    { key: 'dispatched', label: 'خرج', type: 'number' },
    { key: 'delivered', label: 'سُلّم', type: 'number' },
    { key: 'failed', label: 'لم يُسلَّم', type: 'number' },
    { key: 'pending', label: 'ما زال في الطريق', type: 'number', thermal: 'hidden' },
    { key: 'successRate', label: 'نسبة النجاح', type: 'percent' },
    { key: 'onTimeRate', label: 'في الموعد', type: 'percent' },
    { key: 'avgMinutes', label: 'متوسط المدة (دقيقة)', type: 'number' },
  ];

  // ─── التقارير ──────────────────────────────────────────────────────────────

  private async byAgent(ctx: ReportContext): Promise<ReportBody> {
    const p = new SqlParams();
    const rows = await this.query<Record<string, string | null>>(
      `SELECT a."name", a."type", ${DeliveryReportsService.performanceSelect},
              COALESCE(SUM(o."codAmount") FILTER (WHERE o."status" = 'delivered'), 0) AS "collected",
              COALESCE(SUM(o."agentFee"), 0) AS "fees",
              COUNT(*) FILTER (WHERE o."status" = 'delivered' AND ${UNPROVEN}) AS "unproven"
         FROM delivery_orders o
         JOIN delivery_agents a ON a."id" = o."agentId"
        WHERE ${this.dispatchedWhere(ctx, p)}
        GROUP BY a."id", a."name", a."type"
        ORDER BY COUNT(*) DESC, a."name"`,
      p,
    );
    const columns: ReportColumn[] = [
      { key: 'name', label: 'الجهة', type: 'text', thermal: 'primary' },
      { key: 'type', label: 'النوع', type: 'text', thermal: 'hidden' },
      ...DeliveryReportsService.performanceColumns,
      { key: 'collected', label: 'المحصّل', type: 'money' },
      { key: 'fees', label: 'تكلفة التوصيل', type: 'money' },
      { key: 'unproven', label: 'تسليم بلا كود', type: 'number', thermal: 'hidden' },
    ];
    const body = rows.map((row) => ({
      name: row.name,
      type: AGENT_TYPE[row.type ?? ''] ?? row.type,
      ...DeliveryReportsService.performanceCells(row),
      collected: money(row.collected),
      fees: money(row.fees),
      unproven: Number(row.unproven ?? 0),
    }));
    return this.body(columns, body, [
      'dispatched',
      'delivered',
      'failed',
      'pending',
      'collected',
      'fees',
      'unproven',
    ]);
  }

  private async failReasons(ctx: ReportContext): Promise<ReportBody> {
    const p = new SqlParams();
    const rows = await this.query<Record<string, string | null>>(
      `SELECT o."failReasonCode" AS "code", COUNT(*) AS "count",
              COALESCE(SUM(i."total"), 0) AS "value",
              COUNT(DISTINCT o."agentId") AS "agents"
         FROM delivery_orders o
         JOIN sales_invoices i ON i."id" = o."invoiceId"
        WHERE o."tenantId" = ${p.add(ctx.tenantId)} AND o."deletedAt" IS NULL
          AND o."status" = 'failed'
          AND o."failedAt" >= ${p.add(ctx.start)} AND o."failedAt" < ${p.add(ctx.end)}
          ${warehouseFilter(ctx, p, 'o."warehouseId"')}
        GROUP BY o."failReasonCode"
        ORDER BY COUNT(*) DESC`,
      p,
    );
    const total = rows.reduce((sum, r) => sum + Number(r.count ?? 0), 0);
    const columns: ReportColumn[] = [
      { key: 'reason', label: 'السبب', type: 'text', thermal: 'primary' },
      { key: 'count', label: 'العدد', type: 'number' },
      { key: 'share', label: 'النصيب', type: 'percent' },
      { key: 'value', label: 'قيمة البضاعة', type: 'money' },
      { key: 'agents', label: 'عدد الجهات', type: 'number', thermal: 'hidden' },
    ];
    const body = rows.map((row) => ({
      reason: row.code
        ? (DELIVERY_FAIL_REASON_LABELS[row.code as DeliveryFailReason] ??
          row.code)
        : 'بلا سبب محدد',
      count: Number(row.count ?? 0),
      share: percent(row.count ?? 0, total),
      value: money(row.value),
      agents: Number(row.agents ?? 0),
    }));
    return this.body(columns, body, ['count', 'value']);
  }

  private async byZone(ctx: ReportContext): Promise<ReportBody> {
    const p = new SqlParams();
    const rows = await this.query<Record<string, string | null>>(
      `SELECT COALESCE(z."name", 'بلا منطقة') AS "name",
              ${DeliveryReportsService.performanceSelect},
              COALESCE(SUM(o."deliveryFee"), 0) AS "customerFees",
              COALESCE(SUM(o."agentFee"), 0) AS "agentFees"
         FROM delivery_orders o
         LEFT JOIN delivery_zones z ON z."id" = o."zoneId"
        WHERE ${this.dispatchedWhere(ctx, p)}
        GROUP BY z."id", z."name"
        ORDER BY COUNT(*) DESC`,
      p,
    );
    const columns: ReportColumn[] = [
      { key: 'name', label: 'المنطقة', type: 'text', thermal: 'primary' },
      ...DeliveryReportsService.performanceColumns,
      { key: 'customerFees', label: 'رسوم العملاء', type: 'money' },
      { key: 'agentFees', label: 'تكلفة الجهات', type: 'money' },
      { key: 'net', label: 'الصافي', type: 'money' },
    ];
    const body = rows.map((row) => ({
      name: row.name,
      ...DeliveryReportsService.performanceCells(row),
      customerFees: money(row.customerFees),
      agentFees: money(row.agentFees),
      net: money(new Decimal(row.customerFees ?? 0).minus(row.agentFees ?? 0)),
    }));
    return this.body(columns, body, [
      'dispatched',
      'delivered',
      'failed',
      'pending',
      'customerFees',
      'agentFees',
      'net',
    ]);
  }

  private async byPeriod(ctx: ReportContext): Promise<ReportBody> {
    const format = ctx.query.groupBy === 'month' ? 'YYYY-MM' : 'YYYY-MM-DD';
    const p = new SqlParams();
    const zone = p.add(ctx.zone);
    const fmt = p.add(format);
    const start = p.add(ctx.start);
    const end = p.add(ctx.end);
    const tenant = p.add(ctx.tenantId);
    const wh = warehouseFilter(ctx, p, 'o."warehouseId"');
    const bucket = (column: string) =>
      `to_char(o."${column}" AT TIME ZONE ${zone}, ${fmt})`;
    const events = (column: string, kind: string, extra = '') =>
      `SELECT ${bucket(column)} AS "period", '${kind}' AS "kind"
         FROM delivery_orders o
        WHERE o."tenantId" = ${tenant} AND o."deletedAt" IS NULL
          AND o."${column}" >= ${start} AND o."${column}" < ${end}${extra}${wh}`;
    const rows = await this.query<Record<string, string | null>>(
      `SELECT "period",
              COUNT(*) FILTER (WHERE "kind" = 'created') AS "created",
              COUNT(*) FILTER (WHERE "kind" = 'delivered') AS "delivered",
              COUNT(*) FILTER (WHERE "kind" = 'failed') AS "failed",
              COUNT(*) FILTER (WHERE "kind" = 'cancelled') AS "cancelled"
         FROM (
           ${events('createdAt', 'created')}
           UNION ALL ${events('deliveredAt', 'delivered', ` AND o."status" = 'delivered'`)}
           UNION ALL ${events('failedAt', 'failed', ` AND o."status" = 'failed'`)}
           UNION ALL ${events('cancelledAt', 'cancelled', ` AND o."status" = 'cancelled'`)}
         ) e
        GROUP BY "period"
        ORDER BY "period"`,
      p,
    );
    const columns: ReportColumn[] = [
      { key: 'period', label: 'الفترة', type: 'text', thermal: 'primary' },
      { key: 'created', label: 'جديد', type: 'number' },
      { key: 'delivered', label: 'سُلّم', type: 'number' },
      { key: 'failed', label: 'لم يُسلَّم', type: 'number' },
      { key: 'cancelled', label: 'ملغي', type: 'number' },
      { key: 'successRate', label: 'نسبة النجاح', type: 'percent' },
    ];
    const body = rows.map((row) => {
      const delivered = Number(row.delivered ?? 0);
      const failed = Number(row.failed ?? 0);
      return {
        period: row.period,
        created: Number(row.created ?? 0),
        delivered,
        failed,
        cancelled: Number(row.cancelled ?? 0),
        successRate: percent(delivered, delivered + failed),
      };
    });
    return this.body(columns, body, [
      'created',
      'delivered',
      'failed',
      'cancelled',
    ]);
  }

  private async cashAging(ctx: ReportContext): Promise<ReportBody> {
    const p = new SqlParams();
    const days = `(now() - o."deliveredAt")`;
    const held = `o."status" = 'delivered' AND o."settlementId" IS NULL`;
    const rows = await this.query<Record<string, string | null>>(
      `SELECT a."name", a."type", a."phone",
              SUM(o."codAmount") FILTER (WHERE ${held} AND ${days} < interval '3 days') AS "d2",
              SUM(o."codAmount") FILTER (WHERE ${held} AND ${days} >= interval '3 days' AND ${days} < interval '8 days') AS "d7",
              SUM(o."codAmount") FILTER (WHERE ${held} AND ${days} >= interval '8 days' AND ${days} < interval '16 days') AS "d15",
              SUM(o."codAmount") FILTER (WHERE ${held} AND ${days} >= interval '16 days' AND ${days} < interval '31 days') AS "d30",
              SUM(o."codAmount") FILTER (WHERE ${held} AND ${days} >= interval '31 days') AS "older",
              COALESCE(SUM(o."codAmount") FILTER (WHERE ${held}), 0) AS "held",
              COUNT(*) FILTER (WHERE o."status" = 'failed' AND o."returnId" IS NULL) AS "returns",
              COALESCE(SUM(i."total" - i."returnedAmount") FILTER (
                WHERE o."status" = 'failed' AND o."returnId" IS NULL), 0) AS "returnsValue"
         FROM delivery_orders o
         JOIN delivery_agents a ON a."id" = o."agentId"
         JOIN sales_invoices i ON i."id" = o."invoiceId"
        WHERE o."tenantId" = ${p.add(ctx.tenantId)} AND o."deletedAt" IS NULL
          AND ((${held}) OR (o."status" = 'failed' AND o."returnId" IS NULL))
          ${warehouseFilter(ctx, p, 'o."warehouseId"')}
        GROUP BY a."id", a."name", a."type", a."phone"
        ORDER BY 9 DESC, a."name"`,
      p,
    );
    const columns: ReportColumn[] = [
      { key: 'name', label: 'الجهة', type: 'text', thermal: 'primary' },
      { key: 'type', label: 'النوع', type: 'text', thermal: 'hidden' },
      { key: 'phone', label: 'الجوال', type: 'code', thermal: 'hidden' },
      { key: 'd2', label: 'حتى يومين', type: 'money' },
      { key: 'd7', label: '3–7 أيام', type: 'money' },
      { key: 'd15', label: '8–15 يوماً', type: 'money' },
      { key: 'd30', label: '16–30 يوماً', type: 'money' },
      { key: 'older', label: 'أكثر من 30 يوماً', type: 'money' },
      { key: 'held', label: 'المال معها', type: 'money' },
      { key: 'returns', label: 'مرتجعات لم تُستلم', type: 'number' },
      { key: 'returnsValue', label: 'قيمتها', type: 'money' },
    ];
    const body = rows.map((row) => ({
      name: row.name,
      type: AGENT_TYPE[row.type ?? ''] ?? row.type,
      phone: row.phone,
      d2: money(row.d2),
      d7: money(row.d7),
      d15: money(row.d15),
      d30: money(row.d30),
      older: money(row.older),
      held: money(row.held),
      returns: Number(row.returns ?? 0),
      returnsValue: money(row.returnsValue),
    }));
    return this.body(columns, body, [
      'd2',
      'd7',
      'd15',
      'd30',
      'older',
      'held',
      'returns',
      'returnsValue',
    ]);
  }
}
