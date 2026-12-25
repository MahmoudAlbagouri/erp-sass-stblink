import { INestApplication, ValidationPipe } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import { App } from 'supertest/types';
import { DataSource } from 'typeorm';
import { AppModule } from '../src/app.module';
import { UserStatus } from '../src/common/enums/user.enums';
import {
  AttendanceLog,
  PunchType,
  VerifyMode,
} from '../src/modules/attendance/entities/attendance-log.entity';
import {
  BiometricDevice,
  DeviceProtocol,
} from '../src/modules/attendance/entities/biometric-device.entity';
import { DeviceCommand } from '../src/modules/attendance/entities/device-command.entity';
import { Branch } from '../src/modules/branches/entities/branch.entity';
import {
  Contract,
  ContractType,
} from '../src/modules/contracts/entities/contract.entity';
import { Employee } from '../src/modules/employees/entities/employee.entity';
import { OffboardingService } from '../src/modules/offboarding/offboarding.service';
import { PayrollItem } from '../src/modules/payroll/entities/payroll-item.entity';
import {
  ResignationRequest,
  ResignationStatus,
} from '../src/modules/resignations/entities/resignation.entity';
import { SalaryChange } from '../src/modules/salaries/entities/salary-change.entity';
import { Salary } from '../src/modules/salaries/entities/salary.entity';
import { Tenant } from '../src/modules/tenants/entities/tenant.entity';
import { User } from '../src/modules/users/entities/user.entity';
import { createTenantFixture, TenantFixture } from './utils/fixtures';
import { truncateAllTables } from './utils/test-database';

const DAY_MS = 86_400_000;
const dayKey = (offset = 0) =>
  new Date(Date.now() + offset * DAY_MS).toISOString().slice(0, 10);

/**
 * إنهاء الخدمة وجزء الشهر: المسير يصرف عن الأيام التي كان فيها موظفاً، وكل يوم
 * براتب فترته من سجل الراتب؛ والإنهاء يوقف الحساب ويحذف الموظف من أجهزة البصمة.
 * ونطاقات المسير (فرع، نهائي) وتقييد الفروع في الحضور.
 */
