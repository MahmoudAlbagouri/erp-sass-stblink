import Decimal from 'decimal.js';
import type { ReportRow } from '../reports/report.service';
import { formatAmount } from './format.util';

/** صفوف إجمالي بالنوع آخر التقرير، الأكبر أولاً، ثم الإجمالي كله */
export function totalsByType<T>(
  rows: T[],
  typeOf: (row: T) => string,
  amountOf: (row: T) => Decimal.Value,
  keys: { label: string; amount: string },
): ReportRow[] {
  const sums = new Map<string, Decimal>();
  let total = new Decimal(0);
  for (const row of rows) {
    const amount = new Decimal(amountOf(row));
    const type = typeOf(row);
    sums.set(type, (sums.get(type) ?? new Decimal(0)).plus(amount));
    total = total.plus(amount);
  }
  const line = (label: string, amount: Decimal): ReportRow => ({
    [keys.label]: label,
    [keys.amount]: formatAmount(amount.toNumber()),
  });
  return [
    ...[...sums]
      .sort(([, a], [, b]) => b.comparedTo(a))
      .map(([type, amount]) => line(`معتمد — ${type}`, amount)),
    line('إجمالي المعتمد', total),
  ];
}
