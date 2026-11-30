// الصرف المباشر (خارج المسير): متى يحين، وأي لحظة تُسجَّل له.
import type { EntityManager } from 'typeorm';
import { PayoutMethod } from '../enums/payout.enums';
import { dayOffsetInZone, tenantCalendarOf } from './timezone.util';

const NOON_MINUTES = 12 * 60;

const dayKey = (value: string | Date): string =>
  typeof value === 'string'
    ? value.slice(0, 10)
    : value.toISOString().slice(0, 10);

/**
 * لحظة صرف مستحق مباشر، أو null إن لم يحن تاريخه بعد (تصرفه المهمة الدورية في
 * يومه). تاريخ مضى يُسجَّل بيومه: القيد المحاسبي بيوم أخذ الموظف المبلغ.
 */
export async function directPayoutAt(
  manager: EntityManager,
  tenantId: string,
  payoutDate: string | Date,
): Promise<Date | null> {
  const { zone, today } = await tenantCalendarOf(manager, tenantId);
  const day = dayKey(payoutDate);
  if (day > today) return null;
  return day === today ? new Date() : dayOffsetInZone(day, NOON_MINUTES, zone);
}

export const isDirect = (item: { payoutMethod?: string | null }): boolean =>
  (item.payoutMethod as PayoutMethod | null) === PayoutMethod.DIRECT;

/**
 * «اليوم» عند شركة صف في استعلام (t = tenants): به تختار المهمة الدورية ما حان
 * تاريخ صرفه في كل شركة بتوقيتها.
 */
export const TENANT_TODAY_SQL = `(now() AT TIME ZONE COALESCE(t.timezone, 'Asia/Riyadh'))::date`;
