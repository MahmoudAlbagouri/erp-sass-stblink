// src/modules/authz/authz.service.ts
// الصلاحيات الفعلية تُحسب هنا مع كل طلب — التوكن يثبت الهوية والجلسة فقط.
//
// لماذا لا نثق بصلاحيات داخل التوكن (حتى في التوكن القديم الذي يحملها):
// - سحب صلاحية أو إيقاف حساب أو الخروج يسري من الطلب التالي، لا بعد ربع ساعة.
// - حجم التوكن ثابت مهما زادت الصلاحيات (151 صلاحية جعلته 6.4KB فرفضه المتصفح).
// - نماذج أغنى لاحقاً (دور لكل فرع، أكثر من دور) لا تمس التوكن ولا العملاء.
//
// الأداء: ذاكرة مؤقتة لكل دور (صلاحياته مشتركة بين موظفيه) ولكل مستخدم ولكل
// جلسة، تُمسح فور أي تغيير (انظر invalidate*)، وعمرها القصير شبكة أمان.
import { Injectable } from '@nestjs/common';
import { OnEvent } from '@nestjs/event-emitter';
import { InjectEntityManager } from '@nestjs/typeorm';
import { createHash } from 'crypto';
import { EntityManager, IsNull, MoreThan } from 'typeorm';
import { UserStatus } from '../../common/enums/user.enums';
import type {
  AuthRole,
  CurrentUserData,
  JwtPayload,
} from '../../common/types/auth.types';
import type { DataScope } from '../../common/constants/data-scope';
import { tenantCalendarOf } from '../../common/utils/timezone.util';
import { delegatedAccess } from '../approvals/delegations.util';
import { teamMemberIds } from '../approvals/org.util';
import { AuthSession } from '../auth/entities/auth-session.entity';
import { TtlCache } from './ttl-cache';

/** صلاحيات مستخدم كما يراها السيرفر الآن */
export interface ResolvedAccess {
  userId: string;
  tenantId: string | null;
  employeeId: string | null;
  isSuperAdmin: boolean;
  isSystemAdmin: boolean;
  isDisclaimerAccepted: boolean;
  /** الدور بصلاحياته (نفس شكل role في التوكن القديم) — null بلا دور ولا تفويض */
  role: AuthRole | null;
  /** أسماء الصلاحيات مرتبة: صلاحيات الدور + ما فُوِّض له اليوم */
  permissions: readonly string[];
  /** الفروع المقيَّد بها (فارغة = كل الفروع) */
  branchIds: readonly string[];
  /** نطاق رؤية الموظفين بعد التفويض (انظر scopeOf) */
  dataScope: DataScope;
  /**
   * الفريق حين يكون النطاق team: هو نفسه ومن تحته في الهيكل (ومن ينوب عنهم،
   * وقسمه إن كان رئيسه والشركة فعّلت ذلك). null = كل الموظفين.
   */
  teamEmployeeIds: readonly string[] | null;
  /** بصمة ما سبق: تتغير بتغير أي منه (X-Access-Version) */
  version: string;
}

/** حالة جلسة قائمة (غير ملغاة ولا منتهية) */
export interface SessionState {
  userId: string;
  tokenVersion: number;
  cookieRefresh: boolean;
  supportTenantId: string | null;
  /** انتهاء الجلسة نفسها: الذاكرة لا تُبقيها بعده */
  expiresAt: number;
}

interface RoleEntry {
  id: string;
  name: string;
  permissions: readonly string[];
  dataScope: DataScope;
}

const USER_TTL_MS = 60_000;
const ROLE_TTL_MS = 5 * 60_000;
const SESSION_TTL_MS = 30_000;

/** بصمة قصيرة ثابتة لقيمة */
export const fingerprint = (value: unknown): string =>
  createHash('sha256').update(JSON.stringify(value)).digest('hex').slice(0, 16);

@Injectable()
export class AuthzService {
  private readonly users = new TtlCache<ResolvedAccess | null>(USER_TTL_MS);
  private readonly roles = new TtlCache<RoleEntry | null>(ROLE_TTL_MS);
  private readonly sessions = new TtlCache<SessionState | null>(SESSION_TTL_MS);

