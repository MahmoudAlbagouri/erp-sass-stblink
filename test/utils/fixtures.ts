// test/utils/fixtures.ts
// بيانات جاهزة لاختبارات الـ HTTP: شركة + خطة + اشتراك + مستخدمون حقيقيون في
// القاعدة بأدوارهم وجلساتهم، وتوكنات هوية خفيفة (ver 2) لهم.
//
// السيرفر لا يثق بصلاحيات داخل التوكن (modules/authz): يحسبها من القاعدة مع كل
// طلب. لذلك كل توكن هنا لمستخدم موجود فعلاً، بدوره وفروعه وجلسة قائمة.
import { JwtService } from '@nestjs/jwt';
import { randomUUID } from 'crypto';
import { DataSource, In } from 'typeorm';
import { SubscriptionStatus } from '../../src/common/enums/subscription.enums';
import { UserStatus } from '../../src/common/enums/user.enums';
import type { JwtPayload } from '../../src/common/types/auth.types';
import { getJwtAccessSecret } from '../../src/config/jwt.config';
import { AuthSession } from '../../src/modules/auth/entities/auth-session.entity';
import {
  Permission,
  PermissionScope,
} from '../../src/modules/permissions/entities/permission.entity';
import { Plan, PlanQuotas } from '../../src/modules/plans/entities/plan.entity';
import { Role } from '../../src/modules/roles/entities/role.entity';
import { Subscription } from '../../src/modules/subscriptions/entities/subscription.entity';
import { Tenant } from '../../src/modules/tenants/entities/tenant.entity';
import { User } from '../../src/modules/users/entities/user.entity';

const jwt = new JwtService();
let sequence = 0;

export interface TenantFixture {
  tenantId: string;
  /** توكن مدير الشركة (كل الصلاحيات عدا system:) */
  adminToken: string;
  /** مستخدم مدير الشركة */
  adminUserId: string;
  /**
   * توكن موظف بصلاحيات محددة، ومقيَّد بفروع إن حُدِّدت: مستخدم ودور وجلسة
   * حقيقية في القاعدة.
   */
  tokenWith: (permissions: string[], branchIds?: string[]) => Promise<string>;
}

interface FixtureUser {
  tenantId?: string;
  isSuperAdmin?: boolean;
  isSystemAdmin?: boolean;
  roleId?: string;
  branchIds?: string[];
}

/** مستخدم حقيقي بجلسة قائمة، وتوكن وصول خفيف لها */
export async function createUserToken(
  dataSource: DataSource,
  user: FixtureUser,
): Promise<{ userId: string; token: string; sessionId: string }> {
  sequence += 1;
  const userId = randomUUID();
  await dataSource.getRepository(User).insert({
    id: userId,
    username: `fixture_${sequence}`,
    email: `fixture_${sequence}_${userId.slice(0, 8)}@test.local`,
    // لا يدخل أحد بها: الاختبار يحمل التوكن مباشرة
    password: 'fixture-no-login',
    status: UserStatus.ACTIVE,
    isSuperAdmin: !!user.isSuperAdmin,
    isSystemAdmin: !!user.isSystemAdmin,
    isDisclaimerAccepted: true,
    tenantId: user.tenantId,
    roleId: user.roleId,
  });
  if (user.branchIds?.length) {
    await dataSource.query(
      `INSERT INTO user_branches (user_id, branch_id)
       SELECT $1, unnest($2::uuid[])`,
      [userId, user.branchIds],
    );
  }

  return { userId, ...(await sessionTokenFor(dataSource, userId, user)) };
}

/**
 * جلسة قائمة لمستخدم موجود في القاعدة، وتوكن وصول خفيف لها. الحقول في
 * التوكن للعرض فقط: السيرفر يقرأ الدور والصلاحيات والفروع من القاعدة.
 */
export async function sessionTokenFor(
  dataSource: DataSource,
  userId: string,
  claims: Pick<FixtureUser, 'tenantId' | 'isSuperAdmin' | 'isSystemAdmin'> = {},
): Promise<{ token: string; sessionId: string }> {
  const now = Date.now();
  const session = await dataSource.getRepository(AuthSession).save({
    userId,
    client: 'web' as const,
    lastUsedAt: new Date(now),
    expiresAt: new Date(now + 7 * 24 * 60 * 60 * 1000),
    tokenVersion: 2,
  });

  const payload: JwtPayload = {
    sub: userId,
    tenantId: claims.tenantId,
    isSuperAdmin: !!claims.isSuperAdmin,
    isSystemAdmin: !!claims.isSystemAdmin,
    isDisclaimerAccepted: true,
    sid: session.id,
    ver: 2,
  };
  const token = jwt.sign(payload, {
    secret: getJwtAccessSecret(),
    expiresIn: '15m',
  });
  return { token, sessionId: session.id };
}

/** صلاحيات بهذه الأسماء (تُنشأ الناقصة: تفريغ الجداول يمسحها بين الاختبارات) */
export async function ensurePermissions(
  dataSource: DataSource,
  permissionNames: string[],
): Promise<Permission[]> {
  const permissions = dataSource.getRepository(Permission);
  const names = [...new Set(permissionNames)];
  if (!names.length) return [];
  await permissions
    .createQueryBuilder()
    .insert()
    .values(
      names.map((name) => ({
        name,
        scope: name.startsWith('system:')
          ? PermissionScope.SYSTEM
          : PermissionScope.TENANT,
      })),
    )
    .orIgnore()
    .execute();
  return permissions.findBy({ name: In(names) });
}

/** دور في الشركة بهذه الصلاحيات */
export async function createRole(
  dataSource: DataSource,
  tenantId: string,
  permissionNames: string[],
): Promise<Role> {
  sequence += 1;
  return dataSource.getRepository(Role).save({
    name: `دور اختبار ${sequence}`,
    tenantId,
    permissions: await ensurePermissions(dataSource, permissionNames),
  });
}

/** توكن مالك النظام: يتجاوز الاشتراك والصلاحيات، لكنه بلا شركة (tenantId) */
export async function systemOwnerToken(
  dataSource: DataSource,
): Promise<string> {
  return (await createUserToken(dataSource, { isSystemAdmin: true })).token;
}

/** شركة باشتراك فعّال على خطة تحمل المميزات والحدود المطلوبة */
export async function createTenantFixture(
  dataSource: DataSource,
  options: { features?: string[]; quotas?: PlanQuotas } = {},
): Promise<TenantFixture> {
  sequence += 1;

  const tenant = await dataSource
    .getRepository(Tenant)
    .save({ companyName: `شركة اختبار ${sequence}` });

  const plan = await dataSource.getRepository(Plan).save({
    name: `TEST_PLAN_${sequence}_${Date.now()}`,
    nameAr: 'خطة اختبار',
    features: options.features ?? [],
    quotas: options.quotas ?? {},
  });

  await dataSource.getRepository(Subscription).save({
    tenantId: tenant.id,
    planId: plan.id,
    status: SubscriptionStatus.ACTIVE,
    startDate: new Date(),
    endDate: new Date(Date.now() + 30 * 24 * 60 * 60 * 1000),
  });

  const admin = await createUserToken(dataSource, {
    tenantId: tenant.id,
    isSuperAdmin: true,
  });

  return {
    tenantId: tenant.id,
    adminToken: admin.token,
    adminUserId: admin.userId,
    tokenWith: async (permissions, branchIds) => {
      const role = await createRole(dataSource, tenant.id, permissions);
      return (
        await createUserToken(dataSource, {
          tenantId: tenant.id,
          roleId: role.id,
          branchIds,
        })
      ).token;
    },
  };
}
