import { INestApplication, ValidationPipe } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import * as bodyParser from 'body-parser';
import request from 'supertest';
import { App } from 'supertest/types';
import { DataSource } from 'typeorm';
import { AppModule } from '../src/app.module';
import { AttendanceImportService } from '../src/modules/attendance/attendance-import.service';
import {
  AttendanceLog,
  PunchType,
  VerifyMode,
} from '../src/modules/attendance/entities/attendance-log.entity';
import { BiometricDevice } from '../src/modules/attendance/entities/biometric-device.entity';
import {
  Contract,
  ContractType,
} from '../src/modules/contracts/entities/contract.entity';
import { Employee } from '../src/modules/employees/entities/employee.entity';
import { Payroll } from '../src/modules/payroll/entities/payroll.entity';
import { PayrollItem } from '../src/modules/payroll/entities/payroll-item.entity';
import { Salary } from '../src/modules/salaries/entities/salary.entity';
import { Shift } from '../src/modules/shifts/entities/shift.entity';
import { Tenant } from '../src/modules/tenants/entities/tenant.entity';
import { createTenantFixture, TenantFixture } from './utils/fixtures';
import { truncateAllTables } from './utils/test-database';

const DAY_MS = 86_400_000;
const dayKey = (offset = 0) =>
  new Date(Date.now() + offset * DAY_MS).toISOString().slice(0, 10);

/**
 * قواعد الحضور: الإضافي بقانون دولة الشركة (أنواعه ونسبه وأساسه)، وقفل فترة الحضور
 * (يدوياً أو بصرف المسير)، وتثبيت جهاز ZKTeco على عنوانه.
 */
