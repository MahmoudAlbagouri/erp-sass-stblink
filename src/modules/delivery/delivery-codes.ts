// src/modules/delivery/delivery-codes.ts
//
// رابط التتبع وكود التسليم: كلاهما عشوائي من مولّد التشفير (لا Math.random).
import { randomBytes, randomInt } from 'crypto';

/** مفتاح رابط التتبع: 128 بت (22 حرفاً base64url) — لا يُخمَّن */
export const newTrackingToken = (): string =>
  randomBytes(16).toString('base64url');

/** كود التسليم: 4 أرقام يعطيها العميل للطيار */
export const newDeliveryCode = (): string =>
  String(randomInt(0, 10_000)).padStart(4, '0');

/** الكود كما كتبه الطيار أو المكتب: أرقام فقط (أرقام عربية مقبولة) */
export function normalizeCode(code?: string | null): string | null {
  if (!code) return null;
  const western = code.replace(/[٠-٩]/g, (d) =>
    String('٠١٢٣٤٥٦٧٨٩'.indexOf(d)),
  );
  const digits = western.replace(/\D/g, '');
  return digits || null;
}

/** محاولات الكود الخطأ من الطيار وهو متصل قبل قفل الإدخال */
export const MAX_CODE_ATTEMPTS = 5;
