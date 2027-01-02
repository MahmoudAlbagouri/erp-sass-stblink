// src/modules/offboarding/offboarding.service.ts
// إنهاء خدمة موظف كإجراء واحد: آخر يوم عمل وسببه، ثم في يومه (أو فوراً إن مضى):
// الحالة «منتهي الخدمة»، إيقاف حساب الدخول وجلساته، فك ربط جواله، وحذفه من كل
// أجهزة البصمة ومعه قوالبه. المسير يصرف له حتى آخر يوم عمل (جزء الشهر)، وقائمة
// إخلاء الطرف تقول ما بقي: نهاية الخدمة، بدل الإجازة، المسير الأخير، الديون…
import {
  BadRequestException,
  Injectable,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import { Cron } from '@nestjs/schedule';
import { InjectDataSource } from '@nestjs/typeorm';
import { DataSource, EntityManager, IsNull, Not } from 'typeorm';
import { DomainEvents } from '../../common/events/domain-events';
import type { CurrentUserData } from '../../common/types/auth.types';
import { dayKeyOf } from '../../common/utils/date.utils';
import {
  dayKeyInZone,
  tenantCalendarOf,
} from '../../common/utils/timezone.util';
import { BiometricSyncService } from '../attendance/biometric-sync.service';
import { AuthzService } from '../authz/authz.service';
import { revokeUserSessions } from '../auth/auth-sessions';
import { assertEmployeeVisible } from '../branches/branch-scope';
import { Contract } from '../contracts/entities/contract.entity';
import { Employee } from '../employees/entities/employee.entity';
import {
  clearTermination,
  EOS_REASON_FOR,
  TERMINATION_REASON_LABELS,
  type TerminationReason,
} from '../employees/termination-reasons';
import { EndOfService } from '../eos/entities/eos.entity';
import {
  advanceOutstanding,
  isHandedOver,
  loanOutstanding,
} from '../hr-settings/employment-rules.service';
import { Advance, AdvanceStatus } from '../advances/entities/advance.entity';
import { deductionOutstanding } from '../deduction/deduction-due';
import {
  Deduction,
  DeductionStatus,
} from '../deduction/entities/deduction.entity';
import { Loan, LoanStatus } from '../loans/entities/loan.entity';
import { EmployeeCustody } from '../custody/entities/employee-custody.entity';
import {
  LeaveRequest,
  LeaveStatus,
} from '../leaves/entities/leave-request.entity';
import {
  Settlement,
  SettlementType,
} from '../settlements/entities/settlement.entity';
import { User } from '../users/entities/user.entity';
import { UserStatus } from '../../common/enums/user.enums';
import { TerminateEmployeeDto } from './dto/terminate-employee.dto';

/** أبعد آخر يوم عمل يُجدول له */
const MAX_SCHEDULE_DAYS = 366;

export interface TerminationView {
  employeeId: string;
  status: Employee['status'];
  lastWorkingDay: string | null;
  reason: TerminationReason | null;
  reasonLabel: string | null;
  note: string | null;
  keepAccount: boolean;
  /** سُجّل ولم يُنفَّذ بعد (آخر يوم عمل لم يأتِ) */
  scheduled: boolean;
  appliedAt: Date | null;
  decidedAt: Date | null;
  decidedByName: string | null;
  /** سبب نهاية الخدمة المقابل (لمعاينة المكافأة) */
  eosReason: string | null;
}

export type ChecklistKey =
  | 'final_payroll'
  | 'eos'
  | 'leave_settlement'
  | 'debts'
  | 'custody'
  | 'pending_requests'
  | 'account'
  | 'devices';

export interface ChecklistItem {
  key: ChecklistKey;
  label: string;
  done: boolean;
  /** شرح ما بقي (أو ما تم) بلا أرقام وسيطة */
  detail: string | null;
}

export interface OffboardingChecklist {
  termination: TerminationView;
  items: ChecklistItem[];
  /** كل البنود تمت */
  cleared: boolean;
}

@Injectable()
export class OffboardingService {
  private readonly logger = new Logger(OffboardingService.name);

  constructor(
    @InjectDataSource() private readonly dataSource: DataSource,
    private readonly sync: BiometricSyncService,
    private readonly authz: AuthzService,
    private readonly events: DomainEvents,
  ) {}

  // ═══════════════════════════ التسجيل ═══════════════════════════

  /** يسجّل الإنهاء، وينفّذه الآن إن كان آخر يوم عمل اليوم أو قبله */
  async terminate(
    employeeId: string,
    dto: TerminateEmployeeDto,
    user: CurrentUserData,
  ): Promise<TerminationView> {
    const lastWorkingDay = dto.lastWorkingDay.slice(0, 10);
    const { today } = await tenantCalendarOf(
      this.dataSource.manager,
      user.tenantId,
    );
    const actorName = await this.actorName(user.id);

    const outcome = await this.dataSource.transaction(async (manager) => {
      const employee = await this.lockedEmployee(
        manager,
        employeeId,
        user.tenantId,
      );
      if (employee.status === 'terminated') {
        throw new BadRequestException('خدمة هذا الموظف منتهية بالفعل');
      }
      await this.assertDayAllowed(manager, employee, lastWorkingDay, today);

      employee.terminationDate = lastWorkingDay;
      employee.terminationReason = dto.reason;
      employee.terminationNote = dto.note?.trim() || null;
      employee.terminationKeepAccount = dto.keepAccount ?? false;
      employee.terminatedAt = new Date();
      employee.terminatedById = user.id;
      employee.terminatedByName = actorName;
      employee.terminationAppliedAt = null;
      await manager.save(employee);

      const applied =
        lastWorkingDay <= today ? await this.apply(manager, employee) : null;
      return { employee, applied };
    });

    this.afterCommit(outcome.employee, outcome.applied, user.id);
    return viewOf(outcome.employee);
  }

  /**
   * الاستقالة المقبولة تجدول الإنهاء بآخر يوم عمل فيها (داخل معاملة القرار).
   * إنهاء مسجّل قبلها يبقى كما هو.
   */
  async scheduleFromResignation(
    manager: EntityManager,
    args: {
      tenantId: string;
      employeeId: string;
      lastWorkingDay: string | Date;
      note?: string | null;
      actorUserId?: string | null;
    },
  ): Promise<void> {
    const employee = await manager.findOne(Employee, {
      where: { id: args.employeeId, tenantId: args.tenantId },
      lock: { mode: 'pessimistic_write' },
    });
    if (!employee || employee.status === 'terminated') return;
    if (employee.terminationDate) return;
    const lastWorkingDay = dayKeyOf(args.lastWorkingDay);
    employee.terminationDate = lastWorkingDay;
    employee.terminationReason = 'resignation';
    employee.terminationNote = args.note?.trim() || null;
    employee.terminatedAt = new Date();
    employee.terminatedById = args.actorUserId ?? null;
    employee.terminatedByName = await this.actorName(args.actorUserId, manager);
    employee.terminationAppliedAt = null;
    await manager.save(employee);
  }

  /** يلغي إنهاءً مجدولاً لم يُنفَّذ بعد */
  async cancel(
    employeeId: string,
    user: CurrentUserData,
  ): Promise<TerminationView> {
    const employee = await this.dataSource.transaction(async (manager) => {
      const employee = await this.lockedEmployee(
        manager,
        employeeId,
        user.tenantId,
      );
      if (!employee.terminationDate) {
        throw new BadRequestException('لا إنهاء خدمة مسجّل لهذا الموظف');
      }
      if (employee.terminationAppliedAt) {
        throw new BadRequestException(
          'نُفّذ الإنهاء بالفعل: لإعادة الموظف غيّر حالته إلى نشط من ملفه',
        );
      }
      clearTermination(employee);
      return manager.save(employee);
    });
    return viewOf(employee);
  }

  async view(employeeId: string, user: CurrentUserData) {
    const employee = await this.dataSource.getRepository(Employee).findOne({
      where: { id: employeeId, tenantId: user.tenantId },
    });
    if (!employee) throw new NotFoundException('الموظف غير موجود');
    assertEmployeeVisible(employee, 'الموظف غير موجود');
    return employee;
  }

  // ═══════════════════════════ التنفيذ ═══════════════════════════

  /** كل ساعة: من مضى آخر يوم عمل له بتقويم شركته ولم يُنفَّذ إنهاؤه */
  @Cron('0 13 * * * *', { name: 'terminations-due' })
  async applyDue(now = new Date()): Promise<number> {
    const due = await this.dataSource.getRepository(Employee).find({
      where: {
        terminationDate: Not(IsNull()),
        terminationAppliedAt: IsNull(),
        status: Not('terminated'),
      },
      select: { id: true, tenantId: true, terminationDate: true },
    });
    const zones = new Map<string, string>();
    let applied = 0;
    for (const candidate of due) {
      try {
        let zone = zones.get(candidate.tenantId);
        if (!zone) {
          zone = (
            await tenantCalendarOf(this.dataSource.manager, candidate.tenantId)
          ).zone;
          zones.set(candidate.tenantId, zone);
        }
        if (dayKeyOf(candidate.terminationDate!) > dayKeyInZone(now, zone)) {
          continue;
        }
        const outcome = await this.dataSource.transaction(async (manager) => {
          const employee = await manager.findOne(Employee, {
            where: { id: candidate.id },
            lock: { mode: 'pessimistic_write' },
          });
          if (
            !employee ||
            employee.terminationAppliedAt ||
            employee.status === 'terminated' ||
            !employee.terminationDate
          ) {
            return null;
          }
          return { employee, applied: await this.apply(manager, employee) };
        });
        if (outcome) {
          this.afterCommit(outcome.employee, outcome.applied, null);
          applied++;
        }
      } catch (error) {
        this.logger.error(
          `Failed to apply termination of employee ${candidate.id}`,
          error instanceof Error ? error.stack : String(error),
        );
      }
    }
    return applied;
  }

  /** الآثار داخل المعاملة؛ ما بعد الـ commit (مسح الصلاحيات والأحداث) في afterCommit */
  private async apply(
    manager: EntityManager,
    employee: Employee,
  ): Promise<{ userId: string | null; devices: number }> {
    employee.status = 'terminated';
    employee.terminationAppliedAt = new Date();
    employee.mobilePunchEnabled = false;
    employee.mobileDeviceId = null;
    employee.mobileDeviceName = null;
    employee.mobileDeviceBoundAt = null;
    await manager.save(employee);

    const [row] = await manager.query<{ userId: string | null }[]>(
      `SELECT "user_id" AS "userId" FROM employees WHERE "id" = $1`,
      [employee.id],
    );
    const userId = row?.userId ?? null;
    if (userId && !employee.terminationKeepAccount) {
      await manager.update(
        User,
        { id: userId },
        { status: UserStatus.INACTIVE },
      );
      await revokeUserSessions(manager, userId);
    }
    const devices = await this.sync.queueRemoval(employee, manager);
    return { userId, devices };
  }

  private afterCommit(
    employee: Employee,
    applied: { userId: string | null; devices: number } | null,
    actorUserId: string | null,
  ): void {
    const base = {
      tenantId: employee.tenantId,
      actorUserId,
      employeeId: employee.id,
      lastWorkingDay: employee.terminationDate!,
      reason: employee.terminationReason ?? 'other',
    };
    if (!applied) {
      this.events.emit('employee.termination_scheduled', base);
      return;
    }
    if (applied.userId) this.authz.invalidateUserSessions(applied.userId);
    this.events.emit('employee.terminated', {
      ...base,
      userId: applied.userId,
      devices: applied.devices,
    });
  }

  // ═══════════════════════════ إخلاء الطرف ═══════════════════════════

  /** ما تم وما بقي في إنهاء خدمة الموظف */
  async checklist(
    employeeId: string,
    user: CurrentUserData,
  ): Promise<OffboardingChecklist> {
    const employee = await this.view(employeeId, user);
    const termination = viewOf(employee);
    if (!employee.terminationDate) {
      return { termination, items: [], cleared: false };
    }
    const manager = this.dataSource.manager;
    const tenantId = user.tenantId;
    const lastDay = dayKeyOf(employee.terminationDate);
    const [year, month] = lastDay.split('-').map(Number);

    const [finalItem] = await manager.query<
      { isDisbursed: boolean; paidTo: string | null }[]
    >(
      `SELECT p."is_disbursed" AS "isDisbursed", i."paid_to" AS "paidTo"
         FROM payroll_items i JOIN payrolls p ON p."id" = i."payroll_id"
        WHERE i."employee_id" = $1 AND p."tenant_id" = $2
          AND p."year" = $3 AND p."month" = $4
        ORDER BY p."generatedAt" DESC LIMIT 1`,
      [employee.id, tenantId, year, month],
    );
    const eos = await manager.findOne(EndOfService, {
      where: { employeeId: employee.id, tenantId },
      order: { terminationDate: 'DESC' },
    });
    const settlement = await manager.findOne(Settlement, {
      where: { employeeId: employee.id, tenantId },
      order: { settlementDate: 'DESC' },
    });
    const [
      loans,
      advances,
      deductions,
      pendingLeaves,
      pendingAdvances,
      pendingLoans,
    ] = await Promise.all([
      manager.find(Loan, {
        where: {
          employeeId: employee.id,
          tenantId,
          status: LoanStatus.APPROVED,
        },
      }),
      manager.find(Advance, {
        where: {
          employeeId: employee.id,
          tenantId,
          status: AdvanceStatus.APPROVED,
        },
      }),
      manager.find(Deduction, {
        where: {
          employeeId: employee.id,
          tenantId,
          status: DeductionStatus.ACTIVE,
        },
      }),
      manager.count(LeaveRequest, {
        where: {
          employeeId: employee.id,
          tenantId,
          status: LeaveStatus.PENDING,
        },
      }),
      manager.count(Advance, {
        where: {
          employeeId: employee.id,
          tenantId,
          status: AdvanceStatus.PENDING,
        },
      }),
      manager.count(Loan, {
        where: {
          employeeId: employee.id,
          tenantId,
          status: LoanStatus.PENDING,
        },
      }),
    ]);
    const debt = [
      ...loans.filter(isHandedOver).map((l) => loanOutstanding(l)),
      ...advances.filter(isHandedOver).map((a) => advanceOutstanding(a)),
      // خصم لم يتسع له راتبه الأخير لا مسير بعده يخصمه
      ...deductions.map((d) => deductionOutstanding(d)),
    ].reduce((sum, value) => sum + Number(value), 0);
    const pending = pendingLeaves + pendingAdvances + pendingLoans;
    const openCustody = await manager.count(EmployeeCustody, {
      where: { tenantId, employeeId: employee.id, status: 'issued' },
    });

    const [account] = await manager.query<{ status: UserStatus | null }[]>(
      `SELECT u."status" FROM employees e
         LEFT JOIN users u ON u."id" = e."user_id"
        WHERE e."id" = $1`,
      [employee.id],
    );
    const [devices] = await manager.query<{ open: number }[]>(
      `SELECT COUNT(*)::int AS "open" FROM device_commands
        WHERE "tenantId" = $1 AND NOT "isExecuted" AND "command" LIKE $2`,
      [tenantId, `DATA DELETE USERINFO PIN=${pinOf(employee)}`],
    );

    const eosDone =
      !!eos &&
      dayKeyOf(eos.terminationDate) >= dayKeyOf(employee.terminationDate);
    const settlementDone =
      !!settlement &&
      settlement.settlementType === SettlementType.FULL &&
      dayKeyOf(settlement.settlementDate) >= lastDay;

    const items: ChecklistItem[] = [
      {
        key: 'final_payroll',
        label: 'المسير الأخير (حتى آخر يوم عمل)',
        done: !!finalItem?.isDisbursed,
        detail: !finalItem
          ? `لم يُعدّ مسير ${String(month).padStart(2, '0')}/${year} بعد`
          : finalItem.isDisbursed
            ? 'صُرف'
            : 'أُعدّ ولم يُصرف بعد',
      },
      {
        key: 'eos',
        label: 'مكافأة نهاية الخدمة',
        done: eosDone,
        detail: eosDone ? 'سُجّلت' : 'لم تُسجَّل بعد',
      },
      {
        key: 'leave_settlement',
        label: 'بدل رصيد الإجازة (تسوية كاملة)',
        done: settlementDone,
        detail: settlementDone ? 'سُوّي' : 'لم يُسوَّ بعد',
      },
      {
        key: 'debts',
        label: 'السلف والقروض والخصومات',
        done: debt <= 0,
        detail: debt > 0 ? 'عليه رصيد لم يُسدَّد' : 'لا رصيد عليه',
      },
      {
        key: 'custody',
        label: 'العهد',
        done: openCustody === 0,
        detail: openCustody
          ? `${openCustody} عهدة لم تُسلَّم بعد`
          : 'لا عهد عليه',
      },
      {
        key: 'pending_requests',
        label: 'طلبات معلّقة',
        done: pending === 0,
        detail: pending ? `${pending} طلب ينتظر قراراً` : null,
      },
      {
        key: 'account',
        label: 'حساب الدخول',
        done:
          !account?.status ||
          account.status !== UserStatus.ACTIVE ||
          employee.terminationKeepAccount,
        detail: !account?.status
          ? 'لا حساب له'
          : account.status === UserStatus.ACTIVE
            ? employee.terminationKeepAccount
              ? 'يبقى نشطاً بقرار الإدارة'
              : 'يُوقف عند تنفيذ الإنهاء'
            : 'موقوف',
      },
      {
        key: 'devices',
        label: 'الحذف من أجهزة البصمة',
        done: !!employee.terminationAppliedAt && (devices?.open ?? 0) === 0,
        detail: !employee.terminationAppliedAt
          ? 'يُحذف عند تنفيذ الإنهاء'
          : devices?.open
            ? 'بانتظار اتصال الأجهزة'
            : 'تم',
      },
    ];
    return { termination, items, cleared: items.every((i) => i.done) };
  }

  // ═══════════════════════════ مساعدات ═══════════════════════════

  private async lockedEmployee(
    manager: EntityManager,
    employeeId: string,
    tenantId: string,
  ): Promise<Employee> {
    const employee = await manager.findOne(Employee, {
      where: { id: employeeId, tenantId },
      lock: { mode: 'pessimistic_write' },
    });
    if (!employee) throw new NotFoundException('الموظف غير موجود');
    assertEmployeeVisible(employee, 'الموظف غير موجود');
    return employee;
  }

  /**
   * آخر يوم عمل لا يسبق التحاقه، ولا يبعد أكثر من سنة، ولا يسبق آخر يوم صُرف
   * راتبه في مسير مؤكَّد (وإلا صُرف له ما لم يعمله دون أثر).
   */
  private async assertDayAllowed(
    manager: EntityManager,
    employee: Employee,
    lastWorkingDay: string,
    today: string,
  ): Promise<void> {
    const contract = await manager.findOne(Contract, {
      where: { employeeId: employee.id },
      select: { id: true, startDate: true },
    });
    const start = contract?.startDate
      ? dayKeyOf(contract.startDate)
      : dayKeyOf(employee.createdAt);
    if (lastWorkingDay < start) {
      throw new BadRequestException(`آخر يوم عمل لا يسبق التحاقه (${start})`);
    }
    const limit = new Date(`${today}T00:00:00Z`);
    limit.setUTCDate(limit.getUTCDate() + MAX_SCHEDULE_DAYS);
    if (lastWorkingDay > limit.toISOString().slice(0, 10)) {
      throw new BadRequestException('آخر يوم عمل أبعد من سنة');
    }
    const [paid] = await manager.query<{ paidTo: string }[]>(
      `SELECT COALESCE(i."paid_to",
                (make_date(p."year", p."month", 1) + interval '1 month - 1 day')::date
              )::text AS "paidTo"
         FROM payroll_items i JOIN payrolls p ON p."id" = i."payroll_id"
        WHERE i."employee_id" = $1 AND p."tenant_id" = $2 AND p."is_disbursed"
        ORDER BY 1 DESC LIMIT 1`,
      [employee.id, employee.tenantId],
    );
    if (paid && lastWorkingDay < paid.paidTo.slice(0, 10)) {
      throw new BadRequestException(
        `صُرف له راتب حتى ${paid.paidTo.slice(0, 10)} في مسير مؤكَّد: آخر يوم عمل لا يسبقه`,
      );
    }
  }

  private async actorName(
    userId: string | null | undefined,
    manager: EntityManager = this.dataSource.manager,
  ): Promise<string | null> {
    if (!userId) return null;
    const [row] = await manager.query<{ name: string }[]>(
      `SELECT COALESCE(e."fullName", u."username") AS "name"
         FROM users u
         LEFT JOIN employees e ON e."user_id" = u."id" AND e."deletedAt" IS NULL
        WHERE u."id" = $1`,
      [userId],
    );
    return row?.name ?? null;
  }
}

function pinOf(employee: Employee): string {
  return employee.attendancePin?.trim() || employee.employeeCode;
}

function viewOf(employee: Employee): TerminationView {
  const reason = employee.terminationReason ?? null;
  return {
    employeeId: employee.id,
    status: employee.status,
    lastWorkingDay: employee.terminationDate
      ? dayKeyOf(employee.terminationDate)
      : null,
    reason,
    reasonLabel: reason ? TERMINATION_REASON_LABELS[reason] : null,
    note: employee.terminationNote ?? null,
    keepAccount: employee.terminationKeepAccount ?? false,
    scheduled: !!employee.terminationDate && !employee.terminationAppliedAt,
    appliedAt: employee.terminationAppliedAt ?? null,
    decidedAt: employee.terminatedAt ?? null,
    decidedByName: employee.terminatedByName ?? null,
    eosReason: reason ? EOS_REASON_FOR[reason] : null,
  };
}
