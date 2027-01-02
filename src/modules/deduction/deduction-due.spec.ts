import { deductionDue, repayDeduction } from './deduction-due';
import { type Deduction, DeductionStatus } from './entities/deduction.entity';

const deduction = (totalAmount: number, count: number, monthly: number) =>
  ({
    totalAmount,
    installmentsCount: count,
    monthlyAmount: monthly,
    paidInstallments: 0,
    paidAmount: 0,
    status: DeductionStatus.ACTIVE,
  }) as Deduction;

describe('دفعات الخصم بالمبلغ', () => {
  it('آخر دفعة تأخذ فرق التقريب، فالمجموع هو الإجمالي', () => {
    const row = deduction(100, 3, 33.33);
    const taken: number[] = [];
    while (row.status === DeductionStatus.ACTIVE) {
      taken.push(deductionDue(row).toNumber());
      repayDeduction(row, deductionDue(row));
    }
    expect(taken).toEqual([33.33, 33.33, 33.34]);
    expect(row.paidInstallments).toBe(3);
  });

  it('دفعة لم يتسع لها الراتب لا تُعدّ مسدَّدة، والباقي يُستحق بعدها', () => {
    const row = deduction(3000, 1, 3000);
    repayDeduction(row, 1200);
    expect(row).toMatchObject({ paidInstallments: 0, status: 'active' });
    expect(deductionDue(row).toNumber()).toBe(1800);
    repayDeduction(row, 1800);
    expect(row).toMatchObject({ paidInstallments: 1, status: 'completed' });
  });
});
