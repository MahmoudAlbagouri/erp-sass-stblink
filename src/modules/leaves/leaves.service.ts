// src/modules/leaves/leaves.service.ts
import {
  Injectable,
  NotFoundException,
  BadRequestException,
} from '@nestjs/common';
import { assertStatusTransition } from '../../common/utils/status-transition.util';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import {
  scopedEmployeeWhere,
  assertEmployeeInTeam,
} from '../branches/branch-scope';
import { attachDeletedEmployees } from '../employees/deleted-employees';
import {
  LeaveRequest,
  LeaveStatus,
  LeaveType,
} from './entities/leave-request.entity';
import { LeaveBalance } from './entities/leave-balance.entity';
import {
  LeaveBalanceHistory,
  LeaveBalanceAction,
} from './entities/leave-balance-history.entity';
import { CreateLeaveDto } from './dto/create-leave.dto';
import { SetLeaveBalanceDto } from './dto/set-leave-balance.dto';
import { ContractsService } from '../contracts/contracts.service';
import {
  fullBalanceView,
  type FullLeaveBalanceView,
  LeaveAccrualService,
} from './leave-accrual.service';
import { dayKeyOf } from '../../common/utils/date.utils';
import { DomainEvents } from '../../common/events/domain-events';
import type { CurrentUserData } from '../../common/types/auth.types';
import { PERMS } from '../../common/constants/permissions';
import { toDayKey } from '../attendance/attendance-days';
import { actorOf, ApprovalsService } from '../approvals/approvals.service';
import { lockRequest } from '../approvals/request-lock';
import { DelegationsService } from '../approvals/delegations.service';
import type { DecideLeaveDto } from '../approvals/dto/approvals.dto';
import { FilesService } from '../files/files.service';
import { EmploymentRulesService } from '../hr-settings/employment-rules.service';
import { ANNUAL_BALANCE_KINDS } from '../../common/constants/labor';
import { Employee } from '../employees/entities/employee.entity';
import type { CompanyLeaveType } from './entities/leave-type.entity';
import { LeaveAllowanceService } from './leave-allowance.service';
import { LeaveTypesService } from './leave-types.service';
import { LeaveBookingService, type LeaveQuote } from './leave-booking.service';

/** الطلب كما تعرضه القوائم: الموظف والبديل والمرفقات (بروابط موقَّعة) ونوعه */
const LEAVE_RELATIONS = ['employee', 'substitute', 'attachments', 'leaveType'];

// ✅ شكل بيانات كل طلب إجازة داخل ملخص صفحة الموظف
export interface EmployeeLeaveRequestSummary {
  id: string;
  startDate: Date;
  endDate: Date;
  type: LeaveType;
  /** اسم نوع الشركة (مرضية، زواج…) */
  typeName: string;
  status: LeaveStatus;
  days: number; // عدد أيام هذا الطلب تحديداً (المعدودة: أيام العمل، نصف يوم…)
  halfDay: string | null;
  minutes: number | null;
  reason?: string;
}

// ✅ الشكل الكامل لملخص إجازات الموظف (يُستخدم في صفحة تفاصيل الموظف)
export interface EmployeeLeaveSummaryResult {
  totalAllowance: number; // السقف السنوي للاستحقاق
  carriedOverDays: number; // المرحّل من سنة سابقة
  earnedDays: number; // المكتسب حتى الآن هذه السنة
  consumedAnnualDays: number; // ✅ عدد أيام الإجازة الفعلي (المستهلك من الإجازات السنوية الموافق عليها)
  availableDays: number; // ✅ عدد الأيام المتبقية له
  allowedRequestLimit: number; // الحد الأقصى المسموح به شاملاً هامش الائتمان
  /** آخر يوم حُسب له استحقاق (YYYY-MM-DD): اليوم، أو نهاية العقد إن انتهى */
  accruedUntil: string;
  /** انتهى العقد ولم يُجدَّد: الاستحقاق متوقف عند نهايته */
  contractEnded: boolean;
  /** أيام فوق حد الترحيل: لا تُطلب إجازةً، وتُصرف في التسوية الكاملة */
  heldDays: number;
  /** الرصيد كله سنةً سنة، ومجموعه (المتاح + ما فوق حد الترحيل) */
  full: FullLeaveBalanceView;
  requests: EmployeeLeaveRequestSummary[]; // ✅ عدد أيام كل إجازة طلبها
}

