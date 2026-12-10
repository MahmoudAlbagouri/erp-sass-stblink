// src/modules/auth/auth-client.ts
// كيف يستلم العميل توكناته، وحماية كوكي التجديد.
//
// الويب: توكن الوصول في ذاكرة الصفحة فقط، وتوكن التجديد في كوكي HttpOnly
// يضعه السيرفر — لا يقرؤه JavaScript، فثغرة XSS لا تسرق جلسة. الكوكي
// SameSite=Strict على مسار /auth وحده، ومسارات الكوكي تشترط فوق ذلك ترويسة
// X-Requested-With (تفرض preflight) ومصدراً من WEB_ORIGINS: لا يجدّد موقع آخر
// جلسة أحد.
//
// الجوال: التوكنان في جسم الرد كما كانا (يحفظهما في Keychain/Keystore).
import { ForbiddenException } from '@nestjs/common';
import type { Request, Response } from 'express';
import type { SessionOptions } from './auth-sessions';

/** يطلب العميل التوكن الخفيف: الصلاحيات من GET /auth/me لا من التوكن */
export const AUTH_VERSION_HEADER = 'x-auth-version';
/** `cookie`: توكن التجديد في كوكي HttpOnly (الويب) */
export const AUTH_TRANSPORT_HEADER = 'x-auth-transport';
/** مسارات الكوكي تشترطها: طلب من صفحة الويب لا من نموذج في موقع آخر */
export const WEB_CLIENT_HEADER = 'x-requested-with';
export const WEB_CLIENT_VALUE = 'stb-web';

export const REFRESH_COOKIE = 'stb_rt';
const REFRESH_COOKIE_PATH = '/auth';
const DAY_MS = 24 * 60 * 60 * 1000;

const DEFAULT_WEB_ORIGINS = ['https://erp.stblink.com'];

/** خيارات الجلسة من ترويسات طلب الدخول/التسجيل */
export function sessionOptionsFrom(
  request: Request,
): Pick<SessionOptions, 'tokenVersion' | 'cookieRefresh'> {
  const tokenVersion = header(request, AUTH_VERSION_HEADER) === '2' ? 2 : 1;
  return {
    tokenVersion,
    cookieRefresh:
      tokenVersion === 2 && header(request, AUTH_TRANSPORT_HEADER) === 'cookie',
  };
}

/** قيمة كوكي من الطلب (بلا cookie-parser) */
export function readCookie(request: Request, name: string): string | null {
  const raw = request.headers.cookie;
  if (!raw) return null;
  for (const part of raw.split(';')) {
    const index = part.indexOf('=');
    if (index < 0 || part.slice(0, index).trim() !== name) continue;
    try {
      return decodeURIComponent(part.slice(index + 1).trim()) || null;
    } catch {
      return null;
    }
  }
  return null;
}

export function setRefreshCookie(
  request: Request,
  response: Response,
  token: string,
  days: number,
): void {
  response.cookie(REFRESH_COOKIE, token, {
    ...cookieBase(request),
    maxAge: days * DAY_MS,
  });
}

export function clearRefreshCookie(request: Request, response: Response): void {
  response.clearCookie(REFRESH_COOKIE, cookieBase(request));
}

/**
 * طلب يحمل كوكي التجديد يجب أن يأتي من صفحة الويب نفسها. SameSite=Strict يمنع
 * المواقع الأخرى أصلاً؛ هذا خط ثانٍ لا يعتمد على المتصفح وحده.
 */
export function assertWebRequest(request: Request): void {
  if (header(request, WEB_CLIENT_HEADER) !== WEB_CLIENT_VALUE) {
    throw new ForbiddenException('طلب غير مسموح');
  }
  const origin = header(request, 'origin');
  if (origin && !isAllowedOrigin(origin)) {
    throw new ForbiddenException('طلب غير مسموح');
  }
}

/**
 * مصادر الويب المسموح لها بكوكي التجديد: WEB_ORIGINS (مفصولة بفواصل)، أو
 * الافتراضي. خارج الإنتاج يُسمح بـ localhost بأي منفذ للتطوير.
 */
export function isAllowedOrigin(origin: string): boolean {
  const configured = (process.env.WEB_ORIGINS ?? '')
    .split(',')
    .map((entry) => entry.trim().replace(/\/$/, ''))
    .filter(Boolean);
  const allowed = configured.length ? configured : DEFAULT_WEB_ORIGINS;
  if (allowed.includes(origin.replace(/\/$/, ''))) return true;
  return (
    process.env.NODE_ENV !== 'production' &&
    /^https?:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/.test(origin)
  );
}

function cookieBase(request: Request) {
  return {
    httpOnly: true,
    // HTTPS في الإنتاج دائماً؛ محلياً على http يُرفض كوكي Secure
    secure: process.env.NODE_ENV === 'production' || isHttps(request),
    sameSite: 'strict' as const,
    path: REFRESH_COOKIE_PATH,
  };
}

function isHttps(request: Request): boolean {
  return request.secure || header(request, 'x-forwarded-proto') === 'https';
}

function header(request: Request, name: string): string | undefined {
  const value = request.headers[name];
  return Array.isArray(value) ? value[0] : value;
}
