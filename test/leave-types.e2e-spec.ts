import { INestApplication, ValidationPipe } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import { App } from 'supertest/types';
import { DataSource } from 'typeorm';
import { AppModule } from '../src/app.module';
import { PERMS } from '../src/common/constants/permissions';
import {
  AttendanceLog,
  PunchType,
  VerifyMode,
} from '../src/modules/attendance/entities/attendance-log.entity';
import {
  Contract,
  ContractType,
} from '../src/modules/contracts/entities/contract.entity';
import { Employee } from '../src/modules/employees/entities/employee.entity';
import { LeaveAccrualService } from '../src/modules/leaves/leave-accrual.service';
import { PayrollItem } from '../src/modules/payroll/entities/payroll-item.entity';
import { Salary } from '../src/modules/salaries/entities/salary.entity';
import { Tenant } from '../src/modules/tenants/entities/tenant.entity';
import {
  createRole,
  createTenantFixture,
  createUserToken,
  TenantFixture,
} from './utils/fixtures';
import { truncateAllTables } from './utils/test-database';

interface LeaveTypeView {
  id: string;
  code: string;
  name: string;
  kind: string;
  system: boolean;
  active: boolean;
  selfService: boolean;
}
interface LeaveView {
  id: string;
  type: string;
  leaveTypeId: string;
  days: number | string;
  minutes: number | null;
  payPlan: { from: string; to: string; share: number; percent: number }[];
}
interface BalanceView {
  code: string;
  usedDays: number;
  pendingDays: number;
  remainingDays: number | null;
  timesUsed: number;
  maxTimes: number | null;
  eligibleFrom: string | null;
}
interface Cell {
  date: string;
  status: string;
  late?: number;
}

const at = (day: string, time: string) => new Date(`${day}T${time}:00Z`);

/**
 * محرك أنواع الإجازات: أنواع الشركة وقوالب قانون دولتها، وشرائح الأجر عبر
 * الطلبات وخصمها في المسير، والعد بأيام العمل، ونصف اليوم والساعات، والحدود
 * (مرة في الخدمة، أقل مدة، حد السنة والطلب، المرفق)، والعارضة من رصيد
 * السنوية، وزيادة السنوية بسنوات الخدمة.
 *
 * منطقة الشركة UTC، ونوفمبر 2026 يبدأ الأحد والجمعة راحة الشركة.
 */
