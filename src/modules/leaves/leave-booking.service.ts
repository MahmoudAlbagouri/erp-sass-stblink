// src/modules/leaves/leave-booking.service.ts
import { BadRequestException, Injectable } from '@nestjs/common';
import Decimal from 'decimal.js';
import { EntityManager, In, Not } from 'typeorm';
import { ANNUAL_BALANCE_KINDS } from '../../common/constants/labor';
import { dayKeyInZone } from '../../common/utils/timezone.util';
import { planDay } from '../attendance/attendance-days';
import { AttendanceSettingsService } from '../attendance/attendance-settings.service';
import type { Employee } from '../employees/entities/employee.entity';
import { Roster } from '../shifts/utils/roster';
import { getShiftWindow } from '../shifts/utils/shift-time.util';
import {
  LeaveRequest,
  LeaveStatus,
  type LeaveHalf,
} from './entities/leave-request.entity';
import type { CompanyLeaveType } from './entities/leave-type.entity';
import {
  buildPlan,
  countedDays,
  daysByYear,
  planDays,
  serviceMonths,
  serviceYearOf,
  tiersQuota,
  type LeaveSegment,
} from './leave-plan';

/** يوم بلا وردية تُعرف مدته: ثماني ساعات */
const DEFAULT_DAY_MINUTES = 8 * 60;

export interface LeaveAsk {
  tenantId: string;
  employee: Pick<Employee, 'id' | 'shiftId' | 'shift'>;
  type: CompanyLeaveType;
  start: string;
  end: string;
  halfDay?: LeaveHalf | null;
  fromTime?: Date | null;
  toTime?: Date | null;
  /** بداية الخدمة (بداية العقد): بها سنة الخدمة وأقل مدة */
  serviceStart: string | null;
  /** طلب الموظف لنفسه: المرفق الإلزامي يُفحص */
  self?: boolean;
  attachments?: number;
  /** الطلب نفسه عند إعادة حسابه في الاعتماد */
  excludeId?: string;
  /** عند الاعتماد: لا يُحسب إلا المعتمد قبله */
  approvedOnly?: boolean;
}

export interface LeaveQuote {
  days: number;
  minutes: number | null;
  segments: LeaveSegment[];
}

/**
 * حساب طلب إجازة قبل حفظه أو اعتماده: أيامه المعدودة، وحدود نوعه، وأجر كل يوم
 * من شرائحه. الحكم هنا وحده — الطلب والاعتماد يستدعيانه.
 */
@Injectable()
export class LeaveBookingService {
  constructor(private readonly settings: AttendanceSettingsService) {}

