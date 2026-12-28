import { INestApplication, ValidationPipe } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { addMonths } from 'date-fns';
import request from 'supertest';
import { App } from 'supertest/types';
import { DataSource } from 'typeorm';
import { AppModule } from '../src/app.module';
import { dayKeyOf } from '../src/common/utils/date.utils';
import { LeaveCycleRepair1797160000000 } from '../src/database/migrations/1797160000000-LeaveCycleRepair';
import { SettlementPaidPeriod1797170000000 } from '../src/database/migrations/1797170000000-SettlementPaidPeriod';
import { Employee } from '../src/modules/employees/entities/employee.entity';
import { LeaveCarryoverCronService } from '../src/modules/leaves/leave-carryover.cron.service';
import { LeaveBalance } from '../src/modules/leaves/entities/leave-balance.entity';
import {
  LeaveRequest,
  LeaveStatus,
  LeaveType,
} from '../src/modules/leaves/entities/leave-request.entity';
import { Salary } from '../src/modules/salaries/entities/salary.entity';
import { Tenant } from '../src/modules/tenants/entities/tenant.entity';
import { createTenantFixture, TenantFixture } from './utils/fixtures';
import { truncateAllTables } from './utils/test-database';
import { leaveRow } from './utils/leaves';

interface LeaveYearView {
  year: number;
  from: string;
  to: string;
  serviceDays: number;
  unpaidDays: number;
  allowance: number;
  earnedDays: number;
  usedDays: number;
  settledDays: number;
  remainingDays: number;
}
interface FullBalance {
  from: string;
  paidUntil: string | null;
  years: LeaveYearView[];
  earnedDays: number;
  reservedDays: number;
  usedDays: number;
  settledDays: number;
  adjustmentDays: number;
  totalDays: number;
  days: number;
}
interface Standing {
  availableDays: number;
  serviceDays: number;
  accrualFrom: string;
  accrualUntil: string;
  contractEnded: boolean;
  earnedDays: number;
  carriedOverDays: number;
  usedDays: number;
  settledDays: number;
  totalAmountIfFull: number;
  dailyRate: number;
  heldDays: number;
  carryOverCap: number;
  monthlySalary: number;
  full: FullBalance;
}
interface EosView {
  id: string;
  amount: number;
  eosAmount: string;
  months: number;
  serviceYears: number;
  totalServiceYears?: number;
  gross: number;
  period: { years: number; months: number; days: number };
  lines: {
    fromYear: number;
    toYear: number | null;
    perYear: [number, number];
    years: number;
    months: number;
    amount: number;
  }[];
  serviceFrom: string;
  serviceUntil: string;
  contractEnded: boolean;
}

const DAY_MS = 24 * 60 * 60 * 1000;
const dayKey = (offset = 0) =>
  new Date(Date.now() + offset * DAY_MS).toISOString().slice(0, 10);
const plusMonths = (day: string, months: number) =>
  dayKeyOf(addMonths(new Date(`${day}T00:00:00`), months));
const daysBetween = (from: string, to: string) =>
  Math.round((Date.parse(to) - Date.parse(from)) / DAY_MS);
/** استحقاق 30 يوماً في السنة، يوماً بيوم */
const earned = (days: number) => (days * 30) / 365;

/**
 * الاستحقاق يمشي يوماً بيوم حتى نهاية العقد، وتجديده يكمله من نفس النقطة: رصيد
 * الإجازة ومكافأة نهاية الخدمة معاً. والتسوية الكاملة تبدأ عدّاً جديداً.
 */