@Injectable()
export class LeavesService {
  constructor(
    @InjectRepository(LeaveRequest)
    private readonly repo: Repository<LeaveRequest>,
    @InjectRepository(LeaveBalance)
    private readonly balanceRepo: Repository<LeaveBalance>,
    @InjectRepository(LeaveBalanceHistory)
    private readonly historyRepo: Repository<LeaveBalanceHistory>,
    private readonly contractsService: ContractsService,
    private readonly accrualService: LeaveAccrualService,
    private readonly events: DomainEvents,
    private readonly approvals: ApprovalsService,
    private readonly delegations: DelegationsService,
    private readonly files: FilesService,
    private readonly rules: EmploymentRulesService,
    private readonly types: LeaveTypesService,
    private readonly booking: LeaveBookingService,
    private readonly allowance: LeaveAllowanceService,
  ) {}

  async getAccrualDetails(employeeId: string, tenantId: string) {
    const contract = await this.contractsService.getByEmployeeId(
      employeeId,
      tenantId,
    );
    if (!contract) throw new NotFoundException('لا يوجد عقد نشط لهذا الموظف');

    const standing = await this.accrualService.standing(contract, new Date());
    const { balance, allowance, accrual, accruedUntil, contractEnded } =
      standing;
    const full = await this.accrualService.fullBalance(contract, standing);

    const allowedRequestLimit = this.accrualService.getAllowedRequestLimit(
      accrual,
      allowance,
    );

    // ✅ إضافة totalAllowance للنتيجة (كان ناقصاً) — تغيير غير كاسر لأي مستهلك حالي
    return {
      ...accrual,
      allowedRequestLimit,
      totalAllowance: allowance,
      /** أيام سُوّيت نقداً من هذه الدورة */
      settledDays: balance.consumedDays,
      accruedUntil: dayKeyOf(accruedUntil),
      contractEnded,
      heldDays: full.heldDays.toNumber(),
      full: fullBalanceView(full),
    };
  }

  /**
   * ✅ ملخص إجازات الموظف لصفحة "تفاصيل الموظف":
   * - عدد أيام الإجازة الفعلي (المستهلك من رصيد الإجازة السنوية)
   * - عدد أيام كل إجازة طلبها الموظف (لكل الأنواع: سنوية / بدون راتب / أخرى)
   * - عدد الأيام المتبقية له
   */
  async getEmployeeLeaveSummary(
    employeeId: string,
    tenantId: string,
  ): Promise<EmployeeLeaveSummaryResult> {
    const accrual = await this.getAccrualDetails(employeeId, tenantId);

    const leaveRequests = await this.repo.find({
      where: { employeeId, tenantId },
      relations: { leaveType: true },
      order: { startDate: 'DESC' },
    });

    const requests: EmployeeLeaveRequestSummary[] = leaveRequests.map((r) => ({
      id: r.id,
      startDate: r.startDate,
      endDate: r.endDate,
      type: r.type,
      typeName: r.leaveType?.name ?? r.type,
      status: r.status,
      days: Number(r.days),
      halfDay: r.halfDay,
      minutes: r.minutes,
      reason: r.reason,
    }));

    return {
      totalAllowance: accrual.totalAllowance,
      carriedOverDays: accrual.carriedOverDays.toNumber
        ? accrual.carriedOverDays.toNumber()
        : Number(accrual.carriedOverDays),
      earnedDays: accrual.earnedDays.toNumber
        ? accrual.earnedDays.toNumber()
        : Number(accrual.earnedDays),
      consumedAnnualDays: accrual.consumedAnnualDays,
      availableDays: accrual.availableDays.toNumber
        ? accrual.availableDays.toNumber()
        : Number(accrual.availableDays),
      allowedRequestLimit: accrual.allowedRequestLimit.toNumber
        ? accrual.allowedRequestLimit.toNumber()
        : Number(accrual.allowedRequestLimit),
      accruedUntil: accrual.accruedUntil,
      contractEnded: accrual.contractEnded,
      heldDays: accrual.heldDays,
      full: accrual.full,
      requests,
    };
  }

