// src/modules/attendance/attendance-requests.service.ts
// طلبات الحضور من الموظف: تصحيح بصمة منسية، إذن بالساعات، مأمورية، إضافي.
// تمر بمسار الاعتماد نفسه (المدير في الهيكل ثم صاحب الصلاحية)، وتظهر في مركز
// الطلبات. أثرها بعد الاعتماد:
//  - التصحيح يصير بصمة يدوية مربوطة بالطلب.
//  - الإذن والمأمورية بالساعات تُعفي ما وقع فيهما من تأخير وانصراف وخروج.
//  - مأمورية الأيام الكاملة: اليوم حضور بلا بصمة.
//  - الإضافي المعتمد: يُحسب إن كانت سياسة الشركة «المعتمد فقط».
//
// قاعدة الأربع والعشرين ساعة (منعاً للتلاعب): ما يخص وقتاً مضى يُطلب خلال 24
// ساعة منه، والاعتماد بعدها جائز. اليوم المقفل لا يُطلب فيه ولا يُعتمد.
import {
  BadRequestException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { DataSource, EntityManager } from 'typeorm';
import { PERMS } from '../../common/constants/permissions';
import {
  type Paginated,
  paginated,
  resolvePagination,
} from '../../common/dto/pagination.dto';
import type { CurrentUserData } from '../../common/decorators/current-user.decorator';
import { DomainEvents } from '../../common/events/domain-events';
import { tenantTimezoneOf } from '../../common/utils/timezone.util';
import { actorOf, ApprovalsService } from '../approvals/approvals.service';
import { lockRequest } from '../approvals/request-lock';
import {
  scopedBranchIds,
  assertEmployeeVisible,
  restrictToScopedEmployees,
} from '../branches/branch-scope';
import { Employee } from '../employees/entities/employee.entity';
import { loadRoster, type Roster } from '../shifts/utils/roster';
import { User } from '../users/entities/user.entity';
import { daysBetween, dayDiff, isValidDay, toDayKey } from './attendance-days';
import { AttendanceLockService } from './attendance-lock.service';
import type {
  AttendanceRequestsQueryDto,
  CreateAttendanceRequestDto,
  DecideAttendanceRequestDto,
} from './dto/attendance-request.dto';
import {
  AttendanceLog,
  PunchType,
  VerifyMode,
} from './entities/attendance-log.entity';
import {
  ATTENDANCE_REQUEST_REASONS,
  ATTENDANCE_REQUEST_TYPE_LABELS,
  AttendanceRequest,
} from './entities/attendance-request.entity';
import { employeePin } from './utils/attendance-pin';

/** ما يخص وقتاً مضى يُطلب خلال هذه المدة منه */
export const REQUEST_WINDOW_HOURS = 24;
const HOUR_MS = 3_600_000;
/** أبعد يوم يُطلب له مقدماً */
const MAX_AHEAD_DAYS = 60;
const MAX_PERMISSION_MINUTES = 8 * 60;
const MAX_MISSION_HOURS_MINUTES = 16 * 60;
const MAX_MISSION_DAYS = 31;

export interface AttendanceRequestView extends AttendanceRequest {
  typeLabel: string;
  reasonLabel: string;
  employeeName?: string;
  employeeCode?: string;
}

@Injectable()
export class AttendanceRequestsService {
  constructor(
    private readonly dataSource: DataSource,
    private readonly events: DomainEvents,
    private readonly approvals: ApprovalsService,
    private readonly lock: AttendanceLockService,
  ) {}

  // ═════════════════════════════ الموظف ═════════════════════════════

  async create(
    dto: CreateAttendanceRequestDto,
    user: CurrentUserData,
    now = new Date(),
  ): Promise<AttendanceRequestView> {
    const { tenantId } = user;
    if (!user.employeeId) {
      throw new NotFoundException('حسابك غير مرتبط بملف موظف');
    }
    const manager = this.dataSource.manager;
    const employee = await manager.findOne(Employee, {
      where: { id: user.employeeId, tenantId },
      relations: { shift: true },
    });
    if (!employee) throw new NotFoundException('الموظف غير موجود');
    if (employee.status !== 'active') {
      throw new BadRequestException('حسابك الوظيفي غير نشط');
    }
    const reasons: Record<string, string> =
      ATTENDANCE_REQUEST_REASONS[dto.type];
    if (!reasons[dto.reasonCode]) {
      throw new BadRequestException('اختر السبب من القائمة');
    }

    const zone = await tenantTimezoneOf(manager, tenantId);
    const roster = await loadRoster(manager, tenantId, [employee.id], zone);
    const fields = this.shapeOf(dto, employee, roster, now);
    await this.assertNoClash(manager, tenantId, employee.id, dto.type, fields);
    await this.lock.assertOpen(
      tenantId,
      employee.id,
      daysBetween(fields.date, fields.endDate ?? fields.date),
    );

    const saved = await this.dataSource.transaction(async (tx) => {
      const row = await tx.save(
        tx.create(AttendanceRequest, {
          tenantId,
          employeeId: employee.id,
          type: dto.type,
          status: 'pending',
          reasonCode: dto.reasonCode,
          note: dto.note?.trim() || null,
          createdById: user.id,
          ...fields,
        }),
      );
      await this.approvals.open(
        {
          tenantId,
          type: 'attendance',
          requestId: row.id,
          employeeId: employee.id,
        },
        user.id,
        { manager: tx },
      );
      return row;
    });
    this.events.emit('attendance_request.submitted', {
      tenantId,
      actorUserId: user.id,
      requestId: saved.id,
      employeeId: employee.id,
      type: saved.type,
      date: saved.date,
      reasonCode: saved.reasonCode,
    });
    return this.view(saved, employee);
  }

  /**
   * حقول الطلب بحسب نوعه، وقيود وقته: ما مضى خلال 24 ساعة، والقادم حتى 60 يوماً،
   * والإذن والمأمورية بالساعات في يوم وردية واحد.
   */
  private shapeOf(
    dto: CreateAttendanceRequestDto,
    employee: Employee,
    roster: Roster,
    now: Date,
  ): Pick<
    AttendanceRequest,
    | 'date'
    | 'endDate'
    | 'punchTime'
    | 'punchType'
    | 'fromTime'
    | 'toTime'
    | 'minutes'
  > {
    const bad = (message: string) => new BadRequestException(message);
    const late = (end: Date) =>
      now.getTime() - end.getTime() > REQUEST_WINDOW_HOURS * HOUR_MS;
    const tooFar = (day: string) =>
      dayDiff(roster.dayOf(employee, now), day) > MAX_AHEAD_DAYS;
    const empty = {
      endDate: null,
      punchTime: null,
      punchType: null,
      fromTime: null,
      toTime: null,
      minutes: null,
    };

    if (dto.type === 'correction') {
      if (!dto.punchTime) throw bad('حدد وقت البصمة المنسية');
      const punchTime = new Date(dto.punchTime);
      if (punchTime > now) throw bad('وقت البصمة لم يأتِ بعد');
      if (late(punchTime)) {
        throw bad(
          `يُطلب تصحيح البصمة خلال ${REQUEST_WINDOW_HOURS} ساعة منها — بعدها يصححه المسؤول بصلاحيته`,
        );
      }
      return {
        ...empty,
        date: roster.dayOf(employee, punchTime),
        punchTime,
        punchType: dto.punchType ?? null,
      };
    }

    const hourly = dto.fromTime || dto.toTime;
    if ((dto.type === 'permission' || dto.type === 'mission') && hourly) {
      if (!dto.fromTime || !dto.toTime) throw bad('حدد البداية والنهاية');
      const fromTime = new Date(dto.fromTime);
      const toTime = new Date(dto.toTime);
      const minutes = (toTime.getTime() - fromTime.getTime()) / 60_000;
      if (minutes <= 0) throw bad('النهاية بعد البداية');
      const max =
        dto.type === 'permission'
          ? MAX_PERMISSION_MINUTES
          : MAX_MISSION_HOURS_MINUTES;
      if (minutes > max) {
        throw bad(
          dto.type === 'permission'
            ? 'الإذن ثماني ساعات على الأكثر — لأكثر اطلب إجازة'
            : 'المأمورية بالساعات 16 ساعة على الأكثر — لأكثر اطلبها بالأيام',
        );
      }
      const date = roster.dayOf(employee, fromTime);
      if (roster.dayOf(employee, new Date(toTime.getTime() - 1)) !== date) {
        throw bad('البداية والنهاية في يوم دوام واحد');
      }
      if (late(toTime)) {
        throw bad(`ما مضى يُطلب خلال ${REQUEST_WINDOW_HOURS} ساعة من نهايته`);
      }
      if (tooFar(date)) throw bad(`يُطلب مقدماً لستين يوماً على الأكثر`);
      return { ...empty, date, fromTime, toTime };
    }

    if (dto.type === 'permission') throw bad('حدد بداية الإذن ونهايته');

    if (!dto.date || !isValidDay(dto.date)) throw bad('حدد اليوم');
    const date = dto.date;
    if (dto.type === 'mission') {
      const endDate = dto.endDate ?? date;
      if (!isValidDay(endDate) || endDate < date) {
        throw bad('آخر يوم في المأمورية بعد أولها');
      }
      if (dayDiff(date, endDate) + 1 > MAX_MISSION_DAYS) {
        throw bad(`المأمورية ${MAX_MISSION_DAYS} يوماً على الأكثر`);
      }
      if (late(roster.boundsOf(employee, endDate).end)) {
        throw bad(`ما مضى يُطلب خلال ${REQUEST_WINDOW_HOURS} ساعة من نهايته`);
      }
      if (tooFar(date)) throw bad('يُطلب مقدماً لستين يوماً على الأكثر');
      return { ...empty, date, endDate: endDate === date ? null : endDate };
    }

    // إضافي
    if (!dto.minutes) throw bad('حدد دقائق الإضافي');
    if (late(roster.boundsOf(employee, date).end)) {
      throw bad(
        `إضافي يوم مضى يُطلب خلال ${REQUEST_WINDOW_HOURS} ساعة من نهايته`,
      );
    }
    if (tooFar(date)) throw bad('يُطلب مقدماً لستين يوماً على الأكثر');
    return { ...empty, date, minutes: dto.minutes };
  }

  /** طلب من النوع نفسه معلّق أو معتمد يتداخل معه */
  private async assertNoClash(
    manager: EntityManager,
    tenantId: string,
    employeeId: string,
    type: AttendanceRequest['type'],
    fields: Pick<
      AttendanceRequest,
      'date' | 'endDate' | 'punchTime' | 'fromTime' | 'toTime'
    >,
  ): Promise<void> {
    const qb = manager
      .createQueryBuilder(AttendanceRequest, 'r')
      .where('r.tenant_id = :tenantId AND r.employee_id = :employeeId', {
        tenantId,
        employeeId,
      })
      .andWhere('r.type = :type', { type })
      .andWhere(`r.status IN ('pending', 'approved')`);
    if (type === 'correction') {
      qb.andWhere(
        `abs(extract(epoch from (r.punch_time - CAST(:at AS timestamptz)))) < 120`,
        {
          at: fields.punchTime,
        },
      );
      const punched = await manager
        .createQueryBuilder(AttendanceLog, 'l')
        .where('l.employee_id = :employeeId', { employeeId })
        .andWhere(
          `abs(extract(epoch from (l.punch_time - CAST(:at AS timestamptz)))) < 120`,
          {
            at: fields.punchTime,
          },
        )
        .getExists();
      if (punched) throw new BadRequestException('بصمتك مسجّلة في هذا الوقت');
    } else if (fields.fromTime && fields.toTime) {
      qb.andWhere('r.from_time < :to AND r.to_time > :from', {
        from: fields.fromTime,
        to: fields.toTime,
      });
    } else {
      qb.andWhere('r.from_time IS NULL')
        .andWhere('r.date <= :end', { end: fields.endDate ?? fields.date })
        .andWhere('COALESCE(r.end_date, r.date) >= :start', {
          start: fields.date,
        });
    }
    if (await qb.getExists()) {
      throw new BadRequestException(
        `لك طلب ${ATTENDANCE_REQUEST_TYPE_LABELS[type]} في هذا الوقت`,
      );
    }
  }

  /** طلباتي */
  async mine(
    user: CurrentUserData,
    query: AttendanceRequestsQueryDto,
  ): Promise<Paginated<AttendanceRequestView>> {
    if (!user.employeeId)
      throw new NotFoundException('حسابك غير مرتبط بملف موظف');
    return this.list(
      user.tenantId,
      { ...query, employeeId: user.employeeId },
      false,
    );
  }

  /** سحب طلب معلّق */
  async cancel(
    id: string,
    user: CurrentUserData,
  ): Promise<AttendanceRequestView> {
    const { tenantId } = user;
    const request = await this.dataSource.manager.findOne(AttendanceRequest, {
      where: { id, tenantId, employeeId: user.employeeId ?? undefined },
    });
    if (!request || !user.employeeId)
      throw new NotFoundException('الطلب غير موجود');
    if (request.status !== 'pending') {
      throw new BadRequestException('يُسحب الطلب المعلّق وحده');
    }
    const saved = await this.dataSource.transaction(async (manager) => {
      await lockRequest(manager, AttendanceRequest, {
        id,
        tenantId,
        status: 'pending',
      });
      request.status = 'cancelled';
      const row = await manager.save(request);
      await this.approvals.withdraw(
        { tenantId, type: 'attendance', requestId: id },
        manager,
      );
      return row;
    });
    return this.view(saved);
  }

  // ═════════════════════════════ الإدارة ═════════════════════════════

  /** طلبات الحضور في فروعك */
  findAll(
    user: CurrentUserData,
    query: AttendanceRequestsQueryDto,
  ): Promise<Paginated<AttendanceRequestView>> {
    return this.list(user.tenantId, query, true);
  }

  async findOne(id: string, tenantId: string): Promise<AttendanceRequestView> {
    const request = await this.dataSource.manager.findOne(AttendanceRequest, {
      where: { id, tenantId },
      relations: { employee: true },
    });
    if (!request) throw new NotFoundException('الطلب غير موجود');
    assertEmployeeVisible(request.employee, 'الطلب غير موجود');
    return this.view(request, request.employee);
  }

  /**
   * البتّ في طلب: لمديره في الهيكل، أو من ينوب عنه، أو صاحب صلاحية اعتماده.
   * الاعتماد الأخير يطبّق أثره في المعاملة نفسها، ويُرفض إن صار اليوم مقفلاً.
   */
  async decide(
    id: string,
    dto: DecideAttendanceRequestDto,
    user: CurrentUserData,
  ): Promise<AttendanceRequestView> {
    const { tenantId } = user;
    const request = await this.findOne(id, tenantId);
    if (request.status !== 'pending') {
      throw new BadRequestException('بُتّ في هذا الطلب من قبل');
    }
    if (
      dto.approvedMinutes !== undefined &&
      (request.type !== 'overtime' ||
        dto.approvedMinutes > (request.minutes ?? 0))
    ) {
      throw new BadRequestException(
        'الدقائق المعتمدة للإضافي وحده، ولا تزيد على المطلوب',
      );
    }

    const { final, saved } = await this.dataSource.transaction(
      async (manager) => {
        await lockRequest(manager, AttendanceRequest, {
          id,
          tenantId,
          status: 'pending',
        });
        const outcome = await this.approvals.decide(
          {
            tenantId,
            type: 'attendance',
            requestId: id,
            employeeId: request.employeeId,
          },
          actorOf(user),
          PERMS.ATTENDANCE_REQUEST_APPROVE.name,
          { status: dto.status, notes: dto.notes, reasonCode: dto.reasonCode },
          manager,
        );
        const row = await manager.findOneByOrFail(AttendanceRequest, { id });
        if (!outcome.final) return { final: false, saved: row };

        const actor = await manager.findOne(User, {
          where: { id: user.id },
          select: { id: true, username: true, email: true },
        });
        const actorName = actor?.username ?? actor?.email ?? null;
        if (dto.status === 'approved') {
          await this.lock.assertOpen(
            tenantId,
            row.employeeId,
            daysBetween(toDayKey(row.date), toDayKey(row.endDate ?? row.date)),
            manager,
          );
          if (row.type === 'correction') {
            row.logId = await this.applyCorrection(
              manager,
              row,
              user.id,
              actorName,
            );
          }
          if (row.type === 'overtime') {
            row.approvedMinutes = dto.approvedMinutes ?? row.minutes ?? null;
          }
        }
        row.status = dto.status;
        row.decidedAt = new Date();
        row.decidedById = user.id;
        row.decidedByName = actorName;
        row.decisionNote = dto.notes?.trim() || null;
        return { final: true, saved: await manager.save(row) };
      },
    );

    if (!final) {
      this.events.emit('request.step_approved', {
        tenantId,
        actorUserId: user.id,
        type: 'attendance',
        requestId: id,
        employeeId: request.employeeId,
      });
      return this.view(saved, request.employee);
    }
    this.events.emit('attendance_request.decided', {
      tenantId,
      actorUserId: user.id,
      requestId: id,
      employeeId: saved.employeeId,
      type: saved.type,
      date: saved.date,
      status: saved.status,
      notes: saved.decisionNote ?? null,
    });
    if (saved.logId) {
      this.events.emit('attendance.punch_changed', {
        tenantId,
        actorUserId: user.id,
        logId: saved.logId,
        employeeId: saved.employeeId,
        change: 'manual',
        punchType: (saved.punchType as PunchType | null) ?? PunchType.CHECK_IN,
        punchTime: saved.punchTime!,
        byName: saved.decidedByName ?? null,
        leaveReason: null,
      });
    }
    return this.view(saved, request.employee);
  }

  /** التصحيح المعتمد: بصمة يدوية بوقته، مربوطة بالطلب ومن اعتمده */
  private async applyCorrection(
    manager: EntityManager,
    request: AttendanceRequest,
    actorUserId: string,
    actorName: string | null,
  ): Promise<string> {
    const employee = await manager.findOneOrFail(Employee, {
      where: { id: request.employeeId },
    });
    const log = await manager.save(
      manager.create(AttendanceLog, {
        employeeId: employee.id,
        deviceUserId: employeePin(employee),
        tenantId: request.tenantId,
        punchTime: request.punchTime!,
        originalPunchTime: request.punchTime!,
        punchType:
          request.punchType === 'check_out'
            ? PunchType.CHECK_OUT
            : PunchType.CHECK_IN,
        verifyMode: VerifyMode.MANUAL,
        isManualEntry: true,
        createdByUserId: actorUserId,
        createdByName: actorName ?? undefined,
        requestId: request.id,
      }),
    );
    return log.id;
  }

  // ═════════════════════════════ الداخل ═════════════════════════════

  private async list(
    tenantId: string,
    query: AttendanceRequestsQueryDto,
    scoped: boolean,
  ): Promise<Paginated<AttendanceRequestView>> {
    const { page, limit, skip } = resolvePagination(query);
    const qb = this.dataSource.manager
      .createQueryBuilder(AttendanceRequest, 'r')
      .leftJoinAndSelect('r.employee', 'employee')
      .where('r.tenant_id = :tenantId', { tenantId });
    if (query.type) qb.andWhere('r.type = :type', { type: query.type });
    if (query.status)
      qb.andWhere('r.status = :status', { status: query.status });
    if (query.employeeId) {
      qb.andWhere('r.employee_id = :employeeId', {
        employeeId: query.employeeId,
      });
    }
    if (query.from)
      qb.andWhere('COALESCE(r.end_date, r.date) >= :from', {
        from: query.from,
      });
    if (query.to) qb.andWhere('r.date <= :to', { to: query.to });
    const allowed = scoped ? scopedBranchIds() : null;
    if (allowed) {
      qb.andWhere('employee.branchId IN (:...allowed)', {
        allowed: allowed.length
          ? allowed
          : ['00000000-0000-0000-0000-000000000000'],
      });
    }
    if (scoped) restrictToScopedEmployees(qb, 'employee.id');
    const [rows, total] = await qb
      .orderBy(`(r.status = 'pending')`, 'DESC')
      .addOrderBy('r.created_at', 'DESC')
      // الموظف علاقة واحد لواحد في الصف: offset/limit آمنان مع الربط
      .offset(skip)
      .limit(limit)
      .getManyAndCount();
    return paginated(
      rows.map((row) => this.view(row, row.employee)),
      total,
      page,
      limit,
    );
  }

  private view(
    row: AttendanceRequest,
    employee?: Pick<Employee, 'fullName' | 'employeeCode'> | null,
  ): AttendanceRequestView {
    const reasons: Record<string, string> =
      ATTENDANCE_REQUEST_REASONS[row.type];
    const { employee: _omit, ...rest } = row;
    void _omit;
    return {
      ...(rest as AttendanceRequest),
      date: toDayKey(row.date),
      endDate: row.endDate ? toDayKey(row.endDate) : null,
      typeLabel: ATTENDANCE_REQUEST_TYPE_LABELS[row.type],
      reasonLabel: reasons[row.reasonCode] ?? row.reasonCode,
      ...(employee
        ? {
            employeeName: employee.fullName,
            employeeCode: employee.employeeCode,
          }
        : {}),
    };
  }
}