describe('Leave and service accrual follow the contract (e2e)', () => {
  let app: INestApplication<App>;
  let dataSource: DataSource;
  let tenant: TenantFixture;
  let sequence = 0;

  const api = () => request(app.getHttpServer());
  const admin = () => ({ Authorization: `Bearer ${tenant.adminToken}` });
  const data = <T>(res: request.Response): T => (res.body as { data: T }).data;

  const hire = async (startDate: string, contractDurationMonths?: number) => {
    sequence += 1;
    const employee = await dataSource.getRepository(Employee).save({
      tenantId: tenant.tenantId,
      fullName: `موظف ${sequence}`,
      employeeCode: `LA${Date.now()}${sequence}`,
      nationalityType: 'saudi',
      status: 'active',
    } as Partial<Employee>);
    await dataSource.getRepository(Salary).save({
      employeeId: employee.id,
      tenantId: tenant.tenantId,
      basicSalary: 6000,
      housingAllowance: 1500,
      transportAllowance: 0,
      otherAllowances: 0,
      totalSalary: 7500,
    });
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
    return { id: employee.id, contractId: contract.id };
  };

  const standing = async (id: string, settlementDate?: string) =>
    data<Standing>(
      await api()
        .post(`/settlements/calculate/${id}`)
        .set(admin())
        .send(settlementDate ? { settlementDate } : {})
        .expect(201),
    );
  const eos = async (
    employeeId: string,
    terminationDate = dayKey(),
    reason = 'انتهاء عقد',
  ) =>
    data<EosView>(
      await api()
        .post('/eos/preview')
        .set(admin())
        .send({ employeeId, terminationDate, reason })
        .expect(200),
    );
  const recordEos = (
    employeeId: string,
    terminationDate: string,
    reason = 'انتهاء عقد',
  ) =>
    api().post('/eos').set(admin()).send({
      employeeId,
      terminationDate,
      reason,
      payoutDate: dayKey(),
    });
  const accruedEos = async (employeeId: string) =>
    data<{ amount: number; serviceYears: number }>(
      await api().get(`/eos/estimate/${employeeId}`).set(admin()).expect(200),
    );
  const renew = (contractId: string, durationMonths: number) =>
    api()
      .post(`/contracts/${contractId}/renew`)
      .set(admin())
      .send({ durationMonths })
      .expect(201);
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
  const annualLeave = (employeeId: string, from: string, to: string) =>
    dataSource.getRepository(LeaveRequest).save(
      leaveRow({
        employeeId,
        tenantId: tenant.tenantId,
        type: LeaveType.ANNUAL,
        status: LeaveStatus.APPROVED,
        startDate: new Date(from),
        endDate: new Date(to),
      }),
    );
  const carryOver = (id: string) =>
    app
      .get(LeaveCarryoverCronService)
      .recalculateForEmployee(id, tenant.tenantId);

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
    tenant = await createTenantFixture(dataSource, {
      features: [
        'employees_module',
        'contracts_module',
        'settlements_module',
        'leaves_module',
      ],
    });
    await dataSource
      .getRepository(Tenant)
      .update(tenant.tenantId, { timezone: 'Etc/UTC' });
  });

  afterAll(async () => {
    await app?.close();
  });

  it('stops at the contract end, and renewal brings the days up to today', async () => {
    // عقد 6 أشهر انتهى منذ مدة
    const start = dayKey(-300);
    const end = plusMonths(start, 6);
    const worker = await hire(start, 6);

    const before = await standing(worker.id);
    expect(before).toMatchObject({
      accrualFrom: start,
      accrualUntil: end,
      contractEnded: true,
    });
    expect(before.availableDays).toBeCloseTo(
      earned(daysBetween(start, end)),
      2,
    );
    const eosBefore = await eos(worker.id);
    expect(eosBefore).toMatchObject({
      serviceFrom: start,
      serviceUntil: end,
      contractEnded: true,
    });
    expect(eosBefore.serviceYears).toBeCloseTo(0.5, 2);

    await renew(worker.contractId, 12);

    const after = await standing(worker.id);
    expect(after).toMatchObject({
      accrualUntil: dayKey(),
      contractEnded: false,
    });
    expect(after.availableDays).toBeCloseTo(earned(300), 2);
    const eosAfter = await eos(worker.id);
    expect(eosAfter).toMatchObject({
      serviceUntil: dayKey(),
      contractEnded: false,
    });
    expect(eosAfter.serviceYears).toBeGreaterThan(eosBefore.serviceYears);
    expect(eosAfter.amount).toBeGreaterThan(eosBefore.amount);

    // نفس الرقم في ملخص الموظف
    const summary = data<{ availableDays: number; contractEnded: boolean }>(
      await api().get(`/leaves/summary/${worker.id}`).set(admin()).expect(200),
    );
    expect(summary.availableDays).toBeCloseTo(after.availableDays, 2);
    expect(summary.contractEnded).toBe(false);
  });

  it('starts a fresh count after a full settlement, with no gap when renewed', async () => {
    const start = dayKey(-300);
    const end = plusMonths(start, 6);
    const worker = await hire(start, 6);

    await settle(worker.id).expect(201);
    expect((await standing(worker.id)).availableDays).toBe(0);
    // لا شيء يُسوّى مرتين
    await settle(worker.id, { settlementDate: dayKey(-1) }).expect(400);

    await renew(worker.contractId, 12);
    const after = await standing(worker.id);
    // من نهاية العقد القديم (آخر يوم دُفع عنه) لا من يوم التسوية
    expect(after).toMatchObject({ accrualFrom: end, settledDays: 0 });
    expect(after.availableDays).toBeCloseTo(
      earned(daysBetween(end, dayKey())),
      2,
    );
  });

  it('does not charge an approved future leave twice around a full settlement', async () => {
    const worker = await hire(dayKey(-300));
    await annualLeave(worker.id, dayKey(10), dayKey(14));

    const before = await standing(worker.id);
    expect(before.usedDays).toBe(5);
    expect(before.availableDays).toBeCloseTo(earned(300) - 5, 2);

    await settle(worker.id).expect(201);
    // الخمسة خُصمت من المبلغ: الدورة الجديدة تبدأ من صفر لا من ‎-5
    expect(await standing(worker.id)).toMatchObject({
      availableDays: 0,
      carriedOverDays: 5,
      usedDays: 5,
    });
  });

  it('keeps a partial settlement counted after the hiring anniversary', async () => {
    const start = dayKey(-400);
    const worker = await hire(start);
    await settle(worker.id, {
      settlementDate: dayKey(-100),
      settlementType: 'PARTIAL',
      daysToSettle: 10,
    }).expect(201);
    const before = await standing(worker.id);
    expect(before).toMatchObject({ settledDays: 10, accrualFrom: start });
    expect(before.availableDays).toBeCloseTo(earned(400) - 10, 2);

    await carryOver(worker.id);
    const after = await standing(worker.id);
    expect(after).toMatchObject({
      settledDays: 0,
      accrualFrom: plusMonths(start, 12),
    });
    expect(after.availableDays).toBeCloseTo(before.availableDays, 2);
  });

  it('leaves the cycle of an ended contract open until it is renewed', async () => {
    const start = dayKey(-500);
    const worker = await hire(start, 6); // انتهى قبل ذكرى التعيين
    await carryOver(worker.id);
    expect((await standing(worker.id)).accrualFrom).toBe(start);

    await renew(worker.contractId, 24);
    await carryOver(worker.id);
    const after = await standing(worker.id);
    expect(after.accrualFrom).toBe(plusMonths(start, 12));
    expect(after.availableDays).toBeCloseTo(
      Math.min(earned(365), 30) +
        earned(daysBetween(plusMonths(start, 12), dayKey())),
      0,
    );
  });

  it('charges a leave to its own cycle only', async () => {
    const start = dayKey(-800);
    const worker = await hire(start);
    const second = plusMonths(start, 12);
    const third = plusMonths(start, 24);
    // كل الإجازات في الدورة الحالية
    await annualLeave(worker.id, dayKey(-9), dayKey(-5));

    await carryOver(worker.id);
    const cycles = await dataSource
      .getRepository(LeaveBalance)
      .find({ where: { employeeId: worker.id }, order: { year: 'ASC' } });
    expect(cycles.map((c) => String(c.accrualStartDate).slice(0, 10))).toEqual([
      second,
      third,
    ]);
    expect(Number(cycles[0].carriedOverDays)).toBeCloseTo(30, 0);
    expect((await standing(worker.id)).availableDays).toBeCloseTo(
      30 + earned(daysBetween(third, dayKey())) - 5,
      0,
    );
  });

  it('follows a corrected contract: yearly days and start date', async () => {
    const worker = await hire(dayKey(-200));
    await api()
      .post('/leaves/balance')
      .set(admin())
      .send({
        employeeId: worker.id,
        year: new Date().getFullYear(),
        amount: 30,
      })
      .expect(201);
    await api()
      .patch(`/contracts/${worker.contractId}`)
      .set(admin())
      .send({
        annualLeaveDays: 21,
        startDate: dayKey(-100),
        annualLeaveFrom: dayKey(-100),
      })
      .expect(200);

    expect((await standing(worker.id)).availableDays).toBeCloseTo(
      (100 * 21) / 365,
      2,
    );
  });

  it('pays every real day in a full settlement, whatever the carry-over cap', async () => {
    const start = dayKey(-1180); // ذكراه الثالثة قبل نحو 84 يوماً
    const worker = await hire(start);
    await carryOver(worker.id);

    const before = await standing(worker.id);
    // المتاح للطلب بحد الترحيل، والتسوية الكاملة بأيامه الفعلية كلها
    expect(before.carryOverCap).toBe(30);
    expect(before.availableDays).toBeCloseTo(
      30 + earned(daysBetween(plusMonths(start, 36), dayKey())),
      1,
    );
    expect(before.full).toMatchObject({ from: start, paidUntil: null });
    expect(before.full.days).toBeCloseTo(earned(1180), 2);
    expect(before.heldDays).toBeCloseTo(
      before.full.days - before.availableDays,
      2,
    );
    // بالكسر لا باليوم الكامل: الراتب ÷ 30 × الأيام المعروضة
    expect(before.totalAmountIfFull).toBeCloseTo(
      (before.monthlySalary / 30) * before.full.days,
      2,
    );
    const summary = data<{ heldDays: number }>(
      await api().get(`/leaves/summary/${worker.id}`).set(admin()).expect(200),
    );
    expect(summary.heldDays).toBeCloseTo(before.heldDays, 2);

    // الجزئية تبقى من المتاح وحده
    await settle(worker.id, {
      settlementType: 'PARTIAL',
      daysToSettle: Math.ceil(before.availableDays) + 5,
    }).expect(400);

    // بتاريخ قبل الذكرى الأخيرة: يُدفع ما قبله، وما بعده يبدأ عدّاً جديداً
    const paidOn = dayKey(-100);
    const settled = data<{ unusedLeaveDays: number; totalAmount: number }>(
      await settle(worker.id, { settlementDate: paidOn }).expect(201),
    );
    expect(settled.unusedLeaveDays).toBeCloseTo(earned(1080), 2);
    expect(Number(settled.totalAmount)).toBeCloseTo(
      250 * settled.unusedLeaveDays,
      2,
    );

    await carryOver(worker.id);
    const after = await standing(worker.id);
    expect(after).toMatchObject({
      accrualFrom: paidOn,
      heldDays: 0,
      full: { from: paidOn, paidUntil: paidOn, settledDays: 0 },
    });
    // سنة الخدمة تبقى برقمها: الرابعة، والأولى هنا بقية الثالثة
    expect(after.full.years.map((y) => y.year)).toEqual([3, 4]);
    expect(after.availableDays).toBeCloseTo(earned(100), 2);
    expect(after.full.days).toBeCloseTo(earned(100), 2);

    await settle(worker.id).expect(201);
    expect((await standing(worker.id)).full.days).toBe(0);
  });

  it('subtracts old leaves and earlier payments from the full settlement', async () => {
    const worker = await hire(dayKey(-800));
    await annualLeave(worker.id, dayKey(-700), dayKey(-691));
    await annualLeave(worker.id, dayKey(20), dayKey(24));
    await carryOver(worker.id);
    await settle(worker.id, {
      settlementDate: dayKey(-1),
      settlementType: 'PARTIAL',
      daysToSettle: 6,
    }).expect(201);

    const before = await standing(worker.id);
    expect(before.full).toMatchObject({ usedDays: 15, settledDays: 6 });
    expect(before.full.days).toBeCloseTo(earned(800) - 15 - 6, 2);

    await settle(worker.id).expect(201);
    // إجازته القادمة دُفع الباقي بعد خصمها: تخرج من المحجوز لها (أقدم الأيام)
    // فلا دَين عليه ولا يبقى محجوز
    expect((await standing(worker.id)).full).toMatchObject({
      reservedDays: 0,
      usedDays: 0,
      settledDays: 0,
      days: 0,
    });
  });

  it('lets the admin record leaves taken before the system was used', async () => {
    const worker = await hire(dayKey(-1180));
    await carryOver(worker.id);
    const before = await standing(worker.id);
    // ثلاث إجازات قديمة في سنوات أُغلقت: 60 يوماً
    for (const from of [-1000, -700, -300]) {
      const leave = data<{ id: string }>(
        await api()
          .post(`/leaves/admin/${worker.id}`)
          .set(admin())
          .send({
            type: 'annual',
            startDate: dayKey(from),
            endDate: dayKey(from + 19),
          })
          .expect(201),
      );
      await api()
        .patch(`/leaves/${leave.id}/status`)
        .set(admin())
        .send({ status: 'approved' })
        .expect(200);
    }
    const after = await standing(worker.id);
    expect(after.full.usedDays).toBe(60);
    expect(after.full.days).toBeCloseTo(before.full.days - 60, 2);
  });

  it('shows the balance year by year, and the years add up to it', async () => {
    const start = dayKey(-900);
    const worker = await hire(start);
    const second = plusMonths(start, 12);
    const third = plusMonths(start, 24);
    await annualLeave(worker.id, dayKey(-800), dayKey(-791)); // الأولى: 10
    await annualLeave(worker.id, dayKey(-400), dayKey(-397)); // الثانية: 4
    await dataSource.getRepository(LeaveRequest).save(
      leaveRow({
        employeeId: worker.id,
        tenantId: tenant.tenantId,
        type: LeaveType.UNPAID,
        status: LeaveStatus.APPROVED,
        startDate: new Date(dayKey(-50)),
        endDate: new Date(dayKey(-41)),
      }),
    );
    await carryOver(worker.id);
    await settle(worker.id, {
      settlementType: 'PARTIAL',
      daysToSettle: 2.5,
    }).expect(201);

    const { full } = data<{ full: FullBalance }>(
      await api().get(`/leaves/summary/${worker.id}`).set(admin()).expect(200),
    );
    // الإجازة والصرف يخرجان من أقدم الأيام: كلها من السنة الأولى
    expect(full.years).toMatchObject([
      { year: 1, from: start, usedDays: 14, settledDays: 2.5, unpaidDays: 0 },
      { year: 2, from: second, usedDays: 0, settledDays: 0, unpaidDays: 0 },
      { year: 3, from: third, usedDays: 0, settledDays: 0, unpaidDays: 10 },
    ]);
    expect(full.years[0].to).toBe(
      dayKeyOf(new Date(new Date(`${second}T12:00:00`).getTime() - DAY_MS)),
    );
    expect(full.years[2].to).toBe(dayKey());
    expect(full.years[2].earnedDays).toBeCloseTo(
      earned(daysBetween(third, dayKey()) - 10),
      2,
    );
    for (const y of full.years) {
      expect(y.remainingDays).toBeCloseTo(
        y.earnedDays - y.usedDays - y.settledDays,
        3,
      );
    }
    const sum = full.years.reduce((total, y) => total + y.remainingDays, 0);
    expect(full.totalDays).toBeCloseTo(sum, 3);
    expect(full.days).toBe(full.totalDays);
    expect(full.days).toBeCloseTo(earned(890) - 14 - 2.5, 2);
  });

  it('does not charge the overdraft of a closed year, and says so', async () => {
    const start = dayKey(-500);
    const worker = await hire(start);
    await annualLeave(worker.id, dayKey(-200), dayKey(-166)); // 35 من 30
    await carryOver(worker.id);

    const now = await standing(worker.id);
    const current = earned(daysBetween(plusMonths(start, 12), dayKey()));
    expect(now.availableDays).toBeCloseTo(current, 2);
    // السنة الأولى نفدت، والزيادة أُخذت من التالية ثم أُعفي منها (فرق الدورة)
    expect(now.full.years[0].remainingDays).toBe(0);
    expect(now.full.years[1].usedDays).toBeCloseTo(35 - earned(365), 1);
    expect(now.full.adjustmentDays).toBeCloseTo(5, 1);
    expect(now.full.days).toBeCloseTo(current, 2);
    expect(now.heldDays).toBe(0);
  });

  it('pays part of a day: the available balance to the last fraction', async () => {
    const worker = await hire(dayKey(-100));
    const { availableDays } = await standing(worker.id);
    expect(availableDays).toBe(8.219);
    await settle(worker.id, {
      settlementType: 'PARTIAL',
      daysToSettle: 8.22,
    }).expect(400);
    const paid = data<{ unusedLeaveDays: number; totalAmount: number }>(
      await settle(worker.id, {
        settlementType: 'PARTIAL',
        daysToSettle: availableDays,
      }).expect(201),
    );
    expect(paid.unusedLeaveDays).toBe(8.219);
    expect(Number(paid.totalAmount)).toBe(2054.75); // 7500 ÷ 30 × 8.219
    expect((await standing(worker.id)).availableDays).toBe(0);
  });

  it('counts each cycle by the yearly days it ran with', async () => {
    const start = dayKey(-900);
    const worker = await hire(start);
    await carryOver(worker.id);
    const changed = plusMonths(start, 24);
    await api()
      .patch(`/contracts/${worker.contractId}`)
      .set(admin())
      .send({ annualLeaveDays: 21, annualLeaveFrom: changed })
      .expect(200);

    const { full } = await standing(worker.id);
    expect(full.years.map((y) => y.allowance)).toEqual([30, 30, 21]);
    expect(full.days).toBeCloseTo(
      earned(daysBetween(start, changed)) +
        (daysBetween(changed, dayKey()) * 21) / 365,
      2,
    );
  });

  it('knows what older settlements paid after the migration', async () => {
    const paid = await hire(dayKey(-900));
    const part = await hire(dayKey(-300));
    await settle(paid.id, { settlementDate: dayKey(-60), notes: 'x' }).expect(
      201,
    );
    await settle(part.id, {
      settlementType: 'PARTIAL',
      daysToSettle: 4,
    }).expect(201);

    const runner = dataSource.createQueryRunner();
    const migration = new SettlementPaidPeriod1797170000000();
    await migration.down(runner);
    await migration.up(runner);
    await runner.release();

    expect((await standing(paid.id)).full).toMatchObject({
      from: dayKey(-60),
      settledDays: 0,
    });
    expect((await standing(part.id)).full).toMatchObject({
      from: dayKey(-300),
      settledDays: 4,
    });
  });

  describe('a second end of service', () => {
    it('needs a renewal, and covers only the service after the first', async () => {
      // 5 سنوات ثم تجديد: ما بعدها في الشريحة الأعلى (شهر عن كل سنة)
      const start = dayKey(-2600);
      const end = plusMonths(start, 60);
      const worker = await hire(start, 60);
      const twin = await hire(start); // نفس الخدمة بلا انقطاع ولا صرف

      const first = data<EosView>(await recordEos(worker.id, end).expect(201));
      const again = await recordEos(worker.id, dayKey()).expect(400);
      expect(JSON.stringify(again.body)).toContain('جدّد عقده أولاً');
      expect(await accruedEos(worker.id)).toMatchObject({ amount: 0 });

      await renew(worker.contractId, 36);
      const second = await eos(worker.id);
      const whole = await eos(twin.id);
      expect(second).toMatchObject({
        serviceFrom: end,
        serviceUntil: dayKey(),
      });
      expect(second.serviceYears).toBeCloseTo(
        whole.serviceYears - first.serviceYears,
        1,
      );
      expect(second.totalServiceYears).toBeCloseTo(whole.serviceYears, 2);
      // الأولى والثانية معاً = خدمة متصلة صُرفت مرة واحدة
      expect(Number(first.eosAmount) + second.amount).toBeCloseTo(
        whole.amount,
        1,
      );
      expect(second.months).toBeGreaterThan(2); // شهر لكل سنة لا نصفه
      // الشرائح تشرح المبلغ: مجموعها هو المستحق
      expect(whole.lines).toMatchObject([
        { fromYear: 0, toYear: 5, perYear: [1, 2], years: 5, months: 2.5 },
        { fromYear: 5, toYear: null, perYear: [1, 1] },
      ]);
      expect(whole.lines[0].amount + whole.lines[1].amount).toBeCloseTo(
        whole.gross,
        2,
      );
      expect(whole.period).toMatchObject({ years: 7, months: 1 });
      expect(second.period.years).toBe(2);
      expect((await accruedEos(worker.id)).amount).toBeCloseTo(
        second.amount,
        1,
      );

      await recordEos(worker.id, end).expect(400); // يوم سبق صرفه
      const saved = data<EosView>(
        await recordEos(worker.id, dayKey()).expect(201),
      );
      expect(Number(saved.eosAmount)).toBeCloseTo(second.amount, 2);
      await recordEos(worker.id, dayKey()).expect(400);

      // السجل الأول صار أساس الثاني
      await api().delete(`/eos/${first.id}`).set(admin()).expect(400);
      await api()
        .patch(`/eos/${first.id}`)
        .set(admin())
        .send({ terminationDate: dayKey(-900) })
        .expect(400);
      // ومعاينة السجل وهو يُعدَّل لا تعدّه سابقاً لنفسه
      const editing = await api()
        .post('/eos/preview')
        .set(admin())
        .send({
          employeeId: worker.id,
          terminationDate: dayKey(-1),
          reason: 'انتهاء عقد',
          eosId: saved.id,
        })
        .expect(200);
      expect(data<EosView>(editing).serviceFrom).toBe(end);
      await api().delete(`/eos/${saved.id}`).set(admin()).expect(200);
      await api().delete(`/eos/${first.id}`).set(admin()).expect(200);
    });

    it('keeps the first period owed when the law gave nothing for it', async () => {
      const start = dayKey(-800);
      const end = plusMonths(start, 12);
      const worker = await hire(start, 12);
      // استقالة قبل سنتين: لا مكافأة (المادة 85)
      const first = data<EosView>(
        await recordEos(worker.id, end, 'استقالة').expect(201),
      );
      expect(Number(first.eosAmount)).toBe(0);

      await renew(worker.contractId, 24);
      const second = await eos(worker.id);
      expect(second.serviceFrom).toBe(start);
      expect(second.serviceYears).toBeCloseTo(800 / 365, 1);
    });
  });

  it('repairs balances frozen by the old full settlement', async () => {
    const worker = await hire(dayKey(-300));
    const settledOn = dayKey(-60);
    await settle(worker.id, { settlementDate: settledOn }).expect(201);
    // الحالة كما تركها الكود القديم: صف سنة التسوية وعليه ما سُوّي
    const year = new Date(settledOn).getFullYear();
    await dataSource.query(
      `UPDATE leave_balances SET "consumedDays" = 20, year = $2
        WHERE employee_id = $1`,
      [worker.id, year],
    );
    expect((await standing(worker.id)).availableDays).toBe(0);

    const runner = dataSource.createQueryRunner();
    await new LeaveCycleRepair1797160000000().up(runner);
    await runner.release();

    expect((await standing(worker.id)).availableDays).toBeCloseTo(
      earned(60),
      2,
    );
  });

  it('moves what was settled on a calendar-year row to the open cycle', async () => {
    const start = dayKey(-200);
    const worker = await hire(start);
    const year = new Date(start).getFullYear();
    await dataSource.getRepository(LeaveBalance).save(
      [
        { year, consumedDays: 0 },
        { year: year + 1, consumedDays: 6 },
      ].map((row) => ({
        ...row,
        employeeId: worker.id,
        tenantId: tenant.tenantId,
        totalAllowance: 30,
        accrualStartDate: new Date(start),
      })),
    );

    const runner = dataSource.createQueryRunner();
    await new LeaveCycleRepair1797160000000().up(runner);
    await new LeaveCycleRepair1797160000000().up(runner); // لا تنقل مرتين
    await runner.release();

    expect(await standing(worker.id)).toMatchObject({ settledDays: 6 });
  });
});
