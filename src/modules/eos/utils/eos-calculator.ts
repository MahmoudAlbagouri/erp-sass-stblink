// مكافأة نهاية الخدمة بقانون دولة الشركة (common/constants/labor): شرائح سنوات،
// وأساس الأجر، وأقل خدمة، وسقف، وأثر الاستقالة. دالة واحدة يستعملها التسجيل
// الفعلي ومعاينته وسقف القرض.
import Decimal from 'decimal.js';
import type {
  EosReasonKey,
  EosRule,
  EosTier,
  MonthFraction,
  NationalityGroup,
  WageBase,
} from '../../../common/constants/labor';
import { EOSReason } from '../entities/eos.entity';

const REASON_KEY: Record<EOSReason, EosReasonKey> = {
  [EOSReason.RESIGNATION]: 'resignation',
  [EOSReason.TERMINATION]: 'termination',
  [EOSReason.CONTRACT_END]: 'contract_end',
  [EOSReason.RETIREMENT]: 'retirement',
  [EOSReason.OTHER]: 'other',
};

export interface EosInput {
  startDate: Date;
  endDate: Date;
  reason: EOSReason;
  basicSalary: Decimal.Value;
  housingAllowance: Decimal.Value;
  totalSalary: Decimal.Value;
  /** null = متعاقد خارجي: لا يتبع قانون العمل هنا، ويُعامل معاملة الوافد */
  group: NationalityGroup | null;
  /** تشمله تأمينات المنشأة */
  insured: boolean;
  /**
   * آخر يوم صُرفت عنه نهاية خدمة سابقة (جُدِّد عقده بعدها): يُحسب ما بعده فقط،
   * لكن بشرائح خدمته الكاملة — لا يعود لأول السلّم ولا يُصرف له يوم مرتين.
   */
  paidUntil?: Date | null;
}

export interface EosResult {
  amount: Decimal;
  /** مدة الخدمة كاملة: بها تُختار الشريحة وأقل خدمة وأثر الاستقالة */
  serviceYears: Decimal;
  /** المدة التي تُصرف عنها: كلها، أو ما بعد آخر نهاية خدمة صُرفت */
  periodYears: Decimal;
  /** المدة التي تُحسب عليها (قبل انتقالها لصندوق الادخار) */
  countedYears: Decimal;
  basis: WageBase | null;
  /** الأجر الذي حُسبت به */
  wage: Decimal;
  /** المدة التي تُصرف عنها بالسنوات والشهور والأيام */
  period: ServiceSpan;
  /** كيف جُمعت أشهر الأجر، شريحة شريحة (قبل السقف وأثر السبب) */
  lines: EosLine[];
  /** عدد أشهر الأجر المستحقة (قبل أثر الاستقالة) */
  months: Decimal;
  /** ما بقي منها بسبب الانتهاء: 1 = كاملة */
  factor: Decimal;
  /** لماذا هي صفر أو ناقصة (فارغ = كاملة) */
  note: string | null;
}

const ZERO = new Decimal(0);
const fraction = ([n, d]: MonthFraction): Decimal => new Decimal(n).div(d);

/** مدة تقويمية: سنوات كاملة ثم شهور ثم أيام */
export interface ServiceSpan {
  years: number;
  months: number;
  days: number;
}

export function serviceSpan(startDate: Date, endDate: Date): ServiceSpan {
  let years = endDate.getFullYear() - startDate.getFullYear();
  let months = endDate.getMonth() - startDate.getMonth();
  let days = endDate.getDate() - startDate.getDate();

  if (days < 0) {
    months -= 1;
    // عدد أيام الشهر السابق لشهر تاريخ الانتهاء (يراعي فبراير/الكبيسة)
    days += new Date(endDate.getFullYear(), endDate.getMonth(), 0).getDate();
  }
  if (months < 0) {
    years -= 1;
    months += 12;
  }
  return { years, months, days };
}

/**
 * ✅ مدة الخدمة تقويمياً (سنوات كاملة + شهور + أيام) بدل قسمة الأيام على 365،
 * حتى لا يقع الموظف في الشريحة الخطأ (2 أو 5 أو 10 سنين) بفروق السنوات الكبيسة.
 */
export function serviceYearsBetween(startDate: Date, endDate: Date): Decimal {
  const { years, months, days } = serviceSpan(startDate, endDate);
  return new Decimal(years)
    .plus(new Decimal(months).dividedBy(12))
    .plus(new Decimal(days).dividedBy(365));
}

/** ما استحقه من شريحة: سنواته فيها × ما تعطيه عن كل سنة */
export interface EosLine {
  fromYear: number;
  /** null = ما بعدها بلا حد */
  toYear: number | null;
  perYear: MonthFraction;
  years: Decimal;
  months: Decimal;
}

/** أشهر الأجر المستحقة عن الخدمة من `after` إلى `years`، شريحة فوق شريحة */
export function tierLines(
  tiers: readonly EosTier[],
  years: Decimal,
  after: Decimal = ZERO,
): EosLine[] {
  const lines: EosLine[] = [];
  let fromYear = 0;
  for (const { toYears, perYear } of tiers) {
    const from = Decimal.max(after, fromYear);
    const to = toYears === undefined ? years : Decimal.min(years, toYears);
    if (to.gt(from)) {
      const inTier = to.minus(from);
      lines.push({
        fromYear,
        toYear: toYears ?? null,
        perYear,
        years: inTier,
        months: inTier.times(fraction(perYear)),
      });
    }
    fromYear = toYears ?? fromYear;
  }
  return lines;
}

