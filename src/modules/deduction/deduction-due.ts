import Decimal from 'decimal.js';
import { type Deduction, DeductionStatus } from './entities/deduction.entity';

type Amounts = Pick<
  Deduction,
  'totalAmount' | 'monthlyAmount' | 'installmentsCount' | 'paidAmount'
>;

/** ما بقي على الموظف من الخصم: بالمبلغ المخصوم فعلاً لا بعدد الدفعات */
export const deductionOutstanding = (
  deduction: Pick<Deduction, 'totalAmount' | 'paidAmount'>,
): Decimal =>
  Decimal.max(
    new Decimal(deduction.totalAmount).minus(deduction.paidAmount ?? 0),
    0,
  );

/**
 * دفعة الخصم القادمة: الشهرية، أو ما بقي إن كان أقل. الأخيرة تأخذ فرق تقريب
 * الدفعات، فمجموعها هو إجمالي الخصم بالضبط.
 */
export function deductionDue(deduction: Amounts): Decimal {
  const left = deductionOutstanding(deduction);
  const monthly = new Decimal(deduction.monthlyAmount);
  const rounding = Decimal.max(
    new Decimal(deduction.totalAmount).minus(
      monthly.times(deduction.installmentsCount),
    ),
    0,
  );
  return left.lte(monthly.plus(rounding)) ? left : monthly;
}

/** يضيف ما خُصم فعلاً في مسير، ويكتمل الخصم حين يُسدَّد مبلغه كله */
export function repayDeduction(
  deduction: Deduction,
  amount: Decimal.Value,
): Deduction {
  deduction.paidAmount = new Decimal(deduction.paidAmount ?? 0)
    .plus(amount)
    .toNumber();
  if (deductionOutstanding(deduction).lte(0)) {
    deduction.paidInstallments = deduction.installmentsCount;
    deduction.status = DeductionStatus.COMPLETED;
  } else {
    const monthly = new Decimal(deduction.monthlyAmount);
    deduction.paidInstallments = monthly.gt(0)
      ? Math.min(
          deduction.installmentsCount - 1,
          new Decimal(deduction.paidAmount).div(monthly).floor().toNumber(),
        )
      : 0;
  }
  return deduction;
}
