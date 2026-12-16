import { INestApplication, ValidationPipe } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { addMonths } from 'date-fns';
import request from 'supertest';
import { App } from 'supertest/types';
import { DataSource } from 'typeorm';
import { AppModule } from '../src/app.module';
import { dayKeyOf } from '../src/common/utils/date.utils';
import { Employee } from '../src/modules/employees/entities/employee.entity';
import { LeaveCarryoverCronService } from '../src/modules/leaves/leave-carryover.cron.service';
import { SalaryChange } from '../src/modules/salaries/entities/salary-change.entity';
import { Salary } from '../src/modules/salaries/entities/salary.entity';
import { SalaryHistoryService } from '../src/modules/salaries/salary-history.service';
import { Tenant } from '../src/modules/tenants/entities/tenant.entity';
import { createTenantFixture, TenantFixture } from './utils/fixtures';
import { truncateAllTables } from './utils/test-database';

interface ChangeView {
  id: string;
  effectiveFrom: string;
  totalSalary: number;
  basicSalary: number;
  reason: string;
  note: string | null;
  status: 'current' | 'past' | 'scheduled';
  appliedAt: string | null;
  createdById: string | null;
}
interface PayPeriod {
  from: string;
  to: string;
  monthlySalary: number;
  days: number;
  amount: number;
}
interface Preview {
  availableDays: number;
  monthlySalary: number;
  totalAmountIfFull: number;
  payPeriods: PayPeriod[];
  full: {
    days: number;
    yearValues: number[];
    reservedValue: number;
    adjustmentValue: number;
  };
}
interface SettlementView {
  totalAmount: string | number;
  dailyRate: string | number;
  unusedLeaveDays: number;
  payPeriods: PayPeriod[];
}

const DAY_MS = 24 * 60 * 60 * 1000;
const dayKey = (offset = 0) =>
  new Date(Date.now() + offset * DAY_MS).toISOString().slice(0, 10);
const plusMonths = (day: string, months: number) =>
  dayKeyOf(addMonths(new Date(`${day}T00:00:00`), months));
const plusDays = (day: string, days: number) =>
  new Date(Date.parse(`${day}T00:00:00Z`) + days * DAY_MS)
    .toISOString()
    .slice(0, 10);
const earned = (days: number) => (days * 30) / 365;
const sumOf = (values: number[]) =>
  Math.round(values.reduce((total, value) => total + value, 0) * 1000) / 1000;

/**
 * سجل الراتب: كل تغيير بتاريخ سريانه وسببه. المسير ونهاية الخدمة على آخر
 * راتب، وبدل الإجازة كل يوم براتب الفترة التي اكتُسب فيها (الأقدم يخرج أولاً).
 */