const monthsOf = (lines: readonly EosLine[]): Decimal =>
  lines.reduce((total, line) => total.plus(line.months), ZERO);

/** أشهر الأجر المستحقة عن مدة، شريحة فوق شريحة */
export const monthsDue = (tiers: readonly EosTier[], years: Decimal): Decimal =>
  monthsOf(tierLines(tiers, years));

const wageOn = (basis: WageBase, input: EosInput): Decimal => {
  const basic = new Decimal(input.basicSalary || 0);
  if (basis === 'basic') return basic;
  if (basis === 'total') return new Decimal(input.totalSalary || 0);
  return basic.plus(input.housingAllowance || 0);
};

/** هل لهذا الموظف مكافأة في قانون الدولة أصلاً؟ نص السبب إن لم يكن، وإلا null */
export function eosExclusion(
  rule: EosRule | null,
  who: { group: NationalityGroup | null; insured: boolean },
): string | null {
  if (!rule) {
    return 'قانون الدولة لا يفرض مكافأة نهاية خدمة: أدخل المبلغ المتفق عليه';
  }
  if (rule.appliesTo === 'expat' && who.group === 'citizen') {
    return 'المواطن مشمول بمعاش التأمينات: لا مكافأة على المنشأة';
  }
  if (rule.uninsuredOnly && who.insured) {
    return 'مشمول بالتأمينات: لا مكافأة على المنشأة';
  }
  return null;
}

export function eosOf(rule: EosRule | null, input: EosInput): EosResult {
  const serviceYears = serviceYearsBetween(input.startDate, input.endDate);
  const from =
    input.paidUntil && input.paidUntil > input.startDate
      ? input.paidUntil
      : input.startDate;
  const periodYears = serviceYearsBetween(from, input.endDate);
  const period = serviceSpan(from, input.endDate);
  const nothing = (note: string): EosResult => ({
    amount: ZERO,
    serviceYears,
    periodYears,
    period,
    lines: [],
    countedYears: ZERO,
    basis: rule?.basis ?? null,
    wage: rule ? wageOn(rule.basis, input) : ZERO,
    months: ZERO,
    factor: ZERO,
    note,
  });

  const excluded = eosExclusion(rule, input);
  if (!rule || excluded) return nothing(excluded ?? '');

  const key = REASON_KEY[input.reason];
  const special = rule.byReason?.[key];
  if (special?.uninsuredOnly && input.insured) {
    return nothing('مشمول بالتأمينات: لا مكافأة على المنشأة');
  }
  if (rule.onlyFor && !rule.onlyFor.includes(key)) {
    return nothing(`لا تُستحق بهذا السبب (${rule.law})`);
  }
  const minYears = special ? special.minYears : rule.minYears;
  if (minYears !== undefined && serviceYears.lt(minYears)) {
    return nothing(`لا تُستحق قبل ${yearsText(minYears)} خدمة (${rule.law})`);
  }

  // ما بعد التاريخ تدفعه جهة أخرى (صندوق ادخار)
  const until = rule.accruesUntil
    ? new Date(`${rule.accruesUntil}T00:00:00`)
    : null;
  const end = until && input.endDate > until ? until : input.endDate;
  if (end <= from) {
    return nothing('مدة خدمته كلها تُصرف من الصندوق لا من المنشأة');
  }
  const wage = wageOn(rule.basis, input);
  const tiers = special?.tiers ?? rule.tiers;
  const servedYears = serviceYearsBetween(input.startDate, end);
  const paidYears = serviceYearsBetween(input.startDate, from);
  const total = monthsDue(tiers, servedYears);
  const cap =
    rule.capMonths === undefined ? total : new Decimal(rule.capMonths);
  const paid = Decimal.min(monthsDue(tiers, paidYears), cap);
  const months = Decimal.max(Decimal.min(total, cap).minus(paid), 0);
  let note: string | null =
    end === input.endDate
      ? null
      : `تُحسب على المنشأة حتى ${rule.accruesUntil}، وما بعدها من الصندوق`;
  if (total.gt(cap)) {
    note = `بلغت سقفها ${rule.capMonths} شهراً${paid.gt(0) ? ' مع ما صُرف من قبل' : ''}`;
  }

  let factor = new Decimal(1);
  if (key === 'resignation' && rule.resignation?.length) {
    const step =
      rule.resignation.find(
        (s) => s.belowYears === undefined || serviceYears.lt(s.belowYears),
      ) ?? rule.resignation.at(-1)!;
    factor = fraction(step.factor);
    if (factor.lt(1)) note = 'الاستقالة تنقصها حسب مدة الخدمة';
  }
  if (total.isZero()) note = `لا تُستحق بهذا السبب (${rule.law})`;
  return {
    amount: wage.times(months).times(factor),
    serviceYears,
    periodYears,
    period,
    lines: tierLines(tiers, servedYears, paidYears).filter((line) =>
      line.months.gt(0),
    ),
    countedYears: serviceYearsBetween(from, end),
    basis: rule.basis,
    wage,
    months,
    factor,
    note,
  };
}

const yearsText = (years: number): string => {
  if (years < 1) return `${Math.round(years * 12)} أشهر`;
  if (years === 1) return 'سنة';
  if (years === 2) return 'سنتين';
  return years <= 10 ? `${years} سنوات` : `${years} سنة`;
};
