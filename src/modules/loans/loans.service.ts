import {
  BadRequestException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import Decimal from 'decimal.js';
import { InjectRepository } from '@nestjs/typeorm';
import { EntityManager, Repository } from 'typeorm';
import { assertStatusTransition } from '../../common/utils/status-transition.util';
import {
  scopedEmployeeWhere,
  assertEmployeeInTeam,
} from '../branches/branch-scope';
import { attachDeletedEmployees } from '../employees/deleted-employees';
import { Loan, LoanStatus } from './entities/loan.entity';
import { CreateLoanDto, MIN_LOAN_INSTALLMENTS } from './dto/create-loan.dto';
import { PayoutMethod } from '../../common/enums/payout.enums';
import { DomainEvents } from '../../common/events/domain-events';
import type { CurrentUserData } from '../../common/types/auth.types';
import { PERMS } from '../../common/constants/permissions';
import { moneyDecimalsOf, roundMoney } from '../../common/utils/money.util';
import { actorOf, ApprovalsService } from '../approvals/approvals.service';
import { lockEmployee, lockRequest } from '../approvals/request-lock';
import type { DecideRequestDto } from '../approvals/dto/approvals.dto';
import { type EosEstimate, EOSService } from '../eos/eos.service';
import { DebtPaymentsService } from '../hr-settings/debt-payments.service';
import { attachDeferrals } from '../hr-settings/installment-deferrals.service';
import type { CancelDebtDto } from '../hr-settings/dto/debt-payment.dto';
import { EmploymentRulesService } from '../hr-settings/employment-rules.service';
import { HrSettingsService } from '../hr-settings/hr-settings.service';
import { type DebtExcess, monthsToRepay } from '../hr-settings/debt-cap.util';

const LOAN_STATUS_LABEL: Record<LoanStatus, string> = {
  [LoanStatus.PENDING]: 'معلّق',
  [LoanStatus.APPROVED]: 'معتمد',
  [LoanStatus.REJECTED]: 'مرفوض',
  [LoanStatus.COMPLETED]: 'مكتمل',
};

/** ما يحق للموظف اقتراضه الآن، ولماذا */
export interface LoanLimits {
  /** مكافأة نهاية خدمته لو انتهت اليوم: سقف قروضه كلها */
  eosAccrued: number;
  /** المتبقي على قروضه القائمة والمعلّقة */
  outstanding: number;
  /** ما بقي من السقف لقرض جديد */
  available: number;
  /** السقف مفعّل في إعدادات الموارد البشرية، وقانون الدولة يُراكم له مكافأة */
  enforced: boolean;
  /** قانون دولة الشركة يُراكم لهذا الموظف مكافأة نهاية خدمة على المنشأة */
  eosApplies: boolean;
  totalSalary: number;
  debtPercent: number;
  /** أقصى خصم شهري للسلف والقروض معاً */
  monthlyCap: number;
  /** ما بقي منه لقسط جديد */
  monthlyRoom: number;
  /** ما زاد على الحد: يُرحَّل للشهر التالي، أو يُخصم كاملاً */
  debtExcess: DebtExcess;
  /** أقل قيمة لقرض (إعداد الشركة؛ 0 = بلا حد) وأقل عدد لأقساطه */
  minAmount: number;
  minInstallments: number;
}

@Injectable()
export class LoansService {
  constructor(
    @InjectRepository(Loan) private repo: Repository<Loan>,
    private readonly events: DomainEvents,
    private readonly approvals: ApprovalsService,
    private readonly rules: EmploymentRulesService,
    private readonly settings: HrSettingsService,
    private readonly eos: EOSService,
    private readonly debts: DebtPaymentsService,
  ) {}

  /** سقف قرض الموظف (نهاية خدمته) وما يتسع له راتبه شهرياً */
  async limits(
    tenantId: string,
    employeeId: string,
    options: {
      excludeLoanId?: string;
      /** نهاية خدمته محسوبة من قبل (لا تتأثر بقروضه) */
      eos?: EosEstimate;
      manager?: EntityManager;
    } = {},
  ): Promise<LoanLimits> {
    const manager = options.manager ?? this.repo.manager;
    const eos = options.eos ?? (await this.eos.estimate(tenantId, employeeId));
    const policy = await this.settings.get(tenantId, manager);
    const capacity = await this.rules.debtCapacity(tenantId, employeeId, {
      excludeLoanId: options.excludeLoanId,
      manager,
    });
    return {
      eosAccrued: eos.amount,
      outstanding: capacity.outstandingLoans,
      available: Decimal.max(
        new Decimal(eos.amount).minus(capacity.outstandingLoans),
        0,
      ).toNumber(),
      // دولة لا يُراكم قانونها مكافأة: لا سقف يُقاس عليه، ويبقى حد الخصم الشهري
      enforced: policy.loanEosLimit && eos.accrues,
      eosApplies: eos.accrues,
      totalSalary: capacity.totalSalary,
      debtPercent: capacity.percent,
      monthlyCap: capacity.cap,
      monthlyRoom: capacity.room,
      debtExcess: policy.debtExcess,
      minAmount: policy.minLoan,
      minInstallments: MIN_LOAN_INSTALLMENTS,
    };
  }

  /**
   * قواعد القرض: لا يتجاوز مع قروضه القائمة مكافأة نهاية خدمته المستحقة (إلا
   * بصلاحية التجاوز). تُراجع عند الطلب وعند الاعتماد: الأرقام تتغير بينهما.
   * قسط فوق حد الخصم من راتبه تنبيه (`notice`) لا يمنع: قرار صاحب العمل.
   */
  private async assertWithinLimits(
    user: CurrentUserData,
    loan: {
      employeeId: string;
      total: Decimal;
      installment: Decimal;
      /** يُحصَّل مباشرة: حد الخصم من الراتب لا يخصه */
      direct: boolean;
    },
    options: {
      excludeLoanId?: string;
      eos: EosEstimate;
      manager: EntityManager;
    },
  ): Promise<{ limits: LoanLimits; exceeds: boolean; notice: string | null }> {
    const limits = await this.limits(user.tenantId, loan.employeeId, options);
    if (limits.totalSalary <= 0) {
      throw new BadRequestException(
        'لا راتب مسجّل لهذا الموظف: سجّل راتبه قبل القرض',
      );
    }
    if (loan.total.lt(limits.minAmount)) {
      throw new BadRequestException(
        `أقل قيمة لقرض في شركتك ${limits.minAmount}`,
      );
    }
    let notice: string | null = null;
    if (!loan.direct && loan.installment.gt(limits.monthlyRoom)) {
      const months = monthsToRepay(loan.total, limits.monthlyRoom);
      notice =
        `القسط ${loan.installment.toFixed(2)} أعلى من المتاح للخصم شهرياً ${limits.monthlyRoom.toFixed(2)}: ` +
        (limits.debtExcess === 'deduct'
          ? 'يُخصم كاملاً من راتبه'
          : 'ما زاد يُرحَّل لشهور تالية') +
        (months ? `، ويناسب راتبه ${months} قسطاً` : '');
    }

    const exceeds = limits.enforced && loan.total.gt(limits.available);
    const mayExceed =
      user.isSuperAdmin ||
      user.isSystemAdmin ||
      (user.permissions ?? []).includes(PERMS.LOAN_EXCEED_EOS.name);
    if (exceeds && !mayExceed) {
      throw new ForbiddenException(
        `القرض ${loan.total.toFixed(2)} يتجاوز المتاح ${limits.available.toFixed(2)}: ` +
          `مكافأة نهاية الخدمة المستحقة ${limits.eosAccrued.toFixed(2)} ` +
          `ناقص قروض قائمة ${limits.outstanding.toFixed(2)}. التجاوز يحتاج صلاحيته`,
      );
    }
    return { limits, exceeds, notice };
  }

  async create(
    dto: CreateLoanDto,
    employeeId: string,
    user: CurrentUserData,
    options: { self?: boolean } = {},
  ) {
    const { tenantId } = user;
    if (options.self) await this.rules.assertCanRequest(tenantId, employeeId);
    // الموظف يطلب، والإدارة وحدها تختار التحصيل خارج المسير
    const repaymentMethod = options.self
      ? PayoutMethod.PAYROLL
      : (dto.repaymentMethod ?? PayoutMethod.PAYROLL);
    const decimals = await moneyDecimalsOf(this.repo.manager, tenantId);
    const total = new Decimal(dto.totalAmount);
    // لأعلى: آخر قسط يأخذ الباقي فقط (المسير لا يخصم أكثر من المتبقي)
    const installment = total
      .div(dto.installmentsCount)
      .toDecimalPlaces(decimals, Decimal.ROUND_UP);
    const eos = await this.eos.estimate(tenantId, employeeId);

    let notice: string | null = null;
    const saved = await this.repo.manager.transaction(async (manager) => {
      // طلبان معاً لا يمرّان من سقف يتسع لواحد
      await lockEmployee(manager, tenantId, employeeId);
      const checked = await this.assertWithinLimits(
        user,
        {
          employeeId,
          total,
          installment,
          direct: repaymentMethod === PayoutMethod.DIRECT,
        },
        { eos, manager },
      );
      notice = checked.notice;
      const loan = await manager.save(
        this.repo.create({
          ...dto,
          repaymentMethod,
          employeeId,
          tenantId,
          monthlyInstallment: roundMoney(installment, decimals),
          startDate: new Date(dto.startDate),
          paidInstallments: 0, // تهيئة القيمة افتراضياً
          paidAmount: 0,
          eosAtRequest: eos.accrues ? eos.amount : null,
          exceedsEos: checked.exceeds,
        }),
      );
      await this.approvals.open(
        { tenantId, type: 'loan', requestId: loan.id, employeeId },
        user.id,
        { manager },
      );
      return loan;
    });
    this.events.emit('loan.requested', {
      tenantId,
      actorUserId: user.id,
      loanId: saved.id,
      employeeId,
      amount: Number(dto.totalAmount),
      installments: Number(dto.installmentsCount),
    });
    /** تنبيه للعرض (ليس عموداً): سُجّل القرض مع قسط فوق حد الخصم */
    return { ...saved, notice };
  }

  async findAll(tenantId: string) {
    const rows = await this.repo.find({
      where: { tenantId, ...scopedEmployeeWhere() },
      relations: ['employee', 'disbursedBy'],
      order: { createdAt: 'DESC' },
    });
    await attachDeferrals(this.repo.manager, tenantId, rows);
    return attachDeletedEmployees(this.repo.manager, tenantId, rows);
  }

  async findOne(id: string, tenantId: string) {
    const loan = await this.repo.findOne({
      where: { id, tenantId },
      relations: ['employee', 'disbursedBy'],
    });
    if (!loan) throw new NotFoundException('القرض غير موجود');
    await attachDeletedEmployees(this.repo.manager, tenantId, [loan]);
    assertEmployeeInTeam(loan.employeeId, 'القرض غير موجود');
    return loan;
  }

  /**
   * اعتماد أو رفض قرض معلّق فقط. "مكتمل" يضعه المسير عند آخر قسط.
   * الاعتماد قرار لا تسليم: مبلغه يُسجَّل تسليمه وحده (`disburse`).
   */
  async updateStatus(id: string, dto: DecideRequestDto, user: CurrentUserData) {
    const { tenantId } = user;
    const status = dto.status as LoanStatus;
    const loan = await this.repo.findOne({ where: { id, tenantId } });
    if (!loan) throw new NotFoundException('القرض غير موجود');
    assertEmployeeInTeam(loan.employeeId, 'القرض غير موجود');
    assertStatusTransition(
      loan.status,
      status,
      { [LoanStatus.PENDING]: [LoanStatus.APPROVED, LoanStatus.REJECTED] },
      LOAN_STATUS_LABEL,
    );

    const before = loan.status;
    const eos = await this.eos.estimate(tenantId, loan.employeeId);
    const { final, saved } = await this.repo.manager.transaction(
      async (manager) => {
        await lockEmployee(manager, tenantId, loan.employeeId);
        await lockRequest(manager, Loan, { id, tenantId, status: before });
        if (status === LoanStatus.APPROVED) {
          const { exceeds } = await this.assertWithinLimits(
            user,
            {
              employeeId: loan.employeeId,
              total: new Decimal(loan.totalAmount),
              installment: new Decimal(loan.monthlyInstallment),
              direct: loan.repaymentMethod === PayoutMethod.DIRECT,
            },
            { excludeLoanId: loan.id, eos, manager },
          );
          loan.exceedsEos = exceeds;
        }
        const outcome = await this.approvals.decide(
          {
            tenantId,
            type: 'loan',
            requestId: loan.id,
            employeeId: loan.employeeId,
          },
          actorOf(user),
          PERMS.LOAN_APPROVE.name,
          { status: dto.status, notes: dto.notes, reasonCode: dto.reasonCode },
          manager,
        );
        if (!outcome.final) return { final: false, saved: loan };
        loan.status = status;
        if (status === LoanStatus.APPROVED) loan.approvedAt = new Date();
        return { final: true, saved: await manager.save(loan) };
      },
    );
    if (!final) {
      this.events.emit('request.step_approved', {
        tenantId,
        actorUserId: user.id,
        type: 'loan',
        requestId: loan.id,
        employeeId: loan.employeeId,
      });
      return loan;
    }

    this.events.emit('loan.decided', {
      tenantId,
      actorUserId: user.id,
      loanId: saved.id,
      employeeId: saved.employeeId,
      status,
      amount: Number(saved.totalAmount),
      monthlyInstallment: Number(saved.monthlyInstallment),
    });
    return saved;
  }

  /**
   * المبلغ سُلّم للموظف: يُقيَّد ذمة عليه، ومنه يبدأ خصم السداد من رواتبه في
   * موعده.
   */
  async disburse(
    id: string,
    paymentMethod: string | undefined,
    user: CurrentUserData,
  ): Promise<Loan> {
    const saved = (await this.debts.deliver(
      'loan',
      id,
      paymentMethod,
      user,
    )) as Loan;
    this.events.emit('loan.disbursed', {
      tenantId: user.tenantId,
      actorUserId: user.id,
      loanId: saved.id,
      employeeId: saved.employeeId,
      amount: Number(saved.totalAmount),
    });
    return saved;
  }

  /** إلغاء قرض معتمد لم يُسدَّد منه شيء، بسببه في مسار الاعتماد */
  async cancel(
    id: string,
    dto: CancelDebtDto,
    user: CurrentUserData,
  ): Promise<Loan> {
    const saved = (await this.debts.cancelDebt(
      'loan',
      id,
      dto.refundMethod,
      user.tenantId,
      async (manager, debt) => {
        await this.approvals.decide(
          {
            tenantId: user.tenantId,
            type: 'loan',
            requestId: debt.id,
            employeeId: debt.employeeId,
          },
          actorOf(user),
          PERMS.LOAN_APPROVE.name,
          {
            status: 'rejected',
            notes: dto.notes,
            reasonCode: dto.reasonCode,
            reopen: true,
          },
          manager,
        );
      },
    )) as Loan;
    this.events.emit('loan.cancelled', {
      tenantId: user.tenantId,
      actorUserId: user.id,
      loanId: saved.id,
      employeeId: saved.employeeId,
      amount: Number(saved.totalAmount),
    });
    return saved;
  }
}
