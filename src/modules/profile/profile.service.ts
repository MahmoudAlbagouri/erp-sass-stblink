// src/modules/profile/profile.service.ts

import { Injectable, NotFoundException } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository, In, LessThanOrEqual, MoreThanOrEqual } from 'typeorm';
import { User } from '../users/entities/user.entity';
import { Employee } from '../employees/entities/employee.entity';
import { Contract } from '../contracts/entities/contract.entity';
import { Salary } from '../salaries/entities/salary.entity';
import {
  LeaveAccrualService,
  leaveDays,
} from '../leaves/leave-accrual.service';
import {
  LeaveRequest,
  LeaveType,
  LeaveStatus,
} from '../leaves/entities/leave-request.entity';
import { Advance, AdvanceStatus } from '../advances/entities/advance.entity';
import { Bonus, BonusStatus } from '../bonuses/entities/bonus.entity';
import { Loan, LoanStatus } from '../loans/entities/loan.entity';
import { type CurrentUserData } from '../../common/decorators/current-user.decorator';
import Decimal from 'decimal.js';
import { Settlement } from '../settlements/entities/settlement.entity';
import { attachPayoutStatus } from '../settlements/settlement-payout-status';
import { isPaidOut } from '../../common/utils/payroll-payout.util';
import {
  isHandedOver,
  advanceOutstanding,
  loanOutstanding,
} from '../hr-settings/employment-rules.service';
import {
  dayKeyInZone,
  tenantTimezoneOf,
} from '../../common/utils/timezone.util';
import { calculateDurationDays, dayKeyOf } from '../../common/utils/date.utils';

export interface LeaveAnalysis {
  year: number;
  totalAllowance: number;
  consumedDays: number;
  remaining: number;
  usagePercentage: number;
  breakdown: Partial<Record<LeaveType, number>>;
}

/** كم سلفة وقرضاً يعرضها الملف */
const RECENT_DEBTS = 5;

@Injectable()
export class ProfileService {
  constructor(
    @InjectRepository(User) private userRepo: Repository<User>,
    @InjectRepository(Employee) private employeeRepo: Repository<Employee>,
    @InjectRepository(Contract) private contractRepo: Repository<Contract>,
    @InjectRepository(Salary) private salaryRepo: Repository<Salary>,
    @InjectRepository(LeaveRequest)
    private leaveReqRepo: Repository<LeaveRequest>,
    @InjectRepository(Advance) private advanceRepo: Repository<Advance>,
    @InjectRepository(Loan) private loanRepo: Repository<Loan>,
    @InjectRepository(Bonus) private bonusRepo: Repository<Bonus>,
    @InjectRepository(Settlement)
    private settlementRepo: Repository<Settlement>,
    private readonly accrual: LeaveAccrualService,
  ) {}

