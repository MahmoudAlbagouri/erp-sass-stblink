// src/modules/leaves/leave-plan.ts
// حساب أيام طلب الإجازة وأجرها — دوال نقية بلا قاعدة بيانات، يستعملها الطلب
// (عند تقديمه واعتماده) والمسير (لكل شهر) والأرصدة.
import Decimal from 'decimal.js';
import type {
  LeavePayTier,
  LeaveTierScope,
} from '../../common/constants/labor';
import { addDays, dayDiff, daysBetween } from '../attendance/attendance-days';

/**
 * قطعة من الطلب: أيام متتالية كلها معدودة، بحصة واحدة (1، نصف، كسر الساعات)
 * ونسبة أجر واحدة. تُحفظ على الطلب (`pay_plan`) كما حُسبت يومها.
 */
export interface LeaveSegment {
  from: string;
  to: string;
  share: number;
  percent: number;
}

/** أيام الطلب التي تُعدّ: كل الأيام، أو أيام العمل فقط */
export function countedDays(
  from: string,
  to: string,
  isCounted: (day: string) => boolean = () => true,
): string[] {
  return daysBetween(from, to).filter(isCounted);
}

/** سنة الخدمة التي يقع فيها اليوم: 0 من بداية الخدمة حتى ذكراها الأولى… */
export function serviceYearOf(start: string | null, day: string): string {
  if (!start) return day.slice(0, 4);
  let years = Number(day.slice(0, 4)) - Number(start.slice(0, 4));
  if (day.slice(5) < start.slice(5)) years -= 1;
  return `s${Math.max(years, 0)}`;
}

/** أشهر الخدمة الكاملة من بدايتها حتى اليوم */
export function serviceMonths(start: string, day: string): number {
  let months =
    (Number(day.slice(0, 4)) - Number(start.slice(0, 4))) * 12 +
    Number(day.slice(5, 7)) -
    Number(start.slice(5, 7));
  if (day.slice(8, 10) < start.slice(8, 10)) months -= 1;
  return Math.max(months, 0);
}

/** نسبة الأجر عند موضع في الشرائح (null = تجاوز آخر شريحة محدودة) */
function percentAt(tiers: readonly LeavePayTier[], position: number) {
  let boundary = 0;
  for (const tier of tiers) {
    if (tier.days === null) return tier.percent;
    boundary += tier.days;
    if (position < boundary) return tier.percent;
  }
  return null;
}

export interface PlanInput {
  days: readonly string[];
  share: number;
  tiers: readonly LeavePayTier[];
  scope: LeaveTierScope;
  /** ما استُهلك من الشرائح قبل الطلب في سنة الخدمة (لنطاق year) */
  usedBefore: (yearKey: string) => number;
  yearOf: (day: string) => string;
}

/**
 * يوزّع أيام الطلب على شرائح الأجر بالترتيب. بلا شرائح: بأجر كامل. ما يتجاوز
 * آخر شريحة محدودة يُرجع `overQuota` (لا يُقبل).
 */
export function buildPlan(input: PlanInput): {
  segments: LeaveSegment[];
  overQuota: boolean;
} {
  const used = new Map<string, number>();
  const segments: LeaveSegment[] = [];
  let overQuota = false;
  for (const day of input.days) {
    let percent = 100;
    if (input.tiers.length > 0) {
      const key = input.scope === 'year' ? input.yearOf(day) : 'request';
      const position =
        used.get(key) ?? (input.scope === 'year' ? input.usedBefore(key) : 0);
      const found = percentAt(input.tiers, position);
      if (found === null) overQuota = true;
      percent = found ?? 0;
      used.set(key, position + input.share);
    }
    const last = segments[segments.length - 1];
    if (
      last &&
      last.to === addDays(day, -1) &&
      last.percent === percent &&
      last.share === input.share
    ) {
      last.to = day;
    } else {
      segments.push({ from: day, to: day, share: input.share, percent });
    }
  }
  return { segments, overQuota };
}

/** أيام القطعة الواقعة بين from و to (شاملة) */
function overlap(segment: LeaveSegment, from: string, to: string): number {
  const start = segment.from > from ? segment.from : from;
  const end = segment.to < to ? segment.to : to;
  return end < start ? 0 : dayDiff(start, end) + 1;
}

/** أيام الطلب كلها، أو ما وقع منها بين from و to */
export function planDays(
  segments: readonly LeaveSegment[],
  from = '0001-01-01',
  to = '9999-12-31',
): Decimal {
  return segments.reduce(
    (sum, s) => sum.plus(new Decimal(overlap(s, from, to)).times(s.share)),
    new Decimal(0),
  );
}

/**
 * ما لا يُدفع من الطلب بين from و to بأيام كاملة: يوم بنصف الأجر نصف يوم. به
 * يخصم المسير (بأجر اليوم).
 */
export function unpaidDaysIn(
  segments: readonly LeaveSegment[],
  from: string,
  to: string,
): Decimal {
  return segments.reduce(
    (sum, s) =>
      sum.plus(
        new Decimal(overlap(s, from, to))
          .times(s.share)
          .times(100 - s.percent)
          .dividedBy(100),
      ),
    new Decimal(0),
  );
}

/** أيام القطع في كل سنة خدمة (لحساب ما استُهلك من الشرائح والحد السنوي) */
export function daysByYear(
  segments: readonly LeaveSegment[],
  yearOf: (day: string) => string,
): Map<string, number> {
  const result = new Map<string, number>();
  for (const s of segments) {
    for (const day of daysBetween(s.from, s.to)) {
      const key = yearOf(day);
      result.set(key, (result.get(key) ?? 0) + s.share);
    }
  }
  return result;
}

/** شرائح صالحة: نسب 0–100، أيام موجبة، والمفتوحة (null) آخرها فقط */
export function tiersError(tiers: readonly LeavePayTier[]): string | null {
  for (const [index, tier] of tiers.entries()) {
    if (!(tier.percent >= 0 && tier.percent <= 100)) {
      return 'نسبة الأجر في الشريحة من 0 إلى 100';
    }
    if (tier.days === null) {
      if (index !== tiers.length - 1) {
        return 'الشريحة المفتوحة (بلا عدد أيام) آخر الشرائح';
      }
    } else if (!Number.isInteger(tier.days) || tier.days <= 0) {
      return 'أيام الشريحة عدد صحيح موجب';
    }
  }
  return null;
}

/** حد الشرائح: مجموع أيامها إن كانت كلها محدودة، وإلا بلا حد */
export function tiersQuota(tiers: readonly LeavePayTier[]): number | null {
  if (tiers.length === 0 || tiers.some((t) => t.days === null)) return null;
  return tiers.reduce((sum, t) => sum + (t.days ?? 0), 0);
}

/** اليوم بعد أشهر (آخر الشهر إن قصر: 31 يناير + شهر = 28 فبراير) */
export function addMonths(day: string, months: number): string {
  const [year, month, date] = day.slice(0, 10).split('-').map(Number);
  const target = new Date(Date.UTC(year, month - 1 + months, 1));
  const last = new Date(
    Date.UTC(target.getUTCFullYear(), target.getUTCMonth() + 1, 0),
  ).getUTCDate();
  target.setUTCDate(Math.min(date, last));
  return target.toISOString().slice(0, 10);
}