  private async checkDateOverlap(
    employeeId: string,
    startDate: Date,
    endDate: Date,
  ) {
    const overlapping = await this.repo
      .createQueryBuilder('l')
      .where('l.employeeId = :employeeId', { employeeId })
      .andWhere('l.status IN (:...statuses)', {
        statuses: [LeaveStatus.APPROVED, LeaveStatus.PENDING],
      })
      .andWhere('l.startDate <= :endDate', { endDate })
      .andWhere('l.endDate >= :startDate', { startDate })
      .getOne();

    if (overlapping) {
      const statusText =
        overlapping.status === LeaveStatus.APPROVED
          ? 'موافقة'
          : 'معلقة بانتظار الموافقة';
      const start = new Date(overlapping.startDate).toISOString().split('T')[0];
      const end = new Date(overlapping.endDate).toISOString().split('T')[0];
      throw new BadRequestException(
        `لا يمكن تقديم الطلب: يوجد تداخل في التواريخ مع إجازة ${statusText} (${start} إلى ${end})`,
      );
    }
  }

  /**
   * طلب إجازة: من الموظف لنفسه (`self`) بعد مهلته من التحاقه، أو من الإدارة له
   * ومعه البديل إن اختارته.
   */
  async create(
    dto: CreateLeaveDto,
    employeeId: string,
    user: CurrentUserData,
    options: { self?: boolean } = {},
  ) {
    const { tenantId } = user;
    const {
      attachmentFileIds = [],
      substitute,
      leaveTypeId,
      type: typeCode,
      halfDay,
      fromTime,
      toTime,
      ...fields
    } = dto;
    if (options.self) await this.rules.assertCanRequest(tenantId, employeeId);
    const leaveType = await this.types.resolve(tenantId, {
      leaveTypeId,
      type: typeCode,
    });
    if (options.self && !leaveType.selfService) {
      throw new BadRequestException(
        `إجازة ${leaveType.name} تسجّلها الإدارة — راجع الموارد البشرية`,
      );
    }
    const start = new Date(dto.startDate);
    const end = new Date(dto.endDate);
    if (end < start)
      throw new BadRequestException(
        'تاريخ النهاية يجب أن يكون بعد تاريخ البداية',
      );

    await this.checkDateOverlap(employeeId, start, end);
    const contract = await this.contractsService.getByEmployeeId(
      employeeId,
      tenantId,
    );
    const quote = await this.quoteFor(
      {
        tenantId,
        employeeId,
        leaveType,
        start: toDayKey(start),
        end: toDayKey(end),
        halfDay: halfDay ?? null,
        fromTime: fromTime ? new Date(fromTime) : null,
        toTime: toTime ? new Date(toTime) : null,
        serviceStart: contract ? toDayKey(contract.startDate) : null,
      },
      { self: options.self, attachments: attachmentFileIds.length },
    );
    const diffDays = quote.days;

    if (ANNUAL_BALANCE_KINDS.includes(leaveType.kind)) {
      if (!contract)
        throw new BadRequestException(
          'لا يمكن حساب رصيد الإجازات: لا يوجد عقد نشط لهذا الموظف',
        );
      const { allowance, accrual, accruedUntil, contractEnded } =
        await this.accrualService.standing(contract, start);

      const allowedLimit = this.accrualService.getAllowedRequestLimit(
        accrual,
        allowance,
      );
      if (allowedLimit.lessThan(diffDays)) {
        throw new BadRequestException(
          `رصيد الإجازات غير كافٍ. الرصيد المكتسب فعلياً: ${accrual.availableDays.toFixed(2)} يوم، الحد الأقصى المسموح به شاملاً الهامش الائتماني: ${allowedLimit.toFixed(2)} يوم، المطلوب: ${diffDays} يوم${
            contractEnded
              ? ` — ينتهي العقد في ${dayKeyOf(accruedUntil)} والرصيد محسوب حتى نهايته: جدّد العقد ليكتمل`
              : ''
          }`,
        );
      }
    }

    // البديل يختاره من يعتمد: طلب الموظف لنفسه لا يمنح أحداً شيئاً
    const resolved =
      substitute && !options.self
        ? await this.delegations.resolve(
            user,
            employeeId,
            { from: toDayKey(start), to: toDayKey(end) },
            substitute,
          )
        : null;

    const leave = this.repo.create({
      ...fields,
      type: leaveType.kind,
      leaveTypeId: leaveType.id,
      days: quote.days,
      payPlan: quote.segments,
      halfDay: halfDay ?? null,
      fromTime: fromTime ? new Date(fromTime) : null,
      toTime: toTime ? new Date(toTime) : null,
      minutes: quote.minutes,
      startDate: start,
      endDate: end,
      employeeId,
      tenantId,
      status: LeaveStatus.PENDING,
      attachments: await this.files.resolve(attachmentFileIds, tenantId),
      substituteEmployeeId: resolved?.employeeId ?? null,
      substituteMode: resolved?.mode ?? null,
      substitutePermissions: resolved?.permissions ?? null,
    });
    const saved = await this.repo.save(leave);
    await this.approvals.open(
      { tenantId, type: 'leave', requestId: saved.id, employeeId },
      user.id,
    );
    this.events.emit('leave.requested', {
      tenantId,
      actorUserId: user.id,
      leaveId: saved.id,
      employeeId,
      leaveType: saved.type,
      leaveTypeName: leaveType.name,
      startDate: dto.startDate,
      endDate: dto.endDate,
    });
    return saved;
  }