describe('Salary history (e2e)', () => {
  let app: INestApplication<App>;
  let dataSource: DataSource;
  let tenant: TenantFixture;
  let sequence = 0;
  const api = () => request(app.getHttpServer());
  const admin = () => ({ Authorization: `Bearer ${tenant.adminToken}` });
  const data = <T>(res: request.Response): T => (res.body as { data: T }).data;
  const features = [
    'employees_module',
    'contracts_module',
    'settlements_module',
    'leaves_module',
  ];

  /** موظف بعقد، وراتبه الأول من مسار الراتب الفعلي (يفتح سجله) */
  const hire = async (startDate: string, contractDurationMonths?: number) => {
    sequence += 1;
    const employee = await dataSource.getRepository(Employee).save({
      tenantId: tenant.tenantId,
      fullName: `موظف ${sequence}`,
      employeeCode: `SH${Date.now()}${sequence}`,
      nationalityType: 'saudi',
      status: 'active',
    } as Partial<Employee>);
    const contract = data<{ id: string; endDate: string | null }>(
      await api()
        .post('/contracts')
        .set(admin())
        .send({
          employeeId: employee.id,
          contractType: 'دائم',
          annualLeaveDays: 30,
          startDate,
          ...(contractDurationMonths ? { contractDurationMonths } : {}),
        })
        .expect(201),
    );
    const salary = data<{ id: string }>(
      await api()
        .post('/salaries')
        .set(admin())
        .send({
          employeeId: employee.id,
          basicSalary: 6000,
          paymentMethod: 'CASH',
        })
        .expect(201),
    );
    return {
      id: employee.id,
      contractId: contract.id,
      endDate: String(contract.endDate ?? '').slice(0, 10),
      salaryId: salary.id,
    };
  };
  const changes = async (salaryId: string) =>
    data<{ changes: ChangeView[] }>(
      await api().get(`/salaries/${salaryId}/changes`).set(admin()).expect(200),
    ).changes;
  const salaryOf = (id: string) =>
    dataSource.getRepository(Salary).findOneByOrFail({ id });
  const raise = (salaryId: string, body: Record<string, unknown>) =>
    api().patch(`/salaries/${salaryId}`).set(admin()).send(body);
  const preview = async (employeeId: string) =>
    data<Preview>(
      await api()
        .post(`/settlements/calculate/${employeeId}`)
        .set(admin())
        .send({})
        .expect(201),
    );
  const settle = (employeeId: string, body: Record<string, unknown> = {}) =>
    api()
      .post('/settlements/confirm')
      .set(admin())
      .send({
        employeeId,
        settlementDate: dayKey(),
        settlementType: 'FULL',
        ...body,
      });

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
    tenant = await createTenantFixture(dataSource, { features });
    await dataSource
      .getRepository(Tenant)
      .update(tenant.tenantId, { timezone: 'Etc/UTC' });
  });

  afterAll(async () => {
    await app?.close();
  });

  it('opens the log with the first salary, and records a raise with its date and reason', async () => {
    const start = dayKey(-400);
    const worker = await hire(start);
    expect(await changes(worker.salaryId)).toMatchObject([
      {
        effectiveFrom: start,
        reason: 'initial',
        totalSalary: 6000,
        status: 'current',
        createdById: tenant.adminUserId,
      },
    ]);

    await raise(worker.salaryId, {
      basicSalary: 9000,
      effectiveDate: dayKey(-100),
      changeReason: 'raise',
      changeNote: 'تقييم سنوي',
    }).expect(200);
    expect((await salaryOf(worker.salaryId)).totalSalary).toBe('9000.000');
    expect(await changes(worker.salaryId)).toMatchObject([
      {
        effectiveFrom: dayKey(-100),
        reason: 'raise',
        note: 'تقييم سنوي',
        totalSalary: 9000,
        status: 'current',
      },
      { effectiveFrom: start, totalSalary: 6000, status: 'past' },
    ]);

    // تعديل بلا تغيير في المبالغ لا يفتح فترة
    await raise(worker.salaryId, {
      basicSalary: 9000,
      paymentMethod: 'CASH',
    }).expect(200);
    expect(await changes(worker.salaryId)).toHaveLength(2);

    // نفس تاريخ السريان = تصحيح لا فترة جديدة
    await raise(worker.salaryId, {
      basicSalary: 9500,
      effectiveDate: dayKey(-100),
      changeReason: 'correction',
    }).expect(200);
    const log = await changes(worker.salaryId);
    expect(log).toHaveLength(2);
    expect(log[0]).toMatchObject({ reason: 'correction', totalSalary: 9500 });
    expect((await salaryOf(worker.salaryId)).totalSalary).toBe('9500.000');
  });

  it('schedules a future raise and applies it on its day', async () => {
    const worker = await hire(dayKey(-200));
    await raise(worker.salaryId, {
      basicSalary: 7000,
      effectiveDate: dayKey(10),
      changeReason: 'raise',
    }).expect(200);
    expect((await salaryOf(worker.salaryId)).totalSalary).toBe('6000.000');
    const [scheduled] = await changes(worker.salaryId);
    expect(scheduled).toMatchObject({
      status: 'scheduled',
      appliedAt: null,
      totalSalary: 7000,
    });

    // حان يومه
    await dataSource
      .getRepository(SalaryChange)
      .update(scheduled.id, { effectiveFrom: dayKey() });
    expect(await app.get(SalaryHistoryService).applyDue()).toBeGreaterThan(0);
    expect((await salaryOf(worker.salaryId)).totalSalary).toBe('7000.000');
    const [applied] = await changes(worker.salaryId);
    expect(applied.status).toBe('current');
    expect(applied.appliedAt).not.toBeNull();
  });

  it('adds an earlier salary, edits and deletes periods, and keeps one in force', async () => {
    const start = dayKey(-400);
    const worker = await hire(start);
    await raise(worker.salaryId, {
      basicSalary: 9000,
      effectiveDate: dayKey(-100),
    }).expect(200);

    const add = (body: Record<string, unknown>) =>
      api()
        .post(`/salaries/${worker.salaryId}/changes`)
        .set(admin())
        .send(body);
    // راتب سابق بين الاثنين: لا يغيّر الراتب الحالي
    await add({
      effectiveFrom: dayKey(-200),
      basicSalary: 8000,
      reason: 'promotion',
    }).expect(201);
    expect((await salaryOf(worker.salaryId)).totalSalary).toBe('9000.000');
    const log = await changes(worker.salaryId);
    expect(log.map((c) => [c.effectiveFrom, c.status])).toEqual([
      [dayKey(-100), 'current'],
      [dayKey(-200), 'past'],
      [start, 'past'],
    ]);

    await add({
      effectiveFrom: dayKey(-200),
      basicSalary: 1,
      reason: 'raise',
    }).expect(400);
    await add({
      effectiveFrom: dayKey(800),
      basicSalary: 1,
      reason: 'raise',
    }).expect(400);
    await add({
      effectiveFrom: dayKey(-50),
      basicSalary: 1,
      reason: 'opening',
    }).expect(400);

    const promotion = log[1];
    await api()
      .patch(`/salaries/changes/${promotion.id}`)
      .set(admin())
      .send({ basicSalary: 8500 })
      .expect(200);
    expect((await salaryOf(worker.salaryId)).totalSalary).toBe('9000.000');

    // حذف الحالية يعيد ما قبلها
    await api()
      .delete(`/salaries/changes/${log[0].id}`)
      .set(admin())
      .expect(200);
    expect((await salaryOf(worker.salaryId)).totalSalary).toBe('8500.000');
    await api()
      .delete(`/salaries/changes/${promotion.id}`)
      .set(admin())
      .expect(200);
    expect((await salaryOf(worker.salaryId)).totalSalary).toBe('6000.000');
    await api()
      .delete(`/salaries/changes/${log[2].id}`)
      .set(admin())
      .expect(400);
  });

  it('keeps the log private to the company', async () => {
    const worker = await hire(dayKey(-100));
    const [first] = await changes(worker.salaryId);
    const other = await createTenantFixture(dataSource, { features });
    const outsider = { Authorization: `Bearer ${other.adminToken}` };
    await api()
      .get(`/salaries/${worker.salaryId}/changes`)
      .set(outsider)
      .expect(404);
    await api()
      .patch(`/salaries/changes/${first.id}`)
      .set(outsider)
      .send({ basicSalary: 1 })
      .expect(404);
    await api()
      .delete(`/salaries/changes/${first.id}`)
      .set(outsider)
      .expect(404);
    expect((await salaryOf(worker.salaryId)).totalSalary).toBe('6000.000');
  });

  it('renews with a new salary from the first day of the new term', async () => {
    // انتهى العقد منذ أيام: الراتب الجديد سرى من اليوم التالي لنهايته
    const ended = await hire(dayKey(-200), 6);
    const clerk = await tenant.tokenWith(['update_contract']);
    await api()
      .post(`/contracts/${ended.contractId}/renew`)
      .set({ Authorization: `Bearer ${clerk}` })
      .send({ durationMonths: 12, salary: { basicSalary: 7000 } })
      .expect(403);
    await api()
      .post(`/contracts/${ended.contractId}/renew`)
      .set(admin())
      .send({ durationMonths: 12, salary: { basicSalary: 7000 } })
      .expect(201);
    const [renewal] = await changes(ended.salaryId);
    expect(renewal).toMatchObject({
      reason: 'renewal',
      effectiveFrom: plusDays(ended.endDate, 1),
      status: 'current',
    });
    expect((await salaryOf(ended.salaryId)).totalSalary).toBe('7000.000');

    // تجديد مبكر: الراتب الجديد مجدول لأول يوم في المدة الجديدة
    const early = await hire(dayKey(-100), 6);
    await api()
      .post(`/contracts/${early.contractId}/renew`)
      .set(admin())
      .send({ durationMonths: 12, salary: { basicSalary: 8000 } })
      .expect(201);
    const [next] = await changes(early.salaryId);
    expect(next).toMatchObject({
      reason: 'renewal',
      effectiveFrom: plusDays(plusMonths(dayKey(-100), 6), 1),
      status: 'scheduled',
    });
    expect((await salaryOf(early.salaryId)).totalSalary).toBe('6000.000');
  });

  it('prices each leave day at the salary it was earned with, oldest days first', async () => {
    const start = dayKey(-400);
    const worker = await hire(start);
    await raise(worker.salaryId, {
      basicSalary: 9000,
      effectiveDate: dayKey(-100),
      changeReason: 'raise',
    }).expect(200);
    await app
      .get(LeaveCarryoverCronService)
      .recalculateForEmployee(worker.id, tenant.tenantId);

    const before = await preview(worker.id);
    expect(before.monthlySalary).toBe(9000);
    expect(before.payPeriods).toMatchObject([
      { from: start, to: dayKey(-101), monthlySalary: 6000 },
      { from: dayKey(-100), monthlySalary: 9000 },
    ]);
    expect(before.payPeriods[0].days).toBeCloseTo(earned(300), 2);
    expect(sumOf(before.payPeriods.map((p) => p.days))).toBe(before.full.days);
    expect(sumOf(before.payPeriods.map((p) => p.amount))).toBe(
      before.totalAmountIfFull,
    );
    expect(before.totalAmountIfFull).toBeCloseTo(
      before.payPeriods[0].days * 200 + before.payPeriods[1].days * 300,
      1,
    );
    expect(
      sumOf([
        before.full.reservedValue,
        ...before.full.yearValues,
        before.full.adjustmentValue,
      ]),
    ).toBe(before.totalAmountIfFull);

    // إجازة في فترة الراتب الجديد تخرج من أقدم الأيام (الراتب القديم)
    const leave = data<{ id: string }>(
      await api()
        .post(`/leaves/admin/${worker.id}`)
        .set(admin())
        .send({
          type: 'annual',
          startDate: dayKey(-20),
          endDate: dayKey(-11),
        })
        .expect(201),
    );
    await api()
      .patch(`/leaves/${leave.id}/status`)
      .set(admin())
      .send({ status: 'approved' })
      .expect(200);
    const afterLeave = await preview(worker.id);
    expect(afterLeave.payPeriods[0].days).toBeCloseTo(
      before.payPeriods[0].days - 10,
      3,
    );
    expect(afterLeave.payPeriods[1].days).toBe(before.payPeriods[1].days);

    // الجزئية (أمس) تصرف أقدم الأيام: براتبها القديم
    const partial = data<SettlementView>(
      await settle(worker.id, {
        settlementDate: dayKey(-1),
        settlementType: 'PARTIAL',
        daysToSettle: 5,
      }).expect(201),
    );
    expect(Number(partial.totalAmount)).toBe(1000);
    expect(Number(partial.dailyRate)).toBe(200);
    expect(partial.payPeriods).toMatchObject([
      { monthlySalary: 6000, days: 5, amount: 1000 },
    ]);

    const last = await preview(worker.id);
    expect(last.payPeriods[0].days).toBeCloseTo(
      afterLeave.payPeriods[0].days - 5,
      3,
    );
    // الكاملة تدفع ما عُرض بالظبط، بتفصيله
    const full = data<SettlementView>(await settle(worker.id).expect(201));
    expect(Number(full.totalAmount)).toBe(last.totalAmountIfFull);
    expect(full.payPeriods).toEqual(last.payPeriods);
    expect(sumOf(full.payPeriods.map((p) => p.amount))).toBe(
      Number(full.totalAmount),
    );
  });

  it('keeps the end of service on the last salary', async () => {
    const worker = await hire(dayKey(-800));
    await raise(worker.salaryId, {
      basicSalary: 9000,
      effectiveDate: dayKey(-30),
    }).expect(200);
    const eos = data<{ wage: number }>(
      await api()
        .post('/eos/preview')
        .set(admin())
        .send({
          employeeId: worker.id,
          terminationDate: dayKey(),
          reason: 'انتهاء عقد',
        })
        .expect(200),
    );
    expect(eos.wage).toBe(9000);
  });
});
