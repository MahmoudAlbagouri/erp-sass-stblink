// قواعد طلبات الموظف: متى يحق له أن يطلب، وكم يتسع راتبه لخصم السلف والقروض.
import { BadRequestException, Injectable } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import Decimal from 'decimal.js';
import { DataSource, EntityManager } from 'typeorm';
import { PayoutMethod } from '../../common/enums/payout.enums';
import { moneyDecimalsOf, roundMoney } from '../../common/utils/money.util';
import {
  dayKeyInZone,
  tenantCalendarOf,
} from '../../common/utils/timezone.util';
import { Advance, AdvanceStatus } from '../advances/entities/advance.entity';
import { addDays, toDayKey } from '../attendance/attendance-days';
import { Contract } from '../contracts/entities/contract.entity';
import { Employee } from '../employees/entities/employee.entity';
import { Loan, LoanStatus } from '../loans/entities/loan.entity';
import { Salary } from '../salaries/entities/salary.entity';
import { debtCapOf } from './debt-cap.util';
import { HrSettingsService } from './hr-settings.service';

export interface RequestEligibility {
  eligible: boolean;
  /** تاريخ الالتحاق: بداية العقد، وإلا يوم تسجيله */
  hireDate: string | null;
  days: number;
  /** أول يوم يقدّم فيه طلباً */
  availableFrom: string | null;
}

export interface DebtCapacity {
  totalSalary: number;
  percent: number;
  /** أقصى خصم شهري */
  cap: number;
  /** أقساط القروض القائمة والمعلّقة شهرياً */
  loanInstallments: number;
  /** ما بقي من الحد لقسط جديد */
  room: number;
  /** المتبقي على القروض كلها (القائمة والمعلّقة) */
  outstandingLoans: number;
  /** المتبقي من السلف القائمة والمعلّقة */
  outstandingAdvances: number;
}

@Injectable()
export class EmploymentRulesService {
  constructor(
    @InjectDataSource() private readonly dataSource: DataSource,
    private readonly settings: HrSettingsService,
  ) {}

  async eligibility(
    tenantId: string,
    employeeId: string,
    manager: EntityManager = this.dataSource.manager,
  ): Promise<RequestEligibility> {
    const [employee, contract, policy, calendar] = await Promise.all([
      manager.findOne(Employee, {
        where: { id: employeeId, tenantId },
        select: { id: true, createdAt: true, requestEligibilityDays: true },
      }),
      manager.findOne(Contract, {
        where: { employeeId, tenantId },
        select: { id: true, startDate: true },
      }),
      this.settings.get(tenantId, manager),
      tenantCalendarOf(manager, tenantId),
    ]);
    const days =
      employee?.requestEligibilityDays ?? policy.requestEligibilityDays;
    const hireDate = contract?.startDate
      ? toDayKey(contract.startDate)
      : employee
        ? dayKeyInZone(employee.createdAt, calendar.zone)
        : null;
    const availableFrom = hireDate ? addDays(hireDate, days) : null;
    return {
      eligible: !availableFrom || calendar.today >= availableFrom,
      hireDate,
      days,
      availableFrom,
    };
  }

  /** الموظف لم يكمل مهلته بعد التحاقه: لا يقدّم طلباً (الإدارة تقدّم عنه) */
  async assertCanRequest(tenantId: string, employeeId: string): Promise<void> {
    const rule = await this.eligibility(tenantId, employeeId);
    if (rule.eligible) return;
    throw new BadRequestException(
      `لا يمكنك تقديم الطلبات إلا بعد ${rule.days} ${
        rule.days >= 3 && rule.days <= 10 ? 'أيام' : 'يوماً'
      } من التحاقك — يُفتح لك من ${rule.availableFrom}`,
    );
  }

  /** كم يتسع راتب الموظف لخصم السلف والقروض (بلا قرض يُستثنى) */
  async debtCapacity(
    tenantId: string,
    employeeId: string,
    options: { excludeLoanId?: string; manager?: EntityManager } = {},
  ): Promise<DebtCapacity> {
    const manager = options.manager ?? this.dataSource.manager;
    const [policy, salary, loans, advances, decimals] = await Promise.all([
      this.settings.get(tenantId, manager),
      manager.findOne(Salary, { where: { employeeId, tenantId } }),
      manager.find(Loan, {
        where: [
          { employeeId, tenantId, status: LoanStatus.PENDING },
          { employeeId, tenantId, status: LoanStatus.APPROVED },
        ],
      }),
      manager.find(Advance, {
        where: [
          { employeeId, tenantId, status: AdvanceStatus.PENDING },
          { employeeId, tenantId, status: AdvanceStatus.APPROVED },
        ],
      }),
      moneyDecimalsOf(manager, tenantId),
    ]);
    const active = loans
      .filter((l) => l.id !== options.excludeLoanId)
      .filter((l) => loanOutstanding(l).gt(0));
    // ما يُحصَّل مباشرة لا يأخذ من حد الخصم من الراتب
    const loanInstallments = active
      .filter((l) => l.repaymentMethod !== PayoutMethod.DIRECT)
      .reduce((sum, l) => sum.plus(l.monthlyInstallment), new Decimal(0));
    const totalSalary = Number(salary?.totalSalary ?? 0);
    const cap = debtCapOf(
      policy.debtDeductionOf === 'basic'
        ? Number(salary?.basicSalary ?? 0)
        : totalSalary,
      policy.debtDeductionPercent,
      decimals,
    );
    return {
      totalSalary,
      percent: policy.debtDeductionPercent,
      cap,
      loanInstallments: roundMoney(loanInstallments, decimals),
      room: roundMoney(
        Decimal.max(new Decimal(cap).minus(loanInstallments), 0),
        decimals,
      ),
      outstandingLoans: roundMoney(
        active.reduce((sum, l) => sum.plus(loanOutstanding(l)), new Decimal(0)),
        decimals,
      ),
      outstandingAdvances: roundMoney(
        advances.reduce(
          (sum, a) => sum.plus(advanceOutstanding(a)),
          new Decimal(0),
        ),
        decimals,
      ),
    };
  }
}

/**
 * سُلّم المبلغ للموظف، فيُسترد منه. دين اعتُمد قبل حفظ وقت الاعتماد
 * (`approvedAt` فارغ) يُعامل كالمُسلَّم كما كان.
 */
export const isHandedOver = (
  debt: Pick<Loan | Advance, 'isDisbursed' | 'approvedAt'>,
): boolean => debt.isDisbursed || !debt.approvedAt;

/** المتبقي على قرض */
export const loanOutstanding = (
  loan: Pick<Loan, 'totalAmount' | 'paidAmount'>,
): Decimal =>
  Decimal.max(
    new Decimal(loan.totalAmount).minus(loan.paidAmount ?? 0),
    new Decimal(0),
  );

/** المتبقي من سلفة */
export const advanceOutstanding = (
  advance: Pick<Advance, 'amount' | 'repaidAmount'>,
): Decimal =>
  Decimal.max(
    new Decimal(advance.amount).minus(advance.repaidAmount ?? 0),
    new Decimal(0),
  );
