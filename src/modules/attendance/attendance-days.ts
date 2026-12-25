// src/modules/attendance/attendance-days.ts
// تقييم "يوم" حضور لموظف — المصدر الوحيد لحالته وساعاته، يستخدمه الملخص
// اليومي والتقرير الشهري وسجل البصمات ومسير الرواتب.
//
// وردية اليوم وحدوده من جدول الدوام (shifts/utils/roster.ts)، وطريقة القياس من
// سياسة الشركة: أول بصمة وآخرها (الافتراضي — أغلب الأجهزة تُركَّب بلا زر
// "حضور/انصراف" فتصل كل بصماتها "حضوراً")، أو أزواج دخول وخروج.
import type { LeaveKind } from '../../common/constants/labor';
import type { Shift } from '../shifts/entities/shift.entity';
import {
  getShiftWindow,
  BREAK_AFTER_MINUTES,
  type ShiftTimesLike,
} from '../shifts/utils/shift-time.util';
import {
  Roster,
  SHIFT_DAY_LEAD_MINUTES,
  type DayShift,
} from '../shifts/utils/roster';
import {
  dayOffsetInZone,
  minutesOfDayInZone,
} from '../../common/utils/timezone.util';
import { AttendanceLog, PunchType } from './entities/attendance-log.entity';
import type {
  GraceMode,
  OvertimeCount,
  PunchPairing,
} from './entities/attendance-settings.entity';
import { nightMinutesWithin, type OvertimeMinutes } from './utils/overtime';

export const DAY_MINUTES = 24 * 60;
export { SHIFT_DAY_LEAD_MINUTES };

/** بصمتان بينهما أقل من هذا ضغطة مزدوجة: تُحسب واحدة في وضع الأزواج */
export const DUPLICATE_PUNCH_SECONDS = 120;

export type AttendanceStatus =
  | 'present'
  | 'late'
  | 'early_leave'
  | 'late_and_early_leave'
  | 'incomplete' // بصمة واحدة بس (حضور بدون انصراف أو العكس)
  | 'absent'
  | 'on_leave'
  | 'on_mission' // مأمورية يوم كامل معتمدة: حاضر بلا بصمة
  | 'off_day' // يوم راحة أسبوعية بلا عمل
  | 'holiday' // عطلة رسمية بلا عمل
  | 'unclassified' // حضر في يوم عمل لكن بلا وردية يُقاس عليها
  | 'not_employed'; // قبل بداية عمله

/** اسم الإجازة في اليوم حين لا يصل اسم نوع الشركة */
export const LEAVE_TYPE_LABELS_AR: Record<LeaveKind, string> = {
  annual: 'إجازة سنوية',
  casual: 'إجازة عارضة',
  unpaid: 'إجازة بدون راتب',
  sick: 'إجازة مرضية',
  maternity: 'إجازة وضع',
  paternity: 'إجازة مولود',
  marriage: 'إجازة زواج',
  bereavement: 'إجازة وفاة',
  hajj: 'إجازة حج',
  study: 'إجازة دراسية',
  other: 'إجازة',
};

export interface CalendarHoliday {
  name: string;
  startDate: string;
  endDate: string;
}

export interface CalendarLeave {
  startDate: string;
  endDate: string;
  type: LeaveKind;
  /** اسم نوع الشركة: «إجازة مرضية» */
  name?: string;
}

/** طريقة قياس اليوم من سياسة الشركة */
export interface EvaluationPolicy {
  graceMode: GraceMode;
  /** تقريب التأخير والانصراف المبكر لأعلى (0 = بلا) */
  lateRounding: number;
  /** تقريب الإضافي لأسفل (0 = بلا) */
  overtimeRounding: number;
  overtimeCount: OvertimeCount;
  punchPairing: PunchPairing;
}

export const DEFAULT_EVALUATION: EvaluationPolicy = {
  graceMode: 'full',
  lateRounding: 0,
  overtimeRounding: 0,
  overtimeCount: 'span',
  punchPairing: 'first_last',
};

/**
 * طلب حضور معتمد يغيّر تقييم يوم: إذن أو مأمورية أو إضافي معتمد — أو إجازة
 * بالساعات أو نصف يوم (`leave`) تغطي وقتها كالإذن.
 */
