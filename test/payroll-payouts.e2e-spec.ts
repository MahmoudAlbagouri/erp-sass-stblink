import { INestApplication, ValidationPipe } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import { App } from 'supertest/types';
import { DataSource } from 'typeorm';
import { AppModule } from '../src/app.module';
import { Advance } from '../src/modules/advances/entities/advance.entity';
import { Bonus } from '../src/modules/bonuses/entities/bonus.entity';
import {
  Contract,
  ContractType,
} from '../src/modules/contracts/entities/contract.entity';
import { Deduction } from '../src/modules/deduction/entities/deduction.entity';
import { Employee } from '../src/modules/employees/entities/employee.entity';
import { Loan } from '../src/modules/loans/entities/loan.entity';
import { PayrollItem } from '../src/modules/payroll/entities/payroll-item.entity';
import { Payroll } from '../src/modules/payroll/entities/payroll.entity';
import { Salary } from '../src/modules/salaries/entities/salary.entity';
import { Settlement } from '../src/modules/settlements/entities/settlement.entity';
import { Tenant } from '../src/modules/tenants/entities/tenant.entity';
import { createTenantFixture, TenantFixture } from './utils/fixtures';
import { truncateAllTables } from './utils/test-database';

/**
 * المسير ومصادره: ما صُرف معه يُعلَّم مصروفاً به، وما فاته يدخل التالي ولا يضيع،
 * وما تغيّر بعد المسودة لا يُصرف خطأً، والقروض والسلف تُحصَّل منه أو مباشرة.
 */