describe('Attendance rules: overtime by law, period lock, device IP (e2e)', () => {
  let app: INestApplication<App>;
  let dataSource: DataSource;
  let tenant: TenantFixture;
  let sequence = 0;
  const api = () => request(app.getHttpServer());
  const admin = () => ({ Authorization: `Bearer ${tenant.adminToken}` });
  const data = <T>(res: request.Response): T => (res.body as { data: T }).data;

  const setCountry = (country: string) =>
    dataSource.getRepository(Tenant).update(tenant.tenantId, { country });

  const morningShift = () =>
    dataSource.getRepository(Shift).save({
      tenantId: tenant.tenantId,
      name: 'صباحي',
      startTime: '08:00',
      endTime: '16:00',
      gracePeriod: 15,
    } as Partial<Shift>);

  const hire = async (options: {
    shiftId?: string;
    basic?: number;
    housing?: number;
  }) => {
    sequence += 1;
    const employee = await dataSource.getRepository(Employee).save({
      tenantId: tenant.tenantId,
      fullName: `موظف ${sequence}`,
      employeeCode: `AR${sequence}`,
      nationalityType: 'non_saudi',
      status: 'active',
      shiftId: options.shiftId,
    } as Partial<Employee>);
    await dataSource.getRepository(Contract).save({
      employeeId: employee.id,
      tenantId: tenant.tenantId,
      contractType: ContractType.PERMANENT,
      startDate: new Date('2024-01-01'),
      annualLeaveDays: 30,
    });
    const basic = options.basic ?? 6000;
    const housing = options.housing ?? 0;
    await dataSource.getRepository(Salary).save({
      employeeId: employee.id,
      tenantId: tenant.tenantId,
      basicSalary: basic,
      housingAllowance: housing,
      transportAllowance: 0,
      otherAllowances: 0,
      totalSalary: basic + housing,
      paymentMethod: 'CASH',
      // أثر الإضافي وحده
      insuranceEnrolled: false,
    } as Partial<Salary>);
    return employee;
  };

  /** بصمتا يوم (بتوقيت UTC: منطقة الشركة في هذه الاختبارات) */
  const workDay = (employee: Employee, day: string, from: string, to: string) =>
    dataSource.getRepository(AttendanceLog).save(
      [from, to].map((time) => ({
        tenantId: tenant.tenantId,
        employeeId: employee.id,
        deviceUserId: employee.employeeCode,
        punchTime: new Date(`${day}T${time}:00Z`),
        originalPunchTime: new Date(`${day}T${time}:00Z`),
        punchType: PunchType.CHECK_IN,
        verifyMode: VerifyMode.FINGERPRINT,
      })) as Partial<AttendanceLog>[],
    );

  const payOvertime = (extra: Record<string, unknown> = {}) =>
    api()
      .patch('/attendance/settings')
      .set(admin())
      .send({ payOvertime: true, ...extra })
      .expect(200);

  const generateNovember = () =>
    api().post('/payroll/generate/11/2026').set(admin()).send({}).expect(201);
  const itemOf = (employeeId: string) =>
    dataSource.getRepository(PayrollItem).findOneByOrFail({ employeeId });

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({
      imports: [AppModule],
    }).compile();
    app = moduleRef.createNestApplication();
    // كما في main.ts: جسم ADMS نص
    app.use('/iclock', bodyParser.text({ type: () => true, limit: '10mb' }));
    app.use(bodyParser.json());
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
    // مستمعات الإشعارات تعمل بعد الرد: تنتهي قبل مسح الجداول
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
        'biometric_integration',
      ],
      quotas: { max_biometric_devices: 5 },
    });
    await dataSource
      .getRepository(Tenant)
      .update(tenant.tenantId, { timezone: 'Etc/UTC' });
  });

  afterAll(async () => {
    await app?.close();
  });

  // ═══════════════════ الإضافي بقانون الدولة ═══════════════════

  describe('overtime by law', () => {
    it('Egypt: day 135%, night 170%, rest day and holiday double — each on its own line', async () => {
      await setCountry('EG');
      const shift = await morningShift();
      const worker = await hire({ shiftId: shift.id, basic: 6000 });
      await api()
        .post('/attendance/holidays')
        .set(admin())
        .send({ name: 'عطلة', startDate: '2026-11-10' })
        .expect(201);
      // نوفمبر 2026: الاثنين 2، الثلاثاء 3، الجمعة 6 راحة، الثلاثاء 10 عطلة
      await workDay(worker, '2026-11-02', '08:00', '18:00'); // ساعتان نهاراً
      await workDay(worker, '2026-11-03', '08:00', '21:00'); // 3 نهاراً + 2 ليلاً
      await workDay(worker, '2026-11-06', '09:00', '13:00'); // 4 في الراحة
      await workDay(worker, '2026-11-10', '09:00', '12:00'); // 3 في العطلة
      await payOvertime();

      await generateNovember();
      const item = await itemOf(worker.id);
      // ساعة الأساسي = 6000 ÷ 30 ÷ 8 = 25
      expect(item.overtimeMinutes).toBe(300 + 120 + 240 + 180);
      expect(item.overtimeLines).toEqual([
        { kind: 'normal', minutes: 300, percent: 135, amount: 168.75 },
        { kind: 'night', minutes: 120, percent: 170, amount: 85 },
        { kind: 'rest_day', minutes: 240, percent: 200, amount: 200 },
        { kind: 'holiday', minutes: 180, percent: 200, amount: 150 },
      ]);
      expect(Number(item.overtimeAmount)).toBe(603.75);

      // حضور كل يوم محفوظ على البند كما حُسب
      const stored = await dataSource
        .getRepository(PayrollItem)
        .createQueryBuilder('item')
        .addSelect('item.attendanceDays')
        .where('item.id = :id', { id: item.id })
        .getOneOrFail();
      expect(stored.attendanceDays).toHaveLength(30);
      expect(
        stored.attendanceDays!.find((d) => d.date === '2026-11-03'),
      ).toEqual({
        date: '2026-11-03',
        status: 'present',
        minutes: 780,
        late: 0,
        early: 0,
        overtime: 300,
        shift: '08:00-16:00',
      });
    });

    it('Saudi: the actual hour with allowances plus half the basic hour', async () => {
      await setCountry('SA');
      const shift = await morningShift();
      const worker = await hire({
        shiftId: shift.id,
        basic: 4000,
        housing: 1000,
      });
      await workDay(worker, '2026-11-02', '08:00', '18:00');
      await payOvertime();

      await generateNovember();
      const item = await itemOf(worker.id);
      // (5000 + 4000 × 50%) ÷ 30 ÷ 480 × 120، بخانتي الريال
      expect(Number(item.overtimeAmount)).toBe(58.33);
      expect(item.overtimeLines).toEqual([
        { kind: 'normal', minutes: 120, percent: 150, amount: 58.33 },
      ]);
    });

    it('a company rate of its own, and the night window must come whole', async () => {
      await setCountry('EG');
      const shift = await morningShift();
      const worker = await hire({ shiftId: shift.id, basic: 6000 });
      await workDay(worker, '2026-11-06', '09:00', '13:00');
      await payOvertime({
        overtimeMode: 'custom',
        overtimeRatePercent: 150,
        overtimeRestDayPercent: 300,
      });
      await api()
        .patch('/attendance/settings')
        .set(admin())
        .send({ nightFrom: '20:00' })
        .expect(400);

      await generateNovember();
      // 4 ساعات راحة × 25 × 300%
      expect(Number((await itemOf(worker.id)).overtimeAmount)).toBe(300);
    });
  });

  // ═══════════════════ قفل فترة الحضور ═══════════════════

  describe('attendance lock', () => {
    it('a locked day takes no manual punch; the lock is today-or-earlier and records who set it', async () => {
      const worker = await hire({});
      await api()
        .patch('/attendance/lock')
        .set(admin())
        .send({ lockedThrough: dayKey(0) })
        .expect(400);
      const lock = data<{ lockedThrough: string; lockedByName: string | null }>(
        await api()
          .patch('/attendance/lock')
          .set(admin())
          .send({ lockedThrough: dayKey(-1) })
          .expect(200),
      );
      expect(lock.lockedThrough).toBe(dayKey(-1));
      expect(lock.lockedByName).not.toBeNull();

      // آخر دقيقة من أمس: داخل الـ 24 ساعة لكنها في الفترة المقفلة
      const lastMinute = new Date(
        Date.parse(`${dayKey(0)}T00:00:00Z`) - 60_000,
      );
      await api()
        .post('/attendance/logs')
        .set(admin())
        .send({
          employeeId: worker.id,
          punchTime: lastMinute.toISOString(),
          punchType: 'check_in',
        })
        .expect(409);

      // رفع القفل يعيدها
      await api()
        .patch('/attendance/lock')
        .set(admin())
        .send({ lockedThrough: null })
        .expect(200);
      await api()
        .post('/attendance/logs')
        .set(admin())
        .send({
          employeeId: worker.id,
          punchTime: lastMinute.toISOString(),
          punchType: 'check_in',
        })
        .expect(201);
    });

    it('a disbursed month is closed to imports and holidays, yet device punches still land', async () => {
      const worker = await hire({});
      await generateNovember();
      await dataSource
        .getRepository(Payroll)
        .update({ tenantId: tenant.tenantId }, { isDisbursed: true });

      const view = data<{ disbursedMonths: string[] }>(
        await api().get('/attendance/lock').set(admin()).expect(200),
      );
      expect(view.disbursedMonths).toEqual(['2026-11']);

      await api()
        .post('/attendance/holidays')
        .set(admin())
        .send({ name: 'متأخرة', startDate: '2026-11-15' })
        .expect(409);

      const csv = `ID,Time\n${worker.employeeCode},15/11/2026 08:00\n${worker.employeeCode},01/12/2026 08:00\n`;
      const result = await app.get(AttendanceImportService).import(
        {
          buffer: Buffer.from(csv),
          size: csv.length,
          originalname: 'p.csv',
        } as Express.Multer.File,
        { pinColumn: 0, dateTimeColumn: 1 },
        { id: tenant.adminUserId, tenantId: tenant.tenantId } as never,
      );
      expect(result.imported).toBe(1);
      expect(result.errors).toEqual([
        {
          row: 2,
          reason: expect.stringContaining('صُرف راتب 2026-11') as string,
        },
      ]);

      // الجهاز لا يُرفض منه شيء
      await api()
        .post('/attendance/devices')
        .set(admin())
        .send({ serialNumber: 'ZK-LOCK', protocol: 'zk_adms' })
        .expect(201);
      const upload = await api()
        .post('/iclock/cdata?SN=ZK-LOCK&table=ATTLOG&Stamp=1')
        .send(`${worker.employeeCode}\t2026-11-16 08:00:00\t0\t1\t0\t0\n`)
        .expect(200);
      expect(upload.text).toBe('OK: 1');
    });
  });

  // ═══════════════════ تثبيت جهاز ZKTeco على عنوانه ═══════════════════

  describe('device IP lock', () => {
    const upload = (sn: string) =>
      api()
        .post(`/iclock/cdata?SN=${sn}&table=ATTLOG&Stamp=1`)
        .send('9001\t2026-11-16 08:00:00\t0\t1\t0\t0\n');

    it('a new device pins its first address; another address waits for trust, then the device resends', async () => {
      const device = data<{ id: string; ipLock: string }>(
        await api()
          .post('/attendance/devices')
          .set(admin())
          .send({ serialNumber: 'ZK-PIN', protocol: 'zk_adms' })
          .expect(201),
      );
      expect(device.ipLock).toBe('pinned');

      await upload('ZK-PIN').expect(200);
      const devices = dataSource.getRepository(BiometricDevice);
      const pinnedIp = (await devices.findOneByOrFail({ id: device.id }))
        .ipAddress;
      expect(pinnedIp).toBeTruthy();

      // عنوانه الموثوق صار غيره (تغيّر إنترنت الفرع): يُوقف ولا تُحفظ بصمة
      await devices.update(device.id, { ipAddress: '10.9.9.9' });
      await upload('ZK-PIN').expect(403);
      const blocked = await devices.findOneByOrFail({ id: device.id });
      expect(blocked.blockedIp).toBe(pinnedIp);

      await api()
        .post(`/attendance/devices/${device.id}/trust-ip`)
        .set(admin())
        .expect(201);
      const trusted = await devices.findOneByOrFail({ id: device.id });
      expect(trusted.ipAddress).toBe(pinnedIp);
      expect(trusted.blockedIp).toBeNull();
      expect((await upload('ZK-PIN').expect(200)).text).toBe('OK: 0'); // مكررة
    });

    it('an unpinned device follows its address and only warns', async () => {
      const device = data<{ id: string }>(
        await api()
          .post('/attendance/devices')
          .set(admin())
          .send({ serialNumber: 'ZK-FREE', protocol: 'zk_adms', ipLock: 'off' })
          .expect(201),
      );
      await dataSource
        .getRepository(BiometricDevice)
        .update(device.id, { ipAddress: '10.9.9.9' });
      await upload('ZK-FREE').expect(200);
    });
  });
});
