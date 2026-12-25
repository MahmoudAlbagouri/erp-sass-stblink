// src/modules/attendance/utils/overtime.ts
// أجر الإضافي حسب نوعه (يوم عادي، ليلاً، يوم راحة، عطلة رسمية) بقانون دولة الشركة
// أو بنسب تضعها الشركة. الدقائق تأتي من تقييم الأيام، والمبلغ يُحسب في المسير.
import Decimal from 'decimal.js';
import { getLabor, type OvertimeLaw } from '../../../common/constants/labor';

export const OVERTIME_KINDS = [
  'normal',
  'night',
  'rest_day',
  'holiday',
] as const;
export type OvertimeKind = (typeof OVERTIME_KINDS)[number];

export const OVERTIME_KIND_LABELS: Record<OvertimeKind, string> = {
  normal: 'إضافي يوم عمل',
  night: 'إضافي ليلي',
  rest_day: 'عمل في يوم الراحة',
  holiday: 'عمل في عطلة رسمية',
};

/** دقائق الإضافي في فترة، بنوعها */
export type OvertimeMinutes = Record<OvertimeKind, number>;

export const noOvertime = (): OvertimeMinutes => ({
  normal: 0,
  night: 0,
  rest_day: 0,
  holiday: 0,
});

export function addOvertime(
  total: OvertimeMinutes,
  part: Partial<OvertimeMinutes>,
): OvertimeMinutes {
  for (const kind of OVERTIME_KINDS) total[kind] += part[kind] ?? 0;
  return total;
}

export const overtimeTotal = (minutes: OvertimeMinutes): number =>
  OVERTIME_KINDS.reduce((sum, kind) => sum + minutes[kind], 0);

/** قواعد الإضافي السارية على شركة: من القانون، أو مما ضبطته */
export interface OvertimeRules {
  source: 'law' | 'custom';
  /** أجر الساعة العادية: من الأساسي أو الإجمالي */
  hourOn: 'basic' | 'total';
  /** الزيادة تُحسب من الأساسي أو الإجمالي */
  premiumOn: 'basic' | 'total';
  /** الزيادة % لكل نوع */
  premium: Record<OvertimeKind, number>;
  /** نافذة الليل HH:mm (غيابها = لا إضافي ليلي مستقل) */
  nightFrom: string | null;
  nightTo: string | null;
  /** مصدرها في القانون (للعرض) */
  law: string | null;
}

/** ما تضبطه الشركة في إعدادات الحضور (null = يتبع القانون) */
export interface OvertimeSettings {
  overtimeMode: 'law' | 'custom';
  overtimeBasis: 'basic' | 'total';
  /** النسبة الكلية لساعة يوم العمل (150 = الساعة ونصف) */
  overtimeRatePercent: number;
  overtimeNightPercent: number | null;
  overtimeRestDayPercent: number | null;
  overtimeHolidayPercent: number | null;
  nightFrom: string | null;
  nightTo: string | null;
}

/** قانون الدولة: المكتوب صراحة، وإلا نسبة يوم العمل من الأساسي لكل الأنواع */
export function overtimeLawOf(country?: string | null): OvertimeLaw {
  const labor = getLabor(country);
  if (labor.overtime) return labor.overtime;
  const premium = labor.overtimePercent - 100;
  return {
    hourOn: 'basic',
    premiumOn: 'basic',
    normal: premium,
    law: null,
  };
}

export function overtimeRulesOf(
  country: string | null | undefined,
  settings: OvertimeSettings,
): OvertimeRules {
  if (settings.overtimeMode === 'custom') {
    const normal = settings.overtimeRatePercent - 100;
    const pct = (value: number | null) =>
      value === null ? normal : value - 100;
    return {
      source: 'custom',
      hourOn: settings.overtimeBasis,
      premiumOn: settings.overtimeBasis,
      premium: {
        normal,
        night: pct(settings.overtimeNightPercent),
        rest_day: pct(settings.overtimeRestDayPercent),
        holiday: pct(settings.overtimeHolidayPercent),
      },
      nightFrom: settings.nightFrom,
      nightTo: settings.nightTo,
      law: null,
    };
  }
  const law = overtimeLawOf(country);
  return {
    source: 'law',
    hourOn: law.hourOn,
    premiumOn: law.premiumOn,
    premium: {
      normal: law.normal,
      night: law.night ?? law.normal,
      rest_day: law.restDay ?? law.normal,
      holiday: law.holiday ?? law.restDay ?? law.normal,
    },
    nightFrom: law.nightFrom ?? null,
    nightTo: law.nightTo ?? null,
    law: law.law,
  };
}

/** سطر في القسيمة: نوع الإضافي ودقائقه وما يُصرف عنه */
export interface OvertimeLine {
  kind: OvertimeKind;
  minutes: number;
  /** النسبة الكلية للساعة كما تُعرض (150 = الساعة ونصف) */
  percent: number;
  amount: number;
}

/**
 * مبلغ الإضافي: لكل دقيقة أجر دقيقة الأساس + الزيادة من أجر دقيقة أساسها.
 * `minuteOf` يعطي أجر الدقيقة من الأساسي أو الإجمالي، و`round` يقرّب مبلغ السطر
 * بخانات عملة الشركة (كالإجمالي).
 */
export function overtimeAmount(
  minutes: OvertimeMinutes,
  rules: OvertimeRules,
  minuteOf: (wage: 'basic' | 'total') => Decimal,
  round: (value: Decimal) => number = (value) =>
    value.toDecimalPlaces(3).toNumber(),
): { total: Decimal; lines: OvertimeLine[] } {
  const hour = minuteOf(rules.hourOn);
  const premiumBase = minuteOf(rules.premiumOn);
  let total = new Decimal(0);
  const lines: OvertimeLine[] = [];
  for (const kind of OVERTIME_KINDS) {
    if (!minutes[kind]) continue;
    const perMinute = hour.plus(
      premiumBase.times(rules.premium[kind]).div(100),
    );
    const amount = perMinute.times(minutes[kind]);
    total = total.plus(amount);
    lines.push({
      kind,
      minutes: minutes[kind],
      percent: 100 + rules.premium[kind],
      amount: round(amount),
    });
  }
  return { total, lines };
}

/**
 * دقائق تقع في نافذة الليل من فترة [from, to) بتوقيت الشركة: تقاطع الفترة مع
 * نافذة الليل مكررةً كل يوم (`localMinuteOf` يعطي دقيقة اليوم المحلية لبدايتها).
 */
export function nightMinutesWithin(
  from: Date,
  to: Date,
  nightFrom: string | null,
  nightTo: string | null,
  localMinuteOf: (time: Date) => number,
): number {
  if (!nightFrom || !nightTo || to <= from) return 0;
  const start = toMinute(nightFrom);
  const end = toMinute(nightTo);
  if (start === end) return 0;
  // نافذة تعبر منتصف الليل = جزآن في اليوم
  const windows: [number, number][] =
    start < end
      ? [[start, end]]
      : [
          [start, DAY],
          [0, end],
        ];
  const begin = localMinuteOf(from);
  const finish = begin + Math.round((to.getTime() - from.getTime()) / 60_000);
  let count = 0;
  for (let day = 0; day * DAY < finish; day++) {
    for (const [a, b] of windows) {
      const overlap =
        Math.min(finish, day * DAY + b) - Math.max(begin, day * DAY + a);
      if (overlap > 0) count += overlap;
    }
  }
  return count;
}

const DAY = 24 * 60;

function toMinute(hhmm: string): number {
  const [h, m] = hhmm.split(':').map((n) => parseInt(n, 10));
  return h * 60 + (m || 0);
}
