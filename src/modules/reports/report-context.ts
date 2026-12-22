// src/modules/reports/report-context.ts
// ما يحتاجه كل تقرير قبل استعلامه: الفترة بتقويم الشركة، المخازن والفروع
// المسموحة (نطاق المستخدم ثم فلتره)، وهل يرى التكلفة والربح — مع أدوات صغيرة
// لبناء الاستعلام بمعاملات وجمع المبالغ بلا فاصلة عائمة.
import { BadRequestException } from '@nestjs/common';
import Decimal from 'decimal.js';
import type { EntityManager } from 'typeorm';
import {
  dayOffsetInZone,
  startOfDayInZone,
  tenantCalendarOf,
} from '../../common/utils/timezone.util';
import {
  assertBranchAllowed,
  assertWarehouseAllowed,
  scopedBranchIds,
  scopedWarehouseIds,
} from '../branches/branch-scope';
import { CommerceReportQueryDto } from './dto/reports.dto';
import type { ReportCell } from './report.types';

/** معرّف لا يطابق شيئاً: فلتر بلا مخازن لا يرى شيئاً (لا كل شيء) */
const NOTHING = '00000000-0000-0000-0000-000000000000';

/** أطول فترة يقبلها تقرير (حماية القاعدة من سنوات بالتفصيل اليومي) */
const MAX_PERIOD_DAYS = 3 * 366;

/**
 * معاملات استعلام بالترتيب: كل قيمة تُضاف تعطي رمزها ($1، $2…)، فلا تدخل
 * قيمة من المستخدم نص الـ SQL أبداً.
 */
export class SqlParams {
  readonly values: unknown[] = [];

  add(value: unknown): string {
    this.values.push(value);
    return `$${this.values.length}`;
  }
}

export interface ReportContext {
  tenantId: string;
  query: CommerceReportQueryDto;
  /** الفترة (YYYY-MM-DD) شاملة الطرفين */
  from: string;
  to: string;
  /** حدّا الفترة لحظاتٍ بتوقيت الشركة (لحركات المخزون بوقتها) */
  start: Date;
  end: Date;
  /** اليوم بتوقيت الشركة (الأعمار والصلاحية تُحسب منه) */
  today: string;
  /** منطقة الشركة الزمنية */
  zone: string;
  /** مخازن التقرير: فلتر المخزن أو الفرع أو نطاق المستخدم؛ null = كلها */
  warehouses: string[] | null;
  /** فروع التقرير (للسندات بفرعها)؛ null = كلها */
  branches: string[] | null;
  /** يرى تكلفة البضاعة والربح */
  profit: boolean;
}

export async function buildReportContext(
  manager: EntityManager,
  tenantId: string,
  query: CommerceReportQueryDto,
  profit: boolean,
): Promise<ReportContext> {
  const calendar = await tenantCalendarOf(manager, tenantId);
  const from = query.from ?? calendar.monthStart;
  const to = query.to ?? calendar.today;
  if (from > to) throw new BadRequestException('بداية الفترة بعد نهايتها');
  const start = startOfDayInZone(from, calendar.zone);
  const lastDay = startOfDayInZone(to, calendar.zone);
  if (!start || !lastDay) throw new BadRequestException('تاريخ غير صالح');
  if ((lastDay.getTime() - start.getTime()) / 86_400_000 > MAX_PERIOD_DAYS) {
    throw new BadRequestException('أقصى فترة للتقرير ثلاث سنوات');
  }

  let warehouses = scopedWarehouseIds();
  let branches = scopedBranchIds();
  if (query.branchId) {
    assertBranchAllowed(query.branchId);
    branches = [query.branchId];
    const rows = await manager.query<{ id: string }[]>(
      `SELECT "id" FROM warehouses WHERE "tenantId" = $1 AND "branchId" = $2`,
      [tenantId, query.branchId],
    );
    warehouses = rows.length ? rows.map((r) => r.id) : [NOTHING];
  }
  if (query.warehouseId) {
    assertWarehouseAllowed(query.warehouseId);
    // مخزن من خارج الفرع المختار: لا شيء (لا يُوسَّع الفلتر)
    warehouses =
      warehouses && !warehouses.includes(query.warehouseId)
        ? [NOTHING]
        : [query.warehouseId];
  }

  return {
    tenantId,
    query,
    from,
    to,
    start,
    end: dayOffsetInZone(to, 24 * 60, calendar.zone),
    today: calendar.today,
    zone: calendar.zone,
    warehouses,
    branches,
    profit,
  };
}

/** شرط «المخزن ضمن مخازن التقرير» (فارغ = بلا قيد) */
export const warehouseFilter = (
  ctx: ReportContext,
  params: SqlParams,
  column: string,
): string =>
  ctx.warehouses
    ? ` AND ${column} = ANY(${params.add(ctx.warehouses)}::uuid[])`
    : '';

/** شرط «تصنيف الصنف» من فلتر التقرير */
export const categoryFilter = (
  ctx: ReportContext,
  params: SqlParams,
  productAlias: string,
): string =>
  ctx.query.categoryId
    ? ` AND ${productAlias}."categoryId" = ${params.add(ctx.query.categoryId)}`
    : '';

// ─── الأرقام ─────────────────────────────────────────────────────────────────

/** مبلغ من القاعدة (نص numeric) — 3 خانات كأعمدة المبالغ */
export const money = (value: unknown): number =>
  new Decimal((value as Decimal.Value | null) ?? 0)
    .toDecimalPlaces(3)
    .toNumber();

/** كمية — 4 خانات كأعمدة الكميات */
export const quantity = (value: unknown): number =>
  new Decimal((value as Decimal.Value | null) ?? 0)
    .toDecimalPlaces(4)
    .toNumber();

/** نسبة مئوية: جزء من كل (0 عند كلٍّ صفري) بخانتين */
export const percent = (part: Decimal.Value, whole: Decimal.Value): number => {
  const base = new Decimal(whole);
  return base.isZero()
    ? 0
    : new Decimal(part).div(base).mul(100).toDecimalPlaces(2).toNumber();
};

/** فرق مبلغين بلا فاصلة عائمة */
export const minus = (left: unknown, right: unknown): number =>
  new Decimal((left as Decimal.Value | null) ?? 0)
    .minus((right as Decimal.Value | null) ?? 0)
    .toDecimalPlaces(3)
    .toNumber();

/** إجماليات أعمدة بعينها (decimal.js) */
export const totalsOf = (
  rows: Record<string, ReportCell>[],
  keys: string[],
  places = 3,
): Record<string, number> =>
  Object.fromEntries(
    keys.map((key) => [
      key,
      rows
        .reduce(
          (sum, row) => sum.plus(typeof row[key] === 'number' ? row[key] : 0),
          new Decimal(0),
        )
        .toDecimalPlaces(places)
        .toNumber(),
    ]),
  );
