// حد خصم السلف والقروض: مجموع ما يُخصم لها في الشهر لا يتجاوز نسبة من إجمالي
// الراتب. ما لم يتسع له الحد يُرحَّل لمسير قادم ولا يضيع.
import Decimal from 'decimal.js';
import { roundMoney } from '../../common/utils/money.util';

export interface DebtDue {
  kind: 'loan' | 'advance';
  id: string;
  /** المستحق خصمه هذا الشهر (القسط، أو باقي السلفة) */
  due: Decimal.Value;
}

export interface DebtAllocation {
  kind: 'loan' | 'advance';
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
export function allocateDebt(
  dues: DebtDue[],
  cap: Decimal.Value,
  decimals: number,
): { lines: DebtAllocation[]; total: number; deferred: number } {
  let left = new Decimal(cap);
  let total = new Decimal(0);
  let deferred = new Decimal(0);
  const lines: DebtAllocation[] = [];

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

/** كم شهراً يلزم لسداد مبلغ بحد شهري (0 = لا يتسع شيء) */
export function monthsToRepay(
  amount: Decimal.Value,
  monthlyRoom: Decimal.Value,
): number {
  const room = new Decimal(monthlyRoom);
  if (room.lte(0)) return 0;
  return new Decimal(amount).div(room).ceil().toNumber();
}
