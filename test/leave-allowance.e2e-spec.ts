import { INestApplication, ValidationPipe } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { addMonths } from 'date-fns';
import request from 'supertest';
import { App } from 'supertest/types';
import { DataSource } from 'typeorm';
import { AppModule } from '../src/app.module';
import { dayKeyOf } from '../src/common/utils/date.utils';
import { LeaveAllowanceChanges1799300000000 } from '../src/database/migrations/1799300000000-LeaveAllowanceChanges';
import {
  Bonus,
  BonusStatus,
} from '../src/modules/bonuses/entities/bonus.entity';
import { Contract } from '../src/modules/contracts/entities/contract.entity';
import { Employee } from '../src/modules/employees/entities/employee.entity';
import { LeaveAllowanceChange } from '../src/modules/leaves/entities/leave-allowance-change.entity';
import { LeaveBalance } from '../src/modules/leaves/entities/leave-balance.entity';
import { LeaveAllowanceService } from '../src/modules/leaves/leave-allowance.service';
import { LeaveCarryoverCronService } from '../src/modules/leaves/leave-carryover.cron.service';
import { Tenant } from '../src/modules/tenants/entities/tenant.entity';
import { createTenantFixture, TenantFixture } from './utils/fixtures';
import { truncateAllTables } from './utils/test-database';

interface Log {
  contractStart: string;
  settledUntil: string | null;
  changes: {
    id: string;
    effectiveFrom: string;
    days: number;
    reason: string;
    note: string | null;
    status: 'current' | 'past' | 'scheduled';
    appliedAt: string | null;
    createdById: string | null;
  }[];
}
interface Line {
  from: string;
  to: string;
  monthlySalary: number;
  allowance: number;
  days: number;
  amount: number;
}
interface Statement {
  employee: { fullName: string; contractStart: string };
  settlementDate: string;
  settlement: { id: string; settlementType: string } | null;
  bonuses: { date: string; amount: number; notes: string | null }[] | null;
  statement: {
    from: string;
    until: string;
    years: {
      year: number | null;
      from: string;
      to: string;
      earnedDays: number;
      usedDays: number;
      settledDays: number;
      days: number;
      amount: number;
      lines: Line[];
    }[];
    salaryChanges: { from: string; total: number; reason: string }[];
    allowanceChanges: { from: string; days: number; reason: string }[];
    totalDays: number;
    totalAmount: number;
  };
}
interface Preview {
  availableDays: number;
  annualLeaveDays: number;
  totalAmountIfFull: number;
  full: {
    days: number;
    adjustmentDays: number;
    years: { allowances: { from: string; days: number }[] }[];
  };
}

const DAY_MS = 24 * 60 * 60 * 1000;
const dayKey = (offset = 0) =>
  new Date(Date.now() + offset * DAY_MS).toISOString().slice(0, 10);
const plusMonths = (day: string, months: number) =>
  dayKeyOf(addMonths(new Date(`${day}T00:00:00`), months));
const daysBetween = (from: string, to: string) =>
  Math.round((Date.parse(to) - Date.parse(from)) / DAY_MS);
const round = (value: number) => Math.round(value * 1000) / 1000;
const sumOf = (values: number[]) => round(values.reduce((a, b) => a + b, 0));

/**
 * سجل بدل الإجازة: كل يوم خدمة بالأيام السارية فيه ولو تغيّرت وسط السنة، والتسوية
 * المؤكدة لا تتغير، وكشفها يعرض كل سنة وكل تغيير بتاريخه.
 */
