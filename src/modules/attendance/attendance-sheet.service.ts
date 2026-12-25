// src/modules/attendance/attendance-sheet.service.ts
// كشف الحضور الشهري للشركة (موظف × يوم بنفس أرقام المسير)، والاستثناءات التي
// تحتاج متابعة (غياب، بصمة واحدة، تأخير، انصراف مبكر، خروج، بلا وردية)، وتصديرهما.
import { BadRequestException, Injectable } from '@nestjs/common';
import { DataSource } from 'typeorm';
import type { CurrentUserData } from '../../common/decorators/current-user.decorator';
import {
  ReportService,
  type ReportColumn,
  type ReportRow,
} from '../../common/reports/report.service';
import { tenantCalendarOf } from '../../common/utils/timezone.util';
import {
  assertBranchVisible,
  scopedBranchIds,
  restrictToScopedEmployees,
} from '../branches/branch-scope';
import { Employee } from '../employees/entities/employee.entity';
import { shiftLabel } from '../shifts/utils/roster';
import {
  addDays,
  dayDiff,
  daysBetween,
  isValidDay,
  toDayKey,
  toHours,
} from './attendance-days';
import { AttendanceService, type EmployeeDay } from './attendance.service';
import { AttendanceRequest } from './entities/attendance-request.entity';

const MAX_EXCEPTION_DAYS = 62;

/** اسم الحالة في الكشف */
export const SHEET_STATUS_LABELS: Record<string, string> = {
  present: 'حاضر',
  late: 'متأخر',
  early_leave: 'انصراف مبكر',
  late_and_early_leave: 'تأخير وانصراف',
  incomplete: 'بصمة واحدة',
  absent: 'غائب',
  on_leave: 'إجازة',
  on_mission: 'مأمورية',
  off_day: 'راحة',
  holiday: 'عطلة',
  unclassified: 'بلا وردية',
  not_employed: '—',
};

export interface SheetFilter {
  month: number;
  year: number;
  branchId?: string;
  departmentId?: string;
}

export interface SheetCell {
  date: string;
  status: string;
  minutes?: number;
  late?: number;
  early?: number;
  gap?: number;
  overtime?: number;
  shift?: string | null;
}

export interface SheetTotals {
  present: number;
  absent: number;
  incomplete: number;
  lateDays: number;
  lateMinutes: number;
  earlyMinutes: number;
  gapMinutes: number;
  overtimeMinutes: number;
  workedMinutes: number;
  leave: number;
  mission: number;
  offDays: number;
  holidays: number;
}

export interface SheetRow {
  employeeId: string;
  employeeCode: string;
  fullName: string;
  departmentName: string | null;
  branchName: string | null;
  cells: SheetCell[];
  totals: SheetTotals;
}

export type ExceptionKind =
  | 'absent'
  | 'incomplete'
  | 'late'
  | 'early_leave'
  | 'gap'
  | 'unclassified';

export const EXCEPTION_LABELS: Record<ExceptionKind, string> = {
  absent: 'غياب',
  incomplete: 'بصمة واحدة',
  late: 'تأخير',
  early_leave: 'انصراف مبكر',
  gap: 'خروج أثناء الدوام',
  unclassified: 'حضر بلا وردية',
};

export interface ExceptionRow {
  date: string;
  employeeId: string;
  employeeCode: string;
  fullName: string;
  branchName: string | null;
  kind: ExceptionKind;
  kindLabel: string;
  minutes: number | null;
  shift: string | null;
  /** له طلب حضور معلّق في اليوم (تصحيح أو إذن) */
  pendingRequest: boolean;
}

@Injectable()
export class AttendanceSheetService {
  constructor(
    private readonly dataSource: DataSource,
    private readonly attendance: AttendanceService,
    private readonly reports: ReportService,
  ) {}

  /** كشف الشهر: كل موظف بدوام في فروعك، يوماً بيوم حتى اليوم */
  async sheet(
    user: CurrentUserData,
    filter: SheetFilter,
  ): Promise<{
    month: number;
    year: number;
    days: string[];
    rows: SheetRow[];
  }> {
    const { tenantId } = user;
    const first = `${filter.year}-${String(filter.month).padStart(2, '0')}-01`;
    const last = addDays(
      first,
      new Date(Date.UTC(filter.year, filter.month, 0)).getUTCDate() - 1,
    );
    const { today } = await tenantCalendarOf(this.dataSource.manager, tenantId);
    const until = last < today ? last : today;
    if (until < first)
      return { month: filter.month, year: filter.year, days: [], rows: [] };

    const employees = await this.employeesOf(user, filter, first);
    const days = await this.attendance.attendanceDays(
      tenantId,
      employees,
      first,
      until,
    );
    const dates = daysBetween(first, until);
    const rows = employees.map((employee) => {
      const list = days.get(employee.id) ?? [];
      return {
        employeeId: employee.id,
        employeeCode: employee.employeeCode,
        fullName: employee.fullName,
        departmentName: employee.department?.name ?? null,
        branchName: employee.branch?.name ?? null,
        cells: list.map(cellOf),
        totals: totalsOf(list),
      };
    });
    return { month: filter.month, year: filter.year, days: dates, rows };
  }

