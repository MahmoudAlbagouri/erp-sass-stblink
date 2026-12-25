import { Injectable, Logger } from '@nestjs/common';
import { Cron } from '@nestjs/schedule';
import { InjectDataSource } from '@nestjs/typeorm';
import { DataSource } from 'typeorm';
import { FEATURES } from '../../../common/constants/features';
import { PERMS } from '../../../common/constants/permissions';
import {
  dayKeyInZone,
  dayOffsetInZone,
} from '../../../common/utils/timezone.util';
import { AttendanceService } from '../../attendance/attendance.service';
import { arrivalLateMinutes } from '../../attendance/attendance-days';
import type { Employee } from '../../employees/entities/employee.entity';
import { HrSettingsService } from '../../hr-settings/hr-settings.service';
import { type DayShift, loadRoster } from '../../shifts/utils/roster';
import { getShiftWindow } from '../../shifts/utils/shift-time.util';
import { SubscriptionManagerService } from '../../subscriptions/subscription-manager.service';
import { Audience } from '../notification-audience.service';
import { NotificationLink } from '../notification-links';
import {
  employeeDetail,
  NotificationLookupService,
} from '../notification-lookup.service';
import { NotifierService } from '../notifier.service';
import { type NotificationScanner, scanAllTenants } from './scanner.util';

/** بعد بداية الوردية بهذه المدة بلا بصمة: «لم يحضر بعد» */
const NO_SHOW_AFTER_MINUTES = 60;
/** تأخر مضى عليه أكثر من هذا لا يُنبَّه به (تشغيل متأخر للسيرفر) */
const FRESH_MINUTES = 6 * 60;

/**
 * موظف تأخر أو لم يحضر: تنبيه واحد في اليوم لمديره المباشر ولمن يتابع الحضور،
 * والضغط عليه يفتح ملف هذا الموظف.
 */
@Injectable()
export class AttendanceLateScanner implements NotificationScanner {
  readonly label = 'تنبيهات تأخر الموظفين';
  private readonly logger = new Logger(AttendanceLateScanner.name);

  constructor(
    @InjectDataSource() private readonly dataSource: DataSource,
    private readonly notifier: NotifierService,
    private readonly lookup: NotificationLookupService,
    private readonly attendance: AttendanceService,
    private readonly settings: HrSettingsService,
    private readonly subscriptions: SubscriptionManagerService,
  ) {}

  @Cron('30 */15 * * * *')
  run(): Promise<void> {
    return scanAllTenants(this.dataSource, this, this.logger);
  }

  async scanTenant(tenantId: string, now = new Date()): Promise<void> {
    const policy = await this.settings.get(tenantId);
    if (!policy.notifyLate) return;
    const enabled = await this.subscriptions
      .hasFeature(tenantId, FEATURES.ATTENDANCE_MODULE.name)
      .catch(() => false);
    if (!enabled) return;

    const { zone } = await this.lookup.locale(tenantId);
    const today = dayKeyInZone(now, zone);
    const tracked = await this.attendance.activeShiftEmployees(tenantId);
    // وردية اليوم من جدول الدوام (تناوب، رمضان، موعد يوم الأسبوع)
    const roster = await loadRoster(
      this.dataSource.manager,
      tenantId,
      tracked.map((e) => e.id),
      zone,
    );
    const shiftOf = new Map<string, DayShift>();
    for (const employee of tracked) {
      const shift = roster.shiftOn(employee, today);
      if (shift) shiftOf.set(employee.id, shift);
    }
    const employees = tracked.filter((e) => {
      const shift = shiftOf.get(e.id);
      return shift && this.startedRecently(shift, today, zone, now);
    });
    if (!employees.length) return;

    const days = await this.attendance.attendanceDays(
      tenantId,
      employees,
      today,
      today,
    );
    for (const employee of employees) {
      const day = days.get(employee.id)?.[0];
      const shift = shiftOf.get(employee.id)!;
      if (!day) continue;
      if (day.checkIn) {
        // يوم اكتمل: تأخره بعد الإذن المعتمد؛ لم ينصرف بعد: من وقت حضوره
        const late =
          day.status === 'incomplete'
            ? arrivalLateMinutes(day.checkIn.punchTime, shift, today, zone)
            : day.lateMinutes;
        // عمل في يوم راحة أو عطلة ليس تأخراً
        const workday = !['off_day', 'holiday'].includes(day.status);
        if (late > 0 && workday && !day.holidayName) {
          await this.alert(
            tenantId,
            employee,
            today,
            late,
            { at: day.checkIn.punchTime },
            shift,
          );
        }
      } else if (
        day.status === 'absent' &&
        this.minutesSinceStart(shift, today, zone, now) >= NO_SHOW_AFTER_MINUTES
      ) {
        await this.alert(tenantId, employee, today, null, {}, shift);
      }
    }
  }

  private minutesSinceStart(
    shift: DayShift,
    day: string,
    zone: string,
    now: Date,
  ): number {
    const { startMinutes, latestStartOffset } = getShiftWindow(shift);
    // الدوام المرن: «لم يحضر» يُقاس من آخر موعد حضور
    const start = dayOffsetInZone(day, latestStartOffset ?? startMinutes, zone);
    return (now.getTime() - start.getTime()) / 60_000;
  }

  private startedRecently(
    shift: DayShift,
    day: string,
    zone: string,
    now: Date,
  ): boolean {
    const passed = this.minutesSinceStart(shift, day, zone, now);
    return passed > 0 && passed <= FRESH_MINUTES;
  }

  private async alert(
    tenantId: string,
    employee: Employee,
    day: string,
    lateMinutes: number | null,
    { at }: { at?: Date },
    shift: DayShift,
  ): Promise<void> {
    const ref = {
      id: employee.id,
      fullName: employee.fullName,
      employeeCode: employee.employeeCode,
      branchId: employee.branchId ?? null,
      userId: null,
    };
    const when = at ? await this.lookup.dateTime(tenantId, at) : null;
    await this.notifier.notifySafe({
      tenantId,
      type: 'late_arrival',
      severity: 'warning',
      title:
        lateMinutes === null
          ? `${employee.fullName} لم يحضر بعد`
          : `${employee.fullName} تأخر ${lateMinutes} دقيقة`,
      body:
        lateMinutes === null
          ? `مرّت ساعة على بداية دوامه بلا بصمة`
          : `حضر ${when ?? ''} بعد بداية دوامه`,
      details: [
        employeeDetail(ref),
        { label: 'الدوام', value: shift.name },
        ...(at
          ? [
              {
                label: 'حضر',
                value: at.toISOString(),
                format: 'datetime' as const,
              },
            ]
          : []),
        ...(lateMinutes
          ? [{ label: 'التأخير', value: `${lateMinutes} دقيقة` }]
          : []),
      ],
      entity: { type: 'employee', id: employee.id },
      link: NotificationLink.employee(employee.id, 'attendance'),
      to: [
        ...(employee.managerId ? [Audience.employee(employee.managerId)] : []),
        Audience.can(
          PERMS.ATTENDANCE_SUMMARY_VIEW.name,
          employee.branchId ?? null,
        ),
      ],
      dedupeKey: `late:${employee.id}:${day}:${lateMinutes === null ? 'absent' : 'late'}`,
    });
  }
}
