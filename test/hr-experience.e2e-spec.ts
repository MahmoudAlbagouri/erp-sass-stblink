import { INestApplication, ValidationPipe } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import { App } from 'supertest/types';
import { DataSource } from 'typeorm';
import { AppModule } from '../src/app.module';
import { PERMS } from '../src/common/constants/permissions';
import { PaymentMethodEnum } from '../src/common/enums/salary.enums';
import { Advance } from '../src/modules/advances/entities/advance.entity';
import {
  Contract,
  ContractType,
} from '../src/modules/contracts/entities/contract.entity';
import { Employee } from '../src/modules/employees/entities/employee.entity';
import type { FollowupGroup } from '../src/modules/dashboard/hr-followup.service';
import type { PayrollReview } from '../src/modules/payroll/payroll-review.service';
import {
  ResignationRequest,
  ResignationStatus,
} from '../src/modules/resignations/entities/resignation.entity';
import { Salary } from '../src/modules/salaries/entities/salary.entity';
import { Tenant } from '../src/modules/tenants/entities/tenant.entity';
import {
  createTenantFixture,
  createUserToken,
  TenantFixture,
} from './utils/fixtures';
import { truncateAllTables } from './utils/test-database';

/**
 * تجربة الموارد البشرية: الموظف المحذوف في سجلاته، مسح حقول الملف وفك الحساب،
 * تصدير الاستقالات، مراجعة المسير قبل صرفه، وصفحة «محتاج متابعة».
 */