  /** حساب الطلب بنوعه: أيامه وحدوده وأجر كل يوم (LeaveBookingService) */
  private async quoteFor(
    ask: {
      tenantId: string;
      employeeId: string;
      leaveType: CompanyLeaveType;
      start: string;
      end: string;
      halfDay: LeaveRequest['halfDay'];
      fromTime: Date | null;
      toTime: Date | null;
      serviceStart: string | null;
    },
    options: {
      self?: boolean;
      attachments?: number;
      excludeId?: string;
      approvedOnly?: boolean;
    } = {},
  ): Promise<LeaveQuote> {
    const manager = this.repo.manager;
    const employee = await manager.findOne(Employee, {
      where: { id: ask.employeeId, tenantId: ask.tenantId },
      select: { id: true, shiftId: true },
      relations: { shift: true },
    });
    if (!employee) throw new NotFoundException('الموظف غير موجود');
    return this.booking.quote(
      {
        tenantId: ask.tenantId,
        employee,
        type: ask.leaveType,
        start: ask.start,
        end: ask.end,
        halfDay: ask.halfDay,
        fromTime: ask.fromTime,
        toTime: ask.toTime,
        serviceStart: ask.serviceStart,
        ...options,
      },
      manager,
    );
  }

  // ✅ تحديث findAll لجلب بيانات الموظف
  async findAll(tenantId: string) {
    const rows = await this.repo.find({
      where: { tenantId, ...scopedEmployeeWhere() },
      relations: LEAVE_RELATIONS,
      order: { createdAt: 'DESC' },
    });
    return attachDeletedEmployees(this.repo.manager, tenantId, rows);
  }

  // ✅ إضافة findOne المفقودة للتصدير الفردي
  async findOne(id: string, tenantId: string) {
    const leave = await this.repo.findOne({
      where: { id, tenantId },
      relations: LEAVE_RELATIONS,
    });
    if (!leave) throw new NotFoundException('طلب الإجازة غير موجود');
    await attachDeletedEmployees(this.repo.manager, tenantId, [leave]);
    assertEmployeeInTeam(leave.employeeId, 'طلب الإجازة غير موجود');
    return leave;
  }