  /** ما يحتاج متابعة في فترة (حتى 62 يوماً، حتى أمس — واليوم للغياب) */
  async exceptions(
    user: CurrentUserData,
    from: string,
    to: string,
    branchId?: string,
  ): Promise<ExceptionRow[]> {
    const { tenantId } = user;
    if (!isValidDay(from) || !isValidDay(to) || to < from) {
      throw new BadRequestException('الفترة غير صالحة');
    }
    if (dayDiff(from, to) + 1 > MAX_EXCEPTION_DAYS) {
      throw new BadRequestException(
        `الفترة ${MAX_EXCEPTION_DAYS} يوماً على الأكثر`,
      );
    }
    const { today } = await tenantCalendarOf(this.dataSource.manager, tenantId);
    const until = to < today ? to : today;
    if (until < from) return [];

    const employees = await this.employeesOf(user, { branchId }, from);
    const days = await this.attendance.attendanceDays(
      tenantId,
      employees,
      from,
      until,
    );
    const pending = await this.pendingDays(
      tenantId,
      employees.map((e) => e.id),
      from,
      until,
    );
    const result: ExceptionRow[] = [];
    for (const employee of employees) {
      for (const day of days.get(employee.id) ?? []) {
        // يوم لم ينتهِ: بصمته الواحدة وانصرافه لم يُحسما بعد
        const finished = day.date < today;
        const add = (kind: ExceptionKind, minutes: number | null) =>
          result.push({
            date: day.date,
            employeeId: employee.id,
            employeeCode: employee.employeeCode,
            fullName: employee.fullName,
            branchName: employee.branch?.name ?? null,
            kind,
            kindLabel: EXCEPTION_LABELS[kind],
            minutes,
            shift: day.shift ? shiftLabel(day.shift) : null,
            pendingRequest: pending.has(`${employee.id}|${day.date}`),
          });
        if (day.status === 'absent' && (finished || day.date === today))
          add('absent', null);
        if (!finished) continue;
        if (day.status === 'incomplete') add('incomplete', null);
        if (day.status === 'unclassified') add('unclassified', day.minutes);
        if (day.lateMinutes > 0) add('late', day.lateMinutes);
        if (day.earlyLeaveMinutes > 0)
          add('early_leave', day.earlyLeaveMinutes);
        if (day.gapMinutes) add('gap', day.gapMinutes);
      }
    }
    return result.sort(
      (a, b) =>
        b.date.localeCompare(a.date) || a.fullName.localeCompare(b.fullName),
    );
  }

  /** تصدير الكشف: Excel يوماً بيوم مع المجاميع، وPDF المجاميع وحدها */
  async exportSheet(
    user: CurrentUserData,
    filter: SheetFilter,
    type: string,
  ): Promise<Buffer> {
    const { days, rows } = await this.sheet(user, filter);
    const excel = type === 'excel';
    const columns: ReportColumn[] = [
      { header: 'الموظف', key: 'fullName' },
      { header: 'الكود', key: 'employeeCode' },
      ...(excel ? days.map((d) => ({ header: d.slice(5), key: `d${d}` })) : []),
      { header: 'حضور', key: 'present' },
      { header: 'غياب', key: 'absent' },
      { header: 'بصمة واحدة', key: 'incomplete' },
      { header: 'أيام التأخير', key: 'lateDays' },
      { header: 'ساعات التأخير والانصراف', key: 'shortHours' },
      { header: 'ساعات إضافية', key: 'overtimeHours' },
      { header: 'إجازة', key: 'leave' },
      { header: 'مأمورية', key: 'mission' },
    ];
    const data: ReportRow[] = rows.map((row) => {
      const t = row.totals;
      const cells: ReportRow = {};
      if (excel) {
        for (const cell of row.cells) {
          const late = (cell.late ?? 0) + (cell.early ?? 0) + (cell.gap ?? 0);
          cells[`d${cell.date}`] =
            (SHEET_STATUS_LABELS[cell.status] ?? cell.status) +
            (late ? ` ${late}د` : '') +
            (cell.overtime ? ` +${cell.overtime}د` : '');
        }
      }
      return {
        fullName: row.fullName,
        employeeCode: row.employeeCode,
        ...cells,
        present: t.present,
        absent: t.absent,
        incomplete: t.incomplete,
        lateDays: t.lateDays,
        shortHours: toHours(t.lateMinutes + t.earlyMinutes + t.gapMinutes),
        overtimeHours: toHours(t.overtimeMinutes),
        leave: t.leave,
        mission: t.mission,
      };
    });
    return this.reports.generate(type, {
      rows: data,
      columns,
      title: `كشف الحضور ${filter.year}-${String(filter.month).padStart(2, '0')}`,
    });
  }

