// src/modules/shifts/utils/shift-time.util.ts

export const DAY_MINUTES = 24 * 60;

/**
 * الاستراحة تُحسب حين يزيد العمل على خمس ساعات متصلة: حد قوانين العمل في
 * السعودية والإمارات ومصر للعمل بلا راحة.
 */
export const BREAK_AFTER_MINUTES = 5 * 60;

/**
 * تحويل نص وقت بصيغة "HH:mm" إلى عدد الدقائق منذ منتصف الليل
 */
export function toMinutes(hhmm: string): number {
  const [h, m] = hhmm.split(':').map((n) => parseInt(n, 10));
  return h * 60 + (m || 0);
}

/** ما يلزم من الوردية لحساب مواعيدها (الكيان نفسه، أو وردية يوم بعينه) */
export interface ShiftTimesLike {
  startTime: string;
  endTime: string;
  gracePeriod?: number;
  secondStart?: string | null;
  secondEnd?: string | null;
  breakMinutes?: number;
  flexible?: boolean;
  latestStart?: string | null;
  requiredMinutes?: number | null;
}

/** فترة عمل بالدقائق من منتصف ليل يوم الوردية (قد تتجاوز 1440) */
export interface ShiftSegment {
  from: number;
  to: number;
}

export interface ShiftWindow {
  startMinutes: number;
  /** نهاية آخر فترة كدقيقة في اليوم (0–1439) */
  endMinutes: number;
  /** true لو الشيفت بيعبر منتصف الليل (مثال: 22:00 -> 06:00) */
  isOvernight: boolean;
  /** مدة العمل المطلوبة: الفترات ناقص الاستراحة (أو المطلوب في الدوام المرن) */
  durationMinutes: number;
  graceMinutes: number;
  /** فترة أو فترتان (وردية مقسومة) */
  segments: ShiftSegment[];
  /** نهاية آخر فترة بالدقائق من منتصف ليل يوم الوردية */
  endOffset: number;
  /** الاستراحة المخصومة من المدة (0 إن كانت الفترات خمس ساعات فأقل) */
  breakMinutes: number;
  flexible: boolean;
  /** آخر موعد حضور في الدوام المرن، بالدقائق من منتصف ليل يوم الوردية */
  latestStartOffset: number | null;
}

/**
 * يحلل بيانات الشيفت (بداية/نهاية/سماحية، وفترة ثانية واستراحة ودوام مرن)
 * ويكتشف هل هو شيفت ليلي، ويحسب مدته الفعلية بالدقائق.
 */
export function getShiftWindow(shift: ShiftTimesLike): ShiftWindow {
  const startMinutes = toMinutes(shift.startTime);
  let firstEnd = toMinutes(shift.endTime);
  if (firstEnd <= startMinutes) firstEnd += DAY_MINUTES;
  const segments: ShiftSegment[] = [{ from: startMinutes, to: firstEnd }];

  if (shift.secondStart && shift.secondEnd) {
    let from = toMinutes(shift.secondStart);
    while (from < firstEnd) from += DAY_MINUTES;
    let to = toMinutes(shift.secondEnd);
    while (to <= from) to += DAY_MINUTES;
    // الفترتان معاً في 24 ساعة؛ ما يتجاوزها خطأ إدخال يُتجاهل
    if (to - startMinutes <= DAY_MINUTES) segments.push({ from, to });
  }

  const endOffset = segments[segments.length - 1].to;
  const scheduled = segments.reduce((sum, s) => sum + s.to - s.from, 0);
  const breakMinutes =
    scheduled > BREAK_AFTER_MINUTES
      ? Math.min(Math.max(shift.breakMinutes ?? 0, 0), scheduled - 1)
      : 0;

  let latestStartOffset: number | null = null;
  if (shift.flexible && shift.latestStart) {
    latestStartOffset = toMinutes(shift.latestStart);
    if (latestStartOffset < startMinutes) latestStartOffset += DAY_MINUTES;
  }
  const flexible = latestStartOffset !== null;
  const durationMinutes =
    flexible && shift.requiredMinutes
      ? shift.requiredMinutes
      : scheduled - breakMinutes;

  return {
    startMinutes,
    endMinutes: endOffset % DAY_MINUTES,
    isOvernight: endOffset >= DAY_MINUTES,
    durationMinutes,
    graceMinutes: shift.gracePeriod ?? 30,
    segments,
    endOffset,
    breakMinutes,
    flexible,
    latestStartOffset,
  };
}

/**
 * يحسب الفرق بالدقائق بين وقت فعلي ووقت مرجعي (كلاهما "دقيقة في اليوم"،
 * أي من 0 إلى 1439)، مع تصحيح الالتفاف حول منتصف الليل بالنسبة للشيفتات الليلية.
 *
 * مثال: شيفت ليلي ينتهي الساعة 06:00 (=360)، وموظف بصم انصراف الساعة 23:50 (=1430)
 * بدون هذا التصحيح هيطلع إنه "انصرف بدري بـ 1070 دقيقة" وهو غلط، والمفروض
 * يترجم لكونه انصرف قبل نهاية الشيفت الفعلي بفارق منطقي بعد لف الساعة.
 */
export function diffMinutesOvernightAware(
  actualMinutes: number,
  referenceMinutes: number,
  isOvernight: boolean,
): number {
  let diff = actualMinutes - referenceMinutes;
  if (isOvernight) {
    if (diff > 12 * 60) diff -= 24 * 60;
    if (diff < -12 * 60) diff += 24 * 60;
  }
  return diff;
}
