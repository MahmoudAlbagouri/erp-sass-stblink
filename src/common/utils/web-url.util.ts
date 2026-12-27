// src/common/utils/web-url.util.ts
//
// عنوان الويب العام للروابط التي يرسلها السيرفر نفسه لعملاء الشركة (رابط تتبع
// التوصيل في رسالة واتساب). الويب يبني روابطه من عنوانه هو؛ هذا للسيرفر فقط.

const DEFAULT_WEB_URL = 'https://erp.stblink.com';

/** PUBLIC_WEB_URL، وإلا أول مصدر في WEB_ORIGINS، وإلا عنوان الإنتاج */
export function publicWebUrl(): string {
  const configured =
    process.env.PUBLIC_WEB_URL?.trim() ||
    (process.env.WEB_ORIGINS ?? '').split(',')[0]?.trim() ||
    DEFAULT_WEB_URL;
  return configured.replace(/\/+$/, '');
}

/** رابط تتبع أوردر توصيل للعميل */
export const trackingUrl = (token: string): string =>
  `${publicWebUrl()}/track/${token}`;
