import {
  Injectable,
  NotFoundException,
  BadRequestException,
} from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository, Between, In, DataSource, EntityManager } from 'typeorm';
import {
  assertBranchVisible,
  assertEmployeeVisible,
  assertEmployeeInTeam,
} from '../branches/branch-scope';
import { BiometricDevice } from './entities/biometric-device.entity';
import {
  AttendanceLog,
  type PunchRole,
  PunchType,
  VerifyMode,
} from './entities/attendance-log.entity';
import { UpdateAttendanceLogDto } from './dto/update-attendance-log.dto';
import { CreateManualAttendanceLogDto } from './dto/create-manual-attendance-log.dto';
import { CurrentUserData } from '../../common/decorators/current-user.decorator';
import { Employee } from '../employees/entities/employee.entity';
import { Contract } from '../contracts/entities/contract.entity';
import { User } from '../users/entities/user.entity';
import { DomainEvents } from '../../common/events/domain-events';
import {
  dayKeyInZone,
  dayOffsetInZone,
  tenantTimezoneOf,
} from '../../common/utils/timezone.util';
import { AttendanceSettingsService } from './attendance-settings.service';
import { AttendanceLockService } from './attendance-lock.service';
import {
  type AttendanceCalendar,
  type AttendanceStatus,
  type DayAttendance,
  DAY_MINUTES,
  daysBetween,
  evaluateDay,
  planDay,
  toDayKey,
  toHours,
} from './attendance-days';
import { loadRoster, Roster } from '../shifts/utils/roster';
import { employeePin } from './utils/attendance-pin';
import { groupBy } from './utils/group-by';

const EDIT_WINDOW_HOURS = 24;
const MANUAL_ENTRY_WINDOW_HOURS = 24;
const LEAVE_PUNCH_BLOCKED =
  'الإجازة تُسجَّل من صفحة الإجازات (برصيدها واعتمادها)، لا كبصمة';
const HOUR_MS = 60 * 60 * 1000;

export type { AttendanceStatus };

/** يوم حضور موظف (بتقويم الشركة) */
export interface EmployeeDay extends DayAttendance {
  date: string;
}

@Injectable()
export class AttendanceService {
  constructor(
    @InjectRepository(BiometricDevice)
    private readonly deviceRepo: Repository<BiometricDevice>,
    @InjectRepository(AttendanceLog)
    private readonly logRepo: Repository<AttendanceLog>,
    private readonly dataSource: DataSource,
    private readonly events: DomainEvents,
    private readonly settings: AttendanceSettingsService,
    private readonly lock: AttendanceLockService,
  ) {}

  /** منطقة الشركة الزمنية: بها تُحدَّد الأيام والورديات وتُعرض الأوقات */
  private zoneOf(tenantId: string): Promise<string> {
    return tenantTimezoneOf(this.dataSource.manager, tenantId);
  }

  /**
   * بصمة موظف خارج فروع المستخدم المقيَّد كأنها غير موجودة (404). وبصمة رقم
   * غير مربوط تتبع فرع جهازها.
   */
  private async assertLogVisible(log: AttendanceLog): Promise<void> {
    if (log.employeeId) {
      const employee = await this.dataSource.getRepository(Employee).findOne({
        where: { id: log.employeeId },
        select: { id: true, branchId: true },
      });
      assertEmployeeVisible(employee, 'سجل البصمة غير موجود');
      return;
    }
    // رقم غير مربوط: لا يراه نطاق «فريقه فقط»
    assertEmployeeInTeam(null, 'سجل البصمة غير موجود');
    if (log.deviceId) {
      const device = await this.deviceRepo.findOne({
        where: { id: log.deviceId },
        select: { id: true, branchId: true },
      });
      assertBranchVisible(device?.branchId, 'سجل البصمة غير موجود');
      return;
    }
    assertBranchVisible(null, 'سجل البصمة غير موجود');
  }

  // ==========================================================
  // ✅ أيام الحضور — أساس الملخص والتقرير الشهري ومسير الرواتب
  // ==========================================================