  constructor(@InjectEntityManager() private readonly manager: EntityManager) {}

  // ─── التحقق من الطلب ─────────────────────────────────────────────────────

  /**
   * صاحب التوكن كما يراه السيرفر الآن، أو null (جلسة ملغاة، حساب موقوف أو
   * محذوف، وضع دعم انتهى). التوقيع تحقق منه passport قبل هذا.
   */
  async authenticate(payload: JwtPayload): Promise<CurrentUserData | null> {
    // توكن دعم صادر قبل ربط وضع الدعم بالجلسة: يعمل حتى ينتهي (ربع ساعة)
    if (!payload.sid) return payload.supportBy ? legacySupport(payload) : null;

    const session = await this.session(payload.sid);
    if (!session || session.userId !== payload.sub) return null;

    if (payload.supportBy) {
      if (!payload.tenantId || session.supportTenantId !== payload.tenantId) {
        return null;
      }
      const owner = await this.resolveUser(payload.sub);
      if (!owner?.isSystemAdmin) return null;
      return {
        ...supportIdentity(payload),
        sessionId: payload.sid,
        accessVersion: fingerprint(['support', payload.tenantId]),
      };
    }

    const access = await this.resolveUser(payload.sub);
    if (!access || access.tenantId !== (payload.tenantId ?? null)) return null;
    return {
      id: access.userId,
      tenantId: access.tenantId as string,
      isSuperAdmin: access.isSuperAdmin,
      isSystemAdmin: access.isSystemAdmin,
      isDisclaimerAccepted: access.isDisclaimerAccepted,
      employeeId: access.employeeId ?? undefined,
      role: access.role,
      permissions: [...access.permissions],
      branchIds: [...access.branchIds],
      dataScope: access.dataScope,
      teamEmployeeIds: access.teamEmployeeIds
        ? [...access.teamEmployeeIds]
        : null,
      country: payload.country,
      currency: payload.currency,
      timezone: payload.timezone,
      sessionId: payload.sid,
      accessVersion: access.version,
    };
  }

  /** جلسة قائمة، أو null */
  session(sessionId: string): Promise<SessionState | null> {
    return this.sessions
      .get(sessionId, () => this.loadSession(sessionId))
      .then((state) =>
        state && state.expiresAt <= Date.now()
          ? // ربما مُدّت بتجديد بعد حفظها هنا: نسأل القاعدة
            this.reloadSession(sessionId)
          : state,
      );
  }

  /** صلاحيات المستخدم الآن (null لحساب غير موجود أو غير نشط) */
  resolveUser(userId: string): Promise<ResolvedAccess | null> {
    return this.users.get(userId, () => this.loadUser(userId));
  }

  // ─── المسح فور التغيير ───────────────────────────────────────────────────

  invalidateUser(...userIds: (string | null | undefined)[]): void {
    for (const id of userIds) if (id) this.users.delete(id);
  }

  /** كل مستخدمي الشركة (تفويض، أو دور يتأثر به بدلاء موظفيه) */
  invalidateTenant(tenantId: string | null | undefined): void {
    if (!tenantId) return;
    this.users.deleteWhere((access) => access?.tenantId === tenantId);
  }

  /**
   * دور تغيّرت صلاحياته أو حُذف: يمسّ موظفيه، وبدلاءهم في التفويض (وضع
   * "صلاحيات الغائب" يقرأ دوره) — فنمسح مستخدمي الشركة كلهم.
   */
  invalidateRole(roleId: string, tenantId?: string | null): void {
    this.roles.delete(roleId);
    this.users.deleteWhere(
      (access) =>
        access?.role?.id === roleId ||
        (!!tenantId && access?.tenantId === tenantId),
    );
  }

  invalidateSession(sessionId: string | null | undefined): void {
    if (sessionId) this.sessions.delete(sessionId);
  }

  /** كل جلسات المستخدم (كلمة مرور تغيّرت، حساب أُوقف أو حُذف) */
  invalidateUserSessions(userId: string): void {
    this.sessions.deleteWhere((state) => state?.userId === userId);
    this.users.delete(userId);
  }

