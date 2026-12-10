import { INestApplication, ValidationPipe } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import * as argon2 from 'argon2';
import request from 'supertest';
import { App } from 'supertest/types';
import { DataSource } from 'typeorm';
import { AppModule } from '../src/app.module';
import { PERMS } from '../src/common/constants/permissions';
import { UserStatus } from '../src/common/enums/user.enums';
import { User } from '../src/modules/users/entities/user.entity';
import {
  createRole,
  createTenantFixture,
  ensurePermissions,
  TenantFixture,
} from './utils/fixtures';
import { truncateAllTables } from './utils/test-database';

interface Tokens {
  accessToken: string;
  refreshToken?: string;
}

interface Snapshot {
  version: string;
  user: { id: string; isSuperAdmin: boolean; role: { name: string } | null };
  support: { tenantId: string; companyName: string } | null;
  permissions: string[];
  branchIds: string[];
  plan: { unrestricted: boolean };
}

const claimsOf = (token: string): Record<string, unknown> =>
  JSON.parse(
    Buffer.from(token.split('.')[1], 'base64url').toString(),
  ) as Record<string, unknown>;

/**
 * الصلاحيات على السيرفر (modules/authz): التوكن يثبت الهوية فقط، والصلاحيات
 * تُحسب مع كل طلب. فسحب صلاحية أو إيقاف حساب أو الخروج يسري من الطلب التالي،
 * والتوكن صغير مهما كثرت صلاحيات الدور — وكوكي التجديد للويب HttpOnly.
 */