  /**
   * أيام حضور موظفين من `fromDay` إلى `toDay` (شاملة، بتقويم الشركة).
   * الموظفون محمَّلون بورديتهم (relations: shift).
   */
  async attendanceDays(
    tenantId: string,
    employees: Employee[],
    fromDay: string,
    toDay: string,
    manager: EntityManager = this.dataSource.manager,
  ): Promise<Map<string, EmployeeDay[]>> {
    const result = new Map<string, EmployeeDay[]>();
    if (employees.length === 0 || toDay < fromDay) return result;
    const ids = employees.map((e) => e.id);

    const calendar = await this.settings.loadCalendar(
      tenantId,
      fromDay,
      toDay,
      ids,
      manager,
    );
    const [logs, starts] = await Promise.all([
      manager.find(AttendanceLog, {
        where: {
          tenantId,
          employeeId: In(ids),
          punchTime: Between(
            dayOffsetInZone(fromDay, -DAY_MINUTES, calendar.zone),
            dayOffsetInZone(toDay, 2 * DAY_MINUTES, calendar.zone),
          ),
        },
        order: { punchTime: 'ASC' },
      }),
      this.employmentStarts(tenantId, employees, calendar.zone, manager),
    ]);

    const logsOf = groupBy(logs, (log) => log.employeeId!);
    const days = daysBetween(fromDay, toDay);
    for (const employee of employees) {
      result.set(
        employee.id,
        days.map((day) => ({
          date: day,
          ...this.evaluateFor(
            employee,
            day,
            logsOf.get(employee.id) ?? [],
            calendar,
            starts.get(employee.id),
          ),
        })),
      );
    }
    return result;
  }

  /** يوم موظف واحد بتقويم محمَّل (يستعمله التقرير اليومي والسجلات) */
  evaluateFor(
    employee: Pick<Employee, 'id' | 'shift' | 'shiftId' | 'terminationDate'>,
    day: string,
    personLogs: AttendanceLog[],
    calendar: AttendanceCalendar,
    startDay: string | undefined,
  ): DayAttendance {
    // الوردية وحدود اليوم من جدول الدوام: تعيين ساري، أو تناوب، أو وردية الملف
    const roster = calendar.roster ?? Roster.plain(calendar.zone);
    const schedule = roster.scheduleOf(employee, day);
    const { start, end } = roster.boundsOf(employee, day);
    const dayLogs = personLogs.filter(
      (l) => l.punchTime >= start && l.punchTime < end,
    );
    // قبل التحاقه أو بعد آخر يوم عمل له: ليس غياباً
    const lastDay = employee.terminationDate
      ? toDayKey(employee.terminationDate)
      : null;
    const outside =
      (startDay && day < startDay) || (lastDay !== null && day > lastDay);
    if (outside && dayLogs.length === 0) {
      return {
        status: 'not_employed',
        checkIn: null,
        checkOut: null,
        minutes: 0,
        lateMinutes: 0,
        earlyLeaveMinutes: 0,
        overtimeMinutes: 0,
        logs: [],
      };
    }
    const result = evaluateDay({
      logs: dayLogs,
      shift: schedule.shift,
      day,
      zone: calendar.zone,
      plan: planDay(
        calendar,
        employee.id,
        schedule.shift,
        day,
        schedule.source === 'rotation' ? schedule.restDay : undefined,
      ),
      overtimeMinMinutes: calendar.overtimeMinMinutes,
      night: calendar.nightWindow ?? null,
      policy: calendar.evaluation,
      requests: calendar.requests?.get(employee.id),
    });
    return { ...result, shift: schedule.shift };
  }

