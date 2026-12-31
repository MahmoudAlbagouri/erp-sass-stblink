// سداد قرض أو سلفة: نفس الأثر سواء خُصم من مسير أو حُصّل من الموظف مباشرة.
import Decimal from 'decimal.js';
import {
  type Advance,
  AdvanceStatus,
} from '../advances/entities/advance.entity';
import { type Loan, LoanStatus } from '../loans/entities/loan.entity';
import {
  advanceOutstanding,
  loanOutstanding,
} from './employment-rules.service';

/** يضيف سداداً لقرض (سالب = إلغاء سداد) ويعيد حساب أقساطه وحالته */
export function repayLoan(loan: Loan, amount: Decimal.Value): Loan {
  const paid = Decimal.max(new Decimal(loan.paidAmount ?? 0).plus(amount), 0);
  loan.paidAmount = paid.toNumber();
  const done = loanOutstanding(loan).lte(0);
  loan.paidInstallments = done
    ? loan.installmentsCount
    : Math.min(
        loan.installmentsCount,
        paid.div(loan.monthlyInstallment).floor().toNumber(),
      );
  loan.status = done ? LoanStatus.COMPLETED : LoanStatus.APPROVED;
  return loan;
}

/** يضيف سداداً لسلفة (سالب = إلغاء سداد) */
export function repayAdvance(advance: Advance, amount: Decimal.Value): Advance {
  advance.repaidAmount = Decimal.max(
    new Decimal(advance.repaidAmount ?? 0).plus(amount),
    0,
  ).toNumber();
  const done = advanceOutstanding(advance).lte(0);
  advance.status = done ? AdvanceStatus.PAID : AdvanceStatus.APPROVED;
  if (done) advance.carriedTo = null;
  return advance;
}
