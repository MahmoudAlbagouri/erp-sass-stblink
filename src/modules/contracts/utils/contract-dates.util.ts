// src/modules/contracts/utils/contract-dates.util.ts
import { addMonths } from 'date-fns';
import { calculateDurationDays } from '../../../common/utils/date.utils';
import { ProbationPeriod } from '../entities/contract.entity';

/**
 * آخر يوم يغطيه العقد حتى `asOf`: الخدمة (استحقاق الإجازة ومكافأة نهاية الخدمة)
 * تُحسب حتى نهاية العقد لا بعدها، وتجديده يمدّها من نفس النقطة بلا فجوة. عقد
 * مفتوح بلا نهاية يُحسب حتى اليوم المطلوب.
 */
export function coveredUntil(
  contractEnd: Date | string | null | undefined,
  asOf: Date | string,
): { until: Date; ended: boolean } {
  const day = asOf instanceof Date ? asOf : new Date(asOf);
  if (!contractEnd) return { until: day, ended: false };
  const end = contractEnd instanceof Date ? contractEnd : new Date(contractEnd);
  const ended = calculateDurationDays(end, day, false) > 0;
  return { until: ended ? end : day, ended };
}

const PROBATION_MONTHS: Partial<Record<ProbationPeriod, number>> = {
  [ProbationPeriod.THREE_MONTHS]: 3,
  [ProbationPeriod.SIX_MONTHS]: 6,
};

/** تاريخ نهاية فترة التجربة، أو undefined إذا لم توجد فترة تجربة */
export function calculateProbationEndDate(
  startDate: Date,
  probationPeriod?: ProbationPeriod,
): Date | undefined {
  const months = probationPeriod && PROBATION_MONTHS[probationPeriod];
  return months ? addMonths(startDate, months) : undefined;
}

/** تاريخ نهاية العقد: المُدخل يدوياً أولاً، وإلا يُحسب من المدة بالشهور */
export function calculateContractEndDate(
  startDate: Date,
  endDate?: string | Date,
  contractDurationMonths?: number,
): Date | undefined {
  if (endDate) return new Date(endDate);
  if (contractDurationMonths)
    return addMonths(startDate, contractDurationMonths);
  return undefined;
}