  /**
   * أول يوم يُحاسب فيه الموظف: بداية عقده (وإلا يوم تسجيله في النظام)، أو
   * أول بصمة له إن سبقت ذلك — فلا يُحسب غائباً قبل أن يلتحق.
   */
  async employmentStarts(
    tenantId: string,
    employees: Employee[],
    zone: string,
    manager: EntityManager,
  ): Promise<Map<string, string>> {
    const ids = employees.map((e) => e.id);
    const [contracts, firstPunches] = await Promise.all([
      manager.find(Contract, {
        where: { employeeId: In(ids) },
        select: { employeeId: true, startDate: true },
      }),
      manager.query<{ employeeId: string; first: Date }[]>(
        `SELECT "employee_id" AS "employeeId", MIN("punch_time") AS "first"
           FROM attendance_logs
          WHERE "tenant_id" = $1 AND "employee_id" = ANY($2::uuid[])
          GROUP BY "employee_id"`,
        [tenantId, ids],
      ),
    ]);
    const contractStart = new Map(
      contracts
        .filter((c) => c.startDate)
        .map((c) => [c.employeeId, toDayKey(c.startDate)]),
    );
    const firstPunch = new Map(
      firstPunches.map((r) => [r.employeeId, dayKeyInZone(r.first, zone)]),
    );

    const starts = new Map<string, string>();
    for (const employee of employees) {
      const declared =
        contractStart.get(employee.id) ??
        (employee.createdAt ? dayKeyInZone(employee.createdAt, zone) : null);
      const punched = firstPunch.get(employee.id);
      const start =
        declared && punched
          ? declared < punched
            ? declared
            : punched
          : (declared ?? punched);
      if (start) starts.set(employee.id, start);
    }
    return starts;
  }

  // ==========================================================
  // ✅ 1) تعديل وقت/نوع بصمة موجودة — مرة واحدة فقط خلال 24 ساعة
  // ==========================================================

  async updateLogTime(
    logId: string,
    dto: UpdateAttendanceLogDto,
    user: CurrentUserData,
  ): Promise<AttendanceLog> {
    const log = await this.logRepo.findOne({
      where: { id: logId, tenantId: user.tenantId },
    });
    if (!log) throw new NotFoundException('سجل البصمة غير موجود');
    await this.assertLogVisible(log);

    if (log.isEdited) {
      throw new BadRequestException(
        'تم تعديل هذه البصمة من قبل بالفعل، ولا يمكن تعديلها مرة أخرى',
      );
    }

    const referenceTime = log.originalPunchTime ?? log.punchTime;
    const hoursSinceRecorded = (Date.now() - referenceTime.getTime()) / HOUR_MS;

    if (hoursSinceRecorded > EDIT_WINDOW_HOURS) {
      throw new BadRequestException(
        `لا يمكن تعديل البصمة بعد مرور أكثر من ${EDIT_WINDOW_HOURS} ساعة على وقتها المسجل الأصلي`,
      );
    }

    const punchTime = new Date(dto.punchTime);
    if (punchTime.getTime() > Date.now()) {
      throw new BadRequestException('لا يمكن تسجيل بصمة بتاريخ في المستقبل');
    }
    // اليوم الذي تخرج منه البصمة واليوم الذي تدخله: كلاهما مفتوح
    await this.assertPunchDaysOpen(user.tenantId, log.employeeId ?? null, [
      log.punchTime,
      punchTime,
    ]);

    const punchType = dto.punchType ?? log.punchType;
    if (
      dto.punchType === PunchType.LEAVE &&
      log.punchType !== PunchType.LEAVE
    ) {
      throw new BadRequestException(LEAVE_PUNCH_BLOCKED);
    }
    if (punchType === PunchType.LEAVE && !dto.leaveReason?.trim()) {
      throw new BadRequestException('سبب الإجازة مطلوب');
    }

    const editorUser = await this.dataSource
      .getRepository(User)
      .findOne({ where: { id: user.id } });

    const previousPunchTime = log.punchTime;

    log.punchTime = punchTime;
    log.punchType = punchType;
    if (dto.leaveReason !== undefined) log.leaveReason = dto.leaveReason;
    log.isEdited = true;
    log.editedByUserId = user.id;
    log.editedByName = editorUser?.username ?? editorUser?.email ?? undefined;
    log.editedAt = new Date();

    const saved = await this.logRepo.save(log);

    if (saved.employeeId) {
      this.events.emit('attendance.punch_changed', {
        tenantId: user.tenantId,
        actorUserId: user.id,
        logId: saved.id,
        employeeId: saved.employeeId,
        change: 'edited',
        punchType: saved.punchType,
        punchTime: saved.punchTime,
        previousPunchTime,
        byName: log.editedByName ?? null,
        leaveReason: saved.leaveReason ?? null,
      });
    }

    const fresh = await this.logRepo.findOneOrFail({ where: { id: saved.id } });
    await this.annotateDayHours(user.tenantId, [fresh]);
    return fresh;
  }

