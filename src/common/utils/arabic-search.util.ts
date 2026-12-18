// src/common/utils/arabic-search.util.ts
//
// بحث بالاسم يتسامح مع اختلاف الكتابة العربية: «احمد» تجد «أحمد»، و«عطاره»
// تجد «عطارة»، والتشكيل والتطويل لا يمنعان التطابق. والهاتف بأي صيغة:
// «01148438946» تجد «+201148438946».
//
// نفس التوحيد في الويب (`utils/search.ts`) وتطبيق الكاشير (`arabic_search.dart`)
// — فما يجده الكاشير على الشاشة بلا إنترنت يجده المحاسب في لوحة التحكم.

/** الهمزات على الألف ← ا، ى ← ي، ة ← ه */
const MAP_FROM = 'أإآٱىة';
const MAP_TO = 'اااايه';
/** تُحذف: التطويل والتشكيل (فتحة… سكون) والألف الخنجرية */
const DROP = 'ـًٌٍَُِّْٰ';

/** الاسم بعد التوحيد (للمقارنة فقط، لا للعرض) */
export function normalizeArabic(text: string): string {
  let out = '';
  for (const char of text.toLowerCase()) {
    if (DROP.includes(char)) continue;
    const index = MAP_FROM.indexOf(char);
    out += index >= 0 ? MAP_TO[index] : char;
  }
  return out.replace(/\s+/g, ' ').trim();
}

/** نفس التوحيد في SQL على عمود (translate يحذف ما زاد عن المقابل) */
export function normalizedSql(column: string): string {
  return `translate(lower(${column}), '${MAP_FROM}${DROP}', '${MAP_TO}')`;
}

/**
 * أرقام الهاتف من نص البحث بلا أصفار البداية (فتطابق الصيغة الدولية) — null
 * إن كان النص ليس رقماً كافياً للبحث.
 */
export function phoneDigits(search: string): string | null {
  const latin = toLatinDigits(search);
  const digits = latin.replace(/\D/g, '').replace(/^0+/, '');
  return /^[\d\s+()-]+$/.test(latin.trim()) && digits.length >= 3
    ? digits
    : null;
}

/** الأرقام العربية (٠١٢ و۰۱۲) ← 012: لوحة مفاتيح عربية تكتب الهاتف بها */
export function toLatinDigits(text: string): string {
  return text.replace(/[\u0660-\u0669\u06F0-\u06F9]/g, (digit) =>
    String(digit.charCodeAt(0) & 0xf),
  );
}

/**
 * شرط بحث لقائمة: الأعمدة النصية بالتوحيد، وأعمدة الهاتف بالأرقام وحدها،
 * والأعمدة الحرفية (رقم مستند، كود) كما هي.
 */
export function searchCondition(
  search: string,
  columns: { text?: string[]; phone?: string[]; exact?: string[] },
): { sql: string; params: Record<string, string> } {
  const parts: string[] = [];
  const params: Record<string, string> = {
    searchLike: `%${search}%`,
    searchNorm: `%${normalizeArabic(search)}%`,
  };
  for (const column of columns.text ?? []) {
    parts.push(`${normalizedSql(column)} LIKE :searchNorm`);
  }
  for (const column of columns.exact ?? []) {
    parts.push(`${column} ILIKE :searchLike`);
  }
  const digits = phoneDigits(search);
  for (const column of columns.phone ?? []) {
    parts.push(`${column} ILIKE :searchLike`);
    if (digits) {
      parts.push(
        `regexp_replace(COALESCE(${column}, ''), '\\D', '', 'g') LIKE :searchDigits`,
      );
    }
  }
  if (digits) params.searchDigits = `%${digits}%`;
  return { sql: `(${parts.join(' OR ')})`, params };
}
