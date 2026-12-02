import { BadRequestException } from '@nestjs/common';
import { getLabor } from '../constants/labor';

/** يزيل المسافات ويحوّل لأحرف كبيرة. يُرجع null إذا كانت القيمة فارغة. */
export function normalizeIban(value?: string | null): string | null {
  if (!value) return null;
  const normalized = value.replace(/\s+/g, '').toUpperCase();
  return normalized || null;
}

const IBAN_SHAPE = /^[A-Z]{2}\d{2}[A-Z0-9]{11,30}$/;

/**
 * آيبان صحيح: شكله، وطوله إن كانت دولته معروفة عندنا، ورقما تحققه (mod 97).
 * لا تُستعمل مكتبة validator: قائمتها لا تعرف عُمان وليبيا واليمن والسودان
 * فترفض حساباتها الصحيحة.
 */
export function isValidIban(value: string): boolean {
  if (!IBAN_SHAPE.test(value)) return false;
  const bank = KNOWN_LENGTH[value.slice(0, 2)];
  if (bank !== undefined && value.length !== bank) return false;
  const rearranged = value.slice(4) + value.slice(0, 4);
  let remainder = 0;
  for (const char of rearranged) {
    const digits = /\d/.test(char) ? char : String(char.charCodeAt(0) - 55);
    for (const digit of digits) {
      remainder = (remainder * 10 + Number(digit)) % 97;
    }
  }
  return remainder === 1;
}

/** أطوال الآيبان المسجّلة (SWIFT) لدول النظام ولمن يكثر التحويل إليه */
const KNOWN_LENGTH: Record<string, number> = {
  SA: 24,
  AE: 23,
  KW: 30,
  QA: 29,
  BH: 22,
  OM: 23,
  JO: 30,
  IQ: 23,
  LB: 28,
  PS: 29,
  YE: 30,
  EG: 29,
  LY: 25,
  TN: 24,
  SD: 18,
  PK: 24,
  TR: 26,
  GB: 22,
  DE: 22,
  FR: 27,
};

/**
 * حساب راتب بنكي صالح لدولة الشركة: آيبان، أو رقم حساب محلي في الدول التي لا
 * تستعمل الآيبان (المغرب، الجزائر، سوريا). يعيد المحفوظ، أو يرفض برسالة الدولة.
 */
export function assertBankAccount(
  value: string | null | undefined,
  country?: string | null,
): string {
  const { bank } = getLabor(country);
  const account = normalizeIban(value);
  if (!account) {
    throw new BadRequestException(
      bank.iban
        ? 'رقم الآيبان مطلوب عند الدفع البنكي'
        : `${bank.label} مطلوب عند الدفع البنكي`,
    );
  }
  if (isValidIban(account)) return account;
  if (bank.iban) throw new BadRequestException('رقم الآيبان غير صالح');
  if (!bank.pattern.test(account)) {
    throw new BadRequestException(`${bank.label} غير صالح`);
  }
  return account;
}
