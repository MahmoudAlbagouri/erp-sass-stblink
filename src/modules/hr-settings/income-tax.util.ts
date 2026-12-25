// ضريبة الدخل على الرواتب بقانون دولة الشركة (common/constants/labor): «المجمّعة» —
// وعاء الموظف من أول السنة يُحوَّل سنوياً، وضريبته تُنسب لأيامه، ويُخصم ما سبق خصمه.
// ومعها الاستقطاعات القانونية الصغيرة (صندوق الشهداء).
import Decimal from 'decimal.js';
import {
  getLabor,
  type IncomeTaxRate,
  type IncomeTaxScheme,
  type TaxTable,
} from '../../common/constants/labor';
import { roundMoney } from '../../common/utils/money.util';

/**
 * main = جهة عمله الأصلية · disabled = ذو إعاقة أو يرعاه (إعفاء أكبر) ·
 * secondary = جهة غير أصلية (نسبة واحدة بلا إعفاء) · exempt = معفى
 */
export const TAX_CATEGORIES = [
  'main',
  'disabled',
  'secondary',
  'exempt',
] as const;
export type TaxCategory = (typeof TAX_CATEGORIES)[number];

/** السنة الضريبية 360 يوماً والشهر 30 (منظومة الأجور) */
export const TAX_YEAR_DAYS = 360;
export const TAX_MONTH_DAYS = 30;

/** ما مضى من السنة قبل هذا الشهر */
export interface TaxYearToDate {
  days: number;
  /** الوعاء بعد حصة التأمينات */
  base: Decimal.Value;
  privateInsurance: Decimal.Value;
  /** ما خُصم فعلاً */
  tax: Decimal.Value;
}

export const NO_YTD: TaxYearToDate = {
  days: 0,
  base: 0,
  privateInsurance: 0,
  tax: 0,
};

export interface TaxInput {
  category: TaxCategory;
  /** شهر المسير YYYY-MM */
  month: string;
  /** أيام خدمته في الشهر (30 للشهر الكامل) */
  days: number;
  /** ما استحقه في الشهر وعليه ضريبة (بلا نهاية الخدمة) */
  taxable: Decimal.Value;
  /** حصته في التأمينات: تُطرح كلها */
  insurance: Decimal.Value;
  /** ما يدفعه في تأمين خاص هذا الشهر */
  privateInsurance?: Decimal.Value | null;
  ytd?: TaxYearToDate;
  /** آخر شهر له (انتهت خدمته): تُسوّى سنته الآن كديسمبر */
  final?: boolean;
}

/** كيف حُسبت ضريبة الشهر: تُحفظ على القسيمة، ومنها وعاء الشهور التالية */
export interface TaxCalculation {
  name: string;
  category: TaxCategory;
  days: number;
  taxable: number;
  insurance: number;
  privateInsurance: number;
  /** وعاء الشهر بعد حصة التأمينات */
  base: number;
  /** من أول السنة حتى هذا الشهر */
  ytdDays: number;
  ytdBase: number;
  annualBase: number;
  exemption: number;
  /** الصافي السنوي الخاضع بعد الإعفاء، مقرَّباً */
  annualNet: number;
  annualTax: number;
  /** المستحق حتى هذا الشهر، وما خُصم قبله */
  dueToDate: number;
  withheldBefore: number;
  /** ضريبة الشهر (سالبة عند التسوية فقط: رد ما زاد) */
  tax: number;
  /** ما زاد خصمه ويُستنفد من الأشهر التالية */
  carried: number;
}

export interface LevyLine {
  key: string;
  name: string;
  percent: number;
  base: number;
  amount: number;
}

/** آخر صيغة من القانون بدأت قبل الشهر أو فيه (null = لم تبدأ) */
export function taxRateIn(
  scheme: IncomeTaxScheme,
  month: string,
): IncomeTaxRate | null {
  let found: IncomeTaxRate | null = null;
  for (const rate of scheme.rates) if (rate.from <= month) found = rate;
  return found;
}

/** جدول صاحب هذا الصافي السنوي */
export const tableOf = (rate: IncomeTaxRate, net: Decimal.Value): TaxTable =>
  rate.tables.find(
    (t) => t.upTo === undefined || new Decimal(net).lte(t.upTo),
  )!;

/** ضريبة صافٍ سنوي بشرائح جدوله */
export function annualTax(rate: IncomeTaxRate, net: Decimal.Value): Decimal {
  const value = new Decimal(net);
  let from = new Decimal(0);
  let tax = new Decimal(0);
  for (const slab of tableOf(rate, value).slabs) {
    const to = slab.upTo === undefined ? value : Decimal.min(value, slab.upTo);
    if (to.lte(from)) break;
    tax = tax.plus(to.minus(from).times(slab.rate).div(100));
    from = to;
  }
  return tax;
}