export interface DayRequest {
  type: 'permission' | 'mission' | 'overtime' | 'leave';
  /** إجازة نصف يوم: نصف الوردية الأول أو الثاني */
  half?: 'first' | 'second' | null;
  date: string;
  /** آخر يوم لمأمورية أيام كاملة */
  endDate: string | null;
  /** إذن أو مأمورية بالساعات */
  from: Date | null;
  to: Date | null;
  /** دقائق الإضافي المعتمدة */
  minutes: number | null;
}

/** ما يلزم لمعرفة نوع كل يوم في فترة، محمَّلاً مرة واحدة */
export interface AttendanceCalendar {
  zone: string;
  weeklyOffDays: number[];
  overtimeMinMinutes: number;
  /** نافذة الليل (HH:mm) لفصل الإضافي الليلي؛ غيابها = لا فصل */
  nightWindow?: NightWindow | null;
  holidays: CalendarHoliday[];
  /** الإجازات المعتمدة لكل موظف */
  leaves: Map<string, CalendarLeave[]>;
  /** جدول الدوام (غيابه = وردية ملف الموظف كل يوم) */
  roster?: Roster;
  evaluation?: EvaluationPolicy;
  /** طلبات الحضور المعتمدة لكل موظف */
  requests?: Map<string, DayRequest[]>;
}

export interface NightWindow {
  from: string;
  to: string;
}

export interface DayPlan {
  kind: 'work' | 'off_day' | 'holiday';
  holidayName?: string;
  leave?: CalendarLeave;
}

/** حضور موظف في يوم واحد */
export interface DayAttendance {
  status: AttendanceStatus;
  checkIn: AttendanceLog | null;
  checkOut: AttendanceLog | null;
  /** دقائق العمل الفعلية: من أول بصمة لآخرها (أو مجموع الأزواج) بلا الاستراحة */
  minutes: number;
  lateMinutes: number;
  earlyLeaveMinutes: number;
  /** خروج أثناء الدوام بين الأزواج (وضع الأزواج وحده) — يُخصم كالتأخير */
  gapMinutes?: number;
  /** ما أعفاه إذن أو مأمورية معتمدة من التأخير والانصراف والخروج */
  excusedMinutes?: number;
  /** ما زاد على مدة الوردية (أو كل العمل في يوم راحة/عطلة) */
  overtimeMinutes: number;
  /**
   * الإضافي بنوعه (مجموعه = overtimeMinutes): يوم العمل يُقسم عادياً وليلياً،
   * ويوم الراحة والعطلة كله من نوعه. به يُسعَّر الإضافي بقانون الدولة.
   */
  overtimeKinds?: Partial<OvertimeMinutes>;
  /** وردية اليوم كما سرت (بعد التعيين والتناوب ورمضان) */
  shift?: DayShift | null;
  leaveReason?: string;
  holidayName?: string;
  logs: AttendanceLog[];
}

// ─── التواريخ ─────────────────────────────────────────────────────────────

/** يوم الأسبوع لتاريخ YYYY-MM-DD (0 = الأحد) — لا يتأثر بالمنطقة الزمنية */
export function weekdayOf(day: string): number {
  return new Date(`${day.slice(0, 10)}T00:00:00Z`).getUTCDay();
}

export function addDays(day: string, days: number): string {
  const date = new Date(`${day.slice(0, 10)}T00:00:00Z`);
  date.setUTCDate(date.getUTCDate() + days);
  return date.toISOString().slice(0, 10);
}

/** تاريخ YYYY-MM-DD موجود فعلاً في التقويم (لا 2026-02-30) */
export function isValidDay(day: string): boolean {
  const date = new Date(`${day}T00:00:00Z`);
  return !Number.isNaN(date.getTime()) && date.toISOString().startsWith(day);
}

/** عدد الأيام من from إلى to (سالب إن سبقه) */
export function dayDiff(from: string, to: string): number {
  return Math.round(
    (Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) /
      86_400_000,
  );
}

/** كل الأيام من from إلى to شاملة */
export function daysBetween(from: string, to: string): string[] {
  const days: string[] = [];
  for (let day = from; day <= to; day = addDays(day, 1)) days.push(day);
  return days;
}