  /**
   * اعتماد أو رفض طلب معلّق، أو إلغاء اعتماد (الرصيد يُحسب من الإجازات المعتمدة
   * فيعود تلقائياً). المرفوض لا يُعتمد بعد ذلك — يُقدَّم طلب جديد.
   *
   * مع الاعتماد يُختار البديل (`substitute`): يسري تفويض صلاحياته بتاريخ الإجازة
   * وينتهي بها. في الدورة المتتابعة يبقى الطلب معلّقاً حتى آخر خطوة.
   */
  async updateStatus(
    id: string,
    dto: DecideLeaveDto,
    user: CurrentUserData,
  ): Promise<LeaveRequest> {
    const { tenantId } = user;
    const status = dto.status as LeaveStatus;
    const leave = await this.repo.findOne({ where: { id, tenantId } });
    if (!leave) throw new NotFoundException('طلب الإجازة غير موجود في مؤسستك');
    assertEmployeeInTeam(leave.employeeId, 'طلب الإجازة غير موجود في مؤسستك');
    assertStatusTransition(
      leave.status,
      status,
      {
        [LeaveStatus.PENDING]: [LeaveStatus.APPROVED, LeaveStatus.REJECTED],
        [LeaveStatus.APPROVED]: [LeaveStatus.REJECTED],
      },
      {
        [LeaveStatus.PENDING]: 'معلّق',
        [LeaveStatus.APPROVED]: 'معتمد',
        [LeaveStatus.REJECTED]: 'مرفوض',
      },
    );

    const period = {
      from: toDayKey(leave.startDate),
      to: toDayKey(leave.endDate),
    };
    // البديل يُتحقق منه قبل تسجيل القرار: قرار بلا بديله لا يُحفظ نصفه
    const chosen =
      dto.substitute !== undefined
        ? dto.substitute
        : leave.substituteEmployeeId
          ? {
              employeeId: leave.substituteEmployeeId,
              mode: leave.substituteMode ?? 'none',
              permissions: leave.substitutePermissions ?? [],
            }
          : null;
    const substitute =
      status === LeaveStatus.APPROVED && chosen
        ? await this.delegations.resolve(user, leave.employeeId, period, chosen)
        : null;

    const ref = {
      tenantId,
      type: 'leave' as const,
      requestId: leave.id,
      employeeId: leave.employeeId,
    };
    await this.approvals.assertMayDecide(
      ref,
      actorOf(user),
      PERMS.LEAVE_APPROVE.name,
    );
    // الاعتماد يعيد حساب الطلب بما اعتُمد قبله: أيامه وأجره كما هي يوم اعتماده
    if (status === LeaveStatus.APPROVED && leave.leaveTypeId) {
      await this.requote(leave, tenantId);
    }
    const consumption =
      status === LeaveStatus.APPROVED &&
      ANNUAL_BALANCE_KINDS.includes(leave.type)
        ? await this.consumptionOf(leave, tenantId)
        : null;

    const before = leave.status;
    const { final, saved } = await this.repo.manager.transaction(
      async (manager) => {
        await lockRequest(manager, LeaveRequest, {
          id,
          tenantId,
          status: before,
        });
        const outcome = await this.approvals.decide(
          ref,
          actorOf(user),
          PERMS.LEAVE_APPROVE.name,
          {
            status: dto.status,
            notes: dto.notes,
            reasonCode: dto.reasonCode,
            reopen: before === LeaveStatus.APPROVED,
          },
          manager,
        );
        if (status === LeaveStatus.APPROVED) {
          leave.substituteEmployeeId = substitute?.employeeId ?? null;
          leave.substituteMode = substitute?.mode ?? null;
          leave.substitutePermissions = substitute?.permissions ?? null;
        }
        if (outcome.final) {
          leave.status = status;
          if (consumption) await manager.save(consumption);
        }
        const row = await manager.save(leave);
        if (outcome.final && status === LeaveStatus.APPROVED && substitute) {
          await this.delegations.grant(
            {
              tenantId,
              fromEmployeeId: leave.employeeId,
              leaveRequestId: leave.id,
              startDate: period.from,
              endDate: period.to,
              substitute,
              grantedById: user.id,
              grantedByName: null,
            },
            manager,
          );
        } else if (outcome.final && status === LeaveStatus.REJECTED) {
          await this.delegations.revokeForLeave(
            tenantId,
            leave.id,
            user.id,
            manager,
          );
        }
        return { final: outcome.final, saved: row };
      },
    );

    // الأحداث بعد الـ commit: لا إشعار بقرار أُلغيت معاملته
    if (!final) {
      this.events.emit('request.step_approved', {
        tenantId,
        actorUserId: user.id,
        type: 'leave',
        requestId: leave.id,
        employeeId: leave.employeeId,
      });
      return saved;
    }
    if (status === LeaveStatus.APPROVED && substitute) {
      this.events.emit('leave.substitute_assigned', {
        tenantId,
        actorUserId: user.id,
        leaveId: leave.id,
        employeeId: leave.employeeId,
        substituteEmployeeId: substitute.employeeId,
        mode: substitute.mode,
        startDate: leave.startDate,
        endDate: leave.endDate,
      });
    }
    this.events.emit('leave.decided', {
      tenantId,
      actorUserId: user.id,
      leaveId: saved.id,
      employeeId: saved.employeeId,
      status,
      leaveType: saved.type,
      leaveTypeName: (
        await this.types.findOne(tenantId, saved.leaveTypeId!).catch(() => null)
      )?.name,
      startDate: saved.startDate,
      endDate: saved.endDate,
    });
    return saved;
  }

