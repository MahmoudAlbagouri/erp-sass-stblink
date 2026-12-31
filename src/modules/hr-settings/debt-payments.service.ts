// تحصيل القروض والسلف من الموظف مباشرة خارج المسير. واحد للاثنين حتى لا يختلف
// سلوكهما.
import {
  BadRequestException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import Decimal from 'decimal.js';
import { DataSource, EntityManager } from 'typeorm';
import { PayoutMethod } from '../../common/enums/payout.enums';
import type { CurrentUserData } from '../../common/types/auth.types';
import { moneyDecimalsOf, roundMoney } from '../../common/utils/money.util';
import { tenantCalendarOf } from '../../common/utils/timezone.util';
import { Advance, AdvanceStatus } from '../advances/entities/advance.entity';
import { assertEmployeeInTeam } from '../branches/branch-scope';
import { actorNameOf } from '../salaries/salary-history';
import { Loan, LoanStatus } from '../loans/entities/loan.entity';
import { repayAdvance, repayLoan } from './debt-repayment.util';
import type {
  CancelDebtPaymentDto,
  CollectDebtDto,
} from './dto/debt-payment.dto';
import {
  type DebtKind,
  EmployeeDebtPayment,
} from './entities/employee-debt-payment.entity';
import {
  advanceOutstanding,
  isHandedOver,
  loanOutstanding,
} from './employment-rules.service';

const NOT_FOUND: Record<DebtKind, string> = {
  loan: 'القرض غير موجود',
  advance: 'السلفة غير موجودة',
};

@Injectable()
export class DebtPaymentsService {
  constructor(@InjectDataSource() private readonly dataSource: DataSource) {}

  /** ما حُصّل مباشرة لقرض أو سلفة، والملغى بسببه */
  async list(
    kind: DebtKind,
    debtId: string,
    tenantId: string,
  ): Promise<EmployeeDebtPayment[]> {
    await this.load(this.dataSource.manager, kind, debtId, tenantId, false);
    return this.dataSource.manager.find(EmployeeDebtPayment, {
      where: { tenantId, kind, debtId },
      order: { paidOn: 'DESC', createdAt: 'DESC' },
    });
  }

  /** يسجّل مبلغاً دفعه الموظف: ينقص المتبقي عليه، ويُقيَّد نقدية واردة */
  async collect(
    kind: DebtKind,
    debtId: string,
    dto: CollectDebtDto,
    user: CurrentUserData,
  ): Promise<Loan | Advance> {
    const { tenantId } = user;
    return this.dataSource.transaction(async (manager) => {
      const debt = await this.load(manager, kind, debtId, tenantId, true);
      if (
        debt.status !== LoanStatus.APPROVED &&
        debt.status !== AdvanceStatus.APPROVED
      ) {
        throw new BadRequestException(
          kind === 'loan'
            ? 'التحصيل لقرض معتمد لم يكتمل سداده'
            : 'التحصيل لسلفة معتمدة لم يكتمل سدادها',
        );
      }
      if (debt instanceof Loan ? !isHandedOver(debt) : !debt.isDisbursed) {
        throw new BadRequestException(
          kind === 'loan'
            ? 'لم يُسلَّم مبلغ القرض للموظف بعد: سجّل تسليمه أولاً ثم حصّله'
            : 'لم تُسلَّم السلفة للموظف بعد: سجّل صرفها أولاً ثم حصّلها',
        );
      }
      const decimals = await moneyDecimalsOf(manager, tenantId);
      const left =
        debt instanceof Loan ? loanOutstanding(debt) : advanceOutstanding(debt);
      const amount = roundMoney(
        dto.amount ??
          (debt instanceof Loan
            ? Decimal.min(debt.monthlyInstallment, left)
            : left),
        decimals,
      );
      if (amount <= 0) {
        throw new BadRequestException('المبلغ يجب أن يكون أكبر من صفر');
      }
      if (left.lt(amount)) {
        throw new BadRequestException(
          `المتبقي ${left.toFixed(decimals)} فقط: لا يُحصَّل أكثر منه`,
        );
      }
      const { today } = await tenantCalendarOf(manager, tenantId);
      const paidOn = dto.paidOn?.slice(0, 10) ?? today;
      if (paidOn > today) {
        throw new BadRequestException('تاريخ التحصيل لا يكون في المستقبل');
      }
      await manager.save(EmployeeDebtPayment, {
        tenantId,
        employeeId: debt.employeeId,
        kind,
        debtId,
        amount,
        paymentMethod: dto.paymentMethod ?? 'cash',
        paidOn,
        note: dto.note?.trim() || null,
        recordedById: user.id,
        recordedByName: await actorNameOf(manager, user.id),
      });
      return this.apply(manager, debt, amount);
    });
  }

  /** تحصيل سُجّل خطأً: يعود المبلغ على الموظف، ويُعكس قيده */
  async cancel(
    kind: DebtKind,
    debtId: string,
    paymentId: string,
    dto: CancelDebtPaymentDto,
    user: CurrentUserData,
  ): Promise<Loan | Advance> {
    const { tenantId } = user;
    return this.dataSource.transaction(async (manager) => {
      const debt = await this.load(manager, kind, debtId, tenantId, true);
      const payment = await manager.findOne(EmployeeDebtPayment, {
        where: { id: paymentId, tenantId, kind, debtId },
        lock: { mode: 'pessimistic_write' },
      });
      if (!payment) throw new NotFoundException('التحصيل غير موجود');
      if (payment.cancelledAt) {
        throw new BadRequestException('أُلغي هذا التحصيل من قبل');
      }
      payment.cancelledAt = new Date();
      payment.cancelledById = user.id;
      payment.cancelReason = dto.reason;
      await manager.save(EmployeeDebtPayment, payment);
      const saved = await this.apply(
        manager,
        debt,
        new Decimal(payment.amount).neg(),
      );
      return this.returnToPayroll(manager, saved);
    });
  }

  /** يغيّر طريقة السداد لما بقي: من المسير، أو تحصيل مباشر */
  async setMethod(
    kind: DebtKind,
    debtId: string,
    method: PayoutMethod,
    tenantId: string,
  ): Promise<Loan | Advance> {
    return this.dataSource.transaction(async (manager) => {
      const debt = await this.load(manager, kind, debtId, tenantId, true);
      if (!['pending', 'approved'].includes(debt.status)) {
        throw new BadRequestException('لا سداد باقٍ تتغير طريقته');
      }
      debt.repaymentMethod = method;
      const saved = await manager.save(debt);
      return this.returnToPayroll(manager, saved);
    });
  }

  /**
   * يسجّل تسليم المبلغ للموظف (نقداً أو تحويلاً) فيصير ذمة عليه بقيدها. ما فات
   * موعد خصمه قبل التسليم يدخل مسير هذا الشهر وما بعده.
   */
  async deliver(
    kind: DebtKind,
    debtId: string,
    paymentMethod: string | undefined,
    user: Pick<CurrentUserData, 'id' | 'tenantId'>,
  ): Promise<Loan | Advance> {
    return this.dataSource.transaction(async (manager) => {
      const debt = await this.load(manager, kind, debtId, user.tenantId, true);
      const loan = debt instanceof Loan;
      if (
        debt.status !== LoanStatus.APPROVED &&
        debt.status !== AdvanceStatus.APPROVED
      ) {
        throw new BadRequestException(
          loan
            ? 'لا يُسلَّم قرض غير معتمد: اعتمده أولاً'
            : 'لا يمكن صرف سلفة غير معتمدة (يجب اعتمادها أولاً)',
        );
      }
      if (debt.isDisbursed) {
        throw new BadRequestException(
          loan ? 'سُلّم مبلغ هذا القرض من قبل' : 'تم صرف هذه السلفة مسبقاً',
        );
      }
      debt.isDisbursed = true;
      debt.disbursedById = user.id;
      debt.disbursedAt = new Date();
      debt.payoutPaymentMethod = paymentMethod ?? 'cash';
      const saved = await manager.save(debt);
      return debt.approvedAt ? this.returnToPayroll(manager, saved) : saved;
    });
  }

  /**
   * يلغي قرضاً أو سلفة معتمدة لم يُسدَّد منها شيء. إن سُلّم المبلغ فقد أعاده
   * الموظف كله، ويُعكس قيده.
   */
  async cancelDebt(
    kind: DebtKind,
    debtId: string,
    refundMethod: string | undefined,
    tenantId: string,
    record: (manager: EntityManager, debt: Loan | Advance) => Promise<void>,
  ): Promise<Loan | Advance> {
    return this.dataSource.transaction(async (manager) => {
      const debt = await this.load(manager, kind, debtId, tenantId, true);
      const paid = debt instanceof Loan ? debt.paidAmount : debt.repaidAmount;
      if (Number(paid) > 0) {
        throw new BadRequestException(
          'سدّد الموظف جزءاً منه: لا يُلغى، ويمكن تحصيل الباقي مرة واحدة',
        );
      }
      if (debt instanceof Loan && debt.status === LoanStatus.APPROVED) {
        debt.status = LoanStatus.REJECTED;
      } else if (
        debt instanceof Advance &&
        debt.status === AdvanceStatus.APPROVED
      ) {
        debt.status = AdvanceStatus.REJECTED;
      } else {
        throw new BadRequestException(
          'الإلغاء للمعتمد الذي لم يُسدَّد منه شيء',
        );
      }
      debt.cancelledAt = new Date();
      debt.refundMethod = debt.isDisbursed
        ? (refundMethod ?? debt.payoutPaymentMethod ?? 'cash')
        : null;
      await record(manager, debt);
      return manager.save(debt);
    });
  }

  private apply(
    manager: EntityManager,
    debt: Loan | Advance,
    amount: Decimal.Value,
  ): Promise<Loan | Advance> {
    return debt instanceof Loan
      ? manager.save(Loan, repayLoan(debt, amount))
      : manager.save(Advance, repayAdvance(debt, amount));
  }

  /** سلفة تُخصم من المسير ومضى شهر سدادها: تدخل مسير هذا الشهر وما بعده */
  private async returnToPayroll(
    manager: EntityManager,
    debt: Loan | Advance,
  ): Promise<Loan | Advance> {
    if (
      debt instanceof Loan ||
      debt.repaymentMethod === PayoutMethod.DIRECT ||
      debt.carriedTo
    ) {
      return debt;
    }
    const { today } = await tenantCalendarOf(manager, debt.tenantId);
    const month = `${today.slice(0, 7)}-01`;
    if (String(debt.repaymentDate).slice(0, 10) >= month) return debt;
    debt.carriedTo = month;
    return manager.save(Advance, debt);
  }

  private async load(
    manager: EntityManager,
    kind: DebtKind,
    id: string,
    tenantId: string,
    lock: boolean,
  ): Promise<Loan | Advance> {
    const options = {
      where: { id, tenantId },
      ...(lock ? { lock: { mode: 'pessimistic_write' as const } } : {}),
    };
    const debt =
      kind === 'loan'
        ? await manager.findOne(Loan, options)
        : await manager.findOne(Advance, options);
    if (!debt) throw new NotFoundException(NOT_FOUND[kind]);
    assertEmployeeInTeam(debt.employeeId, NOT_FOUND[kind]);
    return debt;
  }
}