/** عمود date (نص YYYY-MM-DD أو Date) إلى مفتاح يوم */
export function toDayKey(value: string | Date): string {
  return typeof value === 'string'
    ? value.slice(0, 10)
    : value.toISOString().slice(0, 10);
}

// ─── يوم الوردية (لوردية ثابتة بلا جدول) ─────────────────────────────────

/**
 * حدود "اليوم" لموظف بوردية ثابتة: من قبل بدايتها بمهلة حتى نفس اللحظة من
 * اليوم التالي. بلا وردية: اليوم التقويمي بتوقيت الشركة. من له تعيينات أو
 * تناوب: Roster.boundsOf.
 */
export function shiftDayRange(
  day: string,
  zone: string,
  shift?: Shift | null,
): { start: Date; end: Date } {
  return Roster.plain(zone).boundsOf({ id: '_', shift }, day);
}

/** يوم الوردية الذي تنتمي إليه لحظة (وردية ثابتة) */
export function shiftDayOf(
  time: Date,
  zone: string,
  shift?: Shift | null,
): string {
  return Roster.plain(zone).dayOf({ id: '_', shift }, time);
}

// ─── نوع اليوم ────────────────────────────────────────────────────────────

/**
 * يوم عمل، أو راحة أسبوعية، أو عطلة — ومعه إجازة الموظف إن وُجدت. لمن على
 * تناوب: الدورة تقرر (`restDay` true راحة / false عمل) بدل أيام راحة الوردية
 * والشركة؛ غيابه = أيام الراحة المعتادة.
 */
export function planDay(
  calendar: Pick<AttendanceCalendar, 'leaves' | 'holidays' | 'weeklyOffDays'>,
  employeeId: string | undefined,
  shift: Pick<Shift, 'offDays'> | null | undefined,
  day: string,
  restDay?: boolean,
): DayPlan {
  const leave = employeeId
    ? calendar.leaves
        .get(employeeId)
        ?.find((l) => l.startDate <= day && day <= l.endDate)
    : undefined;
  const holiday = calendar.holidays.find(
    (h) => h.startDate <= day && day <= h.endDate,
  );
  if (holiday) return { kind: 'holiday', holidayName: holiday.name, leave };
  if (restDay === true) return { kind: 'off_day', leave };
  if (restDay === false) return { kind: 'work', leave };
  const offDays = shift?.offDays ?? calendar.weeklyOffDays;
  if (offDays.includes(weekdayOf(day))) return { kind: 'off_day', leave };
  return { kind: 'work', leave };
}

// ─── فترات زمنية ──────────────────────────────────────────────────────────

/** فترة بالملّي ثانية [من، إلى) */
type Span = [number, number];

const MINUTE = 60_000;

/** دقائق من `from` إلى `to` (سالبة إن كان `to` قبله) */
export function minutesBetween(from: Date, to: Date): number {
  return Math.round((to.getTime() - from.getTime()) / MINUTE);
}

/** طول اتحاد فترات داخل نافذة (بالملّي ثانية) */
function unionWithin(spans: Span[], window: Span): number {
  const clipped = spans
    .map(([a, b]): Span => [Math.max(a, window[0]), Math.min(b, window[1])])
    .filter(([a, b]) => b > a)
    .sort((x, y) => x[0] - y[0]);
  let total = 0;
  let [curA, curB] = [Number.NaN, Number.NaN];
  for (const [a, b] of clipped) {
    if (Number.isNaN(curA) || a > curB) {
      if (!Number.isNaN(curA)) total += curB - curA;
      [curA, curB] = [a, b];
    } else if (b > curB) {
      curB = b;
    }
  }
  if (!Number.isNaN(curA)) total += curB - curA;
  return total;
}

/** دقائق النافذة غير المغطاة بالفترات */
function uncoveredMinutes(window: Span, covers: Span[]): number {
  if (window[1] <= window[0]) return 0;
  return Math.round(
    (window[1] - window[0] - unionWithin(covers, window)) / MINUTE,
  );
}

function roundUp(minutes: number, block: number): number {
  return block > 0 && minutes > 0
    ? Math.ceil(minutes / block) * block
    : minutes;
}

function roundDown(minutes: number, block: number): number {
  return block > 0 ? Math.floor(minutes / block) * block : minutes;
}