describe('Leave types: templates, pay tiers, working days, partial leaves (e2e)', () => {
  let app: INestApplication<App>;
  let dataSource: DataSource;
  let tenant: TenantFixture;
  let sequence = 0;
  const api = () => request(app.getHttpServer());
  const auth = (token: string) => ({ Authorization: `Bearer ${token}` });
  const admin = () => auth(tenant.adminToken);
  const data = <T>(res: request.Response): T => (res.body as { data: T }).data;

  const setCountry = (country: string) =>
    dataSource.getRepository(Tenant).update(tenant.tenantId, { country });

  const hire = async (
    options: { shiftId?: string; start?: string; leaveDays?: number } = {},
  ) => {
    sequence += 1;
    const employee = await dataSource.getRepository(Employee).save({
      tenantId: tenant.tenantId,
      fullName: `موظف ${sequence}`,
      employeeCode: `LT${sequence}`,
      nationalityType: 'non_saudi',
      status: 'active',
      shiftId: options.shiftId,
    } as Partial<Employee>);
    await dataSource.getRepository(Contract).save({
      employeeId: employee.id,
      tenantId: tenant.tenantId,
      contractType: ContractType.PERMANENT,
      startDate: new Date(options.start ?? '2024-01-01'),
      annualLeaveDays: options.leaveDays ?? 30,
    });
    await dataSource.getRepository(Salary).save({
      employeeId: employee.id,
      tenantId: tenant.tenantId,
      basicSalary: 6000,
      housingAllowance: 0,
      transportAllowance: 0,
      otherAllowances: 0,
      totalSalary: 6000,
      paymentMethod: 'CASH',
      insuranceEnrolled: false,
    } as Partial<Salary>);
    return employee;
  };

  /** حساب دخول للموظف يطلب لنفسه (بصلاحيات الخدمة الذاتية فقط) */
  const loginOf = async (employee: Employee): Promise<string> => {
    const role = await createRole(dataSource, tenant.tenantId, [
      PERMS.LEAVE_REQUEST_SELF.name,
    ]);
    const { userId, token } = await createUserToken(dataSource, {
      tenantId: tenant.tenantId,
      roleId: role.id,
    });
    await dataSource
      .getRepository(Employee)
      .update({ id: employee.id }, { user: { id: userId } });
    return token;
  };

  const types = async (scope?: string) =>
    data<LeaveTypeView[]>(
      await api()
        .get(`/leaves/types${scope ? `?scope=${scope}` : ''}`)
        .set(admin())
        .expect(200),
    );
  const typeOf = async (code: string) => {
    const found = (await types()).find((t) => t.code === code);
    if (!found) throw new Error(`لا نوع ${code}`);
    return found;
  };
  const createType = async (body: Record<string, unknown>) =>
    data<LeaveTypeView>(
      await api().post('/leaves/types').set(admin()).send(body).expect(201),
    );

  const file = (employee: Employee, body: Record<string, unknown>) =>
    api().post(`/leaves/admin/${employee.id}`).set(admin()).send(body);
  const fileOk = async (employee: Employee, body: Record<string, unknown>) =>
    data<LeaveView>(await file(employee, body).expect(201));
  const approve = async (id: string) =>
    data<LeaveView>(
      await api()
        .patch(`/leaves/${id}/status`)
        .set(admin())
        .send({ status: 'approved' })
        .expect(200),
    );
  /** يوم بعد أول اثنين من نوفمبر هذا العام: الرصيد المعروض للسنة الجارية */
  const november = (offset: number) => {
    const first = new Date(Date.UTC(new Date().getFullYear(), 10, 1));
    const toMonday = (8 - first.getUTCDay()) % 7;
    first.setUTCDate(1 + toMonday + offset);
    return first.toISOString().slice(0, 10);
  };

  const balances = async (employee: Employee) =>
    Object.fromEntries(
      data<BalanceView[]>(
        await api()
          .get(`/leaves/balances/${employee.id}`)
          .set(admin())
          .expect(200),
      ).map((b) => [b.code, b]),
    );

  const morningShift = async () =>
    data<{ id: string }>(
      await api()
        .post('/shifts')
        .set(admin())
        .send({
          name: `صباحي ${++sequence}`,
          startTime: '08:00',
          endTime: '16:00',
          gracePeriod: 0,
        })
        .expect(201),
    );
  const workDay = (employee: Employee, day: string, ...times: string[]) =>
    dataSource.getRepository(AttendanceLog).save(
      times.map((time) => ({
        tenantId: tenant.tenantId,
        employeeId: employee.id,
        deviceUserId: employee.employeeCode,
        punchTime: at(day, time),
        originalPunchTime: at(day, time),
        punchType: PunchType.CHECK_IN,
        verifyMode: VerifyMode.FINGERPRINT,
      })) as Partial<AttendanceLog>[],
    );
  const novemberCells = async (employee: Employee) => {
    const sheet = data<{ rows: { employeeId: string; cells: Cell[] }[] }>(
      await api()
        .get('/attendance/sheet?month=11&year=2026')
        .set(admin())
        .expect(200),
    );
    const row = sheet.rows.find((r) => r.employeeId === employee.id);
    if (!row) throw new Error('الموظف ليس في الكشف');
    return Object.fromEntries(row.cells.map((cell) => [cell.date, cell]));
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
        'payroll_module',
        'attendance_module',
        'leaves_module',
      ],
    });
    await dataSource
      .getRepository(Tenant)
      .update(tenant.tenantId, { timezone: 'Etc/UTC', country: 'SA' });
    await api()
      .patch('/attendance/settings')
      .set(admin())
      .send({ weeklyOffDays: [5] })
      .expect(200);
  });

  afterAll(async () => {
    await app?.close();
  });

  // ═══════════════════ الأنواع والقوالب ═══════════════════

  describe('company types and country templates', () => {
    it('a new company gets the fixed types and its country templates; fixed types are protected', async () => {
      const all = await types();
      expect(all.map((t) => t.code)).toEqual(
        expect.arrayContaining([
          'annual',
          'unpaid',
          'other',
          'sick',
          'maternity',
          'paternity',
          'marriage',
          'bereavement',
          'hajj',
        ]),
      );
      const annual = all.find((t) => t.code === 'annual')!;
      expect(annual.system).toBe(true);
      // «أخرى» تسجّلها الإدارة: لا تظهر للموظف
      expect((await types('self')).map((t) => t.code)).not.toContain('other');

      // الثابت لا يُحذف ولا يُوقف ولا يتغير نوعه، والسنوية بلا شرائح أجر
      await api().delete(`/leaves/types/${annual.id}`).set(admin()).expect(400);
      await api()
        .patch(`/leaves/types/${annual.id}`)
        .set(admin())
        .send({ active: false })
        .expect(400);
      await api()
        .patch(`/leaves/types/${annual.id}`)
        .set(admin())
        .send({ kind: 'sick' })
        .expect(400);
      await api()
        .patch(`/leaves/types/${annual.id}`)
        .set(admin())
        .send({ payTiers: [{ days: 5, percent: 50 }] })
        .expect(400);
      await api()
        .post('/leaves/types')
        .set(admin())
        .send({ code: 'annual', name: 'مكرر', kind: 'other' })
        .expect(409);
      // الشريحة المفتوحة آخر الشرائح، والحد في الطلب لا يزيد على حد السنة
      await api()
        .post('/leaves/types')
        .set(admin())
        .send({
          code: 'bad_tiers',
          name: 'خطأ',
          kind: 'sick',
          payTiers: [
            { days: null, percent: 100 },
            { days: 5, percent: 0 },
          ],
        })
        .expect(400);
      await api()
        .post('/leaves/types')
        .set(admin())
        .send({
          code: 'bad_caps',
          name: 'خطأ',
          kind: 'other',
          maxDaysPerYear: 3,
          maxDaysPerRequest: 5,
        })
        .expect(400);

      // قالب محذوف يعود من قوالب الدولة
      const sick = all.find((t) => t.code === 'sick')!;
      await api().delete(`/leaves/types/${sick.id}`).set(admin()).expect(200);
      const templates = data<{
        reviewed: boolean;
        templates: { code: string; added: boolean }[];
      }>(await api().get('/leaves/types/templates').set(admin()).expect(200));
      expect(templates.reviewed).toBe(true);
      expect(templates.templates.find((t) => t.code === 'sick')?.added).toBe(
        false,
      );
      await api()
        .post('/leaves/types/templates')
        .set(admin())
        .send({ codes: ['sick'] })
        .expect(201);
      expect((await types()).map((t) => t.code)).toContain('sick');
    });

    it('managing types needs its own permission; listing them does not', async () => {
      const token = await tenant.tokenWith([PERMS.LEAVE_VIEW.name]);
      await api().get('/leaves/types').set(auth(token)).expect(200);
      await api()
        .post('/leaves/types')
        .set(auth(token))
        .send({ code: 'study', name: 'دراسية', kind: 'study' })
        .expect(403);
      await api().get('/leaves/types/templates').set(auth(token)).expect(403);

      const employee = await hire();
      const self = await loginOf(employee);
      await api()
        .get(`/leaves/balances/${employee.id}`)
        .set(auth(self))
        .expect(403);
      const mine = data<BalanceView[]>(
        await api().get('/leaves/my-balances').set(auth(self)).expect(200),
      );
      expect(mine.map((b) => b.code)).toContain('annual');
      expect(mine.map((b) => b.code)).not.toContain('other');
    });

    it('a used type cannot be deleted, only stopped; a stopped type takes no new requests', async () => {
      const employee = await hire();
      const exam = await createType({
        code: 'exam',
        name: 'امتحانات',
        kind: 'study',
      });
      await fileOk(employee, {
        leaveTypeId: exam.id,
        startDate: '2026-11-02',
        endDate: '2026-11-03',
      });
      await api().delete(`/leaves/types/${exam.id}`).set(admin()).expect(409);
      await api()
        .patch(`/leaves/types/${exam.id}`)
        .set(admin())
        .send({ active: false })
        .expect(200);
      await file(employee, {
        leaveTypeId: exam.id,
        startDate: '2026-11-09',
        endDate: '2026-11-09',
      }).expect(400);
      expect((await types('active')).map((t) => t.code)).not.toContain('exam');
      expect((await types()).map((t) => t.code)).toContain('exam');
    });
  });

  // ═══════════════════ العد والأجر ═══════════════════

  describe('counting and pay', () => {
    it('legacy annual requests still work; Saudi annual leave counts calendar days', async () => {
      const employee = await hire();
      // الخميس 5 حتى الأحد 8: فيها جمعة الراحة
      const leave = await fileOk(employee, {
        type: 'annual',
        startDate: '2026-11-05',
        endDate: '2026-11-08',
      });
      expect(leave.type).toBe('annual');
      expect(leave.leaveTypeId).toBe((await typeOf('annual')).id);
      expect(Number(leave.days)).toBe(4);
    });

    it('Egypt: annual leave counts working days — rest days and holidays are not taken', async () => {
      await setCountry('EG');
      const employee = await hire({ leaveDays: 21 });
      await api()
        .post('/attendance/holidays')
        .set(admin())
        .send({ name: 'عطلة', startDate: '2026-11-07' })
        .expect(201);
      // الخميس 5، الجمعة 6 راحة، السبت 7 عطلة، الأحد 8
      const leave = await fileOk(employee, {
        type: 'annual',
        startDate: '2026-11-05',
        endDate: '2026-11-08',
      });
      expect(Number(leave.days)).toBe(2);
      // فترة كلها راحة وعطلات: لا إجازة فيها
      await file(employee, {
        type: 'annual',
        startDate: '2026-11-06',
        endDate: '2026-11-07',
      }).expect(400);
    });

    it('pay tiers run across requests of the same service year, and payroll deducts each unpaid share on its own line', async () => {
      const employee = await hire();
      const tiered = await createType({
        code: 'sick_test',
        name: 'مرضية مختبر',
        kind: 'sick',
        payTiers: [
          { days: 2, percent: 100 },
          { days: 3, percent: 75 },
          { days: null, percent: 0 },
        ],
        tierScope: 'year',
      });

      const first = await fileOk(employee, {
        leaveTypeId: tiered.id,
        startDate: '2026-11-02',
        endDate: '2026-11-04',
      });
      expect(first.payPlan.map((s) => [s.from, s.to, s.percent])).toEqual([
        ['2026-11-02', '2026-11-03', 100],
        ['2026-11-04', '2026-11-04', 75],
      ]);
      await approve(first.id);

      const second = await fileOk(employee, {
        leaveTypeId: tiered.id,
        startDate: '2026-11-09',
        endDate: '2026-11-11',
      });
      const approved = await approve(second.id);
      expect(approved.payPlan.map((s) => [s.from, s.to, s.percent])).toEqual([
        ['2026-11-09', '2026-11-10', 75],
        ['2026-11-11', '2026-11-11', 0],
      ]);

      const unpaid = await fileOk(employee, {
        type: 'unpaid',
        startDate: '2026-11-16',
        endDate: '2026-11-16',
      });
      await approve(unpaid.id);

      await api()
        .post('/payroll/generate/11/2026')
        .set(admin())
        .send({})
        .expect(201);
      const item = await dataSource
        .getRepository(PayrollItem)
        .findOneByOrFail({ employeeId: employee.id });
      // أجر اليوم 200: ربع يوم ثلاث مرات ويوم كامل من المرضية، ويوم بدون راتب
      expect(item.leaveLines).toEqual(
        expect.arrayContaining([
          { kind: 'sick', name: 'مرضية مختبر', days: 1.75, amount: 350 },
          expect.objectContaining({ kind: 'unpaid', days: 1, amount: 200 }),
        ]),
      );
      expect(item.leaveLines).toHaveLength(2);
      expect(Number(item.unpaidLeaveDeduction)).toBe(550);
    });
  });

  // ═══════════════════ نصف اليوم والساعات ═══════════════════

  describe('half day and hours', () => {
    it('a half day and an hours leave are a fraction of the day, and attendance excuses them', async () => {
      const shift = await morningShift();
      const employee = await hire({ shiftId: shift.id });
      const hours = await createType({
        code: 'hours',
        name: 'إذن بأجر',
        kind: 'other',
        allowHours: true,
      });

      const half = await fileOk(employee, {
        type: 'annual',
        halfDay: 'first',
        startDate: '2026-11-03',
        endDate: '2026-11-03',
      });
      expect(Number(half.days)).toBe(0.5);
      await approve(half.id);

      const partial = await fileOk(employee, {
        leaveTypeId: hours.id,
        startDate: '2026-11-04',
        endDate: '2026-11-04',
        fromTime: at('2026-11-04', '08:00').toISOString(),
        toTime: at('2026-11-04', '10:00').toISOString(),
      });
      expect(partial.minutes).toBe(120);
      expect(Number(partial.days)).toBe(0.25);
      await approve(partial.id);

      await workDay(employee, '2026-11-03', '12:00', '16:00');
      await workDay(employee, '2026-11-04', '10:00', '16:00');
      const cells = await novemberCells(employee);
      expect(cells['2026-11-03'].status).toBe('present');
      expect(cells['2026-11-03'].late).toBeUndefined();
      expect(cells['2026-11-04'].status).toBe('present');
      expect(cells['2026-11-04'].late).toBeUndefined();
    });

    it('refuses partial leaves the type or the day does not allow', async () => {
      const shift = await morningShift();
      const employee = await hire({ shiftId: shift.id });
      const sick = await typeOf('sick');
      // المرضية لا تُطلب نصف يوم
      await file(employee, {
        leaveTypeId: sick.id,
        halfDay: 'first',
        startDate: '2026-11-03',
        endDate: '2026-11-03',
      }).expect(400);
      // نصف اليوم في يوم واحد، وفي يوم دوام
      await file(employee, {
        type: 'annual',
        halfDay: 'second',
        startDate: '2026-11-03',
        endDate: '2026-11-04',
      }).expect(400);
      await file(employee, {
        type: 'annual',
        halfDay: 'second',
        startDate: '2026-11-06',
        endDate: '2026-11-06',
      }).expect(400);
      // الساعات لا تبلغ يوماً كاملاً
      const hours = await createType({
        code: 'hours',
        name: 'إذن بأجر',
        kind: 'other',
        allowHours: true,
      });
      await file(employee, {
        leaveTypeId: hours.id,
        startDate: '2026-11-04',
        endDate: '2026-11-04',
        fromTime: at('2026-11-04', '08:00').toISOString(),
        toTime: at('2026-11-04', '16:00').toISOString(),
      }).expect(400);
    });
  });

  // ═══════════════════ الحدود ═══════════════════

  describe('limits', () => {
    it('hajj: once in the service, after the minimum service, and within its days per request', async () => {
      const senior = await hire();
      const hajj = await typeOf('hajj');
      await file(senior, {
        leaveTypeId: hajj.id,
        startDate: '2026-11-01',
        endDate: '2026-11-16',
      }).expect(400);
      await fileOk(senior, {
        leaveTypeId: hajj.id,
        startDate: '2026-11-15',
        endDate: '2026-11-20',
      });
      await file(senior, {
        leaveTypeId: hajj.id,
        startDate: '2026-12-01',
        endDate: '2026-12-03',
      }).expect(400);
      expect((await balances(senior)).hajj).toMatchObject({
        timesUsed: 1,
        maxTimes: 1,
        eligibleFrom: null,
      });

      const junior = await hire({ start: '2026-06-01' });
      await file(junior, {
        leaveTypeId: hajj.id,
        startDate: '2026-11-15',
        endDate: '2026-11-20',
      }).expect(400);
      expect((await balances(junior)).hajj.eligibleFrom).toBe('2028-06-01');
    });

    it('a yearly cap counts pending requests too', async () => {
      const employee = await hire();
      const exam = await createType({
        code: 'exam',
        name: 'امتحانات',
        kind: 'study',
        maxDaysPerYear: 3,
      });
      await fileOk(employee, {
        leaveTypeId: exam.id,
        startDate: november(0),
        endDate: november(1),
      });
      // المعلّق يحجز أيامه: الباقي للطلب يوم واحد
      expect((await balances(employee)).exam).toMatchObject({
        usedDays: 0,
        pendingDays: 2,
        remainingDays: 1,
      });
      await file(employee, {
        leaveTypeId: exam.id,
        startDate: november(7),
        endDate: november(8),
      }).expect(400);
    });

    it('self service: an attachment where the type needs one, and admin-only types stay with HR', async () => {
      const employee = await hire();
      const self = await loginOf(employee);
      const mine = (body: Record<string, unknown>) =>
        api().post('/leaves/my-leaves').set(auth(self)).send(body);

      await mine({
        type: 'sick',
        startDate: '2026-11-02',
        endDate: '2026-11-03',
      }).expect(400);
      await mine({
        type: 'other',
        startDate: '2026-11-02',
        endDate: '2026-11-03',
      }).expect(400);
      // الإدارة تسجّل المرضية بلا مرفق (عندها الورق)
      await fileOk(employee, {
        type: 'sick',
        startDate: '2026-11-02',
        endDate: '2026-11-03',
      });
    });
  });

  // ═══════════════════ السنوية والعارضة ═══════════════════

  describe('annual balance', () => {
    it('Egypt: casual leave is capped per request and per year, and is taken from the annual balance', async () => {
      await setCountry('EG');
      const employee = await hire({ leaveDays: 21 });
      const casual = await typeOf('casual');
      const before = await balances(employee);
      expect(before.casual.remainingDays).toBe(7);

      await file(employee, {
        leaveTypeId: casual.id,
        startDate: november(0),
        endDate: november(2),
      }).expect(400);
      const leave = await fileOk(employee, {
        leaveTypeId: casual.id,
        startDate: november(0),
        endDate: november(0),
      });
      await approve(leave.id);

      const after = await balances(employee);
      expect(after.casual).toMatchObject({ usedDays: 1, remainingDays: 6 });
      expect(after.annual.remainingDays!).toBeCloseTo(
        before.annual.remainingDays! - 1,
        2,
      );
    });

    it('the yearly allowance grows with service years by the country law', async () => {
      const accrual = app.get(LeaveAccrualService);
      const contract = (start: string, annualLeaveDays: number) =>
        ({
          tenantId: tenant.tenantId,
          startDate: new Date(start),
          annualLeaveDays,
        }) as Contract;

      // السعودية: 21 يوماً ثم 30 بعد خمس سنوات
      const saudi = contract('2019-01-01', 21);
      expect(await accrual.lawStepAt(saudi, '2023-01-01')).toBeLessThan(30);
      expect(await accrual.lawStepAt(saudi, '2024-01-01')).toBe(30);

      // مصر: 15 ثم 21 بعد سنة ثم 30 بعد عشر
      await setCountry('EG');
      const egypt = contract('2015-01-01', 15);
      expect(await accrual.lawStepAt(egypt, '2015-06-01')).toBeLessThan(21);
      expect(await accrual.lawStepAt(egypt, '2016-01-01')).toBe(21);
      expect(await accrual.lawStepAt(egypt, '2025-01-01')).toBe(30);
    });
  });
});
