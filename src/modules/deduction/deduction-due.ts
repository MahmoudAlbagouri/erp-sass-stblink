import Decimal from 'decimal.js';
import type { Deduction } from './entities/deduction.entity';

/** قسط الخصم القادم: الأخير يأخذ ما بقي، فمجموع الأقساط هو إجمالي الخصم بالضبط */
export function deductionDue(
  deduction: Pick<
    Deduction,
    'totalAmount' | 'monthlyAmount' | 'installmentsCount' | 'paidInstallments'
  >,
): Decimal {
  const left = deduction.installmentsCount - deduction.paidInstallments;
  if (left <= 0) return new Decimal(0);
  if (left > 1) return new Decimal(deduction.monthlyAmount);
  return Decimal.max(
    new Decimal(deduction.totalAmount).minus(
      new Decimal(deduction.monthlyAmount).times(deduction.paidInstallments),
    ),
    0,
  );
}