  async getMyProfile(user: CurrentUserData) {
    const userData = await this.userRepo.findOne({
      where: { id: user.id },
      relations: ['role'],
    });

    if (!userData) throw new NotFoundException('المستخدم غير موجود');

    const employee = await this.employeeRepo.findOne({
      where: { user: { id: user.id } },
      relations: ['department', 'branch', 'photo', 'manager'],
    });

    if (!employee) {
      return this.buildBasicProfile(userData);
    }

    // جلب البيانات الأساسية
    const [contract, salary] = await Promise.all([
      this.contractRepo.findOne({
        where: { employeeId: employee.id },
      }),
      this.salaryRepo.findOne({
        where: { employeeId: employee.id },
      }),
    ]);

    const currentYear = new Date().getFullYear();

    // ✅ جلب سجل الإجازات الكامل (موافق، معلق، مرفوض)
    const leaveHistory = await this.getLeaveHistory(
      employee.id,
      employee.tenantId,
    );

    const leaveStatsByType = await this.getLeaveStatsByType(
      employee.id,
      currentYear,
    );

    // نفس رصيد صفحة الموظف والتسوية: المكتسب حتى اليوم، لا السقف السنوي كاملاً
    let leaveAnalysis: LeaveAnalysis | null = null;
    if (contract) {
      const { balance, allowance, accrual } = await this.accrual.standing(
        contract,
        new Date(),
      );
      const consumedDays = leaveDays(balance.consumedDays)
        .plus(accrual.consumedAnnualDays)
        .toNumber();
      const remaining = accrual.availableDays.toDecimalPlaces(2).toNumber();
      const total = consumedDays + remaining;
      leaveAnalysis = {
        year: currentYear,
        totalAllowance: allowance,
        consumedDays,
        remaining,
        usagePercentage:
          total > 0 ? Math.round((consumedDays / total) * 100) : 0,
        breakdown: leaveStatsByType,
      };
    }

    // التحليل المالي والإحصائيات
    const financialStats = await this.getFinancialAnalysis(
      employee.id,
      salary?.totalSalary || 0,
    );

    // ✅ جلب القروض والسلف المرفوضة
    const rejectedLoans = await this.getRejectedLoans(employee.id);
    const rejectedAdvances = await this.getRejectedAdvances(employee.id);

    const contractStatus = this.analyzeContractStatus(contract);

    return {
      personal: {
        user: {
          id: userData.id,
          email: userData.email,
          username: userData.username,
          role: userData.role?.name,
          status: userData.status,
          isSuperAdmin: userData.isSuperAdmin,
          joinedAt: userData.created_at,
        },
        employee: {
          id: employee.id,
          fullName: employee.fullName,
          employeeCode: employee.employeeCode,
          jobTitle: employee.jobTitle,
          department: employee.department,
          phone: employee.phone,
          // الالتحاق بداية العقد، وإلا يوم تسجيله في النظام (كالهيكل والمهلة)
          joinDate: contract?.startDate ?? employee.createdAt,
          nationalityType: employee.nationalityType,
          branchName: employee.branch?.name ?? null,
          managerName: employee.manager?.fullName ?? null,
          photo: employee.photo ?? null,
          /** انتهاء وثيقة إقامته/عمله (مسماها من قانون دولة الشركة) */
          iqamaExpiryDate: employee.iqamaExpiryDate ?? null,
        },
      },
      hr: {
        contract: {
          ...contract,
          statusLabel: contractStatus.label,
          isExpiringSoon: contractStatus.isExpiringSoon,
          daysUntilExpiry: contractStatus.daysUntilExpiry,
        },
        leaveBalance: leaveAnalysis,
        leaveHistory: leaveHistory, // ✅ إضافة سجل الإجازات
      },
      financial: {
        salary: salary
          ? {
              basic: salary.basicSalary,
              // ✅ إصلاح مشكلة جمع البدلات (تحويل النصوص إلى أرقام قبل الجمع)
              allowances:
                Number(salary.housingAllowance || 0) +
                Number(salary.transportAllowance || 0) +
                Number(salary.otherAllowances || 0),
              total: salary.totalSalary,
            }
          : null,
        stats: financialStats,
        bonuses: await this.getBonuses(employee),
        settlements: await this.getSettlements(employee),
        rejectedLoans: rejectedLoans, // ✅ إضافة القروض المرفوضة
        rejectedAdvances: rejectedAdvances, // ✅ إضافة السلف المرفوضة
      },
    };
  }

  // ✅ دالة جديدة لجلب سجل الإجازات الكامل
  private async getLeaveHistory(employeeId: string, tenantId: string) {
    const requests = await this.leaveReqRepo.find({
      where: { employeeId, tenantId },
      relations: { leaveType: true },
      order: { createdAt: 'DESC' },
      take: 20, // آخر 20 طلب مثلاً
    });

    return requests.map((req) => ({
      id: req.id,
      type: req.type,
      typeName: req.leaveType?.name ?? null,
      halfDay: req.halfDay,
      minutes: req.minutes,
      startDate: req.startDate,
      endDate: req.endDate,
      status: req.status,
      reason: req.reason,
      createdAt: req.createdAt,
      durationDays:
        Number(req.days) ||
        calculateDurationDays(req.startDate, req.endDate, true),
    }));
  }

  /**
   * مكافآته المعتمدة بتواريخها (المعلّقة والمرفوضة قرار إداري لم يصله). صُرفت إن
   * سُجّل صرفها، أو دخلت مسيراً صُرف لشهرها بعد تسجيلها.
   */
  private async getBonuses({ id: employeeId, tenantId }: Employee) {
    const rows = await this.bonusRepo.find({
      where: {
        employeeId,
        tenantId,
        status: In([BonusStatus.APPROVED, BonusStatus.PAID]),
      },
      order: { payoutDate: 'DESC', createdAt: 'DESC' },
    });
    const items = rows.map((bonus) => {
      const date = dayKeyOf(bonus.payoutDate);
      return {
        id: bonus.id,
        amount: Number(bonus.amount),
        payoutDate: date,
        notes: bonus.notes ?? null,
        isPaid: isPaidOut(bonus) || bonus.status === BonusStatus.PAID,
      };
    });
    return {
      total: items
        .reduce((sum, bonus) => sum.plus(bonus.amount), new Decimal(0))
        .toNumber(),
      items,
    };
  }

