// ما يُخصم في الشهر من السلف والقروض ثم الخصومات. السلف والقروض لها حد شهري
// (نسبة من الراتب) تلتزمه الشركة أو تخصم ما فوقه، ولا يُخصم شيء فوق المتاح من
// الراتب نفسه. ما لم يتسع له الشهر يُرحَّل لمسير قادم ولا يضيع.
import Decimal from 'decimal.js';
import { roundMoney } from '../../common/utils/money.util';

export const DEBT_EXCESS = ['defer', 'deduct'] as const;
/** ما زاد من الأقساط على الحد: يُرحَّل، أو يُخصم كاملاً */
export type DebtExcess = (typeof DEBT_EXCESS)[number];

export interface DebtDue<K extends string = 'loan' | 'advance'> {
  kind: K;
  id: string;
  /** المستحق خصمه هذا الشهر (القسط، أو باقي السلفة) */
  due: Decimal.Value;
}

export interface DebtAllocation<K extends string = 'loan' | 'advance'> {
  kind: K;
  id: string;
  amount: number;
  deferred: number;
}

/** أقصى خصم شهري للسلف والقروض من إجمالي راتب */
export function debtCapOf(
  totalSalary: Decimal.Value,
  percent: Decimal.Value,
  decimals: number,
): number {
  return roundMoney(
    new Decimal(totalSalary || 0).times(percent).div(100),
    decimals,
  );
}

/**
 * يوزّع الحد على المستحقات بترتيبها (القروض ثم السلف، الأقدم أولاً): كل واحد
 * يأخذ ما يتسع له، والباقي يُرحَّل.
 */
export function allocateDebt<K extends string>(
  dues: DebtDue<K>[],
  cap: Decimal.Value,
  decimals: number,
): { lines: DebtAllocation<K>[]; total: number; deferred: number } {
  let left = new Decimal(cap);
  let total = new Decimal(0);
  let deferred = new Decimal(0);
  const lines: DebtAllocation<K>[] = [];

  for (const item of dues) {
    const due = new Decimal(item.due);
    if (due.lte(0)) continue;
    const amount = Decimal.min(due, Decimal.max(left, 0));
    const rest = due.minus(amount);
    left = left.minus(amount);
    total = total.plus(amount);
    deferred = deferred.plus(rest);
    lines.push({
      kind: item.kind,
      id: item.id,
      amount: roundMoney(amount, decimals),
      deferred: roundMoney(rest, decimals),
    });
  }
  return {
    lines,
    total: roundMoney(total, decimals),
    deferred: roundMoney(deferred, decimals),
  };
}

/**
 * خصم شهر موظف: القروض والسلف أولاً، ثم الخصومات مما بقي من المتاح.
 * `overLimit` ما خُصم من الأقساط فوق الحد الشهري (حين تختار الشركة خصمه).
 */
export function allocateMonth(
  dues: { debts: DebtDue[]; deductions: DebtDue<'deduction'>[] },
  limits: {
    /** الحد الشهري للسلف والقروض */
    cap: number;
    /** المتاح من مستحقه بعد كل خصم آخر */
    available: Decimal.Value;
    excess: DebtExcess;
  },
  decimals: number,
) {
  const available = Decimal.max(limits.available, 0);
  const debts = allocateDebt(
    dues.debts,
    limits.excess === 'deduct' ? available : Decimal.min(limits.cap, available),
    decimals,
  );
  const deductions = allocateDebt(
    dues.deductions,
    available.minus(debts.total),
    decimals,
  );
  return {
    debts,
    deductions,
    overLimit: roundMoney(
      Decimal.max(new Decimal(debts.total).minus(limits.cap), 0),
      decimals,
    ),
  };
}

/** كم شهراً يلزم لسداد مبلغ بحد شهري (0 = لا يتسع شيء) */
export function monthsToRepay(
  amount: Decimal.Value,
  monthlyRoom: Decimal.Value,
): number {
  const room = new Decimal(monthlyRoom);
  if (room.lte(0)) return 0;
  return new Decimal(amount).div(room).ceil().toNumber();
}
