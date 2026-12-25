// src/modules/attendance/attendance-reports.service.ts
// ملخصات الحضور: اليوم لكل الموظفين (ومن بصم برقم غير مربوط)، وتقرير شهر
// لموظف. الأيام نفسها من AttendanceService (مصدر واحد مع المسير).
import {
  BadRequestException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Between, DataSource, In, Repository } from 'typeorm';
import {
  scopedBranchIds,
  scopedEmployeeWhere,
  assertEmployeeVisible,
  scopedEmployeeIds,
} from '../branches/branch-scope';
import { AttendanceLog } from './entities/attendance-log.entity';
import { Shift } from '../shifts/entities/shift.entity';
import { CurrentUserData } from '../../common/decorators/current-user.decorator';
import { Employee } from '../employees/entities/employee.entity';
import {
  dayKeyInZone,
  startOfDayInZone,
  tenantTimezoneOf,
} from '../../common/utils/timezone.util';
import { AttendanceSettingsService } from './attendance-settings.service';
import {
  addDays,
  arrivalLateMinutes,
  type AttendanceStatus,
  toHours,
} from './attendance-days';
import { type DayShift, shiftLabel } from '../shifts/utils/roster';
import type { GraceMode } from './entities/attendance-settings.entity';
import { employeePin, pinKey } from './utils/attendance-pin';
import { groupBy } from './utils/group-by';
import { AttendanceService, type EmployeeDay } from './attendance.service';

const HOUR_MS = 60 * 60 * 1000;

export interface DailySummaryRow {
  employeeId: string | undefined;
  employeeCode: string;
  employeeName: string | undefined;
  shiftName: string | undefined;
  /** موعد اليوم كما سرى (08:00-16:00، أو بفترتين) */
  shiftTimes: string | null;
  /** null للغائب */
  firstPunch: Date | null;
  lastPunch: Date | null;
  totalMinutes: number;
  lateMinutes: number;
  earlyLeaveMinutes: number;
  /** خروج أثناء الدوام (وضع الأزواج) */
  gapMinutes: number;
  /** ما أعفاه إذن أو مأمورية */
  excusedMinutes: number;
  overtimeMinutes: number;
  status: AttendanceStatus;
  leaveReason?: string;
  holidayName?: string;
  logs: AttendanceLog[];
}

@Injectable()
export class AttendanceReportsService {
  constructor(
    @InjectRepository(AttendanceLog)
    private readonly logRepo: Repository<AttendanceLog>,
    private readonly dataSource: DataSource,
    private readonly settings: AttendanceSettingsService,
    private readonly attendance: AttendanceService,
  ) {}

  /** منطقة الشركة الزمنية: بها تُحدَّد الأيام */
  private zoneOf(tenantId: string): Promise<string> {
    return tenantTimezoneOf(this.dataSource.manager, tenantId);
  }

  // ==========================================================
  // ملخصات الحضور اليومية والشهرية
  // ==========================================================