/**
 * ضريبة شهر من مسير. `null` = لا ضريبة في قانون الدولة لهذا الشهر.
 *
 * ما زاد خصمه (مكافأة في أول السنة حُوّلت سنوية) لا يُرد شهراً بشهر: يُستنفد من
 * المستحق بعده، وما بقي منه يُرد في ديسمبر أو شهر انتهاء الخدمة تسويةً للسنة.
 */
export function incomeTaxOf(
  country: string,
  input: TaxInput,
  decimals: number,
): TaxCalculation | null {
  const scheme = getLabor(country).incomeTax;
  const rate = scheme && taxRateIn(scheme, input.month);
  if (!scheme || !rate) return null;

  const round = (value: Decimal.Value) => roundMoney(value, decimals);
  const taxable = Decimal.max(0, input.taxable);
  const insurance = new Decimal(input.insurance || 0);
  const own = new Decimal(input.privateInsurance ?? 0);
  const base = Decimal.max(0, taxable.minus(insurance));
  const common = {
    name: scheme.name,
    category: input.category,
    days: input.days,
    taxable: round(taxable),
    insurance: round(insurance),
    privateInsurance: round(own),
    base: round(base),
  };
  const none = {
    ytdDays: 0,
    ytdBase: 0,
    annualBase: 0,
    exemption: 0,
    annualNet: 0,
    annualTax: 0,
    dueToDate: 0,
    withheldBefore: 0,
    carried: 0,
  };
  if (input.category === 'exempt') return { ...common, ...none, tax: 0 };
  if (input.category === 'secondary') {
    const tax = round(taxable.times(scheme.secondaryRate).div(100));
    return { ...common, ...none, base: round(taxable), tax };
  }

  const ytd = input.ytd ?? NO_YTD;
  const days = Math.min(ytd.days + input.days, TAX_YEAR_DAYS);
  if (days <= 0) return { ...common, ...none, tax: 0 };
  const annual = (value: Decimal) => value.times(TAX_YEAR_DAYS).div(days);

  const ytdBase = new Decimal(ytd.base).plus(base);
  const annualBase = annual(ytdBase);
  const { percent, max } = scheme.privateInsurance;
  const privateCut = Decimal.min(
    annual(new Decimal(ytd.privateInsurance).plus(own)),
    annualBase.times(percent).div(100),
    max,
  );
  const exemption =
    input.category === 'disabled' ? rate.disabledExemption : rate.exemption;
  const step = scheme.roundDownTo;
  const annualNet = Decimal.max(
    0,
    annualBase.minus(privateCut).minus(exemption),
  )
    .div(step)
    .floor()
    .times(step);
  const yearly = annualTax(rate, annualNet);
  const due = yearly.times(days).div(TAX_YEAR_DAYS);
  const difference = due.minus(ytd.tax);
  // ديسمبر وشهر انتهاء الخدمة تسوية السنة: ما زاد يُرد لصاحبه
  const refunds = !!input.final || input.month.endsWith('-12');
  const tax = round(refunds ? difference : Decimal.max(0, difference));

  return {
    ...common,
    ytdDays: days,
    ytdBase: round(ytdBase),
    annualBase: round(annualBase),
    exemption,
    annualNet: annualNet.toNumber(),
    annualTax: round(yearly),
    dueToDate: round(due),
    withheldBefore: round(ytd.tax),
    tax,
    carried: round(refunds ? 0 : Decimal.max(0, difference.neg())),
  };
}

/** الاستقطاعات القانونية من أجر الشهر (قبل أي خصم) */
export function leviesOf(
  country: string,
  gross: Decimal.Value,
  month: string,
  decimals: number,
): LevyLine[] {
  return (getLabor(country).levies ?? []).flatMap((levy) => {
    const rate = levy.rates.filter((r) => r.from <= month).at(-1);
    const base = Decimal.max(0, gross);
    if (!rate || base.isZero()) return [];
    return [
      {
        key: levy.key,
        name: levy.name,
        percent: rate.percent,
        base: roundMoney(base, decimals),
        amount: roundMoney(base.times(rate.percent).div(100), decimals),
      },
    ];
  });
}

/** أيام الموظف في شهر المسير: 30، إلا شهر التحاقه فمن يومه */
export function taxDaysIn(
  month: number,
  year: number,
  startDate?: Date | string | null,
  endDate?: Date | string | null,
): number {
  const inMonth = (value?: Date | string | null) => {
    if (!value) return null;
    const day = new Date(value);
    return day.getUTCFullYear() === year && day.getUTCMonth() + 1 === month
      ? Math.min(day.getUTCDate(), TAX_MONTH_DAYS)
      : null;
  };
  const first = inMonth(startDate) ?? 1;
  // آخر يوم عمل في الشهر: الأيام حتى هو (وما بعد الشهر لا يقصه)
  const end = endDate ? new Date(endDate) : null;
  const endsBefore =
    end &&
    (end.getUTCFullYear() < year ||
      (end.getUTCFullYear() === year && end.getUTCMonth() + 1 < month));
  if (endsBefore) return 1;
  const last = inMonth(endDate) ?? TAX_MONTH_DAYS;
  return Math.max(1, last - first + 1);
}