describe('Server-side authorization (e2e)', () => {
  let app: INestApplication<App>;
  let dataSource: DataSource;
  let tenant: TenantFixture;

  const api = () => request(app.getHttpServer());
  const bearer = (token: string) => ({ Authorization: `Bearer ${token}` });
  const data = <T>(res: request.Response): T => (res.body as { data: T }).data;
  const password = 'secret123';
  const V2 = { 'X-Auth-Version': '2' };
  const WEB = {
    ...V2,
    'X-Auth-Transport': 'cookie',
  };
  const WEB_REQUEST = {
    'X-Requested-With': 'stb-web',
    Origin: 'http://localhost:3000',
  };

  /** مستخدم يدخل بكلمة مرور، بدور يحمل هذه الصلاحيات */
  const member = async (permissions: string[], email: string) => {
    const role = await createRole(dataSource, tenant.tenantId, permissions);
    const user = await dataSource.getRepository(User).save({
      username: email.split('@')[0],
      email,
      password: await argon2.hash(password),
      status: UserStatus.ACTIVE,
      isDisclaimerAccepted: true,
      tenantId: tenant.tenantId,
      roleId: role.id,
    });
    return { user, role };
  };

  const login = async (
    email: string,
    headers: Record<string, string> = {},
  ): Promise<request.Response> =>
    api()
      .post('/auth/login')
      .set(headers)
      .send({ email, password })
      .expect(201);

  const permissionIds = async (names: string[]) =>
    (await ensurePermissions(dataSource, names)).map((p) => p.id);

  const setRolePermissions = async (roleId: string, names: string[]) =>
    api()
      .patch(`/roles/${roleId}`)
      .set(bearer(tenant.adminToken))
      .send({ permissionIds: await permissionIds(names) })
      .expect(200);

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({
      imports: [AppModule],
    }).compile();
    app = moduleRef.createNestApplication();
    app.useGlobalPipes(
      new ValidationPipe({
        whitelist: true,
        forbidNonWhitelisted: true,
        transform: true,
      }),
    );
    await app.init();
    dataSource = app.get(DataSource);
  });

  beforeEach(async () => {
    await truncateAllTables(dataSource);
    tenant = await createTenantFixture(dataSource, {
      features: ['employees_module'],
    });
  });

  afterAll(async () => {
    await app?.close();
  });

  it('keeps the identity token small however many permissions the role has', async () => {
    // الحالة التي كشفت المشكلة: دور "مدير تنفيذي" بكل صلاحيات الشركة تقريباً
    const everything = Object.values(PERMS)
      .map((p) => p.name)
      .filter((name) => !name.startsWith('system:'));
    await member(everything, 'exec@nile.test');

    const thin = data<Tokens>(await login('exec@nile.test', V2));
    const claims = claimsOf(thin.accessToken);
    expect(claims.ver).toBe(2);
    expect(typeof claims.sid).toBe('string');
    expect(claims.role).toBeUndefined();
    expect(claims.branchIds).toBeUndefined();
    // كوكي المتصفح حده 4096 بايت؛ التوكن الخفيف بعيد عنه
    expect(thin.accessToken.length).toBeLessThan(1200);
    expect(thin.refreshToken!.length).toBeLessThan(1200);

    const me = data<Snapshot>(
      await api().get('/auth/me').set(bearer(thin.accessToken)).expect(200),
    );
    expect(me.permissions).toEqual([...everything].sort());
    expect(me.user.role?.name).toBeTruthy();

    // عميل لم يتحدث (بلا ترويسة): التوكن القديم بالصلاحيات كما كان
    const legacy = data<Tokens>(await login('exec@nile.test'));
    const legacyRole = claimsOf(legacy.accessToken).role as {
      permissions: unknown[];
    };
    expect(legacyRole.permissions).toHaveLength(everything.length);
  });

  it('applies a permission change from the very next request, for new and old tokens alike', async () => {
    const { role } = await member([PERMS.ROLE_VIEW.name], 'viewer@nile.test');
    const thin = data<Tokens>(await login('viewer@nile.test', V2)).accessToken;
    const legacy = data<Tokens>(await login('viewer@nile.test')).accessToken;

    for (const token of [thin, legacy]) {
      await api().get('/roles').set(bearer(token)).expect(200);
    }

    await setRolePermissions(role.id, []);

    // التوكن القديم ما زال يحمل view_roles، لكن السيرفر لا يقرأها منه
    for (const token of [thin, legacy]) {
      await api().get('/roles').set(bearer(token)).expect(403);
    }

    await setRolePermissions(role.id, [PERMS.ROLE_VIEW.name]);
    await api().get('/roles').set(bearer(thin)).expect(200);
  });

  it('announces the access version, and answers an unchanged snapshot with 304', async () => {
    const { role } = await member([PERMS.ROLE_VIEW.name], 'v@nile.test');
    const token = data<Tokens>(await login('v@nile.test', V2)).accessToken;

    const first = await api().get('/auth/me').set(bearer(token)).expect(200);
    const version = first.headers['x-access-version'];
    expect(version).toBe(data<Snapshot>(first).version);
    expect(first.headers.etag).toBeTruthy();

    await api()
      .get('/auth/me')
      .set({ ...bearer(token), 'If-None-Match': first.headers.etag })
      .expect(304);

    // أي طلب آخر يحمل البصمة نفسها، وتتغير بتغير الصلاحيات
    const roles = await api().get('/roles').set(bearer(token)).expect(200);
    expect(roles.headers['x-access-version']).toBe(version);

    await setRolePermissions(role.id, [
      PERMS.ROLE_VIEW.name,
      PERMS.ROLE_UPDATE.name,
    ]);
    const after = await api().get('/roles').set(bearer(token)).expect(200);
    expect(after.headers['x-access-version']).not.toBe(version);
  });

  it('refuses the access token as soon as its session ends', async () => {
    await member([PERMS.ROLE_VIEW.name], 'out@nile.test');
    const tokens = data<Tokens>(await login('out@nile.test', V2));
    await api().get('/auth/me').set(bearer(tokens.accessToken)).expect(200);

    await api()
      .post('/auth/logout')
      .set(bearer(tokens.refreshToken!))
      .expect(204);

    // لا ينتظر انتهاء التوكن (ربع ساعة)
    await api().get('/auth/me').set(bearer(tokens.accessToken)).expect(401);
  });

  it('cuts a suspended account off immediately', async () => {
    const { user } = await member([PERMS.ROLE_VIEW.name], 'gone@nile.test');
    const token = data<Tokens>(await login('gone@nile.test', V2)).accessToken;
    await api().get('/roles').set(bearer(token)).expect(200);

    await api()
      .patch(`/users/${user.id}`)
      .set(bearer(tenant.adminToken))
      .send({ status: UserStatus.SUSPENDED })
      .expect(200);

    await api().get('/roles').set(bearer(token)).expect(401);
  });

  describe('web refresh cookie', () => {
    const cookieOf = (res: request.Response): string | undefined =>
      ([] as string[])
        .concat(res.headers['set-cookie'] ?? [])
        .find((c) => c.startsWith('stb_rt='));

    it('keeps the refresh token out of JavaScript, and renews only from the web page', async () => {
      await member([PERMS.ROLE_VIEW.name], 'web@nile.test');
      const res = await login('web@nile.test', WEB);

      const body = data<Tokens>(res);
      expect(body.accessToken).toBeTruthy();
      expect(body.refreshToken).toBeUndefined();
      const cookie = cookieOf(res)!;
      expect(cookie).toMatch(/HttpOnly/i);
      expect(cookie).toMatch(/SameSite=Strict/i);
      expect(cookie).toMatch(/Path=\/auth/i);
      const jar = cookie.split(';')[0];

      // من خارج صفحة الويب: مرفوض حتى بكوكي صحيح
      await api().post('/auth/refresh').set('Cookie', jar).expect(403);
      await api()
        .post('/auth/refresh')
        .set({ Cookie: jar, ...WEB_REQUEST, Origin: 'https://evil.example' })
        .expect(403);

      const renewed = await api()
        .post('/auth/refresh')
        .set({ Cookie: jar, ...WEB_REQUEST })
        .expect(201);
      expect(data<Tokens>(renewed).refreshToken).toBeUndefined();
      expect(claimsOf(data<Tokens>(renewed).accessToken).ver).toBe(2);
      const next = cookieOf(renewed)!.split(';')[0];

      const out = await api()
        .post('/auth/logout')
        .set({ Cookie: next, ...WEB_REQUEST })
        .expect(204);
      expect(cookieOf(out)).toMatch(/stb_rt=;/);

      await api()
        .post('/auth/refresh')
        .set({ Cookie: next, ...WEB_REQUEST })
        .expect(401);
    });
  });

  describe('upgrading a session opened before this change', () => {
    it('moves the web onto the HttpOnly cookie and the thin token, without a new login', async () => {
      await member([PERMS.ROLE_VIEW.name], 'old-web@nile.test');
      const legacy = data<Tokens>(await login('old-web@nile.test'));
      expect(claimsOf(legacy.accessToken).role).toBeDefined();

      const upgraded = await api()
        .post('/auth/refresh')
        .set({
          ...bearer(legacy.refreshToken!),
          ...WEB,
          ...WEB_REQUEST,
        })
        .expect(201);
      expect(claimsOf(data<Tokens>(upgraded).accessToken)).toMatchObject({
        ver: 2,
      });
      expect(data<Tokens>(upgraded).refreshToken).toBeUndefined();
      const cookie = ([] as string[])
        .concat(upgraded.headers['set-cookie'] ?? [])
        .find((c) => c.startsWith('stb_rt='))!;
      expect(cookie).toMatch(/HttpOnly/i);

      // من الآن بالكوكي وحده
      await api()
        .post('/auth/refresh')
        .set({ Cookie: cookie.split(';')[0], ...WEB_REQUEST })
        .expect(201);
    });

    it('gives an updated app the thin token, keeping its refresh token in the body', async () => {
      await member([PERMS.ROLE_VIEW.name], 'old-app@nile.test');
      const legacy = data<Tokens>(await login('old-app@nile.test'));

      const upgraded = data<Tokens>(
        await api()
          .post('/auth/refresh')
          .set({ ...bearer(legacy.refreshToken!), ...V2 })
          .expect(201),
      );
      expect(claimsOf(upgraded.accessToken).ver).toBe(2);
      expect(upgraded.refreshToken).toBeTruthy();
    });

    it('moves the refresh token into a cookie only for the web page', async () => {
      await member([PERMS.ROLE_VIEW.name], 'csrf@nile.test');
      const legacy = data<Tokens>(await login('csrf@nile.test'));
      await api()
        .post('/auth/refresh')
        .set({ ...bearer(legacy.refreshToken!), ...WEB })
        .expect(403);
    });
  });

  describe('support mode on the session', () => {
    it('renews into the company until the owner leaves it, and ends with the session', async () => {
      await dataSource.getRepository(User).save({
        username: 'owner',
        email: 'owner@stb.test',
        password: await argon2.hash(password),
        status: UserStatus.ACTIVE,
        isSystemAdmin: true,
        isDisclaimerAccepted: true,
      });
      const owner = data<Tokens>(
        await api()
          .post('/auth/login')
          .set(V2)
          .send({ email: 'owner@stb.test', password })
          .expect(201),
      );

      const entered = data<{ accessToken: string }>(
        await api()
          .post(`/auth/support/${tenant.tenantId}`)
          .set(bearer(owner.accessToken))
          .expect(200),
      );
      const support = claimsOf(entered.accessToken);
      expect(typeof support.supportBy).toBe('string');
      expect(typeof support.sid).toBe('string');
      const me = data<Snapshot>(
        await api()
          .get('/auth/me')
          .set(bearer(entered.accessToken))
          .expect(200),
      );
      expect(me.support?.tenantId).toBe(tenant.tenantId);
      expect(me.user.isSuperAdmin).toBe(true);

      // إعادة تحميل الصفحة = تجديد: يبقى داخل الشركة
      const renewed = data<Tokens>(
        await api()
          .post('/auth/refresh')
          .set(bearer(owner.refreshToken!))
          .expect(201),
      );
      expect(claimsOf(renewed.accessToken).tenantId).toBe(tenant.tenantId);

      await api()
        .delete('/auth/support')
        .set(bearer(renewed.accessToken))
        .expect(204);
      // خرج منها: توكن الدعم لم يعد يُقبل، والتجديد يعيد توكن المالك
      await api().get('/auth/me').set(bearer(renewed.accessToken)).expect(401);
      const back = data<Tokens>(
        await api()
          .post('/auth/refresh')
          .set(bearer(owner.refreshToken!))
          .expect(201),
      );
      expect(claimsOf(back.accessToken).supportBy).toBeUndefined();
      expect(
        data<Snapshot>(
          await api().get('/auth/me').set(bearer(back.accessToken)).expect(200),
        ).plan.unrestricted,
      ).toBe(true);
    });
  });
});