  /** أيام ورديات هذه اللحظات لموظف (أو للشركة لبصمة بلا موظف) غير مقفلة */
  private async assertPunchDaysOpen(
    tenantId: string,
    employeeId: string | null,
    times: Date[],
  ): Promise<void> {
    const [zone, employee] = await Promise.all([
      this.zoneOf(tenantId),
      employeeId
        ? this.dataSource.getRepository(Employee).findOne({
            where: { id: employeeId, tenantId },
            relations: { shift: true },
          })
        : null,
    ]);
    const roster = employee
      ? await loadRoster(this.dataSource.manager, tenantId, [employee.id], zone)
      : Roster.plain(zone);
    const who = employee ?? { id: '_' };
    await this.lock.assertOpen(
      tenantId,
      employeeId,
      times.map((time) => roster.dayOf(who, time)),
    );
  }

  // ==========================================================
  // ✅ 2) إضافة بصمة/إجازة يدوية — بشرط ألا يتجاوز التاريخ 24 ساعة من الآن
  // ==========================================================

  async createManualLog(
    dto: CreateManualAttendanceLogDto,
    user: CurrentUserData,
  ): Promise<AttendanceLog> {
    const employee = await this.dataSource.getRepository(Employee).findOne({
      where: { id: dto.employeeId, tenantId: user.tenantId },
    });
    if (!employee) throw new NotFoundException('الموظف غير موجود');
    assertEmployeeVisible(employee, 'الموظف غير موجود');

    const punchTime = new Date(dto.punchTime);
    const now = new Date();

    if (punchTime.getTime() > now.getTime()) {
      throw new BadRequestException('لا يمكن تسجيل بصمة بتاريخ في المستقبل');
    }

    const hoursSinceNow = (now.getTime() - punchTime.getTime()) / HOUR_MS;
    if (hoursSinceNow > MANUAL_ENTRY_WINDOW_HOURS) {
      throw new BadRequestException(
        `لا يمكن إضافة بصمة يدوية لتاريخ يتجاوز ${MANUAL_ENTRY_WINDOW_HOURS} ساعة من الوقت الحالي`,
      );
    }

    // الإجازة من موديول الإجازات (رصيدها واعتمادها)، لا بصمة يدوية
    if (dto.punchType === PunchType.LEAVE) {
      throw new BadRequestException(LEAVE_PUNCH_BLOCKED);
    }
    await this.assertPunchDaysOpen(user.tenantId, employee.id, [punchTime]);

    const creatorUser = await this.dataSource
      .getRepository(User)
      .findOne({ where: { id: user.id } });

    const log = this.logRepo.create({
      employeeId: employee.id,
      deviceUserId: employeePin(employee),
      tenantId: user.tenantId,
      punchTime,
      originalPunchTime: punchTime,
      punchType: dto.punchType,
      verifyMode: dto.verifyMode ?? VerifyMode.MANUAL,
      isManualEntry: true,
      createdByUserId: user.id,
      createdByName: creatorUser?.username ?? creatorUser?.email ?? undefined,
    });

    const saved = await this.logRepo.save(log);

    this.events.emit('attendance.punch_changed', {
      tenantId: user.tenantId,
      actorUserId: user.id,
      logId: saved.id,
      employeeId: employee.id,
      change: 'manual',
      punchType: saved.punchType,
      punchTime: saved.punchTime,
      byName: saved.createdByName ?? null,
      leaveReason: saved.leaveReason ?? null,
    });

    const fresh = await this.logRepo.findOneOrFail({
      where: { id: saved.id },
      relations: ['employee', 'device'],
    });
    await this.annotateDayHours(user.tenantId, [fresh]);
    return fresh;
  }