  async quote(ask: LeaveAsk, manager: EntityManager): Promise<LeaveQuote> {
    const { type, tenantId, employee } = ask;
    const bad = (message: string) => new BadRequestException(message);
    const partial = Boolean(ask.halfDay) || Boolean(ask.fromTime);
    if (ask.halfDay && !type.allowHalfDay) {
      throw bad(`${type.name}: لا تُطلب نصف يوم`);
    }
    if (ask.fromTime && !type.allowHours) {
      throw bad(`${type.name}: لا تُطلب بالساعات`);
    }
    if (partial && ask.start !== ask.end) {
      throw bad('نصف اليوم والساعات في يوم واحد');
    }

    const calendar = await this.settings.loadCalendar(
      tenantId,
      ask.start,
      ask.end,
      [employee.id],
      manager,
    );
    const roster = calendar.roster ?? Roster.plain(calendar.zone);
    const plainCalendar = { ...calendar, leaves: new Map() };
    const isWorking = (day: string) => {
      const schedule = roster.scheduleOf(employee, day);
      return (
        planDay(
          plainCalendar,
          employee.id,
          schedule.shift,
          day,
          schedule.source === 'rotation' ? schedule.restDay : undefined,
        ).kind === 'work'
      );
    };

    // الساعات: مدتها من يوم دوامه، وتُعدّ كسراً من يومه
    let share = ask.halfDay ? 0.5 : 1;
    let minutes: number | null = null;
    if (ask.fromTime) {
      if (!ask.toTime || ask.toTime <= ask.fromTime) {
        throw bad('حدد بداية الساعات ونهايتها');
      }
      if (dayKeyInZone(ask.fromTime, calendar.zone) !== ask.start) {
        throw bad('الساعات في يوم الإجازة نفسه');
      }
      minutes = Math.round(
        (ask.toTime.getTime() - ask.fromTime.getTime()) / 60_000,
      );
      const shift = roster.scheduleOf(employee, ask.start).shift;
      const dayMinutes = shift
        ? getShiftWindow(shift).durationMinutes
        : DEFAULT_DAY_MINUTES;
      if (minutes >= dayMinutes) throw bad('ساعات يوم كامل: اطلبها يوماً');
      share = new Decimal(minutes)
        .dividedBy(dayMinutes)
        .toDecimalPlaces(4)
        .toNumber();
    }

    const days = countedDays(
      ask.start,
      ask.end,
      partial || type.countMode === 'working' ? isWorking : undefined,
    );
    if (days.length === 0) {
      throw bad(
        partial
          ? 'اليوم ليس يوم دوام'
          : 'لا أيام عمل في الفترة: كلها راحة أو عطلات',
      );
    }
    const total = new Decimal(days.length).times(share);

    if (
      ask.serviceStart &&
      type.minServiceMonths > 0 &&
      serviceMonths(ask.serviceStart, ask.start) < type.minServiceMonths
    ) {
      throw bad(
        `${type.name} بعد ${type.minServiceMonths} شهراً من بداية الخدمة`,
      );
    }
    if (type.maxDaysPerRequest && total.gt(type.maxDaysPerRequest)) {
      throw bad(
        `${type.name} ${type.maxDaysPerRequest} يوماً على الأكثر في الطلب`,
      );
    }
    if (ask.self && type.requiresAttachment && !ask.attachments) {
      throw bad(`أرفق ما يثبت ${type.name} (تقرير، وثيقة…)`);
    }

    // ما سبقه من النوع نفسه: للحد السنوي وعدد المرات وشرائح الأجر
    const others = await manager.find(LeaveRequest, {
      select: { id: true, payPlan: true },
      where: {
        tenantId,
        employeeId: employee.id,
        leaveTypeId: type.id,
        status: ask.approvedOnly
          ? LeaveStatus.APPROVED
          : In([LeaveStatus.APPROVED, LeaveStatus.PENDING]),
        ...(ask.excludeId ? { id: Not(ask.excludeId) } : {}),
      },
    });
    if (
      type.maxTimesPerService &&
      others.length + 1 > type.maxTimesPerService
    ) {
      throw bad(
        `${type.name} ${type.maxTimesPerService === 1 ? 'مرة واحدة' : `${type.maxTimesPerService} مرات`} في مدة الخدمة`,
      );
    }
    const yearOf = (day: string) => serviceYearOf(ask.serviceStart, day);
    const used = new Map<string, number>();
    for (const other of others) {
      for (const [key, value] of daysByYear(other.payPlan ?? [], yearOf)) {
        used.set(key, (used.get(key) ?? 0) + value);
      }
    }
    if (type.maxDaysPerYear) {
      const asked = new Map<string, number>();
      for (const day of days) {
        asked.set(yearOf(day), (asked.get(yearOf(day)) ?? 0) + share);
      }
      for (const [key, value] of asked) {
        if ((used.get(key) ?? 0) + value > type.maxDaysPerYear + 1e-9) {
          throw bad(
            `${type.name} ${type.maxDaysPerYear} يوماً على الأكثر في السنة`,
          );
        }
      }
    }

    const tiers = ANNUAL_BALANCE_KINDS.includes(type.kind) ? [] : type.payTiers;
    const { segments, overQuota } = buildPlan({
      days,
      share,
      tiers,
      scope: type.tierScope,
      usedBefore: (key) => used.get(key) ?? 0,
      yearOf,
    });
    if (overQuota) {
      const quota = tiersQuota(tiers);
      throw bad(
        `تجاوز حد ${type.name}${quota ? ` (${quota} يوماً ${type.tierScope === 'year' ? 'في السنة' : 'في الطلب'})` : ''}`,
      );
    }
    return {
      days: planDays(segments).toDecimalPlaces(2).toNumber(),
      minutes,
      segments,
    };
  }
}
