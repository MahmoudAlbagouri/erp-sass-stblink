import { INestApplication, ValidationPipe } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import { App } from 'supertest/types';
import { DataSource } from 'typeorm';
import { AppModule } from '../src/app.module';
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
import { PayrollItem } from '../src/modules/payroll/entities/payroll-item.entity';
import { Salary } from '../src/modules/salaries/entities/salary.entity';
import { Tenant } from '../src/modules/tenants/entities/tenant.entity';
import {
  createTenantFixture,
  createUserToken,
  TenantFixture,
} from './utils/fixtures';
import { truncateAllTables } from './utils/test-database';

const HOUR_MS = 3_600_000;
const todayKey = () => new Date().toISOString().slice(0, 10);
const at = (day: string, time: string) => new Date(`${day}T${time}:00Z`);

interface Cell {
  date: string;
  status: string;
  minutes?: number;
  late?: number;
  early?: number;
  gap?: number;
  overtime?: number;
  shift?: string | null;
}

/**
 * محرك الدوام: أشكال الوردية (مقسومة، مرنة، باستراحة، يوم قصير، رمضان)، جدول
 * الورديات (تناوب، تعيين بتاريخ سريان، تاريخ مواعيد الوردية)، سياسات الحساب
 * (السماح، التقريب، الأزواج، الإضافي، البصمة الواحدة، شرائح التأخير)، وطلبات
 * الحضور (تصحيح خلال 24 ساعة، إذن، مأمورية، إضافي)، والكشف والاستثناءات.
 *
 * منطقة الشركة UTC هنا: الأوقات المكتوبة هي أوقات الشركة.
 */