  /** التفويض يُمنح ويُلغى داخل قرار الإجازة؛ الحدث يصدر بعد الـ commit */
  @OnEvent('leave.decided')
  @OnEvent('leave.substitute_assigned')
  onDelegationChanged(event: { tenantId: string }): void {
    this.invalidateTenant(event.tenantId);
  }

  /**
   * تغيّر الهيكل (مدير مباشر، موظف جديد، رئيس قسم، نهاية خدمة): فرق «فريقه
   * فقط» تتغير، فنمسح مستخدمي الشركة.
   */
  @OnEvent('employee.manager_changed')
  @OnEvent('employee.onboarded')
  @OnEvent('employee.terminated')
  @OnEvent('org.structure_changed')
  onStructureChanged(event: { tenantId: string }): void {
    this.invalidateTenant(event.tenantId);
  }

  // ─── التحميل من القاعدة ──────────────────────────────────────────────────

  private async loadSession(sessionId: string): Promise<SessionState | null> {
    const row = await this.manager.findOne(AuthSession, {
      where: {
        id: sessionId,
        revokedAt: IsNull(),
        expiresAt: MoreThan(new Date()),
      },
      select: {
        id: true,
        userId: true,
        tokenVersion: true,
        cookieRefresh: true,
        supportTenantId: true,
        expiresAt: true,
      },
    });
    if (!row) return null;
    return {
      userId: row.userId,
      tokenVersion: row.tokenVersion,
      cookieRefresh: row.cookieRefresh,
      supportTenantId: row.supportTenantId ?? null,
      expiresAt: row.expiresAt.getTime(),
    };
  }

  private async reloadSession(sessionId: string): Promise<SessionState | null> {
    this.sessions.delete(sessionId);
    return this.session(sessionId);
  }

  private async loadUser(userId: string): Promise<ResolvedAccess | null> {
    const [user] = await this.manager.query<UserRow[]>(
      `SELECT u.id, u.tenant_id AS "tenantId", u.status,
              u."isSuperAdmin", u."isSystemAdmin", u."isDisclaimerAccepted",
              u.role_id AS "roleId",
              (SELECT e.id FROM employees e
                WHERE e.user_id = u.id AND e."deletedAt" IS NULL
                LIMIT 1) AS "employeeId",
              ARRAY(SELECT ub.branch_id::text FROM user_branches ub
                      JOIN branches b ON b.id = ub.branch_id
                                     AND b."deletedAt" IS NULL
                     WHERE ub.user_id = u.id) AS "branchIds"
         FROM users u
        WHERE u.id = $1 AND u.deleted_at IS NULL`,
      [userId],
    );
    if (!user || user.status !== UserStatus.ACTIVE) return null;

    const role = user.roleId ? await this.role(user.roleId) : null;
    const scoped = !!user.tenantId && !user.isSuperAdmin && !user.isSystemAdmin;
    const today = scoped
      ? (await tenantCalendarOf(this.manager, user.tenantId!)).today
      : '';
    // صلاحيات فُوِّضت له اليوم (بديل عن موظف في إجازة): تدخل مع صلاحيات دوره
    const delegated = scoped
      ? await delegatedAccess(this.manager, user.tenantId!, user.id, today)
      : {
          permissions: [],
          branchIds: [],
          teamScoped: false,
          fromEmployeeIds: [],
        };
    const dataScope = scoped ? scopeOf(role, delegated.teamScoped) : 'all';
    const teamEmployeeIds =
      dataScope === 'team'
        ? await this.teamOf(
            user.tenantId!,
            user.employeeId,
            today,
            delegated.fromEmployeeIds,
          )
        : null;

    const permissions = [
      ...new Set([...(role?.permissions ?? []), ...delegated.permissions]),
    ].sort();
    const ownBranches = user.branchIds ?? [];
    // مدير الشركة لا يُقيَّد بفروع، ومن بلا فروع يرى الكل
    const branchIds =
      user.isSuperAdmin || !ownBranches.length
        ? []
        : [...new Set([...ownBranches, ...delegated.branchIds])].sort();
    const roleClaim: AuthRole | null =
      role || delegated.permissions.length
        ? {
            id: role?.id ?? 'delegated',
            name: role?.name ?? 'بديل',
            permissions: permissions.map((name) => ({ name })),
          }
        : null;

    const identity = {
      userId: user.id,
      tenantId: user.tenantId,
      employeeId: user.employeeId,
      isSuperAdmin: user.isSuperAdmin,
      isSystemAdmin: user.isSystemAdmin,
      isDisclaimerAccepted: user.isDisclaimerAccepted,
    };
    return {
      ...identity,
      role: roleClaim,
      permissions,
      branchIds,
      dataScope,
      teamEmployeeIds,
      version: fingerprint([
        identity,
        roleClaim?.id ?? null,
        permissions,
        branchIds,
        dataScope,
      ]),
    };
  }