  /**
   * حضور كل الموظفين النشطين في يوم (YYYY-MM-DD بتوقيت الشركة)، ومعهم من بصم
   * برقم غير مربوط بموظف. من لم يبصم يظهر غائباً — إلا في يوم راحة أو عطلة
   * أو إجازة معتمدة، أو يوم لم يبدأ بعد.
   */
  async getDailySummary(
    dateStr: string,
    user: CurrentUserData,
  ): Promise<DailySummaryRow[]> {
    const zone = await this.zoneOf(user.tenantId);
    const dayStart = dateStr ? startOfDayInZone(dateStr, zone) : null;
    if (!dayStart) {
      throw new BadRequestException('التاريخ مطلوب بصيغة YYYY-MM-DD');
    }
    const day = dayKeyInZone(dayStart, zone);

    const allowed = scopedBranchIds();
    const team = scopedEmployeeIds();
    const employees = await this.dataSource.getRepository(Employee).find({
      where: {
        tenantId: user.tenantId,
        status: 'active',
        ...(allowed ? { branchId: In(allowed) } : {}),
        ...(team ? { id: In(team) } : {}),
      },
      relations: ['shift'],
      order: { fullName: 'ASC' },
    });
    const ids = employees.map((e) => e.id);
    const [calendar, logs, starts] = await Promise.all([
      this.settings.loadCalendar(user.tenantId, day, day, ids),
      // يوم وردية أي موظف يقع ضمن يوم قبل ويومين بعد بداية اليوم التقويمي
      this.logRepo.find({
        where: {
          tenantId: user.tenantId,
          ...scopedEmployeeWhere(),
          punchTime: Between(
            new Date(dayStart.getTime() - 24 * HOUR_MS),
            new Date(dayStart.getTime() + 48 * HOUR_MS),
          ),
        },
        relations: ['employee', 'employee.shift'],
        order: { punchTime: 'ASC' },
      }),
      ids.length
        ? this.attendance.employmentStarts(
            user.tenantId,
            employees,
            zone,
            this.dataSource.manager,
          )
        : new Map<string, string>(),
    ]);

    const grouped = groupBy(
      logs,
      (log) => log.employeeId ?? `pin:${pinKey(log.deviceUserId)}`,
    );
    const dayHasStarted = dayStart.getTime() <= Date.now();
    const results: DailySummaryRow[] = [];

    const addRow = (
      identity: Pick<
        DailySummaryRow,
        'employeeId' | 'employeeCode' | 'employeeName'
      >,
      shift: Shift | null | undefined,
      personLogs: AttendanceLog[],
    ) => {
      const summary = this.attendance.evaluateFor(
        { id: identity.employeeId ?? '', shift: shift ?? undefined },
        day,
        personLogs,
        calendar,
        identity.employeeId ? starts.get(identity.employeeId) : undefined,
      );
      const hasPunches = summary.logs.length > 0;
      if (summary.status === 'not_employed') return;
      if (!hasPunches && (!identity.employeeId || !dayHasStarted)) return;

      results.push({
        ...identity,
        shiftName: summary.shift?.name ?? shift?.name,
        shiftTimes: summary.shift ? shiftLabel(summary.shift) : null,
        firstPunch: summary.checkIn?.punchTime ?? null,
        lastPunch: summary.checkOut?.punchTime ?? null,
        totalMinutes: summary.minutes,
        lateMinutes: shownLateMinutes(
          { ...summary, date: day },
          zone,
          calendar.evaluation?.graceMode,
        ),
        earlyLeaveMinutes: summary.earlyLeaveMinutes,
        gapMinutes: summary.gapMinutes ?? 0,
        excusedMinutes: summary.excusedMinutes ?? 0,
        overtimeMinutes: summary.overtimeMinutes,
        status: summary.status,
        leaveReason: summary.leaveReason,
        holidayName: summary.holidayName,
        logs: summary.logs,
      });
    };

    for (const employee of employees) {
      addRow(
        {
          employeeId: employee.id,
          employeeCode: employeePin(employee),
          employeeName: employee.fullName,
        },
        employee.shift,
        grouped.get(employee.id) ?? [],
      );
      grouped.delete(employee.id);
    }

    // بصمات لموظف غير نشط، أو لرقم جهاز غير مربوط بموظف
    for (const personLogs of grouped.values()) {
      const [first] = personLogs;
      addRow(
        {
          employeeId: first.employeeId,
          employeeCode: first.deviceUserId,
          employeeName: first.employee?.fullName,
        },
        first.employee?.shift,
        personLogs,
      );
    }

    return results;
  }

  /**
   * تقرير موظف لشهر: يوم بيوم حتى اليوم الحالي (أيام لم تأتِ بعد لا تُحسب
   * غياباً). الأيام بتوقيت الشركة.
   */
  async getMonthlyReport(
    employeeId: string,
    month: number,
    year: number,
    user: CurrentUserData,
  ) {
    if (
      !Number.isInteger(month) ||
      month < 1 ||
      month > 12 ||
      !Number.isInteger(year) ||
      year < 2000 ||
      year > 2100
    ) {
      throw new BadRequestException('الشهر أو السنة غير صالحين');
    }

    const employee = await this.dataSource.getRepository(Employee).findOne({
      where: { id: employeeId, tenantId: user.tenantId },
      relations: ['shift'],
    });
    if (!employee) throw new NotFoundException('الموظف غير موجود');
    assertEmployeeVisible(employee, 'الموظف غير موجود');
    return this.monthlyReportFor(employee, month, year);
  }

