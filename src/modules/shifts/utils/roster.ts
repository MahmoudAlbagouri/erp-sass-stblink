// src/modules/shifts/utils/roster.ts
// جدول الدوام: أي وردية تسري على الموظف في يوم بعينه، وحدود "يومه".
//
// المصدر بالترتيب: سطر التعيين الساري في اليوم (وردية ثابتة أو تناوب)، وإلا
// وردية الموظف الحالية. ثم يُطبَّق على الوردية موعد رمضان أو موعد يوم الأسبوع.
// كل تقييم للحضور (اليومي والشهري والمسير والاستيراد والقفل) يمر من هنا.
import { EntityManager, In } from 'typeorm';
import {
  dayKeyInZone,
  dayOffsetInZone,
  tenantTimezoneOf,
} from '../../../common/utils/timezone.util';
import { ShiftAssignment } from '../entities/shift-assignment.entity';
import { ShiftHistory } from '../entities/shift-history.entity';
import { ShiftRotation } from '../entities/shift-rotation.entity';
import { Shift } from '../entities/shift.entity';
import { SpecialPeriod } from '../entities/special-period.entity';
import {
  DAY_MINUTES,
  getShiftWindow,
  type ShiftTimesLike,
} from './shift-time.util';

/**
 * "يوم الوردية" يبدأ قبل موعد بدايتها بهذه المدة على الأكثر: من جاء مبكراً أو
 * انصرف متأخراً يُحسب ليومه.
 */
export const SHIFT_DAY_LEAD_MINUTES = 4 * 60;

export type DayShiftVariant = 'base' | 'weekday' | 'ramadan';

/** وردية يوم بعينه بعد تطبيق موعد رمضان أو موعد يوم الأسبوع */
export interface DayShift extends ShiftTimesLike {
  id: string;
  name: string;
  startTime: string;
  endTime: string;
  gracePeriod: number;
  offDays: number[] | null;
  breakMinutes: number;
  secondStart: string | null;
  secondEnd: string | null;
  flexible: boolean;
  latestStart: string | null;
  requiredMinutes: number | null;
  variant: DayShiftVariant;
}

export type ScheduleSource = 'assignment' | 'rotation' | 'employee' | 'none';

export interface DaySchedule {
  /** وردية اليوم المقررة (null = لا عمل مقرر: راحة تناوب أو بلا دوام) */
  shift: DayShift | null;
  /** مواعيد تُحسب بها حدود اليوم: وردية اليوم، ولراحة التناوب آخر وردية قبلها */
  frame: DayShift | null;
  /** راحة بالتناوب: تحل محل أيام راحة الوردية والشركة */
  restDay: boolean;
  source: ScheduleSource;
}

/** ما يلزم من الموظف: معرّفه ووردية ملفه (احتياط حين لا تعيين له) */
export interface RosterEmployee {
  id: string;
  shiftId?: string | null;
  shift?: Shift | null;
}

const NONE: DaySchedule = {
  shift: null,
  frame: null,
  restDay: false,
  source: 'none',
};

// ─── التواريخ (محلية حتى لا يعتمد الملف على موديول الحضور) ─────────────

function weekdayOf(day: string): number {
  return new Date(`${day}T00:00:00Z`).getUTCDay();
}

function addDays(day: string, days: number): string {
  const date = new Date(`${day}T00:00:00Z`);
  date.setUTCDate(date.getUTCDate() + days);
  return date.toISOString().slice(0, 10);
}

function dayDiff(from: string, to: string): number {
  return Math.round(
    (Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) /
      86_400_000,
  );
}

function mod(n: number, m: number): number {
  return ((n % m) + m) % m;
}

function dayKey(value: string | Date): string {
  return typeof value === 'string'
    ? value.slice(0, 10)
    : value.toISOString().slice(0, 10);
}

// ─── وردية اليوم ──────────────────────────────────────────────────────────

/**
 * الوردية كما تسري في يوم: موعد رمضان (فترة واحدة بلا استراحة) إن كان اليوم في
 * فترة رمضان ولها موعده، وإلا موعد يوم الأسبوع إن خُصّص، وإلا موعدها العام.
 */
export function dayShiftOf(
  shift: Shift,
  day: string,
  ramadan: boolean,
): DayShift {
  const base: DayShift = {
    id: shift.id,
    name: shift.name,
    startTime: shift.startTime,
    endTime: shift.endTime,
    gracePeriod: shift.gracePeriod ?? 30,
    offDays: shift.offDays ?? null,
    breakMinutes: shift.breakMinutes ?? 0,
    secondStart: shift.secondStart ?? null,
    secondEnd: shift.secondEnd ?? null,
    flexible: shift.flexible ?? false,
    latestStart: shift.latestStart ?? null,
    requiredMinutes: shift.requiredMinutes ?? null,
    variant: 'base',
  };
  const single = {
    secondStart: null,
    secondEnd: null,
    flexible: false,
    latestStart: null,
    requiredMinutes: null,
  };
  if (ramadan && shift.ramadanStart && shift.ramadanEnd) {
    return {
      ...base,
      ...single,
      startTime: shift.ramadanStart,
      endTime: shift.ramadanEnd,
      breakMinutes: 0,
      variant: 'ramadan',
    };
  }
  const weekday = shift.weekdayTimes?.[String(weekdayOf(day))];
  if (weekday) {
    return {
      ...base,
      ...single,
      startTime: weekday.start,
      endTime: weekday.end,
      variant: 'weekday',
    };
  }
  return base;
}

