import { INestApplication, ValidationPipe } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import * as argon2 from 'argon2';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  writeFileSync,
} from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import request from 'supertest';
import { App } from 'supertest/types';
import { DataSource } from 'typeorm';
import { gunzipSync } from 'zlib';
import { AppModule } from '../src/app.module';
import {
  createTenantFixture,
  createUserToken,
  TenantFixture,
} from './utils/fixtures';
import { truncateAllTables } from './utils/test-database';

/**
 * تصفير حساب شركة من لوحة مالك المنصة: تعود كأنها سجّلت الآن (يبقى صفها
 * واشتراكها ومديرها الأول)، وتبدأ الأرقام من أولها، والمحذوف في أرشيف.
 */
describe('Tenant reset (e2e)', () => {
  let app: INestApplication<App>;
  let dataSource: DataSource;
  let target: TenantFixture;
  let other: TenantFixture;
  let ownerToken: string;
  let clerkToken: string;
  const filesDir = mkdtempSync(join(tmpdir(), 'erp-reset-files-'));
  const backupsDir = mkdtempSync(join(tmpdir(), 'erp-reset-backups-'));
  const PASSWORD = 'platform-owner-pass';

  const api = () => request(app.getHttpServer());
  const auth = (token: string) => ({ Authorization: `Bearer ${token}` });
  const data = <T>(res: request.Response): T => (res.body as { data: T }).data;
  const count = async (sql: string, params: unknown[]) =>
    Number((await dataSource.query<{ n: string }[]>(sql, params))[0]?.n ?? 0);
  const companyName = async (tenantId: string) =>
    (
      await dataSource.query<{ companyName: string }[]>(
        `SELECT "companyName" FROM tenants WHERE id = $1`,
        [tenantId],
      )
    )[0].companyName;

  /** موظف وعقد وراتب (وسجل راتب) عبر الواجهة البرمجية */
  const hire = async (token: string, name: string) => {
    const employee = data<{ id: string; employeeCode: string }>(
      await api()
        .post('/employees')
        .set(auth(token))
        .send({ fullName: name, nationalityType: 'saudi' })
        .expect(201),
    );
    await api()
      .post('/contracts')
      .set(auth(token))
      .send({
        employeeId: employee.id,
        contractType: 'دائم',
        startDate: '2025-01-01',
        annualLeaveDays: 30,
      })
      .expect(201);
    await api()
      .post('/salaries')
      .set(auth(token))
      .send({
        employeeId: employee.id,
        basicSalary: 5000,
        paymentMethod: 'CASH',
      })
      .expect(201);
    return employee;
  };

  beforeAll(async () => {
    process.env.FILES_DIR = filesDir;
    process.env.BACKUPS_DIR = backupsDir;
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
    const features = ['employees_module', 'contracts_module'];
    target = await createTenantFixture(dataSource, { features });
    other = await createTenantFixture(dataSource, { features });

    const owner = await createUserToken(dataSource, { isSystemAdmin: true });
    await dataSource.query(`UPDATE users SET password = $1 WHERE id = $2`, [
      await argon2.hash(PASSWORD),
      owner.userId,
    ]);
    ownerToken = owner.token;
    clerkToken = await target.tokenWith(['view_employees']);

    // موظفان، والثاني يُحذف حذفاً ناعماً (كان يُبقي العدّاد بعده)
    await hire(target.adminToken, 'الأول');
    const second = await hire(target.adminToken, 'الثاني');
    await dataSource.query(
      `UPDATE employees SET "deletedAt" = now() WHERE id = $1`,
      [second.id],
    );
    await hire(other.adminToken, 'موظف شركة أخرى');

    const folder = join(filesDir, target.tenantId, 'employees');
    mkdirSync(folder, { recursive: true });
    writeFileSync(join(folder, 'id.pdf'), 'x');
    mkdirSync(join(filesDir, other.tenantId), { recursive: true });
    writeFileSync(join(filesDir, other.tenantId, 'keep.pdf'), 'y');
  });

  afterAll(async () => {
    await app?.close();
  });

  it('previews without touching anything, for the platform owner only', async () => {
    await api()
      .get(`/tenants/${target.tenantId}/reset-preview`)
      .set(auth(target.adminToken))
      .expect(403);

    const preview = data<{
      owner: { id: string };
      totalRows: number;
      highlights: { table: string; rows: number }[];
      files: { count: number };
      nextEmployeeCode: string;
      subscription: { status: string } | null;
    }>(
      await api()
        .get(`/tenants/${target.tenantId}/reset-preview`)
        .set(auth(ownerToken))
        .expect(200),
    );
    expect(preview.owner.id).toBe(target.adminUserId);
    const rows = (table: string) =>
      preview.highlights.find((row) => row.table === table)?.rows;
    expect(rows('employees')).toBe(2);
    expect(rows('users')).toBe(1);
    expect(rows('employee_contracts')).toBe(2);
    expect(preview.files.count).toBe(1);
    expect(preview.subscription?.status).toBe('active');
    expect(preview.nextEmployeeCode).toMatch(/^\d{3}0001$/);
    expect(
      await count(`SELECT count(*) AS n FROM employees WHERE tenant_id = $1`, [
        target.tenantId,
      ]),
    ).toBe(2);

    await api()
      .get(`/tenants/00000000-0000-4000-8000-000000000000/reset-preview`)
      .set(auth(ownerToken))
      .expect(404);
  });

  it('refuses a wrong name or password and deletes nothing', async () => {
    const name = await companyName(target.tenantId);
    await api()
      .post(`/tenants/${target.tenantId}/reset`)
      .set(auth(target.adminToken))
      .send({ confirmName: name, password: PASSWORD })
      .expect(403);
    await api()
      .post(`/tenants/${target.tenantId}/reset`)
      .set(auth(ownerToken))
      .send({ confirmName: name, password: 'wrong' })
      .expect(403);
    await api()
      .post(`/tenants/${target.tenantId}/reset`)
      .set(auth(ownerToken))
      .send({ confirmName: 'شركة أخرى', password: PASSWORD })
      .expect(400);
    expect(
      await count(`SELECT count(*) AS n FROM employees WHERE tenant_id = $1`, [
        target.tenantId,
      ]),
    ).toBe(2);
    expect(existsSync(join(filesDir, target.tenantId))).toBe(true);
  });

  it('resets to a fresh account: numbering restarts, the rest is archived', async () => {
    const otherBefore = await count(
      `SELECT count(*) AS n FROM employees WHERE tenant_id = $1`,
      [other.tenantId],
    );
    const result = data<{
      archive: string;
      filesMoved: boolean;
      totalRows: number;
      owner: { email: string };
    }>(
      await api()
        .post(`/tenants/${target.tenantId}/reset`)
        .set(auth(ownerToken))
        .send({
          confirmName: ` ${await companyName(target.tenantId)} `,
          password: PASSWORD,
        })
        .expect(200),
    );
    expect(result.totalRows).toBeGreaterThan(5);
    expect(result.filesMoved).toBe(true);

    // يبقى: الشركة، اشتراكها، مديرها الأول — ولا شيء غيرها
    expect(
      await count(`SELECT count(*) AS n FROM tenants WHERE id = $1`, [
        target.tenantId,
      ]),
    ).toBe(1);
    expect(
      await count(
        `SELECT count(*) AS n FROM subscriptions WHERE "tenantId" = $1`,
        [target.tenantId],
      ),
    ).toBe(1);
    const users = await dataSource.query<{ id: string }[]>(
      `SELECT id FROM users WHERE tenant_id = $1`,
      [target.tenantId],
    );
    expect(users.map((user) => user.id)).toEqual([target.adminUserId]);
    for (const [table, column] of [
      ['employees', 'tenant_id'],
      ['employee_contracts', 'tenant_id'],
      ['salaries', 'tenant_id'],
      ['roles', 'tenant_id'],
      ['salary_changes', '"tenantId"'],
      ['leave_allowance_changes', '"tenantId"'],
    ]) {
      expect(
        await count(`SELECT count(*) AS n FROM ${table} WHERE ${column} = $1`, [
          target.tenantId,
        ]),
      ).toBe(0);
    }

    // الشركة الأخرى كما هي
    expect(
      await count(`SELECT count(*) AS n FROM employees WHERE tenant_id = $1`, [
        other.tenantId,
      ]),
    ).toBe(otherBefore);
    expect(existsSync(join(filesDir, other.tenantId, 'keep.pdf'))).toBe(true);

    // الأرشيف: كل صف محذوف سطر، والملفات بجانبه
    const archiveDir = join(backupsDir, 'tenant-resets');
    const lines = gunzipSync(readFileSync(join(archiveDir, result.archive)))
      .toString('utf8')
      .trim()
      .split('\n')
      .map((line) => JSON.parse(line) as { t?: string; kind?: string });
    expect(lines[0].kind).toBe('tenant-reset');
    expect(lines.filter((line) => line.t === 'employees')).toHaveLength(2);
    expect(lines).toHaveLength(result.totalRows + 1);
    expect(existsSync(join(filesDir, target.tenantId))).toBe(false);
    expect(
      readdirSync(archiveDir).some((name) => name.endsWith('-files')),
    ).toBe(true);

    // المستخدم الآخر خرج، والمدير باقٍ وأرقامه من أولها
    await api().get('/auth/me').set(auth(clerkToken)).expect(401);
    await api().get('/auth/me').set(auth(target.adminToken)).expect(200);
    const fresh = data<{ employeeCode: string }>(
      await api()
        .post('/employees')
        .set(auth(target.adminToken))
        .send({ fullName: 'من جديد', nationalityType: 'saudi' })
        .expect(201),
    );
    expect(fresh.employeeCode.endsWith('0001')).toBe(true);

    // سجل على مستوى المنصة (السجلات نفسها حُذفت)
    let notified = 0;
    for (let attempt = 1; attempt <= 10 && !notified; attempt++) {
      notified = await count(
        `SELECT count(*) AS n FROM notifications WHERE type = 'tenant_reset' AND "tenantId" IS NULL`,
        [],
      );
      if (!notified) {
        await new Promise((resolve) => setTimeout(resolve, 200 * attempt));
      }
    }
    expect(notified).toBe(1);
  });
});