describe('Time engine: shifts, roster, policies, attendance requests (e2e)', () => {
  let app: INestApplication<App>;
  let dataSource: DataSource;
  let tenant: TenantFixture;
  let sequence = 0;
  const api = () => request(app.getHttpServer());
  const auth = (token: string) => ({ Authorization: `Bearer ${token}` });
  const admin = () => auth(tenant.adminToken);
  const data = <T>(res: request.Response): T => (res.body as { data: T }).data;

  const createShift = async (fields: Record<string, unknown>) =>
    data<{ id: string }>(
      await api()
        .post('/shifts')
        .set(admin())
        .send({ name: `وردية ${++sequence}`, gracePeriod: 0, ...fields })
        .expect(201),
    );

  const hire = async (shiftId?: string, basic = 6000) => {
    sequence += 1;
    const employee = await dataSource.getRepository(Employee).save({
      tenantId: tenant.tenantId,
      fullName: `موظف ${sequence}`,
      employeeCode: `TE${sequence}`,
      nationalityType: 'non_saudi',
      status: 'active',
      shiftId,
    } as Partial<Employee>);
    await dataSource.getRepository(Contract).save({
      employeeId: employee.id,
      tenantId: tenant.tenantId,
      contractType: ContractType.PERMANENT,
      startDate: new Date('2024-01-01'),
      annualLeaveDays: 30,
    });
    await dataSource.getRepository(Salary).save({
      employeeId: employee.id,
      tenantId: tenant.tenantId,
      basicSalary: basic,
      housingAllowance: 0,
      transportAllowance: 0,
      otherAllowances: 0,
      totalSalary: basic,
      paymentMethod: 'CASH',
      insuranceEnrolled: false,
    } as Partial<Salary>);
    return employee;
  };

  /** حساب دخول للموظف (بلا صلاحيات) مربوط بملفه */
  const loginOf = async (employee: Employee): Promise<string> => {
    const { userId, token } = await createUserToken(dataSource, {
      tenantId: tenant.tenantId,
    });
    await dataSource
      .getRepository(Employee)
      .update({ id: employee.id }, { user: { id: userId } });
    return token;
  };

  const punches = (employee: Employee, times: Date[]) =>
    dataSource.getRepository(AttendanceLog).save(
      times.map((time) => ({
        tenantId: tenant.tenantId,
        employeeId: employee.id,
        deviceUserId: employee.employeeCode,
        punchTime: time,
        originalPunchTime: time,
        punchType: PunchType.CHECK_IN,
        verifyMode: VerifyMode.FINGERPRINT,
      })) as Partial<AttendanceLog>[],
    );
  const workDay = (employee: Employee, day: string, ...times: string[]) =>
    punches(
      employee,
      times.map((time) => at(day, time)),
    );

  const settings = (body: Record<string, unknown>) =>
    api().patch('/attendance/settings').set(admin()).send(body);

  /** خانات كشف الشهر للموظف، باليوم */
  const sheetOf = async (
    employee: Employee,
    month = 11,
    year = 2026,
  ): Promise<Record<string, Cell>> => {
    const sheet = data<{ rows: { employeeId: string; cells: Cell[] }[] }>(
      await api()
        .get(`/attendance/sheet?month=${month}&year=${year}`)
        .set(admin())
        .expect(200),
    );
    const row = sheet.rows.find((r) => r.employeeId === employee.id);
    if (!row) throw new Error('الموظف ليس في الكشف');
    return Object.fromEntries(row.cells.map((cell) => [cell.date, cell]));
  };
  const todayCell = async (employee: Employee) => {
    const now = new Date();
    const cells = await sheetOf(
      employee,
      now.getUTCMonth() + 1,
      now.getUTCFullYear(),
    );
    return cells[todayKey()];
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
      ],
    });
    await dataSource
      .getRepository(Tenant)
      .update(tenant.tenantId, { timezone: 'Etc/UTC', country: 'SA' });
    // نوفمبر 2026: الأحد 1، والجمعة راحة الشركة
    await settings({ weeklyOffDays: [5] }).expect(200);
  });

  afterAll(async () => {
    await app?.close();
  });

  // ═══════════════════ أشكال الوردية ═══════════════════

  describe('shift shapes', () => {
    it('split shift: first-to-last spans both parts, leaving after the first part is early leave', async () => {
      const shift = await createShift({
        startTime: '08:00',
        endTime: '12:00',
        secondStart: '16:00',
        secondEnd: '20:00',
      });
      const worker = await hire(shift.id);
      await workDay(worker, '2026-11-02', '08:00', '20:00');
      await workDay(worker, '2026-11-03', '08:00', '12:00');

      const cells = await sheetOf(worker);
      expect(cells['2026-11-02']).toEqual({
        date: '2026-11-02',
        status: 'present',
        minutes: 480,
        shift: '08:00-12:00 / 16:00-20:00',
      });
      expect(cells['2026-11-03']).toMatchObject({
        status: 'early_leave',
        minutes: 240,
        early: 240,
      });

      // نصف ثانٍ ناقص يُرفض
      await api()
        .post('/shifts')
        .set(admin())
        .send({
          name: 'ناقصة',
          startTime: '08:00',
          endTime: '12:00',
          secondStart: '16:00',
        })
        .expect(400);
    });

    it('flexible shift: any arrival up to the latest start, then the required hours', async () => {
      const shift = await createShift({
        startTime: '07:00',
        endTime: '19:00',
        flexible: true,
        latestStart: '10:00',
        requiredMinutes: 480,
      });
      const worker = await hire(shift.id);
      await workDay(worker, '2026-11-02', '09:30', '17:30');
      await workDay(worker, '2026-11-03', '10:30', '18:30');
      await workDay(worker, '2026-11-04', '07:00', '14:00');

      const cells = await sheetOf(worker);
      expect(cells['2026-11-02']).toMatchObject({
        status: 'present',
        minutes: 480,
      });
      expect(cells['2026-11-02'].late).toBeUndefined();
      expect(cells['2026-11-03']).toMatchObject({ status: 'late', late: 30 });
      expect(cells['2026-11-03'].early).toBeUndefined();
      expect(cells['2026-11-04']).toMatchObject({
        status: 'early_leave',
        early: 60,
      });

      // مرنة بلا آخر موعد حضور
      await api()
        .post('/shifts')
        .set(admin())
        .send({
          name: 'مرنة',
          startTime: '07:00',
          endTime: '19:00',
          flexible: true,
        })
        .expect(400);
    });

    it('break: the unpaid hour is not work and not overtime', async () => {
      const shift = await createShift({
        startTime: '08:00',
        endTime: '17:00',
        breakMinutes: 60,
      });
      const worker = await hire(shift.id);
      await workDay(worker, '2026-11-02', '08:00', '17:00');
      await workDay(worker, '2026-11-03', '08:00', '12:00');

      const cells = await sheetOf(worker);
      expect(cells['2026-11-02']).toEqual({
        date: '2026-11-02',
        status: 'present',
        minutes: 480,
        shift: '08:00-17:00',
      });
      // أربع ساعات لا تُخصم منها استراحة
      expect(cells['2026-11-03']).toMatchObject({
        status: 'early_leave',
        minutes: 240,
      });
    });

    it('a short Thursday and Ramadan hours come from the same shift, Ramadan first', async () => {
      const shift = await createShift({
        startTime: '08:00',
        endTime: '16:00',
        weekdayTimes: { '4': { start: '08:00', end: '13:00' } },
        ramadanStart: '10:00',
        ramadanEnd: '15:00',
      });
      await api()
        .post('/attendance/special-periods')
        .set(admin())
        .send({ name: 'رمضان', startDate: '2026-11-16', endDate: '2026-11-20' })
        .expect(201);
      // فترتان متداخلتان لا تجتمعان
      await api()
        .post('/attendance/special-periods')
        .set(admin())
        .send({ name: 'مكررة', startDate: '2026-11-20', endDate: '2026-11-22' })
        .expect(409);

      const worker = await hire(shift.id);
      await workDay(worker, '2026-11-05', '08:00', '13:00'); // خميس
      await workDay(worker, '2026-11-09', '08:00', '13:00'); // اثنين
      await workDay(worker, '2026-11-17', '10:00', '15:00'); // رمضان
      await workDay(worker, '2026-11-19', '10:00', '15:00'); // خميس في رمضان

      const cells = await sheetOf(worker);
      expect(cells['2026-11-05']).toMatchObject({
        status: 'present',
        shift: '08:00-13:00',
      });
      expect(cells['2026-11-09']).toMatchObject({
        status: 'early_leave',
        early: 180,
      });
      expect(cells['2026-11-17']).toMatchObject({
        status: 'present',
        shift: '10:00-15:00',
      });
      expect(cells['2026-11-19']).toMatchObject({
        status: 'present',
        shift: '10:00-15:00',
      });
    });
  });

  // ═══════════════════ جدول الورديات ═══════════════════

  describe('roster', () => {
    it('a rotation follows its own cycle and ignores the weekly rest', async () => {
      const morning = await createShift({
        startTime: '08:00',
        endTime: '16:00',
      });
      const rotation = data<{ id: string }>(
        await api()
          .post('/attendance/rotations')
          .set(admin())
          .send({
            name: 'يومان ويوم',
            cycle: [morning.id, morning.id, null],
            anchorDate: '2026-11-01',
          })
          .expect(201),
      );
      const worker = await hire();
      await api()
        .post('/attendance/shift-assignments')
        .set(admin())
        .send({
          employeeIds: [worker.id],
          rotationId: rotation.id,
          effectiveFrom: '2026-11-01',
        })
        .expect(201);
      await workDay(worker, '2026-11-02', '08:00', '16:00');

      const cells = await sheetOf(worker);
      expect(cells['2026-11-01'].status).toBe('absent');
      expect(cells['2026-11-02'].status).toBe('present');
      expect(cells['2026-11-03'].status).toBe('off_day');
      expect(cells['2026-11-06'].status).toBe('off_day');
      // جمعة في دورة العمل: يوم عمل
      expect(cells['2026-11-13'].status).toBe('absent');

      // دورة تحكم أياماً مضت لا تتغير
      await api()
        .patch(`/attendance/rotations/${rotation.id}`)
        .set(admin())
        .send({ cycle: [morning.id, null] })
        .expect(409);
      await api()
        .delete(`/attendance/rotations/${rotation.id}`)
        .set(admin())
        .expect(409);
    });

    it('an assignment moves the shift from its date; earlier days keep the profile shift; night punches stay on their day', async () => {
      const morning = await createShift({
        startTime: '08:00',
        endTime: '16:00',
      });
      const night = await createShift({ startTime: '22:00', endTime: '06:00' });
      const worker = await hire(morning.id);
      await api()
        .post('/attendance/shift-assignments')
        .set(admin())
        .send({
          employeeIds: [worker.id],
          shiftId: night.id,
          effectiveFrom: '2026-11-10',
        })
        .expect(201);
      await workDay(worker, '2026-11-09', '08:00', '16:00');
      await punches(worker, [
        at('2026-11-10', '22:00'),
        at('2026-11-11', '06:00'),
      ]);
      await punches(worker, [
        at('2026-11-11', '22:00'),
        at('2026-11-12', '06:00'),
      ]);

      const history = data<{ effectiveFrom: string; shiftId: string | null }[]>(
        await api()
          .get(`/attendance/shift-assignments?employeeId=${worker.id}`)
          .set(admin())
          .expect(200),
      );
      expect(
        history
          .map((row) => [String(row.effectiveFrom).slice(0, 10), row.shiftId])
          .sort(),
      ).toEqual([
        ['2000-01-01', morning.id],
        ['2026-11-10', night.id],
      ]);

      const cells = await sheetOf(worker);
      expect(cells['2026-11-09']).toMatchObject({
        status: 'present',
        shift: '08:00-16:00',
      });
      expect(cells['2026-11-10']).toMatchObject({
        status: 'present',
        minutes: 480,
        shift: '22:00-06:00',
      });
      expect(cells['2026-11-11']).toMatchObject({
        status: 'present',
        minutes: 480,
      });
      // ملف الموظف يعكس ورديته اليوم
      const saved = await dataSource
        .getRepository(Employee)
        .findOneByOrFail({ id: worker.id });
      expect(saved.shiftId).toBe(night.id);

      // تعيين مضى لا يُحذف
      const past = history.find(
        (row) => row.shiftId === night.id,
      ) as unknown as { id: string };
      await api()
        .delete(`/attendance/shift-assignments/${past.id}`)
        .set(admin())
        .expect(409);
    });

    it('editing shift times keeps past days on the old times; a locked period refuses a retroactive edit', async () => {
      const shift = await createShift({ startTime: '08:00', endTime: '16:00' });
      const worker = await hire(shift.id);
      await workDay(worker, '2026-11-02', '08:00', '16:00');
      await workDay(worker, '2026-11-11', '08:00', '16:00');

      const tomorrow = new Date(Date.now() + 26 * HOUR_MS)
        .toISOString()
        .slice(0, 10);
      await api()
        .patch(`/shifts/${shift.id}`)
        .set(admin())
        .send({ startTime: '09:00', endTime: '17:00', applyFrom: tomorrow })
        .expect(400);
      await api()
        .patch(`/shifts/${shift.id}`)
        .set(admin())
        .send({ startTime: '09:00', endTime: '17:00', applyFrom: '2026-11-10' })
        .expect(200);

      const cells = await sheetOf(worker);
      expect(cells['2026-11-02']).toMatchObject({
        status: 'present',
        shift: '08:00-16:00',
      });
      expect(cells['2026-11-11']).toMatchObject({
        status: 'early_leave',
        early: 60,
        shift: '09:00-17:00',
      });

      await api()
        .patch('/attendance/lock')
        .set(admin())
        .send({ lockedThrough: '2026-11-30' })
        .expect(200);
      await api()
        .patch(`/shifts/${shift.id}`)
        .set(admin())
        .send({ startTime: '07:00', endTime: '15:00', applyFrom: '2026-11-20' })
        .expect(409);
    });
  });

  // ═══════════════════ سياسات الحساب ═══════════════════

  describe('policies', () => {
    it('grace counted after the allowance, then rounded up to the block', async () => {
      const shift = await createShift({
        startTime: '08:00',
        endTime: '16:00',
        gracePeriod: 15,
      });
      const worker = await hire(shift.id);
      await workDay(worker, '2026-11-02', '08:20', '16:00');
      await workDay(worker, '2026-11-03', '08:10', '16:00');

      let cells = await sheetOf(worker);
      expect(cells['2026-11-02'].late).toBe(20);
      expect(cells['2026-11-03'].late).toBeUndefined();

      await settings({ graceMode: 'after_grace', lateRounding: 15 }).expect(
        200,
      );
      cells = await sheetOf(worker);
      expect(cells['2026-11-02'].late).toBe(15);
      expect(cells['2026-11-03'].late).toBeUndefined();

      await settings({ lateRounding: 7 }).expect(400);
    });

    it('pairs: time out inside the shift is a gap, an odd punch count is one-punch', async () => {
      const shift = await createShift({ startTime: '08:00', endTime: '16:00' });
      const worker = await hire(shift.id);
      await workDay(worker, '2026-11-02', '08:00', '11:00', '12:00', '16:00');
      await workDay(worker, '2026-11-03', '08:00', '12:00', '13:00');
      await settings({ punchPairing: 'pairs' }).expect(200);

      const cells = await sheetOf(worker);
      expect(cells['2026-11-02']).toMatchObject({ minutes: 420, gap: 60 });
      expect(cells['2026-11-03'].status).toBe('incomplete');
    });

    it('overtime counted as the whole surplus, after the shift only, or only what was approved', async () => {
      const shift = await createShift({ startTime: '08:00', endTime: '16:00' });
      const worker = await hire(shift.id);
      await workDay(worker, '2026-11-02', '07:00', '17:00');

      expect((await sheetOf(worker))['2026-11-02'].overtime).toBe(120);
      await settings({ overtimeCount: 'after_shift' }).expect(200);
      expect((await sheetOf(worker))['2026-11-02'].overtime).toBe(60);
      await settings({ overtimeCount: 'approved' }).expect(200);
      expect((await sheetOf(worker))['2026-11-02'].overtime).toBeUndefined();
    });

    it('payroll: a one-punch day as half a day, lateness by tiers of the day', async () => {
      const shift = await createShift({ startTime: '08:00', endTime: '16:00' });
      const worker = await hire(shift.id, 6000);
      await workDay(worker, '2026-11-02', '08:00', '16:00');
      await workDay(worker, '2026-11-03', '08:40', '16:00'); // تأخير 40
      await workDay(worker, '2026-11-04', '08:10', '15:50'); // تأخير 10 وانصراف 10
      await workDay(worker, '2026-11-05', '08:00'); // بصمة واحدة

      // الشرائح تصاعدية لا تنقص
      await settings({
        lateTiers: [
          { minutes: 30, dayFraction: 0.5 },
          { minutes: 60, dayFraction: 0.25 },
        ],
      }).expect(400);
      await settings({
        deductAbsence: true,
        deductLateness: true,
        incompletePolicy: 'half_day',
        lateTiers: [{ minutes: 30, dayFraction: 0.5 }],
      }).expect(200);

      await api()
        .post('/payroll/generate/11/2026')
        .set(admin())
        .send({})
        .expect(201);
      const item = await dataSource
        .getRepository(PayrollItem)
        .findOneByOrFail({ employeeId: worker.id });
      expect(item.incompleteDays).toBe(1);
      expect(item.lateMinutes).toBe(60);
      // أجر اليوم 200: الغياب أيام كاملة والبصمة الواحدة نصف يوم
      expect(Number(item.absenceDeduction)).toBe(200 * item.absenceDays + 100);
      // تأخير 40 بلغ شريحة نصف اليوم، وتأخير 10 تحتها، والانصراف 10 دقائق بالدقيقة
      expect(Number(item.lateDeduction)).toBe(104.17);
    });
  });

  // ═══════════════════ طلبات الحضور ═══════════════════

  describe('attendance requests', () => {
    /** اليوم يوم عمل في هذه الاختبارات */
    const everyDayWork = () => settings({ weeklyOffDays: [] }).expect(200);
    const file = (token: string, body: Record<string, unknown>) =>
      api().post('/attendance/me/requests').set(auth(token)).send(body);
    const decide = (id: string, body: Record<string, unknown> = {}) =>
      api()
        .post(`/attendance/requests/${id}/decision`)
        .set(admin())
        .send({ status: 'approved', ...body });

    it('a forgotten punch: asked within 24 hours, approved into a manual punch', async () => {
      await everyDayWork();
      const worker = await hire();
      const token = await loginOf(worker);

      const reasons = data<Record<string, Record<string, string>>>(
        await api()
          .get('/attendance/requests/reasons')
          .set(auth(token))
          .expect(200),
      );
      expect(Object.keys(reasons.correction)).toContain('forgot');

      const old = new Date(Date.now() - 25 * HOUR_MS).toISOString();
      await file(token, {
        type: 'correction',
        reasonCode: 'forgot',
        punchTime: old,
      }).expect(400);
      const recent = new Date(Date.now() - 30 * 60_000);
      await file(token, {
        type: 'correction',
        reasonCode: 'invented',
        punchTime: recent.toISOString(),
      }).expect(400);
      const created = data<{ id: string; status: string; typeLabel: string }>(
        await file(token, {
          type: 'correction',
          reasonCode: 'forgot',
          punchTime: recent.toISOString(),
          punchType: 'check_out',
        }).expect(201),
      );
      expect(created.status).toBe('pending');
      // الطلب نفسه مرتين لا
      await file(token, {
        type: 'correction',
        reasonCode: 'forgot',
        punchTime: new Date(recent.getTime() + 30_000).toISOString(),
      }).expect(400);

      // يظهر في مركز الطلبات
      const center = await api()
        .get('/requests?type=attendance')
        .set(admin())
        .expect(200);
      expect(JSON.stringify(center.body)).toContain(created.id);

      await decide(created.id).expect(201);
      const log = await dataSource
        .getRepository(AttendanceLog)
        .findOneByOrFail({ requestId: created.id });
      expect(log.employeeId).toBe(worker.id);
      expect(log.punchTime.getTime()).toBe(recent.getTime());
      expect(log.punchType).toBe(PunchType.CHECK_OUT);

      const mine = data<{ data: { id: string; status: string }[] }>(
        await api().get('/attendance/me/requests').set(auth(token)).expect(200),
      ).data;
      expect(mine.find((r) => r.id === created.id)?.status).toBe('approved');
      // قرار ثانٍ على طلب محسوم لا
      await decide(created.id).expect((res) =>
        expect(res.status).toBeGreaterThanOrEqual(400),
      );
    });

    it('an approved permission excuses the late hours; a cancelled request is gone from the queue', async () => {
      await everyDayWork();
      const shift = await createShift({ startTime: '08:00', endTime: '16:00' });
      const worker = await hire(shift.id);
      const token = await loginOf(worker);
      const today = todayKey();
      await workDay(worker, today, '10:00', '16:00');
      expect((await todayCell(worker)).late).toBe(120);

      const permission = data<{ id: string }>(
        await file(token, {
          type: 'permission',
          reasonCode: 'personal',
          fromTime: at(today, '08:00').toISOString(),
          toTime: at(today, '10:00').toISOString(),
        }).expect(201),
      );
      await decide(permission.id).expect(201);
      const cell = await todayCell(worker);
      expect(cell.status).toBe('present');
      expect(cell.late).toBeUndefined();

      // إذن أطول من ثماني ساعات: إجازة
      await file(token, {
        type: 'permission',
        reasonCode: 'personal',
        fromTime: at(today, '06:00').toISOString(),
        toTime: at(today, '15:00').toISOString(),
      }).expect(400);

      const mission = data<{ id: string }>(
        await file(token, {
          type: 'mission',
          reasonCode: 'client_visit',
          fromTime: at(today, '13:00').toISOString(),
          toTime: at(today, '15:00').toISOString(),
        }).expect(201),
      );
      await api()
        .post(`/attendance/me/requests/${mission.id}/cancel`)
        .set(auth(token))
        .expect(201);
      const pending = data<{ data: { id: string }[] }>(
        await api()
          .get('/attendance/requests?status=pending')
          .set(admin())
          .expect(200),
      ).data;
      expect(pending.map((r) => r.id)).not.toContain(mission.id);
    });

    it('a full-day mission counts as attendance; approved overtime caps the overtime', async () => {
      await everyDayWork();
      const shift = await createShift({ startTime: '08:00', endTime: '16:00' });
      const today = todayKey();

      const traveller = await hire(shift.id);
      const travellerToken = await loginOf(traveller);
      const mission = data<{ id: string }>(
        await file(travellerToken, {
          type: 'mission',
          reasonCode: 'client_visit',
          date: today,
        }).expect(201),
      );
      expect((await todayCell(traveller)).status).toBe('absent');
      await decide(mission.id).expect(201);
      expect((await todayCell(traveller)).status).toBe('on_mission');

      await settings({ overtimeCount: 'approved' }).expect(200);
      const stayer = await hire(shift.id);
      const stayerToken = await loginOf(stayer);
      await workDay(stayer, today, '08:00', '19:00');
      expect((await todayCell(stayer)).overtime).toBeUndefined();
      const overtime = data<{ id: string }>(
        await file(stayerToken, {
          type: 'overtime',
          reasonCode: 'workload',
          date: today,
          minutes: 120,
        }).expect(201),
      );
      // المعتمد لا يزيد على المطلوب
      await decide(overtime.id, { approvedMinutes: 150 }).expect(400);
      await decide(overtime.id, { approvedMinutes: 60 }).expect(201);
      expect((await todayCell(stayer)).overtime).toBe(60);
    });

    it('a locked day takes no request', async () => {
      const worker = await hire();
      const token = await loginOf(worker);
      const yesterday = new Date(Date.now() - 24 * HOUR_MS)
        .toISOString()
        .slice(0, 10);
      await api()
        .patch('/attendance/lock')
        .set(admin())
        .send({ lockedThrough: yesterday })
        .expect(200);
      const lastMinute = new Date(
        Date.parse(`${todayKey()}T00:00:00Z`) - 60_000,
      );
      await file(token, {
        type: 'correction',
        reasonCode: 'device_down',
        punchTime: lastMinute.toISOString(),
      }).expect(409);
    });
  });

  // ═══════════════════ الكشف والاستثناءات ═══════════════════

  describe('sheet and exceptions', () => {
    it('the month sheet with totals, its Excel export, and the exceptions list', async () => {
      const shift = await createShift({ startTime: '08:00', endTime: '16:00' });
      const worker = await hire(shift.id);
      await workDay(worker, '2026-11-02', '08:00', '16:00');
      await workDay(worker, '2026-11-03', '08:30', '16:00');
      await workDay(worker, '2026-11-04', '08:00');

      const sheet = data<{
        days: string[];
        rows: { employeeId: string; totals: Record<string, number> }[];
      }>(
        await api()
          .get('/attendance/sheet?month=11&year=2026')
          .set(admin())
          .expect(200),
      );
      expect(sheet.days).toHaveLength(30);
      const totals = sheet.rows.find((r) => r.employeeId === worker.id)!.totals;
      expect(totals).toMatchObject({
        present: 3,
        incomplete: 1,
        lateDays: 1,
        lateMinutes: 30,
        offDays: 4,
      });
      // 30 يوماً: 4 جمع، 3 حضور (منها بصمة واحدة)، والباقي غياب
      expect(totals.absent).toBe(30 - 4 - 3);

      const excel = await api()
        .get('/attendance/sheet/export/excel?month=11&year=2026')
        .set(admin())
        .expect(200);
      expect(excel.headers['content-type']).toContain('spreadsheet');

      const exceptions = data<
        { date: string; kind: string; minutes: number | null }[]
      >(
        await api()
          .get('/attendance/exceptions?from=2026-11-01&to=2026-11-30')
          .set(admin())
          .expect(200),
      );
      expect(exceptions).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            date: '2026-11-03',
            kind: 'late',
            minutes: 30,
          }),
          expect.objectContaining({ date: '2026-11-04', kind: 'incomplete' }),
          expect.objectContaining({ date: '2026-11-05', kind: 'absent' }),
        ]),
      );
      await api()
        .get('/attendance/exceptions?from=2026-09-01&to=2026-11-30')
        .set(admin())
        .expect(400);

      // بلا صلاحية التقارير لا كشف
      const clerk = await tenant.tokenWith(['view_attendance_summary']);
      await api()
        .get('/attendance/sheet?month=11&year=2026')
        .set(auth(clerk))
        .expect(403);
      await api()
        .get('/attendance/exceptions?from=2026-11-01&to=2026-11-30')
        .set(auth(clerk))
        .expect(200);
    });
  });
});