describe('Offboarding, proration and payroll scopes (e2e)', () => {
  let app: INestApplication<App>;
  let dataSource: DataSource;
  let tenant: TenantFixture;
  let sequence = 0;
  const api = () => request(app.getHttpServer());
  const admin = () => ({ Authorization: `Bearer ${tenant.adminToken}` });
  const bearer = (token: string) => ({ Authorization: `Bearer ${token}` });
  const data = <T>(res: request.Response): T => (res.body as { data: T }).data;
  const features = [
    'employees_module',
    'contracts_module',
    'payroll_module',
    'attendance_module',
    'biometric_integration',
    'settlements_module',
    'resignations_module',
  ];

  // شهر مضى بثلاثين يوماً (نوفمبر 2026)، فالأرقام لا تتغير بتاريخ التشغيل
  const MONTH = 11;
  const YEAR = 2026;

  const hire = async (
    options: {
      start?: string;
      basic?: number;
      branchId?: string | null;
      withUser?: boolean;
    } = {},
  ) => {
    sequence += 1;
    let user: User | undefined;
    if (options.withUser) {
      user = await dataSource.getRepository(User).save({
        username: `off-${sequence}`,
        email: `off-${sequence}-${Date.now()}@test.local`,
        password: 'x',
        tenantId: tenant.tenantId,
        status: UserStatus.ACTIVE,
        isDisclaimerAccepted: true,
      });
    }
    const employee = await dataSource.getRepository(Employee).save({
      tenantId: tenant.tenantId,
      fullName: `موظف ${sequence}`,
      employeeCode: `OF${Date.now()}${sequence}`,
      nationalityType: 'non_saudi',
      status: 'active',
      branchId: options.branchId ?? null,
      user,
    } as Partial<Employee>);
    await dataSource.getRepository(Contract).save({
      employeeId: employee.id,
      tenantId: tenant.tenantId,
      contractType: ContractType.PERMANENT,
      startDate: new Date(options.start ?? '2024-01-01'),
      annualLeaveDays: 30,
    });
    const basic = options.basic ?? 6000;
    const salary = await dataSource.getRepository(Salary).save({
      employeeId: employee.id,
      tenantId: tenant.tenantId,
      basicSalary: basic,
      housingAllowance: 0,
      transportAllowance: 0,
      otherAllowances: 0,
      totalSalary: basic,
      paymentMethod: 'CASH',
    } as Partial<Salary>);
    return { employee, salary, user };
  };

  const period = (salary: Salary, effectiveFrom: string, basicSalary: number) =>
    dataSource.getRepository(SalaryChange).save({
      tenantId: tenant.tenantId,
      salaryId: salary.id,
      employeeId: salary.employeeId,
      effectiveFrom,
      basicSalary,
      housingAllowance: 0,
      transportAllowance: 0,
      otherAllowances: 0,
      totalSalary: basicSalary,
      reason: 'raise',
    } as Partial<SalaryChange>);

  const generate = (body: Record<string, unknown> = {}, token?: string) =>
    api()
      .post(`/payroll/generate/${MONTH}/${YEAR}`)
      .set(token ? bearer(token) : admin())
      .send(body);
  const itemOf = (employeeId: string) =>
    dataSource.getRepository(PayrollItem).findOneBy({ employeeId });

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
    tenant = await createTenantFixture(dataSource, { features });
    await dataSource
      .getRepository(Tenant)
      .update(tenant.tenantId, { timezone: 'Etc/UTC' });
  });

  afterAll(async () => {
    await app?.close();
  });

  // ═══════════════════ جزء الشهر وسجل الراتب ═══════════════════

  describe('proration', () => {
    it('pays a joiner for his days only, and skips one who joins after the month', async () => {
      const joiner = await hire({ start: '2026-11-11' });
      const later = await hire({ start: '2026-12-05' });
      await generate().expect(201);

      const item = await itemOf(joiner.employee.id);
      // 20 يوماً من 30
      expect(Number(item!.basicSalary)).toBe(4000);
      expect(item!.paidFrom).toBe('2026-11-11');
      expect(item!.paidTo).toBe('2026-11-30');
      expect(item!.paidDays).toBe(20);
      expect(await itemOf(later.employee.id)).toBeNull();
    });

    it('uses the salary in force each day, not the current salary', async () => {
      const raised = await hire();
      await period(raised.salary, '2024-01-01', 6000);
      await period(raised.salary, '2026-11-16', 9000);
      // زيادة بعد الشهر: الراتب الحالي تغيّر ولا يمس نوفمبر
      const current = await hire();
      await period(current.salary, '2024-01-01', 6000);
      await period(current.salary, '2026-12-01', 12_000);
      await dataSource.getRepository(Salary).update(current.salary.id, {
        basicSalary: 12_000,
        totalSalary: 12_000,
      });

      await generate().expect(201);
      const split = await itemOf(raised.employee.id);
      expect(Number(split!.basicSalary)).toBe(7500);
      expect(split!.salaryPieces).toHaveLength(2);
      expect(Number((await itemOf(current.employee.id))!.basicSalary)).toBe(
        6000,
      );
    });

    it('divides by the calendar days when the company chooses it', async () => {
      await api()
        .patch('/hr-settings')
        .set(admin())
        .send({ dayRateDivisor: 'calendar' })
        .expect(200);
      // ديسمبر 31 يوماً... نوفمبر 30: من التحق يوم 21 = 10 من 30
      const joiner = await hire({ start: '2026-11-21' });
      await generate().expect(201);
      expect(Number((await itemOf(joiner.employee.id))!.basicSalary)).toBe(
        2000,
      );
    });
  });

  // ═══════════════════ إنهاء الخدمة ═══════════════════

  describe('termination', () => {
    const terminate = (employeeId: string, body: Record<string, unknown>) =>
      api()
        .post(`/employees/${employeeId}/terminate`)
        .set(admin())
        .send({ reason: 'termination', ...body });

    it('applies a past last working day at once: status, account, devices, and pays until it', async () => {
      const leaver = await hire({ withUser: true });
      const device = await dataSource.getRepository(BiometricDevice).save({
        tenantId: tenant.tenantId,
        serialNumber: `SN${Date.now()}`,
        protocol: DeviceProtocol.ZK_ADMS,
      } as Partial<BiometricDevice>);

      const view = data<{ scheduled: boolean; appliedAt: string | null }>(
        await terminate(leaver.employee.id, {
          lastWorkingDay: '2026-11-10',
        }).expect(201),
      );
      expect(view.scheduled).toBe(false);
      expect(view.appliedAt).not.toBeNull();

      const stored = await dataSource
        .getRepository(Employee)
        .findOneByOrFail({ id: leaver.employee.id });
      expect(stored.status).toBe('terminated');
      expect(
        (
          await dataSource
            .getRepository(User)
            .findOneByOrFail({ id: leaver.user!.id })
        ).status,
      ).toBe(UserStatus.INACTIVE);
      const commands = await dataSource
        .getRepository(DeviceCommand)
        .findBy({ deviceId: device.id });
      expect(commands.map((c) => c.command)).toEqual([
        `DATA DELETE USERINFO PIN=${stored.employeeCode}`,
      ]);

      // نوفمبر: 10 أيام من 30
      await generate().expect(201);
      expect(Number((await itemOf(leaver.employee.id))!.basicSalary)).toBe(
        2000,
      );

      // إخلاء الطرف يقول ما بقي
      const checklist = data<{
        items: { key: string; done: boolean }[];
        cleared: boolean;
      }>(
        await api()
          .get(`/employees/${leaver.employee.id}/offboarding`)
          .set(admin())
          .expect(200),
      );
      expect(checklist.cleared).toBe(false);
      expect(checklist.items.find((i) => i.key === 'account')?.done).toBe(true);
      expect(checklist.items.find((i) => i.key === 'eos')?.done).toBe(false);
    });

    it('schedules a future day, can cancel it, and the hourly job applies it on time', async () => {
      const leaver = await hire({ withUser: true });
      const future = dayKey(5);
      const view = data<{ scheduled: boolean }>(
        await terminate(leaver.employee.id, { lastWorkingDay: future }).expect(
          201,
        ),
      );
      expect(view.scheduled).toBe(true);
      expect(
        (
          await dataSource
            .getRepository(Employee)
            .findOneByOrFail({ id: leaver.employee.id })
        ).status,
      ).toBe('active');

      await api()
        .delete(`/employees/${leaver.employee.id}/terminate`)
        .set(admin())
        .expect(200);
      await terminate(leaver.employee.id, { lastWorkingDay: future }).expect(
        201,
      );

      const job = app.get(OffboardingService);
      expect(await job.applyDue()).toBe(0);
      expect(await job.applyDue(new Date(Date.now() + 6 * DAY_MS))).toBe(1);
      expect(
        (
          await dataSource
            .getRepository(Employee)
            .findOneByOrFail({ id: leaver.employee.id })
        ).status,
      ).toBe('terminated');
    });

    it('refuses writing the terminated status directly, and a day before the hire date', async () => {
      const worker = await hire({ start: '2026-06-01' });
      await api()
        .patch(`/employees/${worker.employee.id}`)
        .set(admin())
        .send({ status: 'terminated' })
        .expect(400);
      await terminate(worker.employee.id, {
        lastWorkingDay: '2026-05-01',
      }).expect(400);
    });

    it('accepting a resignation schedules the termination on its last day', async () => {
      const worker = await hire({ withUser: true });
      const lastDay = dayKey(10);
      const resignation = await dataSource
        .getRepository(ResignationRequest)
        .save({
          tenantId: tenant.tenantId,
          employeeId: worker.employee.id,
          reason: 'ظروف عائلية',
          lastWorkingDay: new Date(lastDay),
          requestDate: new Date(),
          status: ResignationStatus.PENDING,
        } as Partial<ResignationRequest>);
      await api()
        .post(`/resignations/${resignation.id}/decision`)
        .set(admin())
        .send({ newStatus: 'approved' })
        .expect(201);
      const stored = await dataSource
        .getRepository(Employee)
        .findOneByOrFail({ id: worker.employee.id });
      expect(stored.terminationDate).toBe(lastDay);
      expect(stored.terminationReason).toBe('resignation');
      expect(stored.status).toBe('active');
    });
  });

  // ═══════════════════ نطاقات المسير ═══════════════════

  describe('payroll scopes', () => {
    it('a branch payroll, then the company payroll takes the rest — nobody twice', async () => {
      const [a, b] = await dataSource.getRepository(Branch).save([
        { tenantId: tenant.tenantId, name: 'فرع أ' },
        { tenantId: tenant.tenantId, name: 'فرع ب' },
      ] as Partial<Branch>[]);
      const inA = await hire({ branchId: a.id });
      const inB = await hire({ branchId: b.id });

      // المقيَّد بفرع: لا مسير للشركة كلها، ولا لفرع غيره
      const branchToken = await tenant.tokenWith(
        ['generate_payroll', 'view_payroll'],
        [a.id],
      );
      await generate({}, branchToken).expect(403);
      await generate({ branchId: b.id }, branchToken).expect(403);
      await generate({ branchId: a.id }, branchToken).expect(201);
      await generate({ branchId: a.id }, branchToken).expect(400);

      await generate().expect(201);
      const items = await dataSource.getRepository(PayrollItem).find();
      expect(items.map((i) => i.employeeId).sort()).toEqual(
        [inA.employee.id, inB.employee.id].sort(),
      );
      // المقيَّد يرى بنود فرعه فقط
      const visible = data<{ items: { employeeId: string }[] }[]>(
        await api().get('/payroll').set(bearer(branchToken)).expect(200),
      );
      expect(visible).toHaveLength(1);
      expect(visible[0].items.map((i) => i.employeeId)).toEqual([
        inA.employee.id,
      ]);
    });

    it('a final payroll for one employee keeps him out of the month payroll', async () => {
      const leaver = await hire();
      const stays = await hire();
      await generate({ employeeIds: [leaver.employee.id] }).expect(201);
      await generate({ employeeIds: [leaver.employee.id] }).expect(400);
      await generate().expect(201);
      const items = await dataSource.getRepository(PayrollItem).find();
      expect(items).toHaveLength(2);
      expect(
        items.filter((i) => i.employeeId === stays.employee.id),
      ).toHaveLength(1);
    });
  });

  // ═══════════════════ الحضور: الفروع، والإجازة كبصمة ═══════════════════

  describe('attendance', () => {
    it('a branch user cannot read or punch for an employee of another branch', async () => {
      const [a, b] = await dataSource.getRepository(Branch).save([
        { tenantId: tenant.tenantId, name: 'فرع أ' },
        { tenantId: tenant.tenantId, name: 'فرع ب' },
      ] as Partial<Branch>[]);
      const other = await hire({ branchId: b.id });
      const log = await dataSource.getRepository(AttendanceLog).save({
        tenantId: tenant.tenantId,
        employeeId: other.employee.id,
        deviceUserId: other.employee.employeeCode,
        punchTime: new Date(Date.now() - 60_000),
        originalPunchTime: new Date(Date.now() - 60_000),
        punchType: PunchType.CHECK_IN,
        verifyMode: VerifyMode.FINGERPRINT,
      } as Partial<AttendanceLog>);
      const token = await tenant.tokenWith(
        [
          'view_attendance_logs',
          'create_attendance_log',
          'update_attendance_log',
        ],
        [a.id],
      );
      await api()
        .get(`/attendance/logs/employee/${other.employee.id}`)
        .set(bearer(token))
        .expect(404);
      await api()
        .post('/attendance/logs')
        .set(bearer(token))
        .send({
          employeeId: other.employee.id,
          punchTime: new Date(Date.now() - 60_000).toISOString(),
          punchType: 'check_in',
        })
        .expect(404);
      await api()
        .patch(`/attendance/logs/${log.id}`)
        .set(bearer(token))
        .send({ punchTime: new Date(Date.now() - 120_000).toISOString() })
        .expect(404);
    });

    it('a leave is not a punch: it goes through the leaves module', async () => {
      const worker = await hire();
      await api()
        .post('/attendance/logs')
        .set(admin())
        .send({
          employeeId: worker.employee.id,
          punchTime: new Date(Date.now() - 60_000).toISOString(),
          punchType: 'leave',
          leaveReason: 'ظرف',
        })
        .expect(400);
    });

    it('refuses a shift time that is not HH:mm', async () => {
      await api()
        .post('/shifts')
        .set(admin())
        .send({
          name: 'صباحي',
          startTime: '8',
          endTime: '16:00',
          gracePeriod: 15,
        })
        .expect(400);
    });
  });
});
