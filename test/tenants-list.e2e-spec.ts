import { INestApplication, ValidationPipe } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import { App } from 'supertest/types';
import { DataSource } from 'typeorm';
import { AppModule } from '../src/app.module';
import { SubscriptionStatus } from '../src/common/enums/subscription.enums';
import { Plan } from '../src/modules/plans/entities/plan.entity';
import { Subscription } from '../src/modules/subscriptions/entities/subscription.entity';
import { Tenant } from '../src/modules/tenants/entities/tenant.entity';
import { createTenantFixture, systemOwnerToken } from './utils/fixtures';
import { truncateAllTables } from './utils/test-database';

interface TenantRow {
  id: string;
  status: string;
  planName: string | null;
  subscriptionEndsAt: string | null;
}

/**
 * قائمة الشركات لمالك المنصة: كل شركة بحالة آخر اشتراك لها — الأحدث هو الحاكم،
 * والتجريبي/النشط الذي فات تاريخه يظهر منتهياً، والشركة بلا اشتراك «none».
 */
describe('Tenants list status (e2e)', () => {
  let app: INestApplication<App>;
  let dataSource: DataSource;

  const api = () => request(app.getHttpServer());
  const data = <T>(res: request.Response): T => (res.body as { data: T }).data;
  const DAY = 24 * 60 * 60 * 1000;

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
  });

  afterAll(async () => {
    await app.close();
  });

  /** اشتراك إضافي لشركة موجودة (يُنشأ بعد اشتراك الـ fixture فيصبح الأحدث) */
  const addSubscription = async (
    tenantId: string,
    status: SubscriptionStatus,
    endDate: Date | null,
  ) => {
    const repo = dataSource.getRepository(Subscription);
    const { planId } = await repo.findOneByOrFail({ tenantId });
    await repo.save({
      tenantId,
      planId,
      status,
      startDate: new Date(Date.now() - 10 * DAY),
      endDate: endDate ?? undefined,
      created_at: new Date(Date.now() + 1000),
    });
  };

  it('returns the latest subscription status, plan and end date per company', async () => {
    const active = await createTenantFixture(dataSource);
    const lapsedTrial = await createTenantFixture(dataSource);
    const suspended = await createTenantFixture(dataSource);
    const bare = await dataSource
      .getRepository(Tenant)
      .save({ companyName: 'شركة بلا اشتراك' });

    // التجريبي الذي فات تاريخه ولم يُفحص بعد: يبقى «trial» في القاعدة
    await addSubscription(
      lapsedTrial.tenantId,
      SubscriptionStatus.TRIAL,
      new Date(Date.now() - DAY),
    );
    await addSubscription(
      suspended.tenantId,
      SubscriptionStatus.SUSPENDED,
      new Date(Date.now() - DAY),
    );

    const owner = await systemOwnerToken(dataSource);
    const rows = data<TenantRow[]>(
      await api()
        .get('/tenants')
        .set({ Authorization: `Bearer ${owner}` })
        .expect(200),
    );
    const byId = new Map(rows.map((row) => [row.id, row]));

    expect(byId.get(active.tenantId)).toMatchObject({
      status: 'active',
      planName: 'خطة اختبار',
    });
    expect(byId.get(active.tenantId)?.subscriptionEndsAt).toBeTruthy();
    expect(byId.get(lapsedTrial.tenantId)?.status).toBe('expired');
    // الموقوف يبقى موقوفاً حتى لو فات تاريخه (الإيقاف قرار يدوي)
    expect(byId.get(suspended.tenantId)?.status).toBe('suspended');
    expect(byId.get(bare.id)).toMatchObject({
      status: 'none',
      planName: null,
      subscriptionEndsAt: null,
    });

    // القائمة لا تكتب في القاعدة: الانتهاء يُسجَّل عند فحص الحساب نفسه
    const stored = await dataSource.query<{ status: string }[]>(
      `SELECT status FROM subscriptions WHERE "tenantId" = $1
        ORDER BY created_at DESC LIMIT 1`,
      [lapsedTrial.tenantId],
    );
    expect(stored[0].status).toBe('trial');
  });

  it('a company added by the platform owner comes back with its trial status', async () => {
    await dataSource
      .getRepository(Plan)
      .save({ name: 'FREE', nameAr: 'مجانية', features: [], quotas: {} });
    const owner = await systemOwnerToken(dataSource);

    const created = data<TenantRow>(
      await api()
        .post('/tenants')
        .set({ Authorization: `Bearer ${owner}` })
        .send({ companyName: 'شركة جديدة', country: 'SA' })
        .expect(201),
    );

    expect(created).toMatchObject({ status: 'trial', planName: 'مجانية' });
    expect(created.subscriptionEndsAt).toBeTruthy();
  });
});
