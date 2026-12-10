import { INestApplication, ValidationPipe } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import { App } from 'supertest/types';
import { DataSource } from 'typeorm';
import { AppModule } from '../src/app.module';
import {
  createTenantFixture,
  ensurePermissions,
  systemOwnerToken,
} from './utils/fixtures';
import { truncateAllTables } from './utils/test-database';

/**
 * قائمة الصلاحيات التي تختار منها الشركة أدوارها تتبع باقتها: شركة موارد بشرية
 * لا ترى صلاحيات الكاشير والمزارع. الميزة مستنتجة من مسارات كل صلاحية.
 */
describe('Permissions offered by the plan (e2e)', () => {
  let app: INestApplication<App>;
  let dataSource: DataSource;

  const api = () => request(app.getHttpServer());
  const auth = (token: string) => ({ Authorization: `Bearer ${token}` });

  const listed = async (token: string) =>
    (
      (await api().get('/permissions').set(auth(token)).expect(200)).body as {
        data: { name: string }[];
      }
    ).data.map((p) => p.name);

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
    // التفريغ يمسح جدول الصلاحيات؛ والقائمة تُقرأ منه
    await ensurePermissions(dataSource, [
      'view_users',
      'view_roles',
      'view_employees',
      'view_contracts',
      'exceed_loan_eos_limit',
      'view_pos',
      'view_farms',
      'view_sales_profit',
      // بقايا صلاحية أُزيلت من الكود: لا تظهر لأحد من الشركات
      'retired_permission_name',
    ]);
  });

  afterAll(async () => {
    await app?.close();
  });

  it('shows an HR company its own modules and the core, not POS or farms', async () => {
    const hr = await createTenantFixture(dataSource, {
      features: ['employees_module', 'contracts_module', 'loans_module'],
    });
    const names = await listed(hr.adminToken);

    expect(names).toEqual(
      expect.arrayContaining([
        'view_users',
        'view_roles',
        'view_employees',
        'view_contracts',
        // تُفحص داخل خدمة القروض لا على مسار: ميزتها مسجّلة باليد
        'exceed_loan_eos_limit',
      ]),
    );
    for (const hidden of [
      'view_pos',
      'view_farms',
      'view_sales_profit',
      'retired_permission_name',
    ]) {
      expect(names).not.toContain(hidden);
    }
  });

  it('follows the plan: adding POS brings its permissions', async () => {
    const shop = await createTenantFixture(dataSource, {
      features: ['employees_module', 'pos_module'],
    });
    const names = await listed(shop.adminToken);
    expect(names).toContain('view_pos');
    expect(names).not.toContain('view_farms');
    expect(names).not.toContain('view_contracts');
  });

  it('shows the system owner everything', async () => {
    const names = await listed(await systemOwnerToken(dataSource));
    expect(names).toEqual(
      expect.arrayContaining(['view_pos', 'view_farms', 'view_contracts']),
    );
  });
});
