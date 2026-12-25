// src/modules/payroll/utils/month-pay.util.ts
// ما يُصرف من الراتب في شهر: الأيام التي كان فيها موظفاً (من التحاقه حتى آخر
// يوم عمل)، وكل يوم براتب الفترة السارية فيه من سجل الراتب — لا الراتب الحالي.
//
// الشهر الكامل براتب واحد = الراتب كما هو. غيره: القسمة على 30 (thirty) أو أيام
// الشهر (calendar) حسب إعداد الشركة؛ وفي الشهر الكامل بأكثر من راتب تتوزع الأيام
// على أيام الشهر نفسها فلا يزيد المجموع على راتب شهر.
import Decimal from 'decimal.js';
import type { DayRateDivisor } from '../../hr-settings/entities/hr-settings.entity';

export const PAY_FIELDS = [
  'basicSalary',
  'housingAllowance',
  'transportAllowance',
  'otherAllowances',
] as const;
export type PayField = (typeof PAY_FIELDS)[number];
export type PayAmounts = Record<PayField, Decimal>;

/** فترة راتب: تبدأ من `from` (YYYY-MM-DD) حتى بداية التالية */
export interface PayPeriod {
  from: string;
  amounts: Record<PayField, number | string | Decimal>;
}

/** أيام الشهر التي يُصرف عنها */
export interface PayWindow {
  from: string;
  to: string;
  days: number;
  monthDays: number;
  /** كل الشهر */
  full: boolean;
}

/** جزء من الشهر براتب واحد (يُحفظ على بند المسير) */
export interface PayPiece {
  from: string;
  to: string;
  days: number;
  /** الراتب الشهري الإجمالي في هذه الفترة */
  monthly: number;
  /** ما يخصها من الصرف (قبل التقريب) */
  amount: number;
}

export interface MonthPay {
  window: PayWindow;
  /** المبالغ المستحقة عن الأيام */
  earned: PayAmounts;
  /** الراتب الشهري الساري في آخر يوم من الأيام (لأجر اليوم والتأمينات) */
  monthly: PayAmounts;
  pieces: PayPiece[];
}

const DAY_MS = 86_400_000;

export const dayDiffInclusive = (from: string, to: string): number =>
  Math.round(
    (Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / DAY_MS,
  ) + 1;

const addDay = (day: string, n: number): string =>
  new Date(Date.parse(`${day}T00:00:00Z`) + n * DAY_MS)
    .toISOString()
    .slice(0, 10);

export function monthBounds(year: number, month: number) {
  const first = `${year}-${String(month).padStart(2, '0')}-01`;
  const monthDays = new Date(Date.UTC(year, month, 0)).getUTCDate();
  return { first, last: addDay(first, monthDays - 1), monthDays };
}

/**
 * أيام الشهر التي كان فيها موظفاً. null = لا شيء (التحق بعده أو انتهت خدمته قبله).
 * بلا تاريخ التحاق معروف يُعدّ موظفاً من أول الشهر.
 */
export function payWindow(
  year: number,
  month: number,
  startDay?: string | null,
  endDay?: string | null,
): PayWindow | null {
  const { first, last, monthDays } = monthBounds(year, month);
  const from = startDay && startDay > first ? startDay : first;
  const to = endDay && endDay < last ? endDay : last;
  if (from > to) return null;
  const days = dayDiffInclusive(from, to);
  return { from, to, days, monthDays, full: days === monthDays };
}

const toAmounts = (source: PayPeriod['amounts']): PayAmounts =>
  Object.fromEntries(
    PAY_FIELDS.map((f) => [f, new Decimal(source[f] ?? 0)]),
  ) as PayAmounts;

const totalOf = (amounts: PayAmounts): Decimal =>
  PAY_FIELDS.reduce((sum, f) => sum.plus(amounts[f]), new Decimal(0));

/** نسبة الأيام من راتب الشهر */
function shareOf(window: PayWindow, divisor: DayRateDivisor): Decimal {
  if (window.full) return new Decimal(1);
  if (divisor === 'calendar')
    return new Decimal(window.days).div(window.monthDays);
  return new Decimal(Math.min(window.days, 30)).div(30);
}

/**
 * الصرف عن الأيام بفترات الراتب (مرتبة من الأقدم). الفترة الأولى تغطي ما
 * قبلها. بلا فترات: لا شيء.
 */
export function monthPay(
  periods: PayPeriod[],
  window: PayWindow,
  divisor: DayRateDivisor,
): MonthPay {
  const zero = toAmounts({} as PayPeriod['amounts']);
  if (periods.length === 0) {
    return { window, earned: zero, monthly: zero, pieces: [] };
  }
  const sorted = [...periods].sort((a, b) => a.from.localeCompare(b.from));
  // الأجزاء: كل فترة مقصوصة على الأيام
  const pieces: {
    from: string;
    to: string;
    days: number;
    amounts: PayAmounts;
  }[] = [];
  for (let i = 0; i < sorted.length; i++) {
    const start = i === 0 ? window.from : sorted[i].from;
    const end =
      i + 1 < sorted.length ? addDay(sorted[i + 1].from, -1) : window.to;
    const from = start > window.from ? start : window.from;
    const to = end < window.to ? end : window.to;
    if (from > to) continue;
    pieces.push({
      from,
      to,
      days: dayDiffInclusive(from, to),
      amounts: toAmounts(sorted[i].amounts),
    });
  }
  const monthly = pieces.length ? pieces[pieces.length - 1].amounts : zero;
  const share = shareOf(window, divisor);
  const earned = toAmounts({} as PayPeriod['amounts']);
  const views: PayPiece[] = [];
  for (const piece of pieces) {
    const weight = share.times(piece.days).div(window.days);
    for (const f of PAY_FIELDS) {
      earned[f] = earned[f].plus(piece.amounts[f].times(weight));
    }
    views.push({
      from: piece.from,
      to: piece.to,
      days: piece.days,
      monthly: totalOf(piece.amounts).toNumber(),
      amount: totalOf(piece.amounts)
        .times(weight)
        .toDecimalPlaces(3)
        .toNumber(),
    });
  }
  return { window, earned, monthly, pieces: views };
}

/** أجر اليوم: الأساسي أو الإجمالي ÷ 30 أو ÷ أيام الشهر */
export function dayRateOf(
  monthly: PayAmounts,
  wage: 'basic' | 'total',
  divisor: DayRateDivisor,
  monthDays: number,
): Decimal {
  const base = wage === 'total' ? totalOf(monthly) : monthly.basicSalary;
  if (base.lte(0)) return new Decimal(0);
  return base.div(divisor === 'calendar' ? monthDays : 30);
}

export { totalOf as payTotal };
