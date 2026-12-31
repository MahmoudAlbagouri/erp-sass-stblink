// حدود الخصم من الأجر في قانون دولة الشركة، للتنبيه وحده: لا تمنع حفظ خصم ولا
// صرف مسير. حد الجزاءات (أجر أيام في الشهر أو نسبة)، وحد مجموع ما يُخصم.
import Decimal from 'decimal.js';
import { getLabor, type LaborProfile } from '../../common/constants/labor';
import { roundMoney } from '../../common/utils/money.util';

export interface LegalLimit {
  /** أقصى مبلغ في الشهر لهذا الموظف */
  amount: number;
  /** «أجر 5 أيام» أو «15% من الأساسي» */
  text: string;
  law: string;
}

type Wages = { basicSalary: Decimal.Value; totalSalary: Decimal.Value };

const DAYS: Record<number, string> = { 3: '3 أيام', 5: '5 أيام' };

function limitOf(
  rule: LaborProfile['penalties'] | LaborProfile['deductionsTotal'],
  salary: Wages,
  decimals: number,
): LegalLimit | null {
  if (!rule) return null;
  const basic = rule.of === 'basic';
  const wage = new Decimal(basic ? salary.basicSalary : salary.totalSalary);
  if (wage.lte(0)) return null;
  const share =
    'days' in rule
      ? wage.div(30).times(rule.days)
      : wage.times(rule.percent).div(100);
  return {
    amount: roundMoney(share, decimals),
    text:
      'days' in rule
        ? `أجر ${DAYS[rule.days] ?? `${rule.days} يوماً`}`
        : `${rule.percent}% من ${basic ? 'الراتب الأساسي' : 'الراتب'}`,
    law: rule.law,
  };
}

/** أقصى جزاءات تُخصم في الشهر (null = لا حد مؤكد في قانون الدولة) */
export const penaltyLimitOf = (
  country: string,
  salary: Wages,
  decimals: number,
) => limitOf(getLabor(country).penalties, salary, decimals);

/** أقصى مجموع لما يُخصم من الأجر في الشهر */
export const totalLimitOf = (
  country: string,
  salary: Wages,
  decimals: number,
) => limitOf(getLabor(country).deductionsTotal, salary, decimals);