  /**
   * هو نفسه ومن تحته، وفرق من فوّضوه صلاحياتهم اليوم — بلا ملف موظف لا فريق له
   * فلا يرى أحداً.
   */
  private async teamOf(
    tenantId: string,
    employeeId: string | null,
    today: string,
    delegators: readonly string[],
  ): Promise<string[]> {
    if (!employeeId) return [];
    const [settings] = await this.manager.query<{ head: boolean }[]>(
      `SELECT "departmentHeadApproves" AS head FROM hr_settings
        WHERE "tenantId" = $1`,
      [tenantId],
    );
    const teams = await Promise.all(
      [employeeId, ...delegators].map((id) =>
        teamMemberIds(
          this.manager,
          tenantId,
          id,
          today,
          settings?.head ?? false,
        ),
      ),
    );
    return [...new Set([employeeId, ...teams.flat()])].sort();
  }

  private role(roleId: string): Promise<RoleEntry | null> {
    return this.roles.get(roleId, async () => {
      const [row] = await this.manager.query<RoleEntry[]>(
        `SELECT r.id, r.name, r.data_scope AS "dataScope",
                ARRAY(SELECT p.name::text
                        FROM roles_permissions_permissions rp
                        JOIN permissions p ON p.id = rp."permissionsId"
                       WHERE rp."rolesId" = r.id) AS permissions
           FROM roles r WHERE r.id = $1`,
        [roleId],
      );
      return row ?? null;
    });
  }
}

interface UserRow {
  id: string;
  tenantId: string | null;
  status: UserStatus;
  isSuperAdmin: boolean;
  isSystemAdmin: boolean;
  isDisclaimerAccepted: boolean;
  roleId: string | null;
  employeeId: string | null;
  branchIds: string[] | null;
}

/** مالك النظام داخل شركة: مدير شركة بلا صلاحيات النظام، ويخضع لخطتها */
function supportIdentity(payload: JwtPayload): CurrentUserData {
  return {
    id: payload.sub,
    tenantId: payload.tenantId as string,
    isSuperAdmin: true,
    isSystemAdmin: false,
    isDisclaimerAccepted: true,
    role: null,
    permissions: [],
    branchIds: [],
    dataScope: 'all',
    teamEmployeeIds: null,
    supportBy: payload.supportBy,
    country: payload.country,
    currency: payload.currency,
    timezone: payload.timezone,
  };
}

function legacySupport(payload: JwtPayload): CurrentUserData | null {
  if (!payload.tenantId || payload.supportBy !== payload.sub) return null;
  return {
    ...supportIdentity(payload),
    accessVersion: fingerprint(['support', payload.tenantId]),
  };
}

/**
 * النطاق يتبع دور المستخدم نفسه. من لا صلاحيات لدوره (أو لا دور له) وجاءته
 * صلاحيات بالتفويض من دور نطاقه «فريقه فقط» يُقيَّد بالفريق — وفريقه يشمل فريق
 * من ينوب عنه — فلا يصير التفويض طريقاً لرؤية الشركة كلها.
 */
function scopeOf(role: RoleEntry | null, delegatedTeam: boolean): DataScope {
  if (role?.dataScope === 'team') return 'team';
  if (delegatedTeam && !role?.permissions.length) return 'team';
  return 'all';
}
