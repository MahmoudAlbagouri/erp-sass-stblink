// src/common/utils/tax-number.util.ts
// الرقم الضريبي حسب دولة الشركة (common/constants/tax). يُفحص عند إدخاله من
// لوحة التحكم فقط؛ بيع الكاشير لا يُرفض برقم خاطئ.
import { BadRequestException } from '@nestjs/common';
import type { EntityManager } from 'typeorm';
import { getCountry } from '../constants/countries';
import { getTaxProfile, type TaxNumberRule } from '../constants/tax';

const ARABIC_DIGITS = '٠١٢٣٤٥٦٧٨٩';

/**
 * يوحّد الكتابة: أرقام لاتينية، بلا مسافات، وبلا فواصل لدولة رقمها أرقام فقط
 * (المصري يُكتب 123-456-789).
 */
export function normalizeTaxNumber(raw: string, rule: TaxNumberRule): string {
  const text = raw
    .replace(/[٠-٩]/g, (d) => String(ARABIC_DIGITS.indexOf(d)))
    .replace(/\s+/g, '')
    .toUpperCase();
  return rule.digitsOnly ? text.replace(/[-/.]/g, '') : text;
}

export function isValidTaxNumber(value: string, rule: TaxNumberRule): boolean {
  const shape = rule.digitsOnly ? /^\d+$/ : /^[A-Z0-9][A-Z0-9\-/.]*$/;
  return (
    shape.test(value) &&
    value.length >= rule.minLength &&
    value.length <= rule.maxLength
  );
}

/**
 * الرقم كما يُحفظ، أو 400 بصيغته الصحيحة في دولة الشركة. الفارغ ← null.
 * `previous`: رقم محفوظ لم يتغيّر لا يُفحص — تعديل هاتف عميل قديم لا يُرفض برقمه.
 */
export async function taxNumberFor(
  manager: EntityManager,
  tenantId: string,
  raw: string | null | undefined,
  previous?: string | null,
): Promise<string | null> {
  if (!raw?.trim()) return null;
  if (previous && raw.trim() === previous) return previous;

  const [tenant] = await manager.query<{ country: string | null }[]>(
    `SELECT "country" FROM tenants WHERE "id" = $1`,
    [tenantId],
  );
  const rule = getTaxProfile(tenant?.country).taxNumber;
  const value = normalizeTaxNumber(raw, rule);
  if (!isValidTaxNumber(value, rule)) {
    throw new BadRequestException(
      `${rule.label} غير صحيح في ${getCountry(tenant?.country).nameAr} (${rule.hint})`,
    );
  }
  return value;
}