/** نص الموعد للعرض والحفظ على البند: 08:00-16:00 أو 08:00-12:00 / 16:00-20:00 */
export function shiftLabel(shift: ShiftTimesLike): string {
  const hm = (t: string) => t.slice(0, 5);
  const first = `${hm(shift.startTime)}-${hm(shift.endTime)}`;
  return shift.secondStart && shift.secondEnd
    ? `${first} / ${hm(shift.secondStart)}-${hm(shift.secondEnd)}`
    : first;
}

// ─── الجدول ───────────────────────────────────────────────────────────────

export class Roster {
  private readonly memo = new Map<string, DaySchedule>();
  private readonly boundaryMemo = new Map<string, Date>();

  constructor(
    readonly zone: string,
    private readonly shifts: Map<string, Shift>,
    private readonly assignments: Map<string, ShiftAssignment[]>,
    private readonly rotations: Map<string, ShiftRotation>,
    private readonly ramadan: { startDate: string; endDate: string }[],
    /** نسخ مواعيد الورديات السابقة لكل وردية، مرتبة بآخر يوم سرت فيه */
    private readonly history: Map<string, ShiftHistory[]> = new Map(),
  ) {}

  /** جدول فارغ: كل موظف بوردية ملفه — للاختبارات ولمن لا يحتاج التعيينات */
  static plain(zone: string): Roster {
    return new Roster(zone, new Map(), new Map(), new Map(), []);
  }

  /** الوردية بمواعيدها التي سرت في اليوم (قبل آخر تعديل لها، أو الحالية) */
  private versionOf(shift: Shift, day: string): Shift {
    for (const version of this.history.get(shift.id) ?? []) {
      if (dayKey(version.validUntil) >= day) {
        return { ...shift, ...version.times };
      }
    }
    return shift;
  }

  private dayShift(shift: Shift, day: string): DayShift {
    return dayShiftOf(this.versionOf(shift, day), day, this.isRamadan(day));
  }

  isRamadan(day: string): boolean {
    return this.ramadan.some((p) => p.startDate <= day && day <= p.endDate);
  }

  /** أي دوام يسري على الموظف في هذا اليوم */
  scheduleOf(employee: RosterEmployee, day: string): DaySchedule {
    const key = `${employee.id}|${day}`;
    let schedule = this.memo.get(key);
    if (!schedule) {
      schedule = this.resolve(employee, day);
      this.memo.set(key, schedule);
    }
    return schedule;
  }

  private resolve(employee: RosterEmployee, day: string): DaySchedule {
    const fixed = (shift: Shift, source: ScheduleSource): DaySchedule => {
      const dayShift = this.dayShift(shift, day);
      return { shift: dayShift, frame: dayShift, restDay: false, source };
    };

    const rows = this.assignments.get(employee.id) ?? [];
    let row: ShiftAssignment | undefined;
    for (const candidate of rows) {
      if (dayKey(candidate.effectiveFrom) <= day) row = candidate;
      else break;
    }
    if (!row) {
      const own =
        employee.shift ??
        (employee.shiftId ? this.shifts.get(employee.shiftId) : undefined);
      return own ? fixed(own, 'employee') : NONE;
    }

    if (row.rotationId) {
      const rotation = this.rotations.get(row.rotationId);
      const cycle = rotation?.cycle ?? [];
      if (!rotation || cycle.length === 0)
        return { ...NONE, source: 'rotation' };
      const index = mod(
        dayDiff(dayKey(rotation.anchorDate), day),
        cycle.length,
      );
      const todays = cycle[index] ? this.shifts.get(cycle[index]) : undefined;
      if (todays) return fixed(todays, 'rotation');
      // راحة: حدود يومها بمواعيد آخر وردية قبلها في الدورة
      for (let back = 1; back < cycle.length; back++) {
        const id = cycle[mod(index - back, cycle.length)];
        const previous = id ? this.shifts.get(id) : undefined;
        if (previous) {
          return {
            shift: null,
            frame: this.dayShift(previous, day),
            restDay: true,
            source: 'rotation',
          };
        }
      }
      return { shift: null, frame: null, restDay: true, source: 'rotation' };
    }

    const shift = row.shiftId ? this.shifts.get(row.shiftId) : undefined;
    return shift
      ? fixed(shift, 'assignment')
      : { ...NONE, source: 'assignment' };
  }