  /**
   * بدل إجازاته: `items` ما صُرف مباشرة أو مع مسير، و`pending` ما لم يُصرف بعد
   * بحالته. منفصلان: نسخة أقدم من التطبيق تعرض كل `items` مصروفاً.
   */
  private async getSettlements({ id: employeeId, tenantId }: Employee) {
    const manager = this.settlementRepo.manager;
    const all = await this.settlementRepo.find({
      where: { employeeId, tenantId },
      order: { settlementDate: 'DESC', createdAt: 'DESC' },
    });
    await attachPayoutStatus(manager, tenantId, all);
    const rows = all.filter(isPaidOut);
    const timezone = await tenantTimezoneOf(manager, tenantId);
    const items = rows.map((row) => {
      const paidAt = row.disbursedAt ?? row.paidPayroll?.disbursedAt ?? null;
      return {
        id: row.id,
        type: row.settlementType,
        days: Number(row.unusedLeaveDays),
        amount: Number(row.totalAmount),
        settlementDate: dayKeyOf(row.settlementDate),
        /** يوم الصرف الفعلي بمنطقة الشركة */
        paidOn: paidAt ? dayKeyInZone(paidAt, timezone) : null,
        /** شهر المسير الذي صُرف معه؛ null = صُرف مباشرة */
        payroll: row.paidPayroll
          ? { month: row.paidPayroll.month, year: row.paidPayroll.year }
          : null,
        paymentMethod: row.paidPayroll
          ? null
          : (row.payoutPaymentMethod ?? null),
      };
    });
    const totalOf = (list: { amount: number }[]) =>
      list
        .reduce((sum, item) => sum.plus(item.amount), new Decimal(0))
        .toNumber();
    const pending = all
      .filter((row) => !isPaidOut(row))
      .map((row) => {
        const settlementDate = dayKeyOf(row.settlementDate);
        return {
          id: row.id,
          type: row.settlementType,
          days: Number(row.unusedLeaveDays),
          amount: Number(row.totalAmount),
          settlementDate,
          status: row.payoutStatus,
          /** شهر المسير الذي تُصرف معه؛ null = صرف مباشر */
          payroll: row.duePayroll ?? null,
          /** موعد الصرف المباشر؛ null = مع المسير */
          payoutDate: row.duePayroll
            ? null
            : (row.payoutDate ?? settlementDate),
        };
      });
    return {
      total: totalOf(items),
      items,
      pendingTotal: totalOf(pending),
      pending,
    };
  }

  // ✅ دالة جديدة لجلب القروض المرفوضة
  private async getRejectedLoans(employeeId: string) {
    const loans = await this.loanRepo.find({
      where: {
        employeeId,
        status: LoanStatus.REJECTED,
      },
      order: { createdAt: 'DESC' },
      take: 10,
    });

    return loans.map((l) => ({
      id: l.id,
      totalAmount: l.totalAmount,
      monthlyInstallment: l.monthlyInstallment,
      installmentsCount: l.installmentsCount,
      reason: l.reason,
      rejectedAt: l.createdAt, // يمكن إضافة حقل updatedAt إذا أردت تاريخ الرفض الدقيق
    }));
  }

  // ✅ دالة جديدة لجلب السلف المرفوضة
  private async getRejectedAdvances(employeeId: string) {
    const advances = await this.advanceRepo.find({
      where: {
        employeeId,
        status: AdvanceStatus.REJECTED,
      },
      order: { createdAt: 'DESC' },
      take: 10,
    });

    return advances.map((a) => ({
      id: a.id,
      amount: a.amount,
      reason: a.reason,
      repaymentDate: a.repaymentDate,
      rejectedAt: a.createdAt,
    }));
  }

  private async getLeaveStatsByType(employeeId: string, year: number) {
    const yearStart = new Date(year, 0, 1);
    const yearEnd = new Date(year, 11, 31);

    const requests = await this.leaveReqRepo.find({
      where: {
        employeeId,
        status: LeaveStatus.APPROVED,
        // ✅ أي إجازة تتقاطع مع السنة (كان الشرط يُدخل إجازات السنوات القادمة)
        startDate: LessThanOrEqual(yearEnd),
        endDate: MoreThanOrEqual(yearStart),
      },
    });

    // الثلاثة دائماً (لنسخ الواجهة القديمة)، وغيرها حين يُؤخذ
    const stats: Partial<Record<LeaveType, number>> = {
      [LeaveType.ANNUAL]: 0,
      [LeaveType.UNPAID]: 0,
      [LeaveType.OTHER]: 0,
    };

    requests.forEach((req) => {
      stats[req.type] = (stats[req.type] ?? 0) + Number(req.days);
    });

    return stats;
  }

