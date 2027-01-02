import { INestApplication, ValidationPipe } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { Workbook } from 'exceljs';
import request from 'supertest';
import { App } from 'supertest/types';
import { DataSource } from 'typeorm';
import { AppModule } from '../src/app.module';
import { Advance } from '../src/modules/advances/entities/advance.entity';
import {
  Contract,
  ContractType,
} from '../src/modules/contracts/entities/contract.entity';
import { Deduction } from '../src/modules/deduction/entities/deduction.entity';
import { Employee } from '../src/modules/employees/entities/employee.entity';
import { HrSettings } from '../src/modules/hr-settings/entities/hr-settings.entity';
import { Loan } from '../src/modules/loans/entities/loan.entity';
import { PayrollItem } from '../src/modules/payroll/entities/payroll-item.entity';
import { Salary } from '../src/modules/salaries/entities/salary.entity';
import { Settlement } from '../src/modules/settlements/entities/settlement.entity';
import { Tenant } from '../src/modules/tenants/entities/tenant.entity';
import { createTenantFixture, TenantFixture } from './utils/fixtures';
import { truncateAllTables } from './utils/test-database';

/**
 * قرارات المكافآت والخصومات والسلف والقروض: من يعتمد، وما لا يُعدَّل، وتسليم
 * المبلغ وإلغاؤه، وحدود القانون تنبيهاً لا منعاً.
 */