/** فترات الوردية في يومها بالوقت الفعلي */
function shiftSpans(shift: ShiftTimesLike, day: string, zone: string): Span[] {
  return getShiftWindow(shift).segments.map(
    (s): Span => [
      dayOffsetInZone(day, s.from, zone).getTime(),
      dayOffsetInZone(day, s.to, zone).getTime(),
    ],
  );
}

// ─── تقييم اليوم ──────────────────────────────────────────────────────────

/**
 * كم تأخر عن بداية ورديته (بعد السماح)، ولو لم ينصرف بعد: يومه «بصمة واحدة» ولا
 * يُقيَّم كاملاً إلا بانصرافه.
 */
export function arrivalLateMinutes(
  checkIn: Date,
  shift: ShiftTimesLike,
  day: string,
  zone: string,
  graceMode: GraceMode = 'full',
): number {
  const window = getShiftWindow(shift);
  const reference = window.latestStartOffset ?? window.segments[0].from;
  const raw = minutesBetween(dayOffsetInZone(day, reference, zone), checkIn);
  return applyGrace(raw, window.graceMinutes, graceMode);
}

function applyGrace(raw: number, grace: number, mode: GraceMode): number {
  if (raw <= grace) return 0;
  return mode === 'after_grace' ? raw - grace : raw;
}

/** بصمات اليوم بعد حذف الضغطات المزدوجة (وضع الأزواج) */
function dedupe(punches: AttendanceLog[]): AttendanceLog[] {
  const kept: AttendanceLog[] = [];
  for (const punch of punches) {
    const last = kept[kept.length - 1];
    if (
      last &&
      punch.punchTime.getTime() - last.punchTime.getTime() <
        DUPLICATE_PUNCH_SECONDS * 1000
    ) {
      continue;
    }
    kept.push(punch);
  }
  return kept;
}

export interface DayInput {
  /** بصمات اليوم مرتبة زمنياً وضمن حدوده */
  logs: AttendanceLog[];
  shift: ShiftTimesLike | null | undefined;
  day: string;
  zone: string;
  plan: DayPlan;
  overtimeMinMinutes: number;
  night?: NightWindow | null;
  policy?: EvaluationPolicy;
  /** طلبات الموظف المعتمدة (يُختار منها ما يخص اليوم) */
  requests?: DayRequest[];
}

/**
 * يلخّص بصمات موظف في يوم واحد. بلا بصمات: إجازة معتمدة، ثم عطلة، ثم راحة
 * أسبوعية، ثم مأمورية يوم كامل، وإلا غياب. العمل في يوم راحة أو عطلة إضافي كله.
 */
