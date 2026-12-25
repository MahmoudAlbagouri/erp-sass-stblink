// src/modules/auth/auth-sessions.ts
// جلسات الدخول على السيرفر: كل دخول يفتح جلسة، وتوكنا الجلسة يحملان معرّفها
// (sid). التجديد يتحقق أنها قائمة ويمدّها، والخروج أو تغيير كلمة المرور يلغيها.
// دوال على EntityManager (لا خدمة) ليستعملها موديول المستخدمين بلا دوران.
import { EntityManager, IsNull, LessThan, MoreThan, Not } from 'typeorm';
import { AuthSession } from './entities/auth-session.entity';

export type SessionClient = 'web' | 'mobile';

/**
 * عمر الجلسة بلا استخدام (= عمر توكن التجديد) بالأيام. الجوال أطول: الموظف قد
 * يفتح التطبيق مرة في الشهر، ولا يصح أن يُخرجه ذلك.
 */
const SESSION_TTL_DAYS: Record<SessionClient, number> = { web: 7, mobile: 60 };

/** عمر توكن التجديد (والكوكي الذي يحمله) لنوع الجلسة، بالأيام */
export const sessionTtlDaysOf = (client: SessionClient): number =>
  SESSION_TTL_DAYS[client] ?? SESSION_TTL_DAYS.web;

const DAY_MS = 24 * 60 * 60 * 1000;
const expiryOf = (client: SessionClient, from: Date): Date =>
  new Date(from.getTime() + SESSION_TTL_DAYS[client] * DAY_MS);

/**
 * كيف يريد العميل توكناته (يُقرأ من ترويسات طلب الدخول، انظر auth-client):
 * - tokenVersion 2: توكن هوية خفيف، والصلاحيات من السيرفر (GET /auth/me).
 *   غيابه = 1: التوكن القديم بالصلاحيات، لتطبيقات لم تتحدث بعد.
 * - cookieRefresh: توكن التجديد في كوكي HttpOnly لا في جسم الرد (الويب).
 */
export interface SessionOptions {
  client?: SessionClient;
  tokenVersion?: 1 | 2;
  cookieRefresh?: boolean;
}

/** جلسة جديدة، مع حذف جلسات المستخدم المنتهية والملغاة */
export async function openSession(
  manager: EntityManager,
  userId: string,
  options: SessionOptions = {},
): Promise<string> {
  const client = options.client ?? 'web';
  const now = new Date();
  await manager.delete(AuthSession, { userId, expiresAt: LessThan(now) });
  await manager.delete(AuthSession, { userId, revokedAt: LessThan(now) });
  const session = await manager.save(
    manager.create(AuthSession, {
      userId,
      client,
      lastUsedAt: now,
      expiresAt: expiryOf(client, now),
      tokenVersion: options.tokenVersion ?? 1,
      // الكوكي للتوكن الخفيف فقط: القديم كبير لا يتسع له كوكي
      cookieRefresh: options.tokenVersion === 2 && !!options.cookieRefresh,
    }),
  );
  return session.id;
}

/** ما يحتاجه إصدار توكنات الجلسة (null لجلسة غير موجودة) */
export async function sessionTokenState(
  manager: EntityManager,
  sessionId: string,
): Promise<Pick<
  AuthSession,
  'client' | 'tokenVersion' | 'cookieRefresh' | 'supportTenantId'
> | null> {
  return manager.findOne(AuthSession, {
    where: { id: sessionId },
    select: {
      id: true,
      client: true,
      tokenVersion: true,
      cookieRefresh: true,
      supportTenantId: true,
    },
  });
}

/**
 * ترقية جلسة قائمة عند تجديدها: عميل تحدّث (الويب الجديد، أو تطبيق بنسخة
 * أحدث) ومعه جلسة من قبل — تصير توكناتها خفيفة (وتوكن تجديدها في كوكي إن طلب
 * الويب) بلا خروج ولا دخول جديد. ترقية فقط: لا تعود جلسة للشكل القديم.
 */
export async function upgradeSession(
  manager: EntityManager,
  sessionId: string,
  userId: string,
  options: Pick<SessionOptions, 'tokenVersion' | 'cookieRefresh'>,
): Promise<void> {
  if (options.tokenVersion !== 2) return;
  await manager.update(
    AuthSession,
    { id: sessionId, userId },
    {
      tokenVersion: 2,
      ...(options.cookieRefresh ? { cookieRefresh: true } : {}),
    },
  );
}

/** يضع وضع الدعم على الجلسة أو يرفعه (null) */
export async function setSessionSupport(
  manager: EntityManager,
  sessionId: string,
  tenantId: string | null,
): Promise<void> {
  await manager.update(
    AuthSession,
    { id: sessionId },
    { supportTenantId: tenantId },
  );
}

/** يمدّ جلسة قائمة لصاحبها؛ false لجلسة ملغاة أو منتهية أو لغيره */
export async function extendSession(
  manager: EntityManager,
  sessionId: string,
  userId: string,
): Promise<boolean> {
  const now = new Date();
  const session = await manager.findOne(AuthSession, {
    where: {
      id: sessionId,
      userId,
      revokedAt: IsNull(),
      expiresAt: MoreThan(now),
    },
  });
  if (!session) return false;
  await manager.update(AuthSession, session.id, {
    lastUsedAt: now,
    expiresAt: expiryOf(session.client, now),
  });
  return true;
}

/** عمر توكن التجديد لهذه الجلسة، بالأيام */
export async function sessionTtlDays(
  manager: EntityManager,
  sessionId: string,
): Promise<number> {
  const session = await manager.findOne(AuthSession, {
    where: { id: sessionId },
    select: { id: true, client: true },
  });
  return SESSION_TTL_DAYS[session?.client ?? 'web'];
}

export async function revokeSession(
  manager: EntityManager,
  sessionId: string,
  userId: string,
): Promise<void> {
  await manager.update(
    AuthSession,
    { id: sessionId, userId, revokedAt: IsNull() },
    { revokedAt: new Date() },
  );
}

/** كل جلسات المستخدم: بعد تغيير كلمة مروره لا يبقى دخول بالقديمة */
export async function revokeUserSessions(
  manager: EntityManager,
  userId: string,
): Promise<void> {
  await manager.update(
    AuthSession,
    { userId, revokedAt: IsNull() },
    { revokedAt: new Date() },
  );
}

/**
 * جلسات المستخدم القائمة إلا جلسة الجهاز الذي يعمل منه (تغيير كلمة المرور من
 * ملفه): يبقى داخلاً وتخرج باقي أجهزته. بلا جلسة حالية: تُلغى كلها. يعيد عدد
 * الجلسات التي أُلغيت.
 */
export async function revokeOtherSessions(
  manager: EntityManager,
  userId: string,
  keepSessionId: string | undefined,
): Promise<number> {
  const result = await manager.update(
    AuthSession,
    {
      userId,
      revokedAt: IsNull(),
      expiresAt: MoreThan(new Date()),
      ...(keepSessionId ? { id: Not(keepSessionId) } : {}),
    },
    { revokedAt: new Date() },
  );
  return result.affected ?? 0;
}
