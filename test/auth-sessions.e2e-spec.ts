import { INestApplication, ValidationPipe } from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import { App } from 'supertest/types';
import { DataSource } from 'typeorm';
import * as argon2 from 'argon2';
import { AppModule } from '../src/app.module';
import { getJwtRefreshSecret } from '../src/config/jwt.config';
import { UserStatus } from '../src/common/enums/user.enums';
import { AuditLog } from '../src/modules/audit/entities/audit-log.entity';
import { Plan } from '../src/modules/plans/entities/plan.entity';
import { User } from '../src/modules/users/entities/user.entity';
import { truncateAllTables } from './utils/test-database';

interface Tokens {
  accessToken: string;
  refreshToken: string;
}

/**
 * جلسات الدخول على السيرفر: الخروج يلغي الجلسة فعلاً — توكن التجديد بعده لا
 * يُدخل أحداً، حتى لو بقي في متصفح أو سُرق.
 */
describe('Auth sessions (e2e)', () => {
  let app: INestApplication<App>;
  let dataSource: DataSource;

  const api = () => request(app.getHttpServer());
  const data = <T>(res: request.Response): T => (res.body as { data: T }).data;
  const bearer = (token: string) => ({ Authorization: `Bearer ${token}` });

  const credentials = { email: 'admin@nile.test', password: 'secret123' };
  const login = async () =>
    data<Tokens>(await api().post('/auth/login').send(credentials).expect(201));
  const refresh = (token: string) =>
    api().post('/auth/refresh').set(bearer(token));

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
    await dataSource
      .getRepository(Plan)
      .save({ name: 'FREE', nameAr: 'مجانية', features: [], quotas: {} });
    await api()
      .post('/auth/register')
      .send({
        companyName: 'شركة النيل',
        country: 'EG',
        phone: '010 1234 5678',
        username: 'admin_nile',
        ...credentials,
      })
      .expect(201);
  });

  afterAll(async () => {
    await app?.close();
  });

  it('refreshes a live session, and refuses it after logout', async () => {
    const tokens = await login();
    const renewed = data<Tokens>(
      await refresh(tokens.refreshToken).expect(201),
    );

    await api()
      .post('/auth/logout')
      .set(bearer(renewed.refreshToken))
      .expect(204);

    // التوكن القديم والمجدَّد كلاهما لنفس الجلسة الملغاة
    await refresh(renewed.refreshToken).expect(401);
    await refresh(tokens.refreshToken).expect(401);
  });

  it('logs out one device only', async () => {
    const laptop = await login();
    const phone = await login();

    await api()
      .post('/auth/logout')
      .set(bearer(laptop.refreshToken))
      .expect(204);

    await refresh(laptop.refreshToken).expect(401);
    await refresh(phone.refreshToken).expect(201);
  });

  it('keeps the session through the disclaimer, and ends all on a password reset', async () => {
    const first = await login();
    const second = await login();

    // الإقرار يجدّد توكنات الجلسة نفسها (لا يفتح جلسة جديدة)
    const accepted = data<Tokens>(
      await api()
        .post('/auth/accept-disclaimer')
        .set(bearer(first.accessToken))
        .expect(201),
    );
    await refresh(accepted.refreshToken).expect(201);

    // استعادة كلمة المرور برمز البريد
    const code = '123456789012';
    await dataSource.getRepository(User).update(
      { email: credentials.email },
      {
        resetPasswordToken: await argon2.hash(code),
        resetPasswordExpires: new Date(Date.now() + 10 * 60 * 1000),
      },
    );
    await api()
      .post('/auth/reset-password')
      .send({ email: credentials.email, code, newPassword: 'newSecret456' })
      .expect(201);

    await refresh(accepted.refreshToken).expect(401);
    await refresh(second.refreshToken).expect(401);
  });

  describe('change password from the profile', () => {
    const changePassword = (accessToken: string, body: object) =>
      api().post('/auth/change-password').set(bearer(accessToken)).send(body);
    const NEW_PASSWORD = 'newSecret456';

    it('keeps this device signed in and signs the others out', async () => {
      const laptop = await login();
      const phone = await login();

      const res = data<{ signedOutSessions: number }>(
        await changePassword(laptop.accessToken, {
          currentPassword: credentials.password,
          newPassword: NEW_PASSWORD,
        }).expect(200),
      );
      // الهاتف، وجلسة التسجيل نفسه (التسجيل يفتح جلسة)
      expect(res.signedOutSessions).toBe(2);

      // الجهاز الذي غيّرها يكمل: توكن وصوله وتجديده يعملان
      await api().get('/auth/me').set(bearer(laptop.accessToken)).expect(200);
      await refresh(laptop.refreshToken).expect(201);
      // الهاتف خرج فوراً: لا وصول ولا تجديد
      await api().get('/auth/me').set(bearer(phone.accessToken)).expect(401);
      await refresh(phone.refreshToken).expect(401);

      await api().post('/auth/login').send(credentials).expect(403);
      await api()
        .post('/auth/login')
        .send({ email: credentials.email, password: NEW_PASSWORD })
        .expect(201);

      // في التدقيق، وكلمة المرور لا تظهر فيه
      const audit = await dataSource
        .getRepository(AuditLog)
        .findOneByOrFail({ module: 'auth', label: 'تغيير كلمة المرور' });
      expect(JSON.stringify(audit)).not.toContain(NEW_PASSWORD);
      expect(JSON.stringify(audit)).not.toContain(credentials.password);
    });

    it('drops a pending reset code', async () => {
      const tokens = await login();
      const code = '123456789012';
      await dataSource.getRepository(User).update(
        { email: credentials.email },
        {
          resetPasswordToken: await argon2.hash(code),
          resetPasswordExpires: new Date(Date.now() + 10 * 60 * 1000),
        },
      );
      await changePassword(tokens.accessToken, {
        currentPassword: credentials.password,
        newPassword: NEW_PASSWORD,
      }).expect(200);

      await api()
        .post('/auth/reset-password')
        .send({ email: credentials.email, code, newPassword: 'another789' })
        .expect(400);
    });

    it('refuses a wrong current password with 400, then 429 after 5 tries', async () => {
      const tokens = await login();
      const wrong = {
        currentPassword: 'notMine000',
        newPassword: NEW_PASSWORD,
      };

      for (let i = 0; i < 5; i++) {
        await changePassword(tokens.accessToken, wrong).expect(400);
      }
      // حتى الصحيحة تُرفض حتى تنتهي المدة
      await changePassword(tokens.accessToken, {
        currentPassword: credentials.password,
        newPassword: NEW_PASSWORD,
      }).expect(429);

      // الخطأ لا يمسّ الجلسة، وكلمة المرور لم تتغير
      await refresh(tokens.refreshToken).expect(201);
      await api().post('/auth/login').send(credentials).expect(201);
    });

    it('refuses the same password, a short one, and unknown fields', async () => {
      const tokens = await login();
      await changePassword(tokens.accessToken, {
        currentPassword: credentials.password,
        newPassword: credentials.password,
      }).expect(400);
      await changePassword(tokens.accessToken, {
        currentPassword: credentials.password,
        newPassword: 'short',
      }).expect(400);
      await changePassword(tokens.accessToken, {
        currentPassword: credentials.password,
        newPassword: NEW_PASSWORD,
        userId: 'someone-else',
      }).expect(400);
      // بلا توكن
      await api()
        .post('/auth/change-password')
        .send({
          currentPassword: credentials.password,
          newPassword: NEW_PASSWORD,
        })
        .expect(401);
    });

    it('refuses it in support mode', async () => {
      await dataSource.getRepository(User).save({
        username: 'owner',
        email: 'owner@stb.test',
        password: await argon2.hash(credentials.password),
        status: UserStatus.ACTIVE,
        isSystemAdmin: true,
        isDisclaimerAccepted: true,
      });
      const owner = data<Tokens>(
        await api()
          .post('/auth/login')
          .set({ 'X-Auth-Version': '2' })
          .send({ email: 'owner@stb.test', password: credentials.password })
          .expect(201),
      );
      const { tenantId } = await dataSource
        .getRepository(User)
        .findOneByOrFail({ email: credentials.email });
      const entered = data<{ accessToken: string }>(
        await api()
          .post(`/auth/support/${tenantId}`)
          .set(bearer(owner.accessToken))
          .expect(200),
      );

      await changePassword(entered.accessToken, {
        currentPassword: credentials.password,
        newPassword: NEW_PASSWORD,
      }).expect(403);
    });
  });

  it('refuses a refresh token issued before sessions existed', async () => {
    const user = await dataSource
      .getRepository(User)
      .findOneByOrFail({ email: credentials.email });
    const legacy = await app
      .get(JwtService)
      .signAsync(
        { sub: user.id, tenantId: user.tenantId },
        { secret: getJwtRefreshSecret(), expiresIn: '7d' },
      );

    await refresh(legacy).expect(401);
  });
});