describe('Leave allowance log and settlement statement (e2e)', () => {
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
    'bonuses_module',
  ];

  const hire = async (
    startDate: string,
    options: {
      days?: number;
      salary?: number;
      months?: number;
      userId?: string;
    } = {},
  ) => {
    sequence += 1;
    const employee = await dataSource.getRepository(Employee).save({
      tenantId: tenant.tenantId,
      fullName: `موظف ${sequence}`,
      employeeCode: `AL${Date.now()}${sequence}`,
      nationalityType: 'saudi',
      status: 'active',
      ...(options.userId ? { user: { id: options.userId } } : {}),
    } as Partial<Employee>);
    const contract = data<{ id: string; endDate: string | null }>(
      await api()
        .post('/contracts')
        .set(admin())
        .send({
          employeeId: employee.id,
          contractType: 'دائم',
          annualLeaveDays: options.days ?? 21,
          startDate,
          ...(options.months ? { contractDurationMonths: options.months } : {}),
        })
        .expect(201),
    );
    const salary = data<{ id: string }>(
      await api()
        .post('/salaries')
        .set(admin())
        .send({
          employeeId: employee.id,
          basicSalary: options.salary ?? 6000,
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
  const log = async (id: string) =>
    data<Log>(
      await api().get(`/leaves/allowance/${id}`).set(admin()).expect(200),
    );
  const add = (id: string, body: Record<string, unknown>) =>
    api().post(`/leaves/allowance/${id}`).set(admin()).send(body);
  const preview = async (id: string, settlementDate?: string) =>
    data<Preview>(
      await api()
        .post(`/settlements/calculate/${id}`)
        .set(admin())
        .send(settlementDate ? { settlementDate } : {})
        .expect(201),
    );
  const statement = async (id: string, date?: string) =>
    data<Statement>(
      await api()
        .get(`/settlements/statement/${id}`)
        .query(date ? { settlementDate: date } : {})
        .set(admin())
        .expect(200),
    );
  const carryOver = (id: string) =>
    app
      .get(LeaveCarryoverCronService)
      .recalculateForEmployee(id, tenant.tenantId);
  const contractDays = async (id: string) =>
    (await dataSource.getRepository(Contract).findOneByOrFail({ id }))
      .annualLeaveDays;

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

  it('counts a mid-year change from its own day only', async () => {
    const start = dayKey(-300);
    const worker = await hire(start);
    // تعديل العقد بلا تاريخ: من اليوم، فلا يتغير ما مضى
    const before = await preview(worker.id);
    await api()
      .patch(`/contracts/${worker.contractId}`)
      .set(admin())
      .send({ annualLeaveDays: 30 })
      .expect(200);
    expect((await preview(worker.id)).availableDays).toBe(before.availableDays);

    await api()
      .patch(`/contracts/${worker.contractId}`)
      .set(admin())
      .send({ annualLeaveDays: 28 })
      .expect(200);
    expect((await log(worker.id)).changes).toMatchObject([
      {
        effectiveFrom: dayKey(),
        days: 28,
        reason: 'other',
        status: 'current',
        createdById: tenant.adminUserId,
      },
      { effectiveFrom: start, days: 21, reason: 'opening', status: 'past' },
    ]);

    // بتاريخ في وسط السنة: كل جزء بأيامه، والمتاح هو نفسه رصيد التسوية
    await api()
      .patch(`/contracts/${worker.contractId}`)
      .set(admin())
      .send({
        annualLeaveDays: 30,
        annualLeaveFrom: dayKey(-100),
        annualLeaveReason: 'raise',
      })
      .expect(200);
    const after = await preview(worker.id);
    const expected = (200 * 21) / 365 + (100 * 30) / 365;
    expect(after.availableDays).toBeCloseTo(expected, 2);
    expect(after.full.days).toBeCloseTo(expected, 2);
    expect(after.full.adjustmentDays).toBe(0);
    expect(after.annualLeaveDays).toBe(30);
    expect(after.full.years[0].allowances).toEqual([
      { from: start, days: 21 },
      { from: dayKey(-100), days: 30 },
    ]);
    // التاريخ الأسبق حلّ محل ما سُجِّل بعده
    expect((await log(worker.id)).changes.map((c) => c.days)).toEqual([30, 21]);
  });

  it('closes each year with its own salary and allowance (the client example)', async () => {
    const worker = await hire('2023-01-01', { days: 30, salary: 8000 });
    await carryOver(worker.id);
    const wrong = await statement(worker.id, '2024-01-01');
    expect(wrong.statement.totalAmount).toBe(8000);

    // ما كان في 2023: يُضاف للسجلين بتاريخه
    const [opening] = (await log(worker.id)).changes;
    await api()
      .patch(`/leaves/allowance/changes/${opening.id}`)
      .set(admin())
      .send({ days: 21 })
      .expect(200);
    await add(worker.id, {
      effectiveFrom: '2026-01-01',
      days: 30,
      reason: 'raise',
      note: 'اتفاق جديد',
    }).expect(201);
    const salaryLog = data<{ changes: { id: string }[] }>(
      await api()
        .get(`/salaries/${worker.salaryId}/changes`)
        .set(admin())
        .expect(200),
    );
    await api()
      .patch(`/salaries/changes/${salaryLog.changes[0].id}`)
      .set(admin())
      .send({ basicSalary: 5000 })
      .expect(200);
    await api()
      .post(`/salaries/${worker.salaryId}/changes`)
      .set(admin())
      .send({
        effectiveFrom: '2026-01-01',
        basicSalary: 8000,
        reason: 'raise',
      })
      .expect(201);

    const { statement: view } = await statement(worker.id, '2026-07-01');
    expect(view.years.map((y) => [y.year, y.from, y.to])).toEqual([
      [1, '2023-01-01', '2023-12-31'],
      [2, '2024-01-01', '2024-12-31'],
      [3, '2025-01-01', '2025-12-31'],
      [4, '2026-01-01', '2026-07-01'],
    ]);
    expect(view.years[0]).toMatchObject({ days: 21, amount: 3500 });
    expect(view.years[0].lines).toMatchObject([
      { monthlySalary: 5000, allowance: 21, days: 21, amount: 3500 },
    ]);
    expect(view.years[2]).toMatchObject({ days: 21, amount: 3500 });
    expect(view.years[3].lines).toMatchObject([
      { monthlySalary: 8000, allowance: 30 },
    ]);
    expect(view.years[3].amount).toBeCloseTo(
      (((181 * 30) / 365) * 8000) / 30,
      0,
    );
    expect(sumOf(view.years.map((y) => y.amount))).toBe(view.totalAmount);
    expect(view.salaryChanges).toMatchObject([
      { from: '2023-01-01', total: 5000 },
      { from: '2026-01-01', total: 8000, reason: 'raise' },
    ]);
    expect(view.allowanceChanges).toMatchObject([
      { from: '2023-01-01', days: 21 },
      { from: '2026-01-01', days: 30, reason: 'raise', note: 'اتفاق جديد' },
    ]);
    expect(await contractDays(worker.contractId)).toBe(30);
  });

  it('moves the carried balance with a past change, and keeps the two balances equal', async () => {
    const start = dayKey(-900);
    const worker = await hire(start, { days: 30 });
    await carryOver(worker.id);
    const [opening] = (await log(worker.id)).changes;
    await api()
      .patch(`/leaves/allowance/changes/${opening.id}`)
      .set(admin())
      .send({ days: 21 })
      .expect(200);
    const changed = await preview(worker.id);
    expect(changed.full.adjustmentDays).toBe(0);
    expect(changed.full.days).toBeCloseTo((900 * 21) / 365, 1);
    // كأنه كان 21 من البداية
    const twin = await hire(start, { days: 21 });
    await carryOver(twin.id);
    expect(changed.availableDays).toBeCloseTo(
      (await preview(twin.id)).availableDays,
      2,
    );
    await api()
      .patch(`/leaves/allowance/changes/${opening.id}`)
      .set(admin())
      .send({ days: 30 })
      .expect(200);
    const back = await preview(worker.id);
    const fresh = await hire(start, { days: 30 });
    await carryOver(fresh.id);
    expect(back.availableDays).toBeCloseTo(
      (await preview(fresh.id)).availableDays,
      2,
    );
  });

  it('never changes a confirmed settlement, and keeps its statement', async () => {
    const start = dayKey(-500);
    const worker = await hire(start);
    await carryOver(worker.id);
    const expected = await statement(worker.id, dayKey(-100));
    const settled = data<{ id: string; totalAmount: string }>(
      await api()
        .post('/settlements/confirm')
        .set(admin())
        .send({
          employeeId: worker.id,
          settlementDate: dayKey(-100),
          settlementType: 'FULL',
        })
        .expect(201),
    );
    const saved = async () =>
      data<Statement>(
        await api()
          .get(`/settlements/${settled.id}/statement`)
          .set(admin())
          .expect(200),
      );
    const original = await saved();
    expect(original.statement).toEqual(expected.statement);
    expect(original.settlement).toMatchObject({
      id: settled.id,
      settlementType: 'FULL',
    });
    expect(original.statement.totalAmount).toBe(Number(settled.totalAmount));

    const current = await preview(worker.id);
    await add(worker.id, {
      effectiveFrom: dayKey(-300),
      days: 45,
      reason: 'correction',
    }).expect(201);
    expect((await saved()).statement).toEqual(original.statement);
    expect((await log(worker.id)).settledUntil).toBe(dayKey(-100));
    // ما بعدها بالبدل الجديد، وما قبلها لا يعود
    const after = await preview(worker.id);
    expect(current.full.days).toBeCloseTo((100 * 21) / 365, 2);
    expect(after.full.days).toBeCloseTo((100 * 45) / 365, 2);
    expect(after.availableDays).toBeCloseTo(after.full.days, 2);
  });

  it('shows a partial settlement by the years it was paid from', async () => {
    const worker = await hire(dayKey(-500));
    await carryOver(worker.id);
    const settled = data<{ id: string }>(
      await api()
        .post('/settlements/confirm')
        .set(admin())
        .send({
          employeeId: worker.id,
          settlementDate: dayKey(),
          settlementType: 'PARTIAL',
          daysToSettle: 5,
        })
        .expect(201),
    );
    const view = data<Statement>(
      await api()
        .get(`/settlements/${settled.id}/statement`)
        .set(admin())
        .expect(200),
    );
    expect(view.statement.years).toMatchObject([
      { year: 1, days: 5, amount: 1000 },
    ]);
    expect(view.statement).toMatchObject({ totalDays: 5, totalAmount: 1000 });

    // حُذف الموظف وعقده بعدها: كشف ما صُرف له يبقى كما هو
    await dataSource.getRepository(Contract).delete({ employeeId: worker.id });
    await dataSource.getRepository(Employee).softDelete({ id: worker.id });
    const later = data<Statement>(
      await api()
        .get(`/settlements/${settled.id}/statement`)
        .set(admin())
        .expect(200),
    );
    expect(later.statement).toEqual(view.statement);
  });

  it('schedules a future change and applies it on its day', async () => {
    const worker = await hire(dayKey(-100));
    await add(worker.id, {
      effectiveFrom: dayKey(10),
      days: 30,
      reason: 'raise',
    }).expect(201);
    expect(await contractDays(worker.contractId)).toBe(21);
    const [scheduled] = (await log(worker.id)).changes;
    expect(scheduled).toMatchObject({ status: 'scheduled', appliedAt: null });
    await dataSource
      .getRepository(LeaveAllowanceChange)
      .update(scheduled.id, { effectiveFrom: dayKey() });
    expect(await app.get(LeaveAllowanceService).applyDue()).toBeGreaterThan(0);
    expect(await contractDays(worker.contractId)).toBe(30);
  });

  it('renews with new leave days from the first day of the new term', async () => {
    const worker = await hire(dayKey(-200), { months: 6 });
    await api()
      .post(`/contracts/${worker.contractId}/renew`)
      .set(admin())
      .send({ durationMonths: 12, annualLeaveDays: 30 })
      .expect(201);
    const [renewal] = (await log(worker.id)).changes;
    expect(renewal).toMatchObject({
      days: 30,
      reason: 'renewal',
      status: 'current',
      effectiveFrom: new Date(Date.parse(worker.endDate) + DAY_MS)
        .toISOString()
        .slice(0, 10),
    });
    expect(await contractDays(worker.contractId)).toBe(30);
  });

  it('records the raise the law gives after five years', async () => {
    const start = dayKey(-(365 * 5 + 200));
    const worker = await hire(start);
    await carryOver(worker.id);
    const anniversary = plusMonths(start, 60);
    expect((await log(worker.id)).changes).toMatchObject([
      { effectiveFrom: anniversary, days: 30, reason: 'law' },
      { effectiveFrom: start, days: 21, reason: 'opening' },
    ]);
    expect((await preview(worker.id)).full.days).toBeCloseTo(
      (daysBetween(start, anniversary) * 21) / 365 +
        (daysBetween(anniversary, dayKey()) * 30) / 365,
      1,
    );
    // تصحيح العقد من بدايته لا يُسقط زيادة القانون
    await api()
      .patch(`/contracts/${worker.contractId}`)
      .set(admin())
      .send({ annualLeaveDays: 25, annualLeaveFrom: start })
      .expect(200);
    expect((await log(worker.id)).changes.map((c) => c.days)).toEqual([30, 25]);
  });

  it('sets one cycle to a number and leaves the next as it was', async () => {
    const start = dayKey(-500);
    const worker = await hire(start);
    await carryOver(worker.id);
    const cycles = await dataSource.getRepository(LeaveBalance).find({
      where: { employeeId: worker.id },
      order: { accrualStartDate: 'ASC' },
    });
    // الترحيل يحفظ صف الدورة الجديدة وحده: الحالية هي المفتوحة
    const open = cycles[cycles.length - 1];
    await api()
      .post('/leaves/balance')
      .set(admin())
      .send({ employeeId: worker.id, year: open.year, amount: 26 })
      .expect(201);
    expect((await log(worker.id)).changes).toMatchObject([
      { effectiveFrom: dayKeyOf(open.accrualStartDate!), days: 26 },
      { effectiveFrom: start, days: 21 },
    ]);
  });

  it('validates, guards the last period, and stays private to the company', async () => {
    const start = dayKey(-100);
    const worker = await hire(start);
    const [opening] = (await log(worker.id)).changes;
    const body = { days: 30, reason: 'raise' };
    await add(worker.id, { ...body, effectiveFrom: start }).expect(400);
    await add(worker.id, { ...body, effectiveFrom: dayKey(-101) }).expect(400);
    await add(worker.id, { ...body, effectiveFrom: dayKey(800) }).expect(400);
    await add(worker.id, {
      days: 30,
      reason: 'law',
      effectiveFrom: dayKey(),
    }).expect(400);
    await api()
      .delete(`/leaves/allowance/changes/${opening.id}`)
      .set(admin())
      .expect(400);
    await add(worker.id, { ...body, effectiveFrom: dayKey(-10) }).expect(201);
    const [raise] = (await log(worker.id)).changes;
    await api()
      .delete(`/leaves/allowance/changes/${raise.id}`)
      .set(admin())
      .expect(200);
    expect(await contractDays(worker.contractId)).toBe(21);

    const viewer = await tenant.tokenWith(['view_leaves']);
    await api()
      .post(`/leaves/allowance/${worker.id}`)
      .set({ Authorization: `Bearer ${viewer}` })
      .send({ ...body, effectiveFrom: dayKey() })
      .expect(403);
    const other = await createTenantFixture(dataSource, { features });
    const outsider = { Authorization: `Bearer ${other.adminToken}` };
    await api().get(`/leaves/allowance/${worker.id}`).set(outsider).expect(404);
    await api()
      .patch(`/leaves/allowance/changes/${opening.id}`)
      .set(outsider)
      .send({ days: 1 })
      .expect(404);
    await api()
      .get(`/settlements/statement/${worker.id}`)
      .set(outsider)
      .expect(404);
  });

  it('shows bonuses for information only, to who may see them', async () => {
    const worker = await hire(dayKey(-300));
    const plain = await statement(worker.id);
    const bonus = (status: BonusStatus, offset: number, amount: number) =>
      dataSource.getRepository(Bonus).save({
        employeeId: worker.id,
        tenantId: tenant.tenantId,
        amount,
        payoutDate: dayKey(offset),
        status,
        notes: 'أداء',
      } as unknown as Bonus);
    await bonus(BonusStatus.APPROVED, -50, 700);
    await bonus(BonusStatus.PENDING, -40, 900);
    const view = await statement(worker.id);
    expect(view.bonuses).toMatchObject([
      { date: dayKey(-50), amount: 700, notes: 'أداء' },
    ]);
    expect(view.statement).toEqual(plain.statement);

    const clerk = await tenant.tokenWith(['view_settlements']);
    const limited = data<Statement>(
      await api()
        .get(`/settlements/statement/${worker.id}`)
        .set({ Authorization: `Bearer ${clerk}` })
        .expect(200),
    );
    expect(limited.bonuses).toBeNull();
  });

  it('shows an employee their own approved bonuses in the profile', async () => {
    const mine = await hire(dayKey(-300), { userId: tenant.adminUserId });
    const other = await hire(dayKey(-300));
    const save = (employeeId: string, row: Partial<Bonus>) =>
      dataSource.getRepository(Bonus).save({
        employeeId,
        tenantId: tenant.tenantId,
        amount: 500,
        payoutDate: dayKey(-30),
        status: BonusStatus.APPROVED,
        ...row,
      } as unknown as Bonus);
    await save(mine.id, { amount: 500, isDisbursed: true });
    await save(mine.id, { amount: 250.5 });
    await save(mine.id, { amount: 99, status: BonusStatus.PENDING });
    await save(mine.id, { amount: 98, status: BonusStatus.REJECTED });
    await save(other.id, { amount: 7777 });
    const { financial } = data<{
      financial: {
        bonuses: {
          total: number;
          items: { amount: number; isPaid: boolean }[];
        };
      };
    }>(await api().get('/profile/me').set(admin()).expect(200));
    expect(financial.bonuses.total).toBe(750.5);
    expect(
      financial.bonuses.items
        .map((b) => [b.amount, b.isPaid])
        .sort((a, b) => Number(a[0]) - Number(b[0])),
    ).toEqual([
      [250.5, false],
      [500, true],
    ]);
  });

  it('opens the log from the existing cycles without moving any balance', async () => {
    const start = dayKey(-800);
    const worker = await hire(start);
    await carryOver(worker.id);
    const cycles = await dataSource.getRepository(LeaveBalance).find({
      where: { employeeId: worker.id },
      order: { accrualStartDate: 'ASC' },
    });
    await dataSource
      .getRepository(LeaveBalance)
      .update(cycles[cycles.length - 1].id, { totalAllowance: 30 });
    await dataSource.query('DELETE FROM leave_allowance_changes');
    const before = await preview(worker.id);

    const migration = new LeaveAllowanceChanges1799300000000();
    const runner = dataSource.createQueryRunner();
    try {
      await migration.down(runner);
      await migration.up(runner);
    } finally {
      await runner.release();
    }
    expect(
      (await log(worker.id)).changes.map((c) => [c.effectiveFrom, c.days]),
    ).toEqual([
      [plusMonths(start, 24), 30],
      [start, 21],
    ]);
    const after = await preview(worker.id);
    expect(after.availableDays).toBe(before.availableDays);
    expect(after.full).toEqual(before.full);
  });
});
