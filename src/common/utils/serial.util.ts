// src/common/utils/serial.util.ts
// الأرقام التسلسلية (IMEI، السيريال) كما يكتبها المستخدم أو يقرؤها الماسح:
// بلا مسافات أو شرطات، بالحروف الكبيرة، والأرقام العربية تُحوَّل لاتينية.

const ARABIC_DIGITS = /[٠-٩۰-۹]/g;

export function normalizeSerial(raw: string): string {
  return raw
    .replace(ARABIC_DIGITS, (d) => {
      const code = d.charCodeAt(0);
      return String(code >= 0x06f0 ? code - 0x06f0 : code - 0x0660);
    })
    .replace(/[\s\-_/.]+/g, '')
    .toUpperCase()
    .slice(0, 100);
}

/** قائمة مُنظَّفة بلا فراغات ولا تكرار (بالترتيب) */
export function normalizeSerials(list?: readonly string[] | null): string[] {
  const seen = new Set<string>();
  for (const raw of list ?? []) {
    const serial = normalizeSerial(String(raw ?? ''));
    if (serial) seen.add(serial);
  }
  return [...seen];
}