  async setBalance(dto: SetLeaveBalanceDto, tenantId: string) {
    const contract = await this.contractsService.getByEmployeeId(
      dto.employeeId,
      tenantId,
    );
    const existing = await this.balanceRepo.findOne({
      where: { employeeId: dto.employeeId, year: dto.year, tenantId },
    });
    if (!contract) {
      // بلا عقد بعد: يُحفظ السقف لسنته
      const balance =
        existing ??
        this.balanceRepo.create({
          employeeId: dto.employeeId,
          year: dto.year,
          tenantId,
          accrualStartDate: new Date(),
        });
      balance.totalAllowance = dto.amount;
      return await this.balanceRepo.save(balance);
    }
    // الدورة المفتوحة تمتد بين سنتين ميلاديتين: سقف السنة الحالية سقفها هي
    const open = await this.accrualService.openCycle(contract);
    const target = dto.year >= open.year ? open : existing;
    if (!target) {
      throw new BadRequestException(
        `لا رصيد مسجّل لسنة ${dto.year}: دورة الموظف الحالية بدأت في ${open.year}`,
      );
    }
    if (!target.id) {
      target.totalAllowance = dto.amount;
      await this.balanceRepo.save(target);
    }
    // سقف الدورة كلها يُسجَّل في سجل بدل الإجازة من بدايتها
    const cycles = await this.balanceRepo.find({
      where: { employeeId: dto.employeeId, tenantId },
      order: { accrualStartDate: 'ASC' },
    });
    const from = dayKeyOf(target.accrualStartDate ?? contract.startDate);
    const next = cycles.find(
      (cycle) =>
        cycle.accrualStartDate && dayKeyOf(cycle.accrualStartDate) > from,
    );
    await this.allowance.setCycle(
      contract,
      { from, to: next ? dayKeyOf(next.accrualStartDate!) : null },
      dto.amount,
    );
    target.totalAllowance = dto.amount;
    return await this.balanceRepo.save(target);
  }

  /** إعادة حساب طلب معلّق عند اعتماده (حدود نوعه وشرائحه بما اعتُمد قبله) */
  private async requote(leave: LeaveRequest, tenantId: string): Promise<void> {
    const leaveType = await this.types.findOne(tenantId, leave.leaveTypeId!);
    const contract = await this.contractsService.getByEmployeeId(
      leave.employeeId,
      tenantId,
    );
    const quote = await this.quoteFor(
      {
        tenantId,
        employeeId: leave.employeeId,
        leaveType,
        start: toDayKey(leave.startDate),
        end: toDayKey(leave.endDate),
        halfDay: leave.halfDay,
        fromTime: leave.fromTime,
        toTime: leave.toTime,
        serviceStart: contract ? toDayKey(contract.startDate) : null,
      },
      { excludeId: leave.id, approvedOnly: true },
    );
    leave.days = quote.days;
    leave.payPlan = quote.segments;
    leave.minutes = quote.minutes;
  }

  /** سطر استهلاك الإجازة السنوية، ويُحفظ مع قرارها (يُحسب قبل المعاملة: قراءة فقط) */
  private async consumptionOf(
    leave: LeaveRequest,
    tenantId: string,
  ): Promise<LeaveBalanceHistory> {
    const diffDays = Number(leave.days);
    const year = new Date(leave.startDate).getFullYear();
    const contract = await this.contractsService.getByEmployeeId(
      leave.employeeId,
      tenantId,
    );
    if (!contract) throw new BadRequestException('لا يوجد عقد نشط لهذا الموظف');
    const { accrual } = await this.accrualService.standing(
      contract,
      leave.startDate,
    );

    // ✅ تم حذف: balance.consumedDays += diffDays; await this.balanceRepo.save(balance);
    // السبب: consumedAnnualDays في calculateAccrual بيحسب الإجازات الموافق عليها
    // مباشرة من جدول leave_requests، فزيادة consumedDays هنا كانت بتسبب خصم مزدوج.
    // balance.consumedDays الآن مخصص فقط لاستهلاك خارج نطاق leave_requests
    // (زي التسويات في settlements.service.ts).

    const finalAvailable = accrual.availableDays.minus(diffDays);
    const formattedStartDate = new Date(leave.startDate)
      .toISOString()
      .split('T')[0];
    const formattedEndDate = new Date(leave.endDate)
      .toISOString()
      .split('T')[0];

    return this.historyRepo.create({
      employeeId: leave.employeeId,
      tenantId,
      action: LeaveBalanceAction.CONSUMPTION,
      daysChange: -diffDays,
      balanceAfter: parseFloat(finalAvailable.toFixed(3)),
      referenceId: leave.id,
      cycleYear: year,
      notes: `خصم إجازة ${leave.type === LeaveType.ANNUAL ? 'سنوية' : 'عارضة'} من ${formattedStartDate} إلى ${formattedEndDate}`,
    });
  }
}