export function evaluateDay(input: DayInput): DayAttendance {
  const { logs, shift, day, zone, plan } = input;
  const policy = input.policy ?? DEFAULT_EVALUATION;
  const requests = (input.requests ?? []).filter((r) =>
    r.from && r.to
      ? r.date === day
      : r.date <= day && day <= (r.endDate ?? r.date),
  );
  const base: DayAttendance = {
    status: 'absent',
    checkIn: null,
    checkOut: null,
    minutes: 0,
    lateMinutes: 0,
    earlyLeaveMinutes: 0,
    overtimeMinutes: 0,
    holidayName: plan.holidayName,
    logs,
  };

  const leaveLog = logs.find((l) => l.punchType === PunchType.LEAVE);
  if (leaveLog) {
    return { ...base, status: 'on_leave', leaveReason: leaveLog.leaveReason };
  }

  const fullMission = requests.some((r) => r.type === 'mission' && !r.from);
  let punches = logs.filter((l) => l.punchType !== PunchType.LEAVE);
  if (policy.punchPairing === 'pairs') punches = dedupe(punches);
  if (punches.length === 0) {
    if (plan.leave) {
      return {
        ...base,
        status: 'on_leave',
        leaveReason: plan.leave.name
          ? `إجازة ${plan.leave.name}`
          : (LEAVE_TYPE_LABELS_AR[plan.leave.type] ?? 'إجازة'),
      };
    }
    if (plan.kind === 'holiday') return { ...base, status: 'holiday' };
    if (plan.kind === 'off_day') return { ...base, status: 'off_day' };
    if (fullMission) return { ...base, status: 'on_mission' };
    return base;
  }

  const checkIn = punches[0];
  const checkOut = punches[punches.length - 1];
  const inAt = checkIn.punchTime.getTime();
  const outAt = checkOut.punchTime.getTime();
  const pairs: Span[] = [];
  if (policy.punchPairing === 'pairs') {
    for (let i = 0; i + 1 < punches.length; i += 2) {
      pairs.push([
        punches[i].punchTime.getTime(),
        punches[i + 1].punchTime.getTime(),
      ]);
    }
  } else {
    pairs.push([inAt, outAt]);
  }
  const unpaired =
    punches.length < 2 ||
    (policy.punchPairing === 'pairs' && punches.length % 2 === 1);

  // العمل الفعلي: الأزواج (أو أول لآخر) بلا فجوة الوردية المقسومة وبلا الاستراحة
  const spans = shift ? shiftSpans(shift, day, zone) : [];
  let worked = Math.round(
    pairs.reduce((sum, [a, b]) => sum + (b - a), 0) / MINUTE,
  );
  if (policy.punchPairing === 'first_last' && spans.length === 2) {
    worked -= Math.round(
      unionWithin([[inAt, outAt]], [spans[0][1], spans[1][0]]) / MINUTE,
    );
  }
  const configuredBreak = shift?.breakMinutes ?? 0;
  if (configuredBreak > 0 && worked > BREAK_AFTER_MINUTES) {
    // الخروج المسجّل بين الأزواج يُحتسب من الاستراحة
    const away =
      policy.punchPairing === 'pairs'
        ? Math.round((outAt - inAt) / MINUTE) - worked
        : 0;
    worked -= Math.min(configuredBreak, Math.max(0, configuredBreak - away));
  }
  worked = Math.max(0, worked);

  const worked0 = { ...base, checkIn, checkOut, minutes: worked };
  if (unpaired) return { ...worked0, status: 'incomplete' };

  const approved = requests
    .filter((r) => r.type === 'overtime')
    .reduce((sum, r) => sum + (r.minutes ?? 0), 0);
  const counted = (extra: number) => {
    let minutes = roundDown(extra, policy.overtimeRounding);
    if (policy.overtimeCount === 'approved') {
      minutes = Math.min(minutes, approved);
    }
    return minutes >= input.overtimeMinMinutes ? minutes : 0;
  };

  if (plan.kind !== 'work') {
    const overtimeMinutes = counted(worked);
    return {
      ...worked0,
      status: 'present',
      overtimeMinutes,
      overtimeKinds: {
        [plan.kind === 'holiday' ? 'holiday' : 'rest_day']: overtimeMinutes,
      },
    };
  }
  if (!shift) return { ...worked0, status: 'unclassified' };

  const window = getShiftWindow(shift);
  const grace = window.graceMinutes;
  // الدوام المرن: يبدأ يومه بحضوره (بين أول موعد وآخره) ويمتد بالمطلوب
  let work = spans;
  let lateFrom = spans[0][0];
  if (window.flexible) {
    const earliest = spans[0][0];
    const latest = dayOffsetInZone(
      day,
      window.latestStartOffset!,
      zone,
    ).getTime();
    const start = Math.min(Math.max(inAt, earliest), latest);
    work = [
      [start, start + (window.durationMinutes + window.breakMinutes) * MINUTE],
    ];
    lateFrom = latest;
  }
  const lastEnd = work[work.length - 1][1];

  // الإذن والمأمورية بالساعات تغطي ما وقع فيها من تأخير أو انصراف أو خروج
  // ونصف يوم الإجازة يغطي نصف مدة الوردية من أولها أو من آخرها
  const half = (window.durationMinutes * MINUTE) / 2;
  const excuses: Span[] = fullMission
    ? [[Number.MIN_SAFE_INTEGER, Number.MAX_SAFE_INTEGER]]
    : [
        ...requests
          .filter((r) => r.type !== 'overtime' && r.from && r.to)
          .map((r): Span => [r.from!.getTime(), r.to!.getTime()]),
        ...requests
          .filter((r) => r.half)
          .map(
            (r): Span =>
              r.half === 'first'
                ? [work[0][0], work[0][0] + half]
                : [lastEnd - half, lastEnd],
          ),
      ];

  const lateWindows = window.flexible
    ? [[lateFrom, inAt] as Span]
    : work.map(([a, b]): Span => [a, Math.min(b, inAt)]);
  const earlyWindows = work.map(([a, b]): Span => [Math.max(a, outAt), b]);
  const sum = (windows: Span[], covers: Span[]) =>
    windows.reduce((total, w) => total + uncoveredMinutes(w, covers), 0);

  const lateRaw = sum(lateWindows, []);
  const earlyRaw = sum(earlyWindows, []);
  const lateLeft = sum(lateWindows, excuses);
  const earlyLeft = sum(earlyWindows, excuses);

  let gapRaw = 0;
  let gapLeft = 0;
  if (policy.punchPairing === 'pairs' && pairs.length > 1) {
    const inside = work.map(
      ([a, b]): Span => [Math.max(a, inAt), Math.min(b, outAt)],
    );
    const allowance = window.breakMinutes;
    gapRaw = Math.max(0, sum(inside, pairs) - allowance);
    gapLeft = Math.max(0, sum(inside, [...pairs, ...excuses]) - allowance);
  }

  const lateMinutes = roundUp(
    applyGrace(lateLeft, grace, policy.graceMode),
    policy.lateRounding,
  );
  const earlyLeaveMinutes = roundUp(
    applyGrace(earlyLeft, grace, policy.graceMode),
    policy.lateRounding,
  );
  const gapMinutes = roundUp(
    applyGrace(gapLeft, grace, policy.graceMode),
    policy.lateRounding,
  );
  const excusedMinutes =
    lateRaw - lateLeft + earlyRaw - earlyLeft + gapRaw - gapLeft;

  let status: AttendanceStatus = 'present';
  if (lateMinutes > 0 && earlyLeaveMinutes > 0) status = 'late_and_early_leave';
  else if (lateMinutes > 0) status = 'late';
  else if (earlyLeaveMinutes > 0) status = 'early_leave';

  // الإضافي: ما زاد على المدة، أو ما بعد نهاية الوردية فقط، أو المعتمد منه
  const afterShift = Math.round(
    unionWithin(pairs, [lastEnd, Number.MAX_SAFE_INTEGER]) / MINUTE,
  );
  const extra =
    policy.overtimeCount === 'after_shift'
      ? afterShift
      : Math.max(0, worked - window.durationMinutes);
  const overtimeMinutes = counted(extra);
  const nightMinutes = overtimeMinutes
    ? Math.min(
        overtimeMinutes,
        nightOutside(
          inAt,
          outAt,
          work[0][0],
          lastEnd,
          zone,
          input.night ?? null,
          policy.overtimeCount !== 'after_shift',
        ),
      )
    : 0;

  return {
    ...worked0,
    status,
    lateMinutes,
    earlyLeaveMinutes,
    ...(gapMinutes > 0 ? { gapMinutes } : {}),
    ...(excusedMinutes > 0 ? { excusedMinutes } : {}),
    overtimeMinutes,
    overtimeKinds: {
      normal: overtimeMinutes - nightMinutes,
      night: nightMinutes,
    },
  };
}

/**
 * دقائق الليل في العمل خارج موعد الوردية (قبل بدايتها وبعد نهايتها): هي التي
 * تكوّن الإضافي، فيُسعَّر ما وقع منها في نافذة الليل بسعر الليل.
 */
function nightOutside(
  inAt: number,
  outAt: number,
  shiftStart: number,
  shiftEnd: number,
  zone: string,
  night: NightWindow | null,
  countBefore: boolean,
): number {
  if (!night) return 0;
  const localMinute = (time: Date) => minutesOfDayInZone(time, zone);
  const before =
    countBefore && inAt < shiftStart
      ? nightMinutesWithin(
          new Date(inAt),
          new Date(Math.min(outAt, shiftStart)),
          night.from,
          night.to,
          localMinute,
        )
      : 0;
  const after =
    outAt > shiftEnd
      ? nightMinutesWithin(
          new Date(Math.max(inAt, shiftEnd)),
          new Date(outAt),
          night.from,
          night.to,
          localMinute,
        )
      : 0;
  return before + after;
}

/** ساعات بخانتين عشريتين */
export function toHours(minutes: number): number {
  return Math.round((minutes / 60) * 100) / 100;
}