  private buildBasicProfile(user: User) {
    return {
      personal: {
        user: {
          id: user.id,
          email: user.email,
          username: user.username,
          role: user.role?.name,
          status: user.status,
          isSuperAdmin: user.isSuperAdmin,
          isSystemAdmin: user.isSystemAdmin,
          joinedAt: user.created_at,
        },
        employee: null,
      },
      hr: { contract: null, leaveBalance: null, leaveHistory: [] },
      financial: {
        salary: null,
        stats: { pendingAdvances: 0, pendingLoans: 0, totalDebt: 0 },
        bonuses: { total: 0, items: [] },
        settlements: { total: 0, items: [], pendingTotal: 0, pending: [] },
        rejectedLoans: [],
        rejectedAdvances: [],
      },
    };
  }

  private async getFinancialAnalysis(employeeId: string, totalSalary: number) {
    const activeAdvances = await this.advanceRepo.find({
      where: {
        employeeId,
        status: In([AdvanceStatus.PENDING, AdvanceStatus.APPROVED]),
      },
      order: { createdAt: 'DESC' },
    });

    const activeLoans = await this.loanRepo.find({
      where: {
        employeeId,
        status: In([LoanStatus.PENDING, LoanStatus.APPROVED]),
      },
      order: { createdAt: 'DESC' },
    });

    // عليه ما استلمه ولم يسدده: طلب معلّق أو معتمد لم يُسلَّم ليس ديناً بعد.
    // والمتبقي بما سُدد فعلاً: من المسير أو بالتحصيل المباشر
    const pending: (AdvanceStatus | LoanStatus)[] = [
      AdvanceStatus.PENDING,
      LoanStatus.PENDING,
    ];
    const owed = (row: Advance | Loan) =>
      !pending.includes(row.status) && isHandedOver(row);
    const totalDebt = [
      ...activeAdvances.filter(owed).map(advanceOutstanding),
      ...activeLoans.filter(owed).map(loanOutstanding),
    ]
      .reduce((sum, left) => sum.plus(left), new Decimal(0))
      .toNumber();

    return {
      summary: {
        totalDebt,
        debtToSalaryRatio:
          totalSalary > 0 ? Math.round((totalDebt / totalSalary) * 100) : 0,
        pendingAdvancesCount: activeAdvances.length,
        activeLoansCount: activeLoans.length,
      },
      recentAdvances: activeAdvances.slice(0, RECENT_DEBTS).map((a) => ({
        id: a.id,
        amount: a.amount,
        status: a.status,
        requestedAt: a.createdAt,
        repaymentDate: a.repaymentDate,
        /** استلم المبلغ (المعتمد قبل تسليمه لا يُحسب ديناً) */
        delivered: owed(a),
      })),
      recentLoans: activeLoans.slice(0, RECENT_DEBTS).map((l) => ({
        id: l.id,
        totalAmount: l.totalAmount,
        monthlyInstallment: l.monthlyInstallment,
        installmentsCount: l.installmentsCount,
        remainingAmount: loanOutstanding(l).toNumber(),
        remainingInstallments: Math.max(
          Number(l.installmentsCount) - Number(l.paidInstallments || 0),
          0,
        ),
        status: l.status,
        startDate: l.startDate,
        delivered: owed(l),
      })),
    };
  }

  private analyzeContractStatus(contract: Contract | null) {
    if (!contract || !contract.endDate)
      return {
        label: 'غير محدد',
        isExpiringSoon: false,
        daysUntilExpiry: null,
      };

    const today = new Date();
    const endDate = new Date(contract.endDate);
    const diffTime = endDate.getTime() - today.getTime();
    const diffDays = Math.ceil(diffTime / (1000 * 60 * 60 * 24));

    const isExpiringSoon = diffDays <= 30 && diffDays >= 0;
    let label = 'نشط';
    if (diffDays < 0) label = 'منتهي';
    else if (isExpiringSoon) label = 'يوشك على الانتهاء';

    return { label, isExpiringSoon, daysUntilExpiry: diffDays };
  }
}
