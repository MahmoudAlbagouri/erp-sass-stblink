// src/common/utils/money.util.ts
// تقريب المبالغ حسب عملة الشركة: خانتان لأغلب العملات، وثلاث للدينار
// (الكويت، البحرين، الأردن، العراق، تونس، ليبيا) والريال العُماني.
import Decimal from 'decimal.js';
import type { EntityManager } from 'typeorm';
import { getCurrencyDecimals } from '../constants/countries';

/** أقصى خانات عشرية لأي عملة مدعومة — وهي دقة أعمدة المبالغ في قاعدة البيانات */
export const MAX_MONEY_DECIMALS = 3;

/** مبلغ مقرَّب لخانات العملة (نصف لأعلى) */
export function roundMoney(value: Decimal.Value, decimals: number): number {
  return new Decimal(value).toDecimalPlaces(decimals).toNumber();
}

/**
 * عدد خانات عملة الشركة. يُقرأ عند بداية كل عملية تحسب مبالغ (فاتورة، مسير
 * رواتب…) ثم يُمرَّر لدوال الحساب: الشركات المختلفة تُقرَّب مبالغها بشكل مختلف.
 */
/**
 * أجزاء مبلغ مقرّبة مجموعها = المجموع مقرّباً: فرق التقريب على آخر جزء غير صفري
 * (حتى لا يختلف تفصيل المبلغ عنه بقرش).
 */
export function roundMoneyParts(
  parts: Decimal.Value[],
  decimals: number,
): number[] {
  const total = roundMoney(
    parts.reduce<Decimal>((sum, part) => sum.plus(part), new Decimal(0)),
    decimals,
  );
  const rounded = parts.map((part) => roundMoney(part, decimals));
  const last = parts.findLastIndex((part) => !new Decimal(part).isZero());
  if (last >= 0) {
    rounded[last] = roundMoney(
      rounded.reduce(
        (left, part, i) => (i === last ? left : left.minus(part)),
        new Decimal(total),
      ),
      decimals,
    );
  }
  return rounded;
}

export async function moneyDecimalsOf(
  manager: EntityManager,
  tenantId: string,
): Promise<number> {
  const rows: { currency: string }[] = await manager.query(
    `SELECT "currency" FROM tenants WHERE "id" = $1`,
    [tenantId],
  );
  return getCurrencyDecimals(rows[0]?.currency);
}