  /**
   * دور كل بصمة في يوم ورديتها (حضور، انصراف، خلال اليوم)، وساعات العمل
   * والإضافي على آخر بصمة فيه (وغيرها null) — من أول بصمة وآخرها في يومها،
   * أيّاً كان نوعهما.
   */
  async annotateDayHours(
    tenantId: string,
    logs: AttendanceLog[],
  ): Promise<void> {
    for (const log of logs) {
      log.workHours = null;
      log.overtimeHours = null;
      log.dayRole = null;
    }
    const linked = logs.filter(
      (l) => l.employeeId && l.punchType !== PunchType.LEAVE,
    );
    if (linked.length === 0) return;

    const employeeIds = [...new Set(linked.map((l) => l.employeeId!))];
    const [zone, employees] = await Promise.all([
      this.zoneOf(tenantId),
      this.dataSource.getRepository(Employee).find({
        where: { id: In(employeeIds) },
        relations: { shift: true },
        withDeleted: true,
      }),
    ]);
    const byId = new Map(employees.map((e) => [e.id, e]));
    const roster = await loadRoster(
      this.dataSource.manager,
      tenantId,
      employeeIds,
      zone,
    );

    const wanted = new Map<string, { employee: Employee; day: string }>();
    for (const log of linked) {
      const employee = byId.get(log.employeeId!);
      if (!employee) continue;
      const day = roster.dayOf(employee, log.punchTime);
      wanted.set(`${employee.id}|${day}`, { employee, day });
    }
    if (wanted.size === 0) return;

    const days = [...wanted.values()].map((w) => w.day).sort();
    const [fromDay, toDay] = [days[0], days[days.length - 1]];
    const calendar = await this.settings.loadCalendar(
      tenantId,
      fromDay,
      toDay,
      employeeIds,
    );
    const dayLogs = await this.logRepo.find({
      where: {
        tenantId,
        employeeId: In(employeeIds),
        punchTime: Between(
          dayOffsetInZone(fromDay, -DAY_MINUTES, zone),
          dayOffsetInZone(toDay, 2 * DAY_MINUTES, zone),
        ),
      },
      order: { punchTime: 'ASC' },
    });
    const logsOf = groupBy(dayLogs, (log) => log.employeeId!);

    const hoursByLog = new Map<string, DayAttendance>();
    const roleByLog = new Map<string, PunchRole>();
    for (const { employee, day } of wanted.values()) {
      const result = this.evaluateFor(
        employee,
        day,
        logsOf.get(employee.id) ?? [],
        calendar,
        undefined,
      );
      const punches = result.logs.filter(
        (l) => l.punchType !== PunchType.LEAVE,
      );
      punches.forEach((punch, i) =>
        roleByLog.set(
          punch.id,
          i === 0
            ? 'check_in'
            : i === punches.length - 1
              ? 'check_out'
              : 'during_day',
        ),
      );
      if (result.checkOut && result.checkIn !== result.checkOut) {
        hoursByLog.set(result.checkOut.id, result);
      }
    }
    for (const log of linked) {
      log.dayRole = roleByLog.get(log.id) ?? null;
      const day = hoursByLog.get(log.id);
      if (!day) continue;
      log.workHours = toHours(day.minutes);
      log.overtimeHours = toHours(day.overtimeMinutes);
    }
  }

  /**
   * موظفو الشركة النشطون الذين لهم دوام — من يُحاسَب بالحضور: وردية في ملفه،
   * أو تعيين بوردية أو تناوب في أي وقت.
   */
  activeShiftEmployees(
    tenantId: string,
    manager: EntityManager = this.dataSource.manager,
  ): Promise<Employee[]> {
    return this.trackedQuery(manager, tenantId)
      .andWhere(`employee.status = 'active'`)
      .getMany();
  }

  /** موظفو الدوام من هؤلاء، أياً كانت حالتهم (المسير يحاسب منتهي الخدمة حتى آخر يومه) */
  shiftEmployeesAmong(
    tenantId: string,
    employeeIds: string[],
    manager: EntityManager = this.dataSource.manager,
  ): Promise<Employee[]> {
    if (employeeIds.length === 0) return Promise.resolve([]);
    return this.trackedQuery(manager, tenantId)
      .andWhere('employee.id IN (:...employeeIds)', { employeeIds })
      .getMany();
  }

  private trackedQuery(manager: EntityManager, tenantId: string) {
    return manager
      .createQueryBuilder(Employee, 'employee')
      .leftJoinAndSelect('employee.shift', 'shift')
      .where('employee.tenantId = :tenantId', { tenantId })
      .andWhere(
        `(employee.shiftId IS NOT NULL OR EXISTS (
            SELECT 1 FROM shift_assignments a
             WHERE a.employee_id = employee.id
               AND (a.shift_id IS NOT NULL OR a.rotation_id IS NOT NULL)))`,
      );
  }
}
