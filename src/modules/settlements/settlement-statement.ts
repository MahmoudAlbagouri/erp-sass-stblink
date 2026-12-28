// src/modules/settlements/settlement-statement.ts
//
// كشف التسوية: لكل سنة خدمة أيامها ومبلغها، والراتب وبدل الإجازة بتاريخ كل تغيير.
// يُحفظ على التسوية وقت تأكيدها، فلا يغيّره تعديل السجلات بعدها.
import Decimal from 'decimal.js';
import { roundMoney, roundMoneyParts } from '../../common/utils/money.util';
import {
  leaveDays,
  takeOldestDays,
  type FullLeaveBalance,
} from '../leaves/leave-accrual.service';

/** أيام دُفعت براتب واحد وبدل واحد */
export interface StatementLine {
  from: string;
  to: string;
  /** الراتب الإجمالي الشهري الذي اكتُسبت به */
  monthlySalary: number;
  /** بدل الإجازة السنوي الذي اكتُسبت به */
  allowance: number;
  days: number;
  amount: number;
}

export interface StatementYear {
  /** رقم سنة الخدمة، أو null لمحجوز التسوية السابقة وفرق الدورة */
  year: number | null;
  from: string;
  to: string;
  earnedDays: number;
  /** إجازات أخذها منها */
  usedDays: number;
  /** صُرف منها في تسويات سابقة */
  settledDays: number;
  /** ما تدفعه هذه التسوية منها */
  days: number;
  amount: number;
  lines: StatementLine[];
}

export interface StatementSalaryChange {
  from: string;
  total: number;
  reason: string;
  note: string | null;
}

export interface StatementAllowanceChange {
  from: string;
  days: number;
  reason: string;
  note: string | null;
}

export interface SettlementStatementData {
  /** بداية المدة المحسوبة: بداية الخدمة، أو آخر يوم دفعته تسوية كاملة */
  from: string;
  until: string;
  years: StatementYear[];
  /** ما تغيّر حتى يوم التسوية، من الأقدم */
  salaryChanges: StatementSalaryChange[];
  allowanceChanges: StatementAllowanceChange[];
  totalDays: number;
  totalAmount: number;
}

/**
 * سنوات التسوية من الرصيد: أقدم `days` منه (الكاملة تأخذه كله وتعرض كل سنواته،
 * والجزئية السنوات التي صُرف منها). مجموع المبالغ = مبلغ التسوية بالقرش.
 */
export function statementYears(
  full: FullLeaveBalance,
  days: Decimal.Value,
  decimals: number,
  allYears: boolean,
): StatementYear[] {
  const taken = takeOldestDays(full.pieces, days);
  const amounts = roundMoneyParts(
    taken.map(({ piece, days: take }) =>
      take.times(piece.monthly).dividedBy(30),
    ),
    decimals,
  );
  const lines = taken.map(({ piece, days: take }, i) => ({
    year: piece.year,
    from: piece.from,
    to: piece.to,
    monthlySalary: roundMoney(piece.monthly, decimals),
    allowance: piece.allowance,
    days: leaveDays(take).toNumber(),
    amount: amounts[i],
  }));
  const sum = (values: number[]) =>
    values.reduce((total, value) => total.plus(value), new Decimal(0));
  const totals = (own: typeof lines) => ({
    days: sum(own.map((line) => line.days)).toNumber(),
    amount: roundMoney(sum(own.map((line) => line.amount)), decimals),
    lines: own.map(({ from, to, monthlySalary, allowance, days, amount }) => ({
      from,
      to,
      monthlySalary,
      allowance,
      days,
      amount,
    })),
  });

  const extra = (own: typeof lines): StatementYear[] =>
    own.map((line) => ({
      year: null,
      from: line.from,
      to: line.to,
      earnedDays: line.days,
      usedDays: 0,
      settledDays: 0,
      ...totals([line]),
    }));
  const loose = lines.filter((line) => line.year === null);
  return [
    ...extra(loose.filter((line) => line.to < full.from)),
    ...full.years
      .map((year) => ({
        year: year.year,
        from: year.from,
        to: year.to,
        earnedDays: year.earnedDays,
        usedDays: year.usedDays,
        settledDays: year.settledDays,
        ...totals(lines.filter((line) => line.year === year.year)),
      }))
      .filter((year) => allYears || year.days > 0),
    ...extra(loose.filter((line) => line.to >= full.from)),
  ];
}