  /** موظفو الدوام في فروعك (ومن انتهت خدمته داخل الفترة) */
  private async employeesOf(
    user: CurrentUserData,
    filter: Pick<SheetFilter, 'branchId' | 'departmentId'>,
    from: string,
  ): Promise<Employee[]> {
    if (filter.branchId)
      assertBranchVisible(filter.branchId, 'الفرع غير موجود');
    const allowed = scopedBranchIds();
    const qb = this.dataSource.manager
      .createQueryBuilder(Employee, 'employee')
      .leftJoinAndSelect('employee.shift', 'shift')
      .leftJoinAndSelect('employee.department', 'department')
      .leftJoinAndSelect('employee.branch', 'branch')
      .where('employee.tenantId = :tenantId', { tenantId: user.tenantId })
      .andWhere(
        `(employee.status = 'active' OR employee.terminationDate >= :from)`,
        { from },
      )
      .andWhere(
        `(employee.shiftId IS NOT NULL OR EXISTS (
            SELECT 1 FROM shift_assignments a
             WHERE a.employee_id = employee.id
               AND (a.shift_id IS NOT NULL OR a.rotation_id IS NOT NULL)))`,
      )
      .orderBy('employee.fullName', 'ASC');
    if (allowed) {
      qb.andWhere('employee.branchId IN (:...allowed)', {
        allowed: allowed.length
          ? allowed
          : ['00000000-0000-0000-0000-000000000000'],
      });
    }
    restrictToScopedEmployees(qb, 'employee.id');
    if (filter.branchId)
      qb.andWhere('employee.branchId = :branchId', {
        branchId: filter.branchId,
      });
    if (filter.departmentId) {
      qb.andWhere('employee.departmentId = :departmentId', {
        departmentId: filter.departmentId,
      });
    }
    return qb.getMany();
  }

  /** أيام لها طلب حضور معلّق: «موظف|يوم» */
  private async pendingDays(
    tenantId: string,
    employeeIds: string[],
    from: string,
    to: string,
  ): Promise<Set<string>> {
    if (employeeIds.length === 0) return new Set();
    const rows = await this.dataSource.manager
      .createQueryBuilder(AttendanceRequest, 'r')
      .select(['r.employeeId', 'r.date', 'r.endDate'])
      .where('r.tenant_id = :tenantId', { tenantId })
      .andWhere(`r.status = 'pending'`)
      .andWhere('r.employee_id IN (:...employeeIds)', { employeeIds })
      .andWhere('r.date <= :to AND COALESCE(r.end_date, r.date) >= :from', {
        from,
        to,
      })
      .getMany();
    const result = new Set<string>();
    for (const row of rows) {
      const end = toDayKey(row.endDate ?? row.date);
      for (let day = toDayKey(row.date); day <= end; day = addDays(day, 1)) {
        result.add(`${row.employeeId}|${day}`);
      }
    }
    return result;
  }
}

function cellOf(day: EmployeeDay): SheetCell {
  return {
    date: day.date,
    status: day.status,
    ...(day.minutes ? { minutes: day.minutes } : {}),
    ...(day.lateMinutes ? { late: day.lateMinutes } : {}),
    ...(day.earlyLeaveMinutes ? { early: day.earlyLeaveMinutes } : {}),
    ...(day.gapMinutes ? { gap: day.gapMinutes } : {}),
    ...(day.overtimeMinutes ? { overtime: day.overtimeMinutes } : {}),
    shift: day.shift ? shiftLabel(day.shift) : null,
  };
}

function totalsOf(list: EmployeeDay[]): SheetTotals {
  const count = (...statuses: string[]) =>
    list.filter((d) => statuses.includes(d.status)).length;
  const sum = (pick: (d: EmployeeDay) => number) =>
    list.reduce((total, d) => total + pick(d), 0);
  return {
    present: list.filter((d) => d.checkIn !== null || d.status === 'on_mission')
      .length,
    absent: count('absent'),
    incomplete: count('incomplete'),
    lateDays: list.filter((d) => d.lateMinutes > 0).length,
    lateMinutes: sum((d) => d.lateMinutes),
    earlyMinutes: sum((d) => d.earlyLeaveMinutes),
    gapMinutes: sum((d) => d.gapMinutes ?? 0),
    overtimeMinutes: sum((d) => d.overtimeMinutes),
    workedMinutes: sum((d) => d.minutes),
    leave: count('on_leave'),
    mission: count('on_mission'),
    offDays: count('off_day'),
    holidays: count('holiday'),
  };
}