  /** وردية الموظف المقررة في يوم (null = لا عمل مقرر) */
  shiftOn(employee: RosterEmployee, day: string): DayShift | null {
    return this.scheduleOf(employee, day).shift;
  }

  /**
   * الحد بين يوم `day` واليوم التالي له: قبل بداية وردية الغد بأربع ساعات، أو
   * بنصف الفجوة بين نهاية اليوم وبداية الغد إن قصرت (تناوب ليلي ثم صباحي)؛ ولا
   * يقع قبل نهاية وردية اليوم بأربع ساعات إن كان الغد راحة.
   */
  private boundaryAfter(employee: RosterEmployee, day: string): Date {
    const key = `${employee.id}|${day}`;
    const cached = this.boundaryMemo.get(key);
    if (cached) return cached;

    const next = addDays(day, 1);
    const today = this.scheduleOf(employee, day);
    const tomorrow = this.scheduleOf(employee, next);
    const lead = SHIFT_DAY_LEAD_MINUTES * 60_000;
    const start = tomorrow.frame
      ? dayOffsetInZone(
          next,
          getShiftWindow(tomorrow.frame).startMinutes,
          this.zone,
        )
      : null;
    const end = today.shift
      ? dayOffsetInZone(day, getShiftWindow(today.shift).endOffset, this.zone)
      : null;

    let boundary: Date;
    if (!start && !end) {
      boundary = dayOffsetInZone(next, 0, this.zone);
    } else if (!start) {
      const midnight = dayOffsetInZone(next, 0, this.zone);
      const after = new Date(end!.getTime() + lead);
      boundary = after > midnight ? after : midnight;
    } else if (!end) {
      boundary = new Date(start.getTime() - lead);
    } else if (tomorrow.shift) {
      const half = Math.max(0, (start.getTime() - end.getTime()) / 2);
      boundary = new Date(start.getTime() - Math.min(lead, half));
    } else {
      const before = start.getTime() - lead;
      const after = end.getTime() + lead;
      boundary = new Date(Math.max(before, after));
    }
    this.boundaryMemo.set(key, boundary);
    return boundary;
  }

  /** حدود يوم الموظف: من الحد مع أمسه حتى الحد مع غده (النهاية غير مشمولة) */
  boundsOf(employee: RosterEmployee, day: string): { start: Date; end: Date } {
    return {
      start: this.boundaryAfter(employee, addDays(day, -1)),
      end: this.boundaryAfter(employee, day),
    };
  }

  /** يوم الموظف الذي تنتمي إليه لحظة */
  dayOf(employee: RosterEmployee, time: Date): string {
    const calendarDay = dayKeyInZone(time, this.zone);
    for (const offset of [0, -1, 1, -2, 2]) {
      const day = addDays(calendarDay, offset);
      const { start, end } = this.boundsOf(employee, day);
      if (time >= start && time < end) return day;
    }
    return calendarDay;
  }
}

/**
 * يحمّل جدول دوام موظفين: ورديات الشركة وتعييناتهم وتناوباتها وفترات رمضان.
 * كلها صغيرة فتُحمَّل كاملة مرة واحدة.
 */
export async function loadRoster(
  manager: EntityManager,
  tenantId: string,
  /** غيابه = تعيينات كل موظفي الشركة */
  employeeIds: string[] | undefined,
  zone?: string,
): Promise<Roster> {
  const ids = employeeIds ? [...new Set(employeeIds)] : undefined;
  const [resolvedZone, shifts, rows, rotations, periods, versions] =
    await Promise.all([
      zone ?? tenantTimezoneOf(manager, tenantId),
      manager.find(Shift, { where: { tenantId } }),
      ids?.length === 0
        ? Promise.resolve([] as ShiftAssignment[])
        : manager.find(ShiftAssignment, {
            where: { tenantId, ...(ids ? { employeeId: In(ids) } : {}) },
            order: { effectiveFrom: 'ASC' },
          }),
      manager.find(ShiftRotation, { where: { tenantId } }),
      manager.find(SpecialPeriod, { where: { tenantId, kind: 'ramadan' } }),
      manager.find(ShiftHistory, {
        where: { tenantId },
        order: { validUntil: 'ASC' },
      }),
    ]);
  const history = new Map<string, ShiftHistory[]>();
  for (const version of versions) {
    const list = history.get(version.shiftId);
    if (list) list.push(version);
    else history.set(version.shiftId, [version]);
  }

  const assignments = new Map<string, ShiftAssignment[]>();
  for (const row of rows) {
    const list = assignments.get(row.employeeId);
    if (list) list.push(row);
    else assignments.set(row.employeeId, [row]);
  }
  return new Roster(
    resolvedZone,
    new Map(shifts.map((s) => [s.id, s])),
    assignments,
    new Map(rotations.map((r) => [r.id, r])),
    periods.map((p) => ({
      startDate: dayKey(p.startDate),
      endDate: dayKey(p.endDate),
    })),
    history,
  );
}

export { DAY_MINUTES };
