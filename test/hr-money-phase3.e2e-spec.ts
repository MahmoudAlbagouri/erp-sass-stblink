import { INestApplication, ValidationPipe } from '@nestjs/common';
import { Test } from '@nestjs/testing';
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
import { Loan } from '../src/modules/loans/entities/loan.entity';
import { PayrollItem } from '../src/modules/payroll/entities/payroll-item.entity';
import { Salary } from '../src/modules/salaries/entities/salary.entity';
import { Tenant } from '../src/modules/tenants/entities/tenant.entity';
import { createTenantFixture, TenantFixture } from './utils/fixtures';
import { truncateAllTables } from './utils/test-database';

/**
 * أنواع المكافآت والخصومات، والتسجيل الجماعي، وتأجيل قسط شهر، وكشف حساب
 * الموظف.
 */
describe('HR money: types, bulk, deferrals, statement (e2e)', () => {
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
  const itemOf = async (payrollId: string, employeeId: string) => {
    const item = await dataSource
      .getRepository(PayrollItem)
      .findOneByOrFail({ payrollId, employeeId });
    return {
      ...item,
      loanDeduction: Number(item.loanDeduction),
      advanceDeduction: Number(item.advanceDeduction),
      otherDeductions: Number(item.otherDeductions),
      netSalary: Number(item.netSalary),
    };
  };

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

  const loanOf = async (employeeId: string, body: object = {}) => {
    const { id } = await call<{ id: string }>(
      'post',
      `/loans/admin/${employeeId}`,
      {
        totalAmount: 1200,
        installmentsCount: 6,
        startDate: day(first),
        reason: 'علاج',
        ...body,
      },
    );
    await call('patch', `/loans/${id}/status`, { status: 'approved' });
    await call('patch', `/loans/${id}/disburse`, {});
    return id;
  };
  /** سُلّمت قبل شهر سدادها: لا تُرحَّل لشهر التسليم */
  const advanceOf = async (employeeId: string, when = first) => {
    const { id } = await call<{ id: string }>(
      'post',
      `/advances/admin/${employeeId}`,
      { amount: 300, reason: 'ظرف', repaymentDate: day(when) },
    );
    await call('patch', `/advances/${id}/status`, { status: 'approved' });
    await call('patch', `/advances/${id}/disburse`, {});
    await dataSource.getRepository(Advance).update(id, { carriedTo: null });
    return id;
  };
  const deductionOf = (employeeId: string, body: object = {}) =>
    call<{ id: string }>('post', '/deductions', {
      employeeId,
      name: 'كسر جهاز',
      totalAmount: 400,
      installmentsCount: 2,
      startDate: day(first),
      status: 'active',
      ...body,
    }).then((row) => row.id);
  const key = (when: { year: number; month: number }) => day(when).slice(0, 7);

  describe('fixed types', () => {
    it('keeps a type from the list, and an old client may omit it', async () => {
      const worker = await person();
      const base = {
        employeeId: worker.id,
        amount: 500,
        payoutDate: day(first),
      };
      await call('post', '/bonuses', { ...base, type: 'gift' }, 400);
      const { id } = await call<{ id: string }>('post', '/bonuses', {
        ...base,
        type: 'sales',
        status: 'approved',
      });
      await call('post', '/bonuses', base);
      const rows = await call<{ id: string; type: string | null }[]>(
        'get',
        '/bonuses',
      );
      expect(rows.map((r) => r.type).sort()).toEqual([null, 'sales'].sort());
      expect(rows.find((r) => r.id === id)?.type).toBe('sales');
      const item = await itemOf(await generate(first), worker.id);
      expect(item.payLines).toMatchObject([
        { kind: 'bonus', label: 'مكافأة مبيعات', type: 'sales' },
      ]);
      for (const url of ['/bonuses/export/excel', '/deductions/export/excel']) {
        await request(app.getHttpServer()).get(url).set(auth()).expect(200);
      }
    });

    it('counts only penalties against the penalty limit', async () => {
      await country('SA');
      const worker = await person();
      const damage = await deductionOf(worker.id, {
        totalAmount: 3000,
        installmentsCount: 1,
        type: 'damage',
      });
      const limits = () =>
        call<{ current: number }>(
          'get',
          `/deductions/limits/${worker.id}?date=${day(first)}`,
        );
      expect((await limits()).current).toBe(0);
      const kinds = async (id: string) =>
        (
          await call<{ issues: { kind: string }[] }>(
            'get',
            `/payroll/${id}/review`,
          )
        ).issues.map((i) => i.kind);
      const draft = await generate(first);
      expect(await kinds(draft)).not.toContain('penalty_limit');
      await call('delete', `/payroll/${draft}`);
      await call('patch', `/deductions/${damage}`, { type: 'penalty' });
      expect((await limits()).current).toBe(3000);
      expect(await kinds(await generate(first))).toContain('penalty_limit');
    });
  });

  describe('bulk registration', () => {
    const batchId = 'b3f0c7a2-0f3e-4b51-9c39-6a4d1c6f0a11';

    it('previews names and amounts, then saves exactly what was confirmed, once', async () => {
      const people = [await person(), await person(), await person()];
      await dataSource
        .getRepository(Employee)
        .update(people[2].id, { status: 'terminated' } as never);
      const noSalary = await person();
      await dataSource
        .getRepository(Salary)
        .delete({ employeeId: noSalary.id });
      type Preview = {
        rows: { employeeId: string; amount: number | null }[];
        total: number;
        withoutSalary: number;
      };
      await call(
        'post',
        '/bonuses/bulk/preview',
        { mode: 'fixed', value: 5 },
        400,
      );
      const preview = await call<Preview>(
        'post',
        '/bonuses/bulk/preview',
        { all: true, mode: 'percent', value: 10, percentOf: 'basic' },
        200,
      );
      expect(preview).toMatchObject({ total: 1600, withoutSalary: 1 });
      expect(preview.rows.map((r) => r.amount)).toEqual([800, 800, null]);

      const body = {
        batchId,
        type: 'holiday',
        payoutDate: day(first),
        status: 'approved',
        rows: [
          { employeeId: people[0].id, amount: 800 },
          { employeeId: people[1].id, amount: 750 },
        ],
      };
      expect(await call('post', '/bonuses/bulk', body)).toMatchObject({
        created: 2,
        existing: 0,
        total: 1550,
      });
      // إعادة الإرسال بعد انقطاع لا تكرر
      expect(await call('post', '/bonuses/bulk', body)).toMatchObject({
        created: 0,
        existing: 2,
      });
      const rows = await call<{ amount: number; batchId: string }[]>(
        'get',
        '/bonuses',
      );
      expect(rows.map((r) => Number(r.amount)).sort()).toEqual([750, 800]);
      expect(rows.every((r) => r.batchId === batchId)).toBe(true);
    });

    it('saves nobody when one name is not valid, and never repeats a name', async () => {
      const [a, b] = [await person(), await person()];
      const common = {
        batchId,
        name: 'عجز جرد',
        type: 'custody',
        installmentsCount: 2,
        startDate: day(first),
      };
      await dataSource
        .getRepository(Employee)
        .update(b.id, { status: 'terminated' } as never);
      const rows = [
        { employeeId: a.id, amount: 100 },
        { employeeId: b.id, amount: 100 },
      ];
      await call('post', '/deductions/bulk', { ...common, rows }, 400);
      await call(
        'post',
        '/deductions/bulk',
        { ...common, rows: [rows[0], rows[0]] },
        400,
      );
      expect(await dataSource.getRepository(Deduction).count()).toBe(0);
      await call('post', '/deductions/bulk', { ...common, rows: [rows[0]] });
      expect(await dataSource.getRepository(Deduction).find()).toMatchObject([
        { monthlyAmount: '50.000', status: 'pending', type: 'custody' },
      ]);
    });

    it('approves a whole batch at once, by whoever may approve', async () => {
      const people = [await person(), await person()];
      as = await tenant.tokenWith(['create_deduction', 'view_deductions']);
      const body = {
        batchId,
        name: 'تلف',
        installmentsCount: 1,
        startDate: day(first),
        rows: people.map((p) => ({ employeeId: p.id, amount: 90 })),
      };
      // النسبة تكشف الراتب
      expect(
        await call(
          'post',
          '/deductions/bulk/preview',
          { all: true, mode: 'percent', value: 1 },
          403,
        ),
      ).toContain('عرض الرواتب');
      await call(
        'post',
        '/deductions/bulk',
        { ...body, status: 'active' },
        403,
      );
      expect(await dataSource.getRepository(Deduction).count()).toBe(0);
      await call('post', '/deductions/bulk', body);
      const url = `/deductions/bulk/${batchId}/status`;
      await call('patch', url, { status: 'active' }, 403);
      as = null;
      expect(await call('patch', url, { status: 'active' })).toEqual({
        decided: 2,
      });
      await call('patch', url, { status: 'active' }, 400);
    });
  });

  describe('deferring an installment', () => {
    it('refuses a month long gone or no reason', async () => {
      const worker = await person();
      const ids = {
        loans: await loanOf(worker.id),
        advances: await advanceOf(worker.id),
        deductions: await deductionOf(worker.id),
      };
      for (const [path, id] of Object.entries(ids)) {
        await call(
          'post',
          `/${path}/${id}/deferrals`,
          { month: key(second) },
          400,
        );
        const month = key(first);
        // شهران مضيا: لا يُؤجَّل من هنا إلا الشهر الماضي وما بعده
        await call(
          'post',
          `/${path}/${id}/deferrals`,
          { month, reason: 'hardship' },
          400,
        );
      }
    });

    it('leaves the month out of the draft, says why, and takes it after', async () => {
      const worker = await person();
      const start = { startDate: day(second) };
      const loan = await loanOf(worker.id, start);
      const deduction = await deductionOf(worker.id, start);
      for (const path of [`/loans/${loan}`, `/deductions/${deduction}`]) {
        expect(
          await call('post', `${path}/deferrals`, {
            month: key(second),
            reason: 'medical',
            note: 'عملية',
          }),
        ).toMatchObject({ amount: 200, inDraft: false });
        expect(
          await call(
            'post',
            `${path}/deferrals`,
            { month: key(second), reason: 'other' },
            400,
          ),
        ).toContain('مؤجَّل من قبل');
      }
      const id = await generate(second);
      const item = await itemOf(id, worker.id);
      expect(item).toMatchObject({
        loanDeduction: 0,
        otherDeductions: 0,
        breakdown: [],
        payLines: [],
      });
      expect(item.notes).toContain('أُجّل قسط القرض');
      const { issues } = await call<{ issues: { kind: string }[] }>(
        'get',
        `/payroll/${id}/review`,
      );
      expect(
        issues.filter((i) => i.kind === 'postponed_installment'),
      ).toHaveLength(2);
      await disburse(id);
      expect(
        await dataSource.getRepository(Loan).findOneByOrFail({ id: loan }),
      ).toMatchObject({
        paidAmount: '0.000',
        paidInstallments: 0,
        status: 'approved',
      });
      // بعد الصرف: لا تأجيل ولا تراجع
      const [row] = await call<{ id: string; recordedByName: string }[]>(
        'get',
        `/loans/${loan}/deferrals`,
      );
      expect(row.recordedByName).toBeTruthy();
      await call(
        'patch',
        `/loans/${loan}/deferrals/${row.id}/cancel`,
        undefined,
        400,
      );
      expect(
        await call(
          'post',
          `/loans/${loan}/deferrals`,
          { month: key(second), reason: 'other' },
          400,
        ),
      ).toContain('صُرف مسير');
      const next = await itemOf(await generate(monthOf(0)), worker.id);
      expect(next).toMatchObject({ loanDeduction: 200, otherDeductions: 200 });
    });

    it('takes it out of a draft already prepared, and pays the difference', async () => {
      const worker = await person();
      const loan = await loanOf(worker.id, { startDate: day(second) });
      const advance = await advanceOf(worker.id, second);
      const id = await generate(second);
      const before = await itemOf(id, worker.id);
      expect(before).toMatchObject({
        loanDeduction: 200,
        advanceDeduction: 300,
      });
      for (const path of [`/loans/${loan}`, `/advances/${advance}`]) {
        expect(
          await call('post', `${path}/deferrals`, {
            month: key(second),
            reason: 'employee_request',
          }),
        ).toMatchObject({ inDraft: true });
      }
      // تراجع عن تأجيل القرض وحده
      const [row] = await call<{ id: string }[]>(
        'get',
        `/loans/${loan}/deferrals`,
      );
      await call('patch', `/loans/${loan}/deferrals/${row.id}/cancel`);
      await disburse(id);
      const after = await itemOf(id, worker.id);
      expect(after).toMatchObject({
        loanDeduction: 200,
        advanceDeduction: 0,
        netSalary: Number(before.netSalary) + 300,
      });
      const next = await itemOf(await generate(monthOf(0)), worker.id);
      expect(next).toMatchObject({ loanDeduction: 200, advanceDeduction: 300 });
    });

    it('needs its own permission, a reason, and a payroll installment', async () => {
      const worker = await person();
      const direct = await loanOf(worker.id, {
        startDate: day(second),
        repaymentMethod: 'direct',
      });
      const body = { month: key(second), reason: 'other' };
      const url = `/loans/${direct}/deferrals`;
      expect(await call('post', url, body, 400)).toContain('تحصيل مباشر');
      await call('post', url, { month: key(second) }, 400);
      as = await tenant.tokenWith(['view_loans', 'approve_loan']);
      await call('post', url, body, 403);
      as = await tenant.tokenWith(['defer_installments']);
      expect(await call('post', url, body, 400)).toContain('تحصيل مباشر');
    });
  });

  describe('employee statement', () => {
    type Statement = {
      opening: number;
      closing: number;
      totals: { charged: number; repaid: number; paid: number };
      open: { kind: string; remaining: number }[];
      movements: {
        type: string;
        kind: string;
        label: string;
        amount: number;
        balance: number;
      }[];
    };

    it('lists every movement with the balance the documents show', async () => {
      const worker = await person();
      const loan = await loanOf(worker.id);
      await advanceOf(worker.id);
      const deduction = await deductionOf(worker.id, { type: 'damage' });
      await call('post', '/bonuses', {
        employeeId: worker.id,
        amount: 500,
        payoutDate: day(first),
        type: 'performance',
        status: 'approved',
      });
      await disburse(await generate(first));
      await call('post', `/loans/${loan}/collections`, { amount: 150 });
      await call('patch', `/deductions/${deduction}/status`, {
        status: 'cancelled',
        reasonCode: 'mistake',
      });
      const url = `/employee-statements/${worker.id}`;
      const statement = await call<Statement>('get', url);
      expect(statement).toMatchObject({
        opening: 0,
        closing: 850,
        totals: { charged: 1900, repaid: 1050, paid: 500 },
        open: [{ kind: 'loan', remaining: 850 }],
      });
      expect(statement.movements.at(-1)?.balance).toBe(850);
      expect(statement.movements.map((m) => m.label)).toEqual(
        expect.arrayContaining([
          'قرض',
          'سلفة',
          'خصم: كسر جهاز',
          `خُصم من راتب ${first.month}/${first.year}`,
          'مكافأة أداء',
          'أُلغي ما بقي من الخصم',
        ]),
      );
      const later = await call<Statement>(
        'get',
        `${url}?from=2999-01-01&to=2999-02-01`,
      );
      expect(later).toMatchObject({
        opening: 850,
        closing: 850,
        movements: [],
      });
      await call('get', `${url}?from=2026-02-01&to=2026-01-01`, undefined, 400);
      await request(app.getHttpServer())
        .get(`${url}/export/excel`)
        .set(auth())
        .expect(200);
    });

    it('explains a repayment older than the itemised payslips in one line', async () => {
      const worker = await person();
      const loan = await loanOf(worker.id);
      await dataSource
        .getRepository(Loan)
        .update(loan, { paidAmount: 400, paidInstallments: 2 });
      const statement = await call<Statement>(
        'get',
        `/employee-statements/${worker.id}`,
      );
      expect(statement.closing).toBe(800);
      expect(statement.movements.map((m) => [m.type, m.amount])).toEqual([
        ['charge', 1200],
        ['repay', 400],
      ]);
    });

    it('is for whoever may see it, and each employee sees only their own', async () => {
      const worker = await person();
      as = await tenant.tokenWith(['view_loans', 'view_bonuses']);
      await call('get', `/employee-statements/${worker.id}`, undefined, 403);
      await call('get', '/employee-statements/me', undefined, 404);
      as = await tenant.tokenWith(['view_employee_statement']);
      expect(
        await call('get', `/employee-statements/${worker.id}`),
      ).toMatchObject({ closing: 0, movements: [], open: [] });
    });
  });
});