describe('HR experience (e2e)', () => {
  let app: INestApplication<App>;
  let dataSource: DataSource;
  let tenant: TenantFixture;

  const api = () => request(app.getHttpServer());
  const as = (token = tenant.adminToken) => ({
    Authorization: `Bearer ${token}`,
  });
  const data = <T>(res: request.Response): T => (res.body as { data: T }).data;
  const get = async <T>(path: string, token?: string) =>
    data<T>(await api().get(path).set(as(token)).expect(200));

  const DAY = 86_400_000;
  const dayKey = (offset: number) =>
    new Date(Date.now() + offset * DAY).toISOString().slice(0, 10);
  /** الشهر السابق، والذي قبله */
  const monthBack = (back: number) => {
    const now = new Date();
    const d = new Date(
      Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - back, 1),
    );
    return { month: d.getUTCMonth() + 1, year: d.getUTCFullYear() };
  };

  let sequence = 0;
  const employee = async (
    options: {
      name?: string;
      tenantId?: string;
      salary?: Partial<Salary> | null;
      contract?: Partial<Contract> | null;
      fields?: Partial<Employee>;
    } = {},
  ): Promise<Employee> => {
    sequence += 1;
    const tenantId = options.tenantId ?? tenant.tenantId;
    const saved = await dataSource.getRepository(Employee).save({
      tenantId,
      fullName: options.name ?? `موظف ${sequence}`,
      employeeCode: `HX${Date.now()}${sequence}`,
      nationalityType: 'saudi',
      status: 'active',
      nationalId: `10${String(sequence).padStart(8, '0')}`,
      phone: '0500000000',
      jobTitle: 'محاسب',
      ...options.fields,
    } as Partial<Employee>);
    if (options.contract !== null) {
      await dataSource.getRepository(Contract).save({
        employeeId: saved.id,
        tenantId,
        contractType: ContractType.PERMANENT,
        startDate: new Date(dayKey(-800)),
        annualLeaveDays: 30,
        ...options.contract,
      });
    }
    if (options.salary !== null) {
      await dataSource.getRepository(Salary).save({
        employeeId: saved.id,
        tenantId,
        basicSalary: 8000,
        housingAllowance: 2000,
        transportAllowance: 0,
        otherAllowances: 0,
        totalSalary: 10_000,
        insuranceEnrolled: false,
        ...options.salary,
      });
    }
    return saved;
  };

  const generate = async ({ month, year }: { month: number; year: number }) =>
    data<{ id: string }>(
      await api()
        .post(`/payroll/generate/${month}/${year}`)
        .set(as())
        .send({})
        .expect(201),
    ).id;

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

  afterAll(async () => {
    await app.close();
  });

  beforeEach(async () => {
    for (let attempt = 1; ; attempt++) {
      await new Promise((resolve) => setTimeout(resolve, 200 * attempt));
      try {
        await truncateAllTables(dataSource);
        break;
      } catch (error) {
        if (attempt === 5) throw error;
      }
    }
    tenant = await createTenantFixture(dataSource, {
      features: [
        'employees_module',
        'contracts_module',
        'advances_module',
        'loans_module',
        'resignations_module',
        'settlements_module',
        'payroll_module',
        'reports_export',
      ],
    });
    await dataSource
      .getRepository(Tenant)
      .update(tenant.tenantId, { timezone: 'Etc/UTC' });
  });

  describe('deleted employees', () => {
    it('keep their name in history, and leave salaries and contracts', async () => {
      const kept = await employee();
      const gone = await employee({ name: 'المحذوف' });
      await dataSource.getRepository(Advance).save({
        tenantId: tenant.tenantId,
        employeeId: gone.id,
        amount: 100,
        repaymentDate: new Date(dayKey(20)),
        status: 'approved',
      } as Partial<Advance>);
      const payrollId = await generate(monthBack(1));
      await api().delete(`/employees/${gone.id}`).set(as()).expect(200);

      const payroll = await get<{
        items: { employeeId: string; employee: { fullName: string } | null }[];
      }>(`/payroll/${payrollId}`);
      expect(payroll.items).toHaveLength(2);
      expect(
        payroll.items.find((i) => i.employeeId === gone.id)?.employee?.fullName,
      ).toBe('المحذوف');

      const [advance] =
        await get<{ employee: { fullName: string; deletedAt: string } }[]>(
          '/advances',
        );
      expect(advance.employee.fullName).toBe('المحذوف');
      expect(advance.employee.deletedAt).toBeTruthy();

      const salaries = await get<{ employeeId: string }[]>('/salaries');
      expect(salaries.map((s) => s.employeeId)).toEqual([kept.id]);
      const contracts = await get<{ employeeId: string }[]>('/contracts');
      expect(contracts.map((c) => c.employeeId)).toEqual([kept.id]);
    });
  });

  describe('editing an employee', () => {
    it('answers a mistyped link with not found, not a server error', async () => {
      const res = await api()
        .get('/employees/not-an-id')
        .set('Authorization', `Bearer ${tenant.adminToken}`)
        .expect(404);
      expect((res.body as { message: string }).message).toBe(
        'الموظف غير موجود',
      );
    });

    it('clears fields sent as null and keeps the absent ones', async () => {
      const target = await employee({
        fields: { iqamaExpiryDate: new Date(dayKey(100)) },
      });
      const res = await api()
        .patch(`/employees/${target.id}`)
        .set(as())
        .send({ phone: null, jobTitle: null, iqamaExpiryDate: null })
        .expect(200);
      const updated = data<Employee>(res);
      expect(updated.phone).toBeNull();
      expect(updated.jobTitle).toBeNull();
      expect(updated.iqamaExpiryDate).toBeNull();
      expect(updated.nationalId).toBe(target.nationalId);
    });

    it('unlinks the account with null, and the session loses its file at once', async () => {
      const { userId, token } = await createUserToken(dataSource, {
        tenantId: tenant.tenantId,
      });
      const target = await employee();
      const patch = (userIdValue?: string | null) =>
        api()
          .patch(`/employees/${target.id}`)
          .set(as())
          .send({ jobTitle: 'مدير', userId: userIdValue })
          .expect(200);
      const own = async () =>
        (await get<{ user: { employeeId: string | null } }>('/auth/me', token))
          .user.employeeId ?? null;

      await patch(userId);
      expect(await own()).toBe(target.id);
      await patch(undefined);
      expect(await own()).toBe(target.id);
      expect(data<Employee>(await patch(null)).user ?? null).toBeNull();
      expect(await own()).toBeNull();
    });
  });

  describe('resignations', () => {
    it('exports a real file, and only for who sees them all', async () => {
      const leaver = await employee({ name: 'المستقيل' });
      await dataSource.getRepository(ResignationRequest).save({
        tenantId: tenant.tenantId,
        employeeId: leaver.id,
        requestDate: new Date(dayKey(0)),
        lastWorkingDay: new Date(dayKey(30)),
        reason: 'ظروف عائلية',
        status: ResignationStatus.PENDING,
      });
      const res = await api()
        .get('/resignations/export/excel')
        .set(as())
        .buffer(true)
        .parse((response, done) => {
          const chunks: Buffer[] = [];
          response.on('data', (chunk: Buffer) => chunks.push(chunk));
          response.on('end', () => done(null, Buffer.concat(chunks)));
        })
        .expect(200);
      expect(res.headers['content-type']).toContain('spreadsheet');
      expect((res.body as Buffer).subarray(0, 2).toString()).toBe('PK');

      const self = await tenant.tokenWith([
        PERMS.RESIGNATION_REQUEST_SELF.name,
      ]);
      await api().get('/resignations/export/excel').set(as(self)).expect(403);
    });
  });

  describe('payroll review', () => {
    it('explains what changed since last month and what to fix first', async () => {
      const raised = await employee({ name: 'زاد راتبه' });
      const same = await employee({ name: 'كما هو' });
      const leaving = await employee({ name: 'خرج' });
      const first = await generate(monthBack(2));
      const before = await get<PayrollReview>(`/payroll/${first}/review`);
      // لا شهر قبله: لا مقارنة، وليس الكل «جدداً»
      expect(before.previous).toBeNull();
      expect(before.changes).toEqual([]);

      await dataSource
        .getRepository(Salary)
        .update({ employeeId: raised.id }, { basicSalary: 9000 });
      await dataSource
        .getRepository(Employee)
        .update(leaving.id, { status: 'inactive' });
      const newcomer = await employee({
        name: 'جديد بلا حساب',
        salary: { paymentMethod: PaymentMethodEnum.BANK, iban: null },
        fields: { nationalId: undefined },
      });
      const bare = await employee({ name: 'بلا راتب', salary: null });
      const second = await generate(monthBack(1));
      const late = await employee({ name: 'أضيف بعد المسير' });

      const review = await get<PayrollReview>(`/payroll/${second}/review`);
      expect(review.previous).toMatchObject({ ...monthBack(2), count: 3 });
      const change = (id: string) =>
        review.changes.find((c) => c.employeeId === id);
      expect(change(raised.id)).toMatchObject({
        kind: 'up',
        previousNet: 10_000,
        net: 11_000,
        difference: 1000,
        reasons: [{ label: 'الراتب والبدلات', amount: 1000 }],
      });
      expect(change(same.id)).toBeUndefined();
      expect(review.unchanged).toBe(1);
      expect(change(leaving.id)).toMatchObject({
        kind: 'left',
        net: null,
        difference: -10_000,
      });
      expect(change(newcomer.id)?.kind).toBe('new');

      const kinds = (id: string) =>
        review.issues.filter((i) => i.employeeId === id).map((i) => i.kind);
      expect(kinds(newcomer.id).sort()).toEqual([
        'no_bank_account',
        'no_national_id',
      ]);
      expect(kinds(bare.id)).toEqual(['no_salary']);
      expect(kinds(same.id)).toEqual([]);
      expect(review.issues[0].severity).toBe('danger');
      expect(review.outside.map((o) => o.employeeId)).toEqual([late.id]);
    });

    it('is closed to others: 404 for another company, 403 without permission', async () => {
      await employee();
      const id = await generate(monthBack(1));
      const other = await createTenantFixture(dataSource, {
        features: ['payroll_module'],
      });
      await api()
        .get(`/payroll/${id}/review`)
        .set(as(other.adminToken))
        .expect(404);
      const nobody = await tenant.tokenWith([PERMS.EMPLOYEE_VIEW.name]);
      await api().get(`/payroll/${id}/review`).set(as(nobody)).expect(403);
    });
  });

  describe('follow-up page', () => {
    interface Followup {
      groups: FollowupGroup[];
      payroll: { state: string; month: number } | null;
    }

    it('names who needs action, nearest first, by what the user may see', async () => {
      const fine = await employee({ salary: { iban: null } });
      const expired = await employee({
        fields: { iqamaExpiryDate: new Date(dayKey(-5)) },
      });
      const soon = await employee({
        fields: { iqamaExpiryDate: new Date(dayKey(20)) },
        contract: { endDate: new Date(dayKey(30)) },
      });
      await employee({ fields: { iqamaExpiryDate: new Date(dayKey(200)) } });
      const bare = await employee({
        contract: null,
        salary: null,
        fields: { phone: undefined },
      });
      const other = await createTenantFixture(dataSource, {
        features: ['employees_module'],
      });
      await employee({
        tenantId: other.tenantId,
        fields: { iqamaExpiryDate: new Date(dayKey(1)) },
      });
      await dataSource.getRepository(Advance).save({
        tenantId: tenant.tenantId,
        employeeId: fine.id,
        amount: 250.5,
        repaymentDate: new Date(dayKey(20)),
        status: 'approved',
      } as Partial<Advance>);

      const result = await get<Followup>('/dashboard/hr-followup');
      const group = (kind: string) =>
        result.groups.find((g) => g.kind === kind);
      expect(group('residency')?.items.map((i) => i.employeeId)).toEqual([
        expired.id,
        soon.id,
      ]);
      expect(group('residency')?.items[0]).toMatchObject({
        daysLeft: -5,
        dueDate: dayKey(-5),
      });
      expect(group('contract')?.items.map((i) => i.employeeId)).toEqual([
        soon.id,
      ]);
      expect(group('no_contract')?.items.map((i) => i.employeeId)).toEqual([
        bare.id,
      ]);
      expect(group('no_salary')?.total).toBe(1);
      expect(
        group('incomplete_file')?.items.find((i) => i.employeeId === bare.id)
          ?.missing,
      ).toEqual(['رقم الجوال', 'القسم']);
      expect(group('unpaid_advance')?.items[0]).toMatchObject({
        employeeId: fine.id,
        amount: 250.5,
      });
      expect(group('probation')).toBeUndefined();
      expect(result.payroll).toMatchObject({ state: 'missing' });

      // بلا صلاحية العقود والرواتب والسلف: أقسام الموظفين وحدها
      const viewer = await tenant.tokenWith([PERMS.EMPLOYEE_VIEW.name]);
      const limited = await get<Followup>('/dashboard/hr-followup', viewer);
      expect(limited.groups.map((g) => g.kind).sort()).toEqual([
        'incomplete_file',
        'residency',
      ]);
      expect(limited.payroll).toBeNull();
    });
  });
});