  /** تقرير شهر لموظف محمَّل بورديته — بلا تحقق صلاحية: على المستدعي */
  async monthlyReportFor(employee: Employee, month: number, year: number) {
    const { id: employeeId, tenantId } = employee;
    const [zone, policy] = await Promise.all([
      this.zoneOf(tenantId),
      this.settings.getPolicy(tenantId),
    ]);
    const first = `${year}-${String(month).padStart(2, '0')}-01`;
    const daysInMonth = new Date(Date.UTC(year, month, 0)).getUTCDate();
    const last = addDays(first, daysInMonth - 1);
    const today = dayKeyInZone(new Date(), zone);
    const until = last < today ? last : today;

    const days =
      until < first
        ? []
        : ((
            await this.attendance.attendanceDays(
              tenantId,
              [employee],
              first,
              until,
            )
          ).get(employee.id) ?? []);

    const dailyBreakdown = days.map((d) => ({
      date: d.date,
      checkIn: d.checkIn?.punchTime ?? null,
      checkOut: d.checkOut?.punchTime ?? null,
      minutes: d.minutes,
      lateMinutes: shownLateMinutes(d, zone, policy.graceMode),
      earlyLeaveMinutes: d.earlyLeaveMinutes,
      gapMinutes: d.gapMinutes ?? 0,
      excusedMinutes: d.excusedMinutes ?? 0,
      shiftName: d.shift?.name ?? null,
      shiftTimes: d.shift ? shiftLabel(d.shift) : null,
      overtimeMinutes: d.overtimeMinutes,
      status: d.status,
      leaveReason: d.leaveReason,
      holidayName: d.holidayName,
      workHours: d.minutes > 0 ? toHours(d.minutes) : undefined,
      overtimeHours:
        d.overtimeMinutes > 0 ? toHours(d.overtimeMinutes) : undefined,
    }));

    const count = (...statuses: AttendanceStatus[]) =>
      days.filter((d) => statuses.includes(d.status)).length;
    const sum = (pick: (d: EmployeeDay) => number) =>
      days.reduce((total, d) => total + pick(d), 0);
    const totalMinutes = sum((d) => d.minutes);
    const totalOvertimeMinutes = sum((d) => d.overtimeMinutes);

    return {
      employeeId,
      month,
      year,
      shiftName: employee.shift?.name,
      totalDays: daysInMonth,
      /** الأيام التي مرّت من الشهر (يساوي totalDays لشهر انتهى) */
      elapsedDays: days.length,
      /** أيام قبل التحاقه (لا تُحسب) */
      notEmployedDays: count('not_employed'),
      offDays: count('off_day'),
      holidayDays: count('holiday'),
      /** أيام العمل المطلوبة: ما مرّ عدا الراحة والعطلات وما قبل التحاقه */
      workingDays: days.length - count('off_day', 'holiday', 'not_employed'),
      presentDays: days.filter((d) => d.checkIn !== null).length,
      leaveDays: count('on_leave'),
      /** مأمورية يوم كامل معتمدة (حاضر بلا بصمة) */
      missionDays: count('on_mission'),
      absentDays: count('absent'),
      incompleteDays: count('incomplete'),
      totalMinutes,
      totalLateMinutes: sum((d) => d.lateMinutes),
      totalEarlyLeaveMinutes: sum((d) => d.earlyLeaveMinutes),
      totalGapMinutes: sum((d) => d.gapMinutes ?? 0),
      totalExcusedMinutes: sum((d) => d.excusedMinutes ?? 0),
      totalOvertimeMinutes,
      totalWorkHours: toHours(totalMinutes),
      totalOvertimeHours: toHours(totalOvertimeMinutes),
      dailyBreakdown,
    };
  }
}

/**
 * التأخير المعروض ليوم: من حضر ولم ينصرف بعد تأخره معروف من بصمته، ولا ينتظر
 * انصرافه. للعرض وحده — مجاميع الشهر تبقى للأيام المكتملة.
 */
function shownLateMinutes(
  day: Pick<EmployeeDay, 'date' | 'status' | 'checkIn' | 'lateMinutes'> & {
    shift?: DayShift | null;
  },
  zone: string,
  graceMode: GraceMode = 'full',
): number {
  return day.status === 'incomplete' && day.checkIn && day.shift
    ? arrivalLateMinutes(
        day.checkIn.punchTime,
        day.shift,
        day.date,
        zone,
        graceMode,
      )
    : day.lateMinutes;
}