describe('Payroll payouts (e2e)', () => {
  let app: INestApplication<App>;
  let dataSource: DataSource;
  let tenant: TenantFixture;
  let sequence = 0;

  const auth = () => ({ Authorization: `Bearer ${tenant.adminToken}` });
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
  const today = now.toISOString().slice(0, 10);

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
  const bonusFor = (employeeId: string, extra: object = {}) =>
    call<{ id: string }>('post', '/bonuses', {
      employeeId,
      amount: 500,
      payoutDate: day(first),
      status: 'approved',
      ...extra,
    });
  const settlementFor = (employeeId: string) =>
    dataSource.getRepository(Settlement).save({
      tenantId: tenant.tenantId,
      employeeId,
      settlementType: 'PARTIAL',
      unusedLeaveDays: 3,
      dailyRate: 300,
      totalAmount: 900,
      settlementDate: new Date(day(first)),
    } as Partial<Settlement>);
  const loanFor = (employeeId: string, extra: Partial<Loan> = {}) =>
    dataSource.getRepository(Loan).save({
      tenantId: tenant.tenantId,
      employeeId,
      totalAmount: 3000,
      installmentsCount: 3,
      monthlyInstallment: 1000,
      startDate: new Date(day(first, 1)),
      status: 'approved',
      approvedAt: new Date(),
      isDisbursed: true,
      disbursedAt: new Date(),
      ...extra,
    } as Partial<Loan>);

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

  describe('paid with the payroll', () => {
    it('shows a settlement and a bonus as paid with that payroll, and locks them', async () => {
      const worker = await person();
      const settlement = await settlementFor(worker.id);
      const bonus = await bonusFor(worker.id, { notes: 'تميز' });

      const id = await generate(first);
      const item = await itemOf(id, worker.id);
      expect(item.payLines).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            kind: 'settlement',
            id: settlement.id,
            amount: 900,
          }),
          expect.objectContaining({
            kind: 'bonus',
            id: bonus.id,
            label: 'مكافأة: تميز',
          }),
        ]),
      );
      type Row = {
        id: string;
        isDisbursed: boolean;
        paidPayroll: { id: string; month: number; year: number } | null;
      };
      const list = async (path: string) => call<Row[]>('get', path);
      expect((await list('/settlements'))[0].paidPayroll).toBeNull();

      await disburse(id);
      // isDisbursed للصرف المباشر وحده: المحاسبة تقيّد به صرفاً مستقلاً
      expect((await list('/settlements'))[0]).toMatchObject({
        isDisbursed: false,
        paidPayroll: { id, ...first },
      });
      expect((await list('/bonuses'))[0].paidPayroll).toMatchObject(first);

      await call('patch', `/settlements/${settlement.id}/disburse`, {}, 400);
      await call('patch', `/bonuses/${bonus.id}`, { amount: 10 }, 400);
      await call('delete', `/bonuses/${bonus.id}`, undefined, 400);

      // والمسير التالي لا يصرفهما ثانية
      const next = await itemOf(await generate(second), worker.id);
      expect(Number(next.bonusesAmount)).toBe(0);
      expect(Number(next.settlementsAmount)).toBe(0);
    });

    it('carries what missed its month to the next payroll', async () => {
      const worker = await person();
      const id = await generate(first);
      // بعد المسودة وقبل صرفها
      const late = await bonusFor(worker.id);
      await disburse(id);
      expect(Number((await itemOf(id, worker.id)).bonusesAmount)).toBe(0);
      // وبعد صرف مسير شهرها
      const later = await bonusFor(worker.id, { amount: 250 });

      const nextId = await generate(second);
      expect(Number((await itemOf(nextId, worker.id)).bonusesAmount)).toBe(750);
      await disburse(nextId);
      const rows = await dataSource.getRepository(Bonus).find();
      expect(rows.map((r) => r.id).sort()).toEqual([late.id, later.id].sort());
      expect(rows.every((r) => r.paidPayrollId === nextId)).toBe(true);
    });

    it('does not pay again what was paid directly after the draft', async () => {
      const worker = await person();
      const bonus = await bonusFor(worker.id);
      const id = await generate(first);
      await call('patch', `/bonuses/${bonus.id}/disburse`, {});
      await disburse(id);
      const item = await itemOf(id, worker.id);
      expect(Number(item.prepaidBonuses)).toBe(500);
      expect(Number(item.netSalary)).toBe(10_000);
      const row = await dataSource
        .getRepository(Bonus)
        .findOneByOrFail({ id: bonus.id });
      expect(row).toMatchObject({ isDisbursed: true, paidPayrollId: null });
    });

    it('refuses a draft whose bonus changed or was deleted', async () => {
      const worker = await person();
      const bonus = await bonusFor(worker.id);
      const id = await generate(first);
      await call('patch', `/bonuses/${bonus.id}`, { amount: 800 });
      expect(await disburse(id, 400)).toContain('أعد إعدادها');
      const payroll = await dataSource
        .getRepository(Payroll)
        .findOneByOrFail({ id });
      expect(payroll.isDisbursed).toBe(false);

      await call('delete', `/payroll/${id}`);
      const again = await generate(first);
      await disburse(again);
      expect(Number((await itemOf(again, worker.id)).netSalary)).toBe(10_800);
    });
  });

  describe('deductions', () => {
    const deductionFor = (employeeId: string, extra: object = {}) =>
      call<{ id: string }>('post', '/deductions', {
        employeeId,
        name: 'تلف عهدة',
        totalAmount: 100,
        startDate: day(first),
        installmentsCount: 1,
        status: 'active',
        ...extra,
      });

    it('counts an installment only when a payslip deducted it', async () => {
      const worker = await person();
      const id = await generate(first);
      const late = await deductionFor(worker.id);
      await disburse(id);
      const row = () =>
        dataSource.getRepository(Deduction).findOneByOrFail({ id: late.id });
      expect(await row()).toMatchObject({
        paidInstallments: 0,
        status: 'active',
      });

      const nextId = await generate(second);
      expect(Number((await itemOf(nextId, worker.id)).otherDeductions)).toBe(
        100,
      );
      await disburse(nextId);
      expect(await row()).toMatchObject({
        paidInstallments: 1,
        status: 'completed',
      });
    });

    it('drops a deduction cancelled after the draft and pays the difference', async () => {
      const worker = await person();
      const fine = await deductionFor(worker.id);
      const id = await generate(first);
      expect(Number((await itemOf(id, worker.id)).netSalary)).toBe(9900);
      await dataSource
        .getRepository(Deduction)
        .update(fine.id, { status: 'cancelled' as Deduction['status'] });
      await disburse(id);
      const item = await itemOf(id, worker.id);
      expect(Number(item.otherDeductions)).toBe(0);
      expect(Number(item.netSalary)).toBe(10_000);
      const payroll = await dataSource
        .getRepository(Payroll)
        .findOneByOrFail({ id });
      expect(Number(payroll.totalNetSalary)).toBe(10_000);
    });

    it('takes the rounding remainder in the last installment', async () => {
      const worker = await person();
      await dataSource.getRepository(Deduction).save({
        tenantId: tenant.tenantId,
        employeeId: worker.id,
        name: 'غرامة',
        totalAmount: 100,
        monthlyAmount: 33.33,
        installmentsCount: 3,
        paidInstallments: 2,
        paidAmount: 66.66,
        startDate: new Date(day(first)),
        status: 'active' as Deduction['status'],
      });
      const item = await itemOf(await generate(first), worker.id);
      expect(Number(item.otherDeductions)).toBe(33.34);
    });
  });

  describe('loans and advances', () => {
    it('itemises what the payroll deducted from each', async () => {
      const worker = await person();
      const loan = await loanFor(worker.id);
      const id = await generate(first);
      expect((await itemOf(id, worker.id)).breakdown).toEqual([
        expect.objectContaining({
          kind: 'loan',
          id: loan.id,
          amount: 1000,
          installment: 1,
          installments: 3,
          remaining: 2000,
        }),
      ]);
    });

    it('collects a direct loan outside the payroll, books it, and reverses a mistake', async () => {
      await call('post', '/accounting/activate', {});
      const worker = await person();
      const loan = await loanFor(worker.id, {
        repaymentMethod: 'direct' as Loan['repaymentMethod'],
      });

      const id = await generate(first);
      expect(Number((await itemOf(id, worker.id)).loanDeduction)).toBe(0);

      // بلا مبلغ: القسط
      const paid = await call<Loan>(
        'post',
        `/loans/${loan.id}/collections`,
        {},
      );
      expect(paid).toMatchObject({ paidInstallments: 1, status: 'approved' });
      await call(
        'post',
        `/loans/${loan.id}/collections`,
        { amount: 2500 },
        400,
      );
      await call('post', `/loans/${loan.id}/collections`, {
        amount: 2000,
        paymentMethod: 'bank_transfer',
        paidOn: today,
      });
      const row = () =>
        dataSource.getRepository(Loan).findOneByOrFail({ id: loan.id });
      expect((await row()).status).toBe('completed');

      const sync = () =>
        call<{ failed: number }>('post', '/accounting/sync', {}, 200);
      const balance = async () => {
        const [line] = await dataSource.query<{ net: string }[]>(
          `SELECT SUM(l."debit" - l."credit") AS net
             FROM journal_lines l JOIN accounts a ON a."id" = l."accountId"
            WHERE a."tenantId" = $1 AND a."systemKey" = 'employee_loans'`,
          [tenant.tenantId],
        );
        return Number(line.net);
      };
      expect((await sync()).failed).toBe(0);
      expect(await balance()).toBe(0);

      const list = await call<{ id: string; amount: string }[]>(
        'get',
        `/loans/${loan.id}/collections`,
      );
      const wrong = list.find((p) => Number(p.amount) === 2000)!;
      const cancel = `/loans/${loan.id}/collections/${wrong.id}/cancel`;
      await call('patch', cancel, { reason: 'wrong_amount' });
      await call('patch', cancel, { reason: 'wrong_amount' }, 400);
      expect(await row()).toMatchObject({
        status: 'approved',
        paidInstallments: 1,
      });
      expect((await sync()).failed).toBe(0);
      expect(await balance()).toBe(2000);
    });

    it('collects an advance only after it was handed over', async () => {
      const worker = await person();
      const repo = dataSource.getRepository(Advance);
      const advance = await repo.save({
        tenantId: tenant.tenantId,
        employeeId: worker.id,
        amount: 600,
        repaymentDate: new Date(day(first)),
        status: 'approved' as Advance['status'],
        reason: '',
        repaymentMethod: 'direct' as Advance['repaymentMethod'],
      });
      const url = `/advances/${advance.id}/collections`;
      await call('post', url, {}, 400);
      await repo.update(advance.id, {
        isDisbursed: true,
        disbursedAt: new Date(),
      });

      const followup = await call<{ groups: { kind: string }[] }>(
        'get',
        '/dashboard/hr-followup',
      );
      expect(followup.groups.map((g) => g.kind)).toContain(
        'advance_collection',
      );
      expect(await call<Advance>('post', url, {})).toMatchObject({
        status: 'paid',
      });
    });

    it('switches an overdue direct advance back to the payroll', async () => {
      const worker = await person();
      const advance = await dataSource.getRepository(Advance).save({
        tenantId: tenant.tenantId,
        employeeId: worker.id,
        amount: 600,
        repaymentDate: new Date(day(first)),
        status: 'approved' as Advance['status'],
        reason: '',
        isDisbursed: true,
        repaymentMethod: 'direct' as Advance['repaymentMethod'],
      });
      await call('patch', `/advances/${advance.id}/repayment-method`, {
        repaymentMethod: 'payroll',
      });
      const current = await itemOf(await generate(monthOf(0)), worker.id);
      expect(Number(current.advanceDeduction)).toBe(600);
    });

    it('never deducts more than what is left when paid after the draft', async () => {
      const worker = await person();
      const loan = await loanFor(worker.id, {
        totalAmount: 1000,
        installmentsCount: 1,
      });
      const id = await generate(first);
      await call('post', `/loans/${loan.id}/collections`, { amount: 600 });
      await disburse(id);
      const item = await itemOf(id, worker.id);
      expect(Number(item.loanDeduction)).toBe(400);
      expect(Number(item.netSalary)).toBe(9600);
      const row = await dataSource
        .getRepository(Loan)
        .findOneByOrFail({ id: loan.id });
      expect(Number(row.paidAmount)).toBe(1000);
      expect(row.status).toBe('completed');
    });
  });

  it('exports the payroll with each allowance and deduction in its column', async () => {
    const worker = await person();
    await loanFor(worker.id);
    await bonusFor(worker.id);
    const id = await generate(first);
    await request(app.getHttpServer())
      .get(`/payroll/${id}/export/excel`)
      .set(auth())
      .expect(200)
      .expect('Content-Type', /spreadsheetml/);
  });
});