describe('HR money decisions (e2e)', () => {
  let app: INestApplication<App>;
  let dataSource: DataSource;
  let tenant: TenantFixture;
  let sequence = 0;

  let as: string | null = null;
  const auth = () => ({ Authorization: `Bearer ${as ?? tenant.adminToken}` });
  const data = <T>(res: request.Response): T => (res.body as { data: T }).data;
  const message = (res: request.Response): string =>
    String((res.body as { message: unknown }).message);
  const call = async <T>(
    method: 'get' | 'post' | 'patch' | 'delete',
    url: string,
    body?: object,
    status = method === 'post' ? 201 : 200,
  ): Promise<T> => {
    const res = await request(app.getHttpServer())
      [method](url)
      .set(auth())
      .send(body);
    if (res.status !== status) {
      throw new Error(`${method} ${url} → ${res.status}: ${message(res)}`);
    }
    return status >= 400 ? (message(res) as T) : data<T>(res);
  };

  // شهران مضيا: المسير لا يُعدّ لشهر قادم
  const now = new Date();
  const monthOf = (back: number) => {
    const d = new Date(
      Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - back),
    );
    return { year: d.getUTCFullYear(), month: d.getUTCMonth() + 1 };
  };
  const first = monthOf(2);
  const second = monthOf(1);
  const day = ({ year, month }: { year: number; month: number }, d = 5) =>
    `${year}-${String(month).padStart(2, '0')}-${String(d).padStart(2, '0')}`;

  const generate = async (when: { year: number; month: number }) =>
    (
      await call<{ id: string }>(
        'post',
        `/payroll/generate/${when.month}/${when.year}`,
      )
    ).id;
  const disburse = (id: string, status = 200) =>
    call<string>('patch', `/payroll/${id}/disburse`, undefined, status);
  const itemOf = (payrollId: string, employeeId: string) =>
    dataSource
      .getRepository(PayrollItem)
      .findOneByOrFail({ payrollId, employeeId });

  const person = async () => {
    sequence += 1;
    const employee = await dataSource.getRepository(Employee).save({
      tenantId: tenant.tenantId,
      fullName: `موظف ${sequence}`,
      employeeCode: `PP${Date.now()}${sequence}`,
      nationalityType: 'saudi',
      status: 'active',
    } as Partial<Employee>);
    await dataSource.getRepository(Contract).save({
      employeeId: employee.id,
      tenantId: tenant.tenantId,
      contractType: ContractType.PERMANENT,
      startDate: new Date(Date.now() - 800 * 86_400_000),
      annualLeaveDays: 30,
    });
    await dataSource.getRepository(Salary).save({
      employeeId: employee.id,
      tenantId: tenant.tenantId,
      basicSalary: 8000,
      housingAllowance: 2000,
      transportAllowance: 0,
      otherAllowances: 0,
      totalSalary: 10_000,
    });
    return employee;
  };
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

  afterAll(() => app.close());

  beforeEach(async () => {
    as = null;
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
        'leaves_module',
        'advances_module',
        'loans_module',
        'bonuses_module',
        'deductions_module',
        'settlements_module',
        'payroll_module',
        'accounting_module',
        'reports_export',
      ],
    });
    await dataSource
      .getRepository(Tenant)
      .update(tenant.tenantId, { timezone: 'Etc/UTC' });
  });

  const country = (code: string) =>
    dataSource.getRepository(Tenant).update(tenant.tenantId, { country: code });

  describe('approval is its own permission', () => {
    it('lets whoever registers a bonus not approve it, pay it or change it after', async () => {
      const worker = await person();
      const body = {
        employeeId: worker.id,
        amount: 500,
        payoutDate: day(first),
      };
      const clerk = await tenant.tokenWith([
        'create_bonus',
        'view_bonuses',
        'update_bonus',
      ]);
      const approver = await tenant.tokenWith([
        'view_bonuses',
        'approve_bonus',
      ]);
      as = clerk;
      expect(
        await call('post', '/bonuses', { ...body, status: 'approved' }, 403),
      ).toContain('صلاحيته');
      expect(
        await call('post', '/bonuses', { ...body, status: 'paid' }, 400),
      ).toContain('معلّقة أو معتمدة');
      const { id } = await call<{ id: string }>('post', '/bonuses', body);
      await call('patch', `/bonuses/${id}/status`, { status: 'approved' }, 403);
      // المعلّقة يعدّلها من سجّلها، والحالة لا تتغير من التعديل
      await call('patch', `/bonuses/${id}`, { amount: 600 });
      expect(
        await call('patch', `/bonuses/${id}`, { status: 'approved' }, 400),
      ).toContain('لا تتغير من التعديل');
      as = approver;
      await call('patch', `/bonuses/${id}/status`, { status: 'approved' });
      as = clerk;
      expect(
        await call('patch', `/bonuses/${id}`, { amount: 9000 }, 403),
      ).toContain('صلاحية الاعتماد');
      await call('patch', `/bonuses/${id}/disburse`, {}, 403);
    });

    it('records why a bonus was cancelled after approval, and locks it', async () => {
      const worker = await person();
      const { id } = await call<{ id: string }>('post', '/bonuses', {
        employeeId: worker.id,
        amount: 500,
        payoutDate: day(first),
        status: 'approved',
      });
      await call('patch', `/bonuses/${id}/status`, {
        status: 'rejected',
        reasonCode: 'mistake',
      });
      const row = await call<{ status: string; cancelledAt: string | null }>(
        'get',
        `/bonuses/${id}`,
      );
      expect(row.status).toBe('rejected');
      expect(row.cancelledAt).not.toBeNull();
      const detail = await call<{ steps: { reasonCode: string | null }[] }>(
        'get',
        `/requests/bonus/${id}`,
      );
      expect(detail.steps.map((s) => s.reasonCode)).toContain('mistake');
      await call('patch', `/bonuses/${id}`, { amount: 1 }, 400);
    });
  });

  it('never edits a deduction once a payroll took part of it, or once closed', async () => {
    const worker = await person();
    const other = await person();
    const { id } = await call<{ id: string }>('post', '/deductions', {
      employeeId: worker.id,
      name: 'تلفيات',
      totalAmount: 600,
      installmentsCount: 2,
      startDate: day(first),
      status: 'active',
    });
    expect(
      await call('patch', `/deductions/${id}`, { status: 'completed' }, 400),
    ).toContain('لا تتغير من التعديل');
    await disburse(await generate(first));
    expect(
      await call('patch', `/deductions/${id}`, { employeeId: other.id }, 400),
    ).toContain('خُصم جزء');
    // ما بقي يُلغى
    await call('patch', `/deductions/${id}/status`, { status: 'cancelled' });
    await call('patch', `/deductions/${id}`, { totalAmount: 1 }, 400);
  });

  describe('handing over the money', () => {
    const loanOf = async (employeeId: string, totalAmount = 3000) => {
      const { id } = await call<{ id: string }>(
        'post',
        `/loans/admin/${employeeId}`,
        { totalAmount, installmentsCount: 3, startDate: day(first, 1) },
      );
      await call('patch', `/loans/${id}/status`, { status: 'approved' });
      return id;
    };

    it('starts deducting a loan only after its amount is delivered', async () => {
      const worker = await person();
      const id = await loanOf(worker.id);
      const before = await generate(first);
      expect(Number((await itemOf(before, worker.id)).loanDeduction)).toBe(0);
      const review = await call<{
        issues: { kind: string; severity: string }[];
      }>('get', `/payroll/${before}/review`);
      expect(review.issues).toContainEqual(
        expect.objectContaining({ kind: 'undelivered_debt', severity: 'info' }),
      );
      const followup = await call<{ groups: { kind: string }[] }>(
        'get',
        '/dashboard/hr-followup',
      );
      expect(followup.groups.map((g) => g.kind)).toContain('undelivered_loan');
      expect(await call('post', `/loans/${id}/collections`, {}, 400)).toContain(
        'لم يُسلَّم',
      );
      await disburse(before);

      await call('patch', `/loans/${id}/disburse`, {
        paymentMethod: 'bank_transfer',
      });
      await call('patch', `/loans/${id}/disburse`, {}, 400);
      const after = await itemOf(await generate(second), worker.id);
      expect(Number(after.loanDeduction)).toBe(1000);
    });

    it('carries an advance delivered late to the next payroll, and keeps old ones as they were', async () => {
      const worker = await person();
      const old = await person();
      const { id } = await call<{ id: string }>(
        'post',
        `/advances/admin/${worker.id}`,
        { amount: 500, repaymentDate: day(first) },
      );
      await call('patch', `/advances/${id}/status`, { status: 'approved' });
      // اعتُمدت قبل حفظ وقت الاعتماد: تُخصم كما كانت
      await dataSource.getRepository(Advance).save({
        tenantId: tenant.tenantId,
        employeeId: old.id,
        amount: 400,
        repaymentDate: new Date(day(first)),
        status: 'approved' as Advance['status'],
        reason: '',
      });
      const payroll = await generate(first);
      expect(Number((await itemOf(payroll, worker.id)).advanceDeduction)).toBe(
        0,
      );
      expect(Number((await itemOf(payroll, old.id)).advanceDeduction)).toBe(
        400,
      );
      await disburse(payroll);
      await call('patch', `/advances/${id}/disburse`, {});
      const current = await itemOf(await generate(monthOf(0)), worker.id);
      expect(Number(current.advanceDeduction)).toBe(500);
    });

    it('cancels a delivered loan nobody repaid and reverses its entry', async () => {
      await call('post', '/accounting/activate', {
        startDate: `${now.getUTCFullYear()}-01-01`,
      }).catch(() => undefined);
      const worker = await person();
      const id = await loanOf(worker.id);
      await call('patch', `/loans/${id}/disburse`, {});
      await call('patch', `/loans/${id}/cancel`, {}, 400);
      await call('patch', `/loans/${id}/cancel`, { reasonCode: 'mistake' });
      const row = await dataSource.getRepository(Loan).findOneByOrFail({ id });
      expect(row).toMatchObject({ status: 'rejected', refundMethod: 'cash' });
      expect(row.cancelledAt).toBeTruthy();
      expect(
        Number((await itemOf(await generate(first), worker.id)).loanDeduction),
      ).toBe(0);
      // من سدّد جزءاً لا يُلغى قرضه
      const paid = await loanOf(worker.id);
      await call('patch', `/loans/${paid}/disburse`, {});
      await call('post', `/loans/${paid}/collections`, { amount: 100 });
      expect(
        await call(
          'patch',
          `/loans/${paid}/cancel`,
          { reasonCode: 'mistake' },
          400,
        ),
      ).toContain('سدّد الموظف جزءاً');
    });
  });

  it('counts as debt in the profile only what the employee received', async () => {
    const worker = await person();
    await dataSource
      .getRepository(Employee)
      .update(worker.id, { user: { id: tenant.adminUserId } });
    const debt = async () =>
      (
        await call<{
          financial: { stats: { summary: { totalDebt: number } } };
        }>('get', '/profile/me')
      ).financial.stats.summary.totalDebt;
    const { id } = await call<{ id: string }>(
      'post',
      `/loans/admin/${worker.id}`,
      { totalAmount: 3000, installmentsCount: 3, startDate: day(first, 1) },
    );
    expect(await debt()).toBe(0);
    await call('patch', `/loans/${id}/status`, { status: 'approved' });
    expect(await debt()).toBe(0);
    await call('patch', `/loans/${id}/disburse`, {});
    expect(await debt()).toBe(3000);
    expect(
      (await call<{ state: string }>('get', `/requests/loan/${id}`)).state,
    ).toBe('approved');
  });

  describe('legal limits are notices', () => {
    it('follows the country cap for a new company and keeps the chosen one', async () => {
      type Settings = {
        debtDeductionPercent: number;
        debtDeductionAuto: boolean;
      };
      const read = () => call<Settings>('get', '/hr-settings');
      expect(await read()).toMatchObject({ debtDeductionPercent: 25 });
      await country('SA');
      expect(await read()).toMatchObject({
        debtDeductionPercent: 10,
        debtDeductionAuto: true,
      });
      // حفظ إعداد آخر لا يثبّتها
      await call('patch', '/hr-settings', { notifyLate: false });
      await country('SY');
      expect(await read()).toMatchObject({ debtDeductionPercent: 20 });
      await call('patch', '/hr-settings', { debtDeductionPercent: 30 });
      await country('SA');
      expect(await read()).toMatchObject({
        debtDeductionPercent: 30,
        debtDeductionAuto: false,
      });
      await call('patch', '/hr-settings', { debtDeductionPercent: null });
      expect(await read()).toMatchObject({ debtDeductionPercent: 10 });
      expect(
        await dataSource
          .getRepository(HrSettings)
          .findOneByOrFail({ tenantId: tenant.tenantId }),
      ).toMatchObject({ debtDeductionPercent: null });
    });

    it('notices penalties above five days, and still saves and pays them', async () => {
      await country('SA');
      const worker = await person();
      const limits = () =>
        call<{ current: number; penalty: { amount: number; text: string } }>(
          'get',
          `/deductions/limits/${worker.id}?date=${day(first)}`,
        );
      expect(await limits()).toMatchObject({
        current: 0,
        penalty: { amount: 1666.67, text: 'أجر 5 أيام' },
      });
      await call('post', '/deductions', {
        employeeId: worker.id,
        name: 'غرامة',
        totalAmount: 6000,
        installmentsCount: 1,
        startDate: day(first),
        status: 'active',
      });
      expect((await limits()).current).toBe(6000);
      const id = await generate(first);
      const review = await call<{
        issues: { kind: string; severity: string; detail: string }[];
      }>('get', `/payroll/${id}/review`);
      expect(
        review.issues.filter((i) => i.kind.endsWith('_limit')),
      ).toMatchObject([
        { kind: 'penalty_limit', severity: 'info' },
        { kind: 'deductions_limit', severity: 'info' },
      ]);
      await disburse(id);
      const [row] = await dataSource.getRepository(Deduction).find();
      expect(row.status).toBe('completed');
    });
  });

  describe('what the salary cannot cover', () => {
    const issuesOf = async (id: string) =>
      (
        await call<{
          issues: { kind: string; severity: string; detail: string }[];
        }>('get', `/payroll/${id}/review`)
      ).issues;
    const loanOf = async (
      employeeId: string,
      totalAmount: number,
      installmentsCount: number,
    ) => {
      const { id } = await call<{ id: string }>(
        'post',
        `/loans/admin/${employeeId}`,
        { totalAmount, installmentsCount, startDate: day(first, 1) },
      );
      await call('patch', `/loans/${id}/status`, { status: 'approved' });
      await call('patch', `/loans/${id}/disburse`, {});
      return id;
    };
    const fine = (employeeId: string, totalAmount: number) =>
      call<{ id: string }>('post', '/deductions', {
        employeeId,
        name: 'تلفيات',
        totalAmount,
        installmentsCount: 1,
        startDate: day(first),
        status: 'active',
      });
    const fineRow = (id: string) =>
      dataSource.getRepository(Deduction).findOneByOrFail({ id });

    it('defers installments above the monthly cap, or takes them whole when the company chose so', async () => {
      const worker = await person();
      await loanOf(worker.id, 9000, 3);
      const deferred = await generate(first);
      expect(await itemOf(deferred, worker.id)).toMatchObject({
        loanDeduction: '2500.000',
        deferredDebt: '500.000',
        debtOverLimit: '0.000',
        netSalary: '7500.000',
      });
      await call('delete', `/payroll/${deferred}`);

      await call('patch', '/hr-settings', { debtExcess: 'later' }, 400);
      await call('patch', '/hr-settings', { debtExcess: 'deduct' });
      expect(await call('get', '/hr-settings')).toMatchObject({
        debtExcess: 'deduct',
      });
      const whole = await generate(first);
      expect(await itemOf(whole, worker.id)).toMatchObject({
        loanDeduction: '3000.000',
        deferredDebt: '0.000',
        debtOverLimit: '500.000',
        netSalary: '7000.000',
      });
      expect(await issuesOf(whole)).toContainEqual(
        expect.objectContaining({ kind: 'debt_over_limit', severity: 'info' }),
      );
      // الإعداد يتغير بعد المسودة: تُصرف كما أُعدّت
      await call('patch', '/hr-settings', { debtExcess: 'defer' });
      await disburse(whole);
      const [loan] = await dataSource.getRepository(Loan).find();
      expect(Number(loan.paidAmount)).toBe(3000);
    });

    it('never repays a loan with more than the salary has', async () => {
      const worker = await person();
      const id = await loanOf(worker.id, 24_000, 2);
      await call('patch', '/hr-settings', { debtExcess: 'deduct' });
      const payroll = await generate(first);
      expect(await itemOf(payroll, worker.id)).toMatchObject({
        loanDeduction: '10000.000',
        deferredDebt: '2000.000',
        netSalary: '0.000',
      });
      expect(await issuesOf(payroll)).toContainEqual(
        expect.objectContaining({ kind: 'no_net', severity: 'info' }),
      );
      await disburse(payroll);
      const loan = await dataSource.getRepository(Loan).findOneByOrFail({ id });
      expect(Number(loan.paidAmount)).toBe(10_000);
    });

    it('carries the rest of a deduction bigger than the salary to the next month', async () => {
      const worker = await person();
      const { id } = await fine(worker.id, 14_000);
      const payroll = await generate(first);
      expect(await itemOf(payroll, worker.id)).toMatchObject({
        otherDeductions: '10000.000',
        netSalary: '0.000',
        payLines: [{ kind: 'deduction', amount: 10_000, deferred: 4000 }],
      });
      expect(await issuesOf(payroll)).toContainEqual(
        expect.objectContaining({
          kind: 'deferred_deduction',
          severity: 'info',
        }),
      );
      await disburse(payroll);
      expect(await fineRow(id)).toMatchObject({
        status: 'active',
        paidAmount: '10000.000',
        paidInstallments: 0,
      });
      await call('patch', `/deductions/${id}`, { totalAmount: 1 }, 400);
      await call('delete', `/deductions/${id}`, undefined, 400);

      const next = await generate(second);
      expect(await itemOf(next, worker.id)).toMatchObject({
        otherDeductions: '4000.000',
        netSalary: '6000.000',
      });
      await disburse(next);
      expect(await fineRow(id)).toMatchObject({
        status: 'completed',
        paidAmount: '14000.000',
        paidInstallments: 1,
      });
    });

    it('defers what a bonus paid directly after the draft no longer covers', async () => {
      const worker = await person();
      const bonus = await call<{ id: string }>('post', '/bonuses', {
        employeeId: worker.id,
        amount: 2000,
        payoutDate: day(first),
        status: 'approved',
      });
      const { id } = await fine(worker.id, 11_500);
      const payroll = await generate(first);
      expect(Number((await itemOf(payroll, worker.id)).netSalary)).toBe(500);
      await call('patch', `/bonuses/${bonus.id}/disburse`, {});
      await disburse(payroll);
      expect(await itemOf(payroll, worker.id)).toMatchObject({
        otherDeductions: '10000.000',
        netSalary: '0.000',
      });
      expect(await fineRow(id)).toMatchObject({
        status: 'active',
        paidAmount: '10000.000',
      });
    });
  });

  it('shows the leave settlements in the profile: paid, and waiting with their status', async () => {
    const worker = await person();
    await dataSource
      .getRepository(Employee)
      .update(worker.id, { user: { id: tenant.adminUserId } });
    const save = (extra: Partial<Settlement>) =>
      dataSource.getRepository(Settlement).save({
        tenantId: tenant.tenantId,
        employeeId: worker.id,
        settlementType: 'PARTIAL',
        unusedLeaveDays: 3,
        dailyRate: 300,
        totalAmount: 900,
        settlementDate: new Date(day(first)),
        ...extra,
      } as Partial<Settlement>);
    await save({});
    await disburse(await generate(first));
    await save({
      totalAmount: 600,
      settlementDate: new Date(day(second)),
      payoutMethod: 'direct' as Settlement['payoutMethod'],
      payoutPaymentMethod: 'cash',
      isDisbursed: true,
      disbursedAt: new Date(`${day(second)}T10:00:00Z`),
    });
    const inDraft = await save({
      totalAmount: 222,
      settlementDate: new Date(day(second)),
    });
    await generate(second);
    const thisMonth = monthOf(0);
    await save({ totalAmount: 111, settlementDate: new Date(day(thisMonth)) });
    const later = `${now.getUTCFullYear() + 1}-06-15`;
    await save({
      totalAmount: 333,
      settlementDate: new Date(day(first, 1)),
      payoutMethod: 'direct' as Settlement['payoutMethod'],
      payoutPaymentMethod: 'cash',
      payoutDate: later,
    });
    const { financial } = await call<{
      financial: {
        settlements: { total: number; items: object[]; pending: object[] };
      };
    }>('get', '/profile/me');
    expect(financial.settlements.items).toHaveLength(2);
    expect(financial.settlements.pending).toHaveLength(3);
    expect(financial.settlements).toMatchObject({
      pendingTotal: 666,
      pending: [
        {
          amount: 111,
          status: 'awaiting_payroll',
          payroll: thisMonth,
          payoutDate: null,
        },
        {
          id: inDraft.id,
          amount: 222,
          status: 'payroll_review',
          payroll: second,
        },
        {
          amount: 333,
          status: 'scheduled',
          payroll: null,
          payoutDate: later,
        },
      ],
      total: 1500,
      items: [
        { amount: 600, paidOn: day(second), payroll: null },
        { amount: 900, days: 3, payroll: first },
      ],
    });

    // ولموظف آخر في المسودة نفسها: لا تختلط الحالات في القائمة
    const other = await person();
    const othersId = (await save({ employeeId: other.id, totalAmount: 444 }))
      .id;
    const listed = await call<
      { id: string; totalAmount: string; payoutStatus: string }[]
    >('get', '/settlements');
    const statusOf = (match: (row: (typeof listed)[number]) => boolean) =>
      listed.find(match)?.payoutStatus;
    const byAmount = (amount: number) =>
      listed.find((row) => Number(row.totalAmount) === amount);
    expect(statusOf((row) => row.id === othersId)).toBe('awaiting_payroll');
    expect(byAmount(900)).toMatchObject({
      payoutStatus: 'paid',
      paidPayroll: first,
    });
    expect(byAmount(222)).toMatchObject({
      payoutStatus: 'payroll_review',
      duePayroll: second,
    });
    expect(byAmount(111)).toMatchObject({
      payoutStatus: 'awaiting_payroll',
      duePayroll: thisMonth,
    });
    expect(byAmount(333)).toMatchObject({
      payoutStatus: 'scheduled',
      duePayroll: null,
    });

    // والتصدير بالحالات نفسها وموعد كل منها
    const exported = await request(app.getHttpServer())
      .get('/settlements/export/excel')
      .set(auth())
      .buffer(true)
      .parse((res, done) => {
        const chunks: Buffer[] = [];
        res.on('data', (chunk: Buffer) => chunks.push(chunk));
        res.on('end', () => done(null, Buffer.concat(chunks)));
      })
      .expect(200);
    const book = new Workbook();
    await book.xlsx.load(exported.body as never);
    const lines: string[] = [];
    book.worksheets[0].eachRow((row) =>
      lines.push((row.values as unknown[]).map(String).join('|')),
    );
    const inMonth = ({ year, month }: { year: number; month: number }) =>
      `مع مسير ${month}/${year}`;
    for (const cells of [
      `مصروفة|${inMonth(first)}`,
      `قيد المراجعة مع المسير|${inMonth(second)}`,
      `معتمدة، بانتظار الصرف|${inMonth(thisMonth)}`,
      `معتمدة، لها موعد صرف|${new Date(later).toLocaleDateString('en-US')}`,
    ]) {
      expect(lines.some((line) => line.includes(cells))).toBe(true);
    }

    // المدير يرى الحالات نفسها في ملف الموظف
    const file = await call<{
      settlements: { totalAmount: string; payoutStatus: string }[];
    }>('get', `/employees/${worker.id}`);
    const states = new Map(
      file.settlements.map((row) => [Number(row.totalAmount), row]),
    );
    expect(states.size).toBe(5);
    expect(states.get(900)).toMatchObject({
      payoutStatus: 'paid',
      paidPayroll: first,
    });
    expect(states.get(600)).toMatchObject({
      payoutStatus: 'paid',
      paidPayroll: null,
    });
    expect(states.get(222)).toMatchObject({
      payoutStatus: 'payroll_review',
      duePayroll: second,
    });
    expect(states.get(111)).toMatchObject({
      payoutStatus: 'awaiting_payroll',
      duePayroll: thisMonth,
    });
    expect(states.get(333)).toMatchObject({
      payoutStatus: 'scheduled',
      payoutDate: later,
      duePayroll: null,
    });
  });
});
