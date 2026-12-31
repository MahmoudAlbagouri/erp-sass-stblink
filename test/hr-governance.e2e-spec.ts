import { INestApplication, ValidationPipe } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import * as argon2 from 'argon2';
import request from 'supertest';
import { App } from 'supertest/types';
import { DataSource } from 'typeorm';
import { AppModule } from '../src/app.module';
import { PERMS } from '../src/common/constants/permissions';
import { Advance } from '../src/modules/advances/entities/advance.entity';
import { PermissionDelegation } from '../src/modules/approvals/entities/permission-delegation.entity';
import {
  AttendanceLog,
  PunchType,
} from '../src/modules/attendance/entities/attendance-log.entity';
import { AuditLog } from '../src/modules/audit/entities/audit-log.entity';
import { Bonus } from '../src/modules/bonuses/entities/bonus.entity';
import {
  Contract,
  ContractType,
} from '../src/modules/contracts/entities/contract.entity';
import { Deduction } from '../src/modules/deduction/entities/deduction.entity';
import { Department } from '../src/modules/departments/entities/department.entity';
import { Employee } from '../src/modules/employees/entities/employee.entity';
import { StoredFile } from '../src/modules/files/entities/stored-file.entity';
import { LeaveRequest } from '../src/modules/leaves/entities/leave-request.entity';
import { Loan } from '../src/modules/loans/entities/loan.entity';
import { AttendanceLateScanner } from '../src/modules/notifications/scanners/attendance-late.scanner';
import { PayrollItem } from '../src/modules/payroll/entities/payroll-item.entity';
import { DirectPayoutsCron } from '../src/modules/payroll/payouts.module';
import {
  Permission,
  PermissionScope,
} from '../src/modules/permissions/entities/permission.entity';
import { Role } from '../src/modules/roles/entities/role.entity';
import { Salary } from '../src/modules/salaries/entities/salary.entity';
import { Shift } from '../src/modules/shifts/entities/shift.entity';
import { Tenant } from '../src/modules/tenants/entities/tenant.entity';
import { User } from '../src/modules/users/entities/user.entity';
import { UserStatus } from '../src/common/enums/user.enums';
import {
  createTenantFixture,
  sessionTokenFor,
  TenantFixture,
} from './utils/fixtures';
import { truncateAllTables } from './utils/test-database';

/**
 * حوكمة الموارد البشرية: الهيكل التنظيمي، مسار الاعتماد، البديل وصلاحياته،
 * التأمينات، حد الخصم، سقف القرض، مهلة الطلبات، الصرف المباشر، التدقيق، ومرفقات
 * الطلبات والرسائل.
 */
describe('HR governance (e2e)', () => {
  let app: INestApplication<App>;
  let dataSource: DataSource;
  let tenant: TenantFixture;

  const PASSWORD = 'Secret#123';
  let passwordHash: string;

  const api = () => request(app.getHttpServer());
  const auth = (token: string) => ({ Authorization: `Bearer ${token}` });
  const data = <T>(res: request.Response): T => (res.body as { data: T }).data;
  const message = (res: request.Response): string =>
    String((res.body as { message: unknown }).message);

  const DAY = 86_400_000;
  const dayKey = (offset: number) =>
    new Date(Date.now() + offset * DAY).toISOString().slice(0, 10);

  let sequence = 0;

  interface Person {
    employee: Employee;
    user: User;
    token: string;
  }

  /** جلسة حقيقية للمستخدم: السيرفر يقرأ دوره وموظفه من القاعدة */
  const tokenOf = async (user: User): Promise<string> =>
    (await sessionTokenFor(dataSource, user.id, { tenantId: tenant.tenantId }))
      .token;

  const permissionsNamed = async (names: string[]): Promise<Permission[]> => {
    const repo = dataSource.getRepository(Permission);
    const result: Permission[] = [];
    for (const name of names) {
      result.push(
        (await repo.findOneBy({ name })) ??
          (await repo.save({
            name,
            displayNameAr: name,
            scope: PermissionScope.TENANT,
          })),
      );
    }
    return result;
  };

  /** موظف بعقد وراتب، وحساب بدور يحمل صلاحياته */
  const person = async (
    options: {
      name?: string;
      permissions?: string[];
      managerId?: string | null;
      departmentId?: string;
      hiredDaysAgo?: number;
      salary?: Partial<Salary> | null;
      employee?: Partial<Employee>;
    } = {},
  ): Promise<Person> => {
    sequence += 1;
    const permissions = options.permissions ?? [];
    const role = await dataSource.getRepository(Role).save({
      name: `دور ${sequence}`,
      scope: PermissionScope.TENANT,
      tenantId: tenant.tenantId,
      permissions: await permissionsNamed(permissions),
    });
    const user = await dataSource.getRepository(User).save({
      username: `user-${sequence}`,
      email: `user-${sequence}-${Date.now()}@test.local`,
      password: passwordHash,
      tenantId: tenant.tenantId,
      roleId: role.id,
      status: UserStatus.ACTIVE,
      isDisclaimerAccepted: true,
    });
    const employee = await dataSource.getRepository(Employee).save({
      tenantId: tenant.tenantId,
      fullName: options.name ?? `موظف ${sequence}`,
      employeeCode: `HR${Date.now()}${sequence}`,
      nationalityType: 'saudi',
      status: 'active',
      managerId: options.managerId ?? null,
      departmentId: options.departmentId,
      user,
      ...options.employee,
    } as Partial<Employee>);
    await dataSource.getRepository(Contract).save({
      employeeId: employee.id,
      tenantId: tenant.tenantId,
      contractType: ContractType.PERMANENT,
      startDate: new Date(dayKey(-(options.hiredDaysAgo ?? 800))),
      annualLeaveDays: 30,
    });
    if (options.salary !== null) {
      await dataSource.getRepository(Salary).save({
        employeeId: employee.id,
        tenantId: tenant.tenantId,
        basicSalary: 8000,
        housingAllowance: 2000,
        transportAllowance: 0,
        otherAllowances: 0,
        totalSalary: 10_000,
        ...options.salary,
      });
    }
    return { employee, user, token: await tokenOf(user) };
  };

  const storedFile = (category: 'request' | 'message') =>
    dataSource.getRepository(StoredFile).save({
      tenantId: tenant.tenantId,
      category,
      storageKey: `${tenant.tenantId}/${category}/${Date.now()}.pdf`,
      originalName: 'تقرير.pdf',
      mimeType: 'application/pdf',
      size: 1000,
      uploadedById: null,
    });

  const settings = (body: Record<string, unknown>) =>
    api()
      .patch('/hr-settings')
      .set(auth(tenant.adminToken))
      .send(body)
      .expect(200);

  const requestLeave = (
    token: string,
    body: Record<string, unknown> = {},
    expected = 201,
  ) =>
    api()
      .post('/leaves/my-leaves')
      .set(auth(token))
      .send({
        startDate: dayKey(10),
        endDate: dayKey(12),
        type: 'unpaid',
        ...body,
      })
      .expect(expected);

  interface Detail {
    status: string;
    steps: {
      kind: string;
      status: string;
      approverName: string | null;
      decidedByName: string | null;
      capacity: string | null;
      onBehalfOf: string | null;
    }[];
    decision: { allowed: boolean; capacity: string | null };
    attachments: { id: string; url: string }[];
    substitute: { fullName: string; mode: string } | null;
  }

  const detail = async (token: string, type: string, id: string) =>
    data<Detail>(
      await api().get(`/requests/${type}/${id}`).set(auth(token)).expect(200),
    );

  /** مدير الشركة مستخدم حقيقي في الـ fixture (يصرف ويعتمد بمفتاح أجنبي) */
  const saveAdmin = (): Promise<void> => Promise.resolve();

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
    passwordHash = await argon2.hash(PASSWORD);
  });

  afterAll(async () => {
    await app.close();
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
        'leaves_module',
        'advances_module',
        'loans_module',
        'resignations_module',
        'bonuses_module',
        'deductions_module',
        'settlements_module',
        'payroll_module',
        'attendance_module',
        'accounting_module',
      ],
    });
    // أيام الاختبار UTC: «اليوم» عند الشركة هو نفسه مهما كانت ساعة التشغيل
    await dataSource
      .getRepository(Tenant)
      .update(tenant.tenantId, { timezone: 'Etc/UTC' });
  });

  // ═══════════════════ الهيكل التنظيمي ═══════════════════

  describe('org chart', () => {
    interface Chart {
      nodes: {
        id: string;
        managerId: string | null;
        hireDate: string;
        email: string | null;
        attendance: { status: string } | null;
        leave: { current: boolean; substituteName: string | null } | null;
        headOf: string[];
      }[];
      departments: { id: string; color: string | null; employees: number }[];
    }
    const chart = async (token = tenant.adminToken) =>
      data<Chart>(await api().get('/org-chart').set(auth(token)).expect(200));

    it('returns every employee with manager, contact and today attendance', async () => {
      const boss = await person({ name: 'المدير' });
      const worker = await person({ managerId: boss.employee.id });

      const { nodes } = await chart();
      const node = nodes.find((n) => n.id === worker.employee.id)!;
      expect(node.managerId).toBe(boss.employee.id);
      expect(node.email).toBe(worker.user.email);
      expect(node.hireDate).toBe(dayKey(-800));
      // بلا وردية ولا بصمة: غائب أو يوم راحة، لكنها حالة معروفة
      expect(node.attendance?.status).toBeDefined();
    });

    it('moves employees, refuses a loop, and needs the manage permission', async () => {
      const boss = await person();
      const middle = await person({ managerId: boss.employee.id });
      const worker = await person();
      const viewer = await person({
        permissions: [PERMS.ORG_CHART_VIEW.name],
      });

      const move = (token: string, id: string, managerId: string | null) =>
        api()
          .patch('/org-chart/move')
          .set(auth(token))
          .send({ employeeIds: [id], managerId });

      await move(viewer.token, worker.employee.id, boss.employee.id).expect(
        403,
      );
      await move(
        tenant.adminToken,
        worker.employee.id,
        middle.employee.id,
      ).expect(200);
      // المدير الأعلى تحت موظفه: حلقة
      const loop = await move(
        tenant.adminToken,
        boss.employee.id,
        worker.employee.id,
      ).expect(400);
      expect(message(loop)).toContain('يعمل تحت هذا الموظف');
      await move(tenant.adminToken, boss.employee.id, boss.employee.id).expect(
        400,
      );

      // من ملف الموظف نفسه: القاعدة نفسها
      await api()
        .patch(`/employees/${boss.employee.id}`)
        .set(auth(tenant.adminToken))
        .send({ managerId: worker.employee.id })
        .expect(400);

      const nodes = (await chart(viewer.token)).nodes;
      expect(nodes.find((n) => n.id === worker.employee.id)?.managerId).toBe(
        middle.employee.id,
      );
    });

    it('keeps the team of a terminated manager under the nearest manager above', async () => {
      const top = await person();
      const mid = await person({ managerId: top.employee.id });
      const worker = await person({
        permissions: [PERMS.LEAVE_REQUEST_SELF.name],
        managerId: mid.employee.id,
      });
      await dataSource.query(
        `UPDATE employees SET status = 'terminated' WHERE id = $1`,
        [mid.employee.id],
      );
      const result = await chart();
      expect(result.nodes.some((n) => n.id === mid.employee.id)).toBe(false);
      expect(
        result.nodes.find((n) => n.id === worker.employee.id)?.managerId,
      ).toBe(top.employee.id);
      // وطلبه يصعد لمن فوقه
      const id = data<{ id: string }>(await requestLeave(worker.token)).id;
      const inbox = data<{ data: { id: string }[] }>(
        await api().get('/requests/inbox').set(auth(top.token)).expect(200),
      );
      expect(inbox.data.map((r) => r.id)).toEqual([id]);
    });

    it('assigns members to their department head automatically', async () => {
      const department = await dataSource
        .getRepository(Department)
        .save({ name: 'المبيعات', tenantId: tenant.tenantId });
      const head = await person({ departmentId: department.id });
      const a = await person({ departmentId: department.id });
      const b = await person({ departmentId: department.id });
      const other = await person();
      await dataSource
        .getRepository(Employee)
        .update(b.employee.id, { managerId: other.employee.id });

      await api()
        .patch(`/org-chart/departments/${department.id}`)
        .set(auth(tenant.adminToken))
        .send({ managerId: head.employee.id, color: '#336699' })
        .expect(200);
      const preview = data<{ employeeId: string }[]>(
        await api()
          .post('/org-chart/auto-assign/preview')
          .set(auth(tenant.adminToken))
          .send({})
          .expect(201),
      );
      // من له مدير باليد لا يُمسّ
      expect(preview.map((p) => p.employeeId)).toEqual([a.employee.id]);
      await api()
        .post('/org-chart/auto-assign')
        .set(auth(tenant.adminToken))
        .send({})
        .expect(201);

      const result = await chart();
      expect(result.nodes.find((n) => n.id === a.employee.id)?.managerId).toBe(
        head.employee.id,
      );
      expect(
        result.nodes.find((n) => n.id === head.employee.id)?.headOf,
      ).toEqual(['المبيعات']);
      expect(result.departments[0].color).toBe('#336699');
    });
  });

  // ═══════════════════ مهلة الطلبات ═══════════════════

  describe('request eligibility after hiring', () => {
    const self = [PERMS.LEAVE_REQUEST_SELF.name];

    it('blocks requests for 5 days by default, not after', async () => {
      const fresh = await person({ permissions: self, hiredDaysAgo: 2 });
      const res = await requestLeave(fresh.token, {}, 400);
      expect(message(res)).toContain(dayKey(3));

      const old = await person({ permissions: self, hiredDaysAgo: 5 });
      await requestLeave(old.token);

      const rule = data<{ eligible: boolean; availableFrom: string }>(
        await api()
          .get('/requests/eligibility')
          .set(auth(fresh.token))
          .expect(200),
      );
      expect(rule).toMatchObject({
        eligible: false,
        availableFrom: dayKey(3),
      });
    });

    it('follows the period set on the employee, and lets HR request on behalf', async () => {
      const anytime = await person({
        permissions: self,
        hiredDaysAgo: 0,
        employee: { requestEligibilityDays: 0 },
      });
      await requestLeave(anytime.token);

      const long = await person({
        permissions: self,
        hiredDaysAgo: 20,
        employee: { requestEligibilityDays: 90 },
      });
      await requestLeave(long.token, {}, 400);
      await api()
        .post(`/leaves/admin/${long.employee.id}`)
        .set(auth(tenant.adminToken))
        .send({ startDate: dayKey(5), endDate: dayKey(6), type: 'unpaid' })
        .expect(201);
    });
  });

  // ═══════════════════ مسار الاعتماد ═══════════════════

  describe('approval by hierarchy', () => {
    const self = [PERMS.LEAVE_REQUEST_SELF.name];

    it('lets the direct manager decide without the permission, and shows who decided', async () => {
      const boss = await person({ name: 'سالم المدير' });
      const worker = await person({
        permissions: self,
        managerId: boss.employee.id,
      });
      const stranger = await person();
      const id = data<{ id: string }>(await requestLeave(worker.token)).id;

      const inbox = data<{ total: number; data: { id: string }[] }>(
        await api().get('/requests/inbox').set(auth(boss.token)).expect(200),
      );
      expect(inbox.data.map((r) => r.id)).toEqual([id]);
      expect(
        data<{ total: number }>(
          await api()
            .get('/requests/inbox')
            .set(auth(stranger.token))
            .expect(200),
        ).total,
      ).toBe(0);
      await api()
        .get(`/requests/leave/${id}`)
        .set(auth(stranger.token))
        .expect(403);
      // صاحب الطلب يرى طلبه ولا يبتّ فيه
      expect((await detail(worker.token, 'leave', id)).decision.allowed).toBe(
        false,
      );
      await api()
        .post(`/requests/leave/${id}/decision`)
        .set(auth(worker.token))
        .send({ status: 'approved' })
        .expect(403);

      await api()
        .post(`/requests/leave/${id}/decision`)
        .set(auth(boss.token))
        .send({ status: 'approved', notes: 'بالتوفيق' })
        .expect(201);

      const view = await detail(worker.token, 'leave', id);
      expect(view.status).toBe('approved');
      expect(view.steps.map((s) => [s.kind, s.status])).toEqual([
        ['submitted', 'done'],
        ['manager', 'approved'],
      ]);
      expect(view.steps[1]).toMatchObject({
        approverName: 'سالم المدير',
        decidedByName: 'سالم المدير',
        capacity: 'manager',
      });
    });

    it('runs manager then permission holder in sequential mode', async () => {
      await settings({ approvalMode: 'sequential', approvalLevels: 1 });
      const boss = await person({ name: 'المدير المباشر' });
      const worker = await person({
        permissions: self,
        managerId: boss.employee.id,
      });
      const hr = await person({
        name: 'شؤون الموظفين',
        permissions: [PERMS.LEAVE_APPROVE.name, PERMS.LEAVE_VIEW.name],
      });
      const id = data<{ id: string }>(await requestLeave(worker.token)).id;
      const hrDecides = () =>
        api()
          .patch(`/leaves/${id}/status`)
          .set(auth(hr.token))
          .send({ status: 'approved' });

      const early = await hrDecides().expect(403);
      expect(message(early)).toContain('المدير المباشر');

      await api()
        .post(`/requests/leave/${id}/decision`)
        .set(auth(boss.token))
        .send({ status: 'approved' })
        .expect(201);
      expect((await detail(worker.token, 'leave', id)).status).toBe('pending');
      // دوره انتهى
      expect((await detail(boss.token, 'leave', id)).decision.allowed).toBe(
        false,
      );

      await hrDecides().expect(200);
      const view = await detail(worker.token, 'leave', id);
      expect(view.status).toBe('approved');
      expect(
        view.steps.map((s) => [s.kind, s.capacity, s.decidedByName]),
      ).toEqual([
        ['submitted', null, worker.employee.fullName],
        ['manager', 'manager', 'المدير المباشر'],
        ['final', 'permission', 'شؤون الموظفين'],
      ]);
    });

    it('keeps old flows working: a permission holder decides alone in single mode', async () => {
      const worker = await person({ permissions: self });
      const hr = await person({ permissions: [PERMS.LEAVE_APPROVE.name] });
      const id = data<{ id: string }>(await requestLeave(worker.token)).id;
      await api()
        .patch(`/leaves/${id}/status`)
        .set(auth(hr.token))
        .send({ status: 'rejected' })
        .expect(200);
      const view = await detail(worker.token, 'leave', id);
      expect(view.status).toBe('rejected');
      expect(view.steps[1]).toMatchObject({
        kind: 'final',
        capacity: 'permission',
      });
    });

    it('stores why a request was rejected from the fixed list, and drops it on approval', async () => {
      const boss = await person();
      const worker = await person({
        permissions: self,
        managerId: boss.employee.id,
      });
      const first = data<{ id: string }>(await requestLeave(worker.token)).id;
      const decide = (id: string, body: object) =>
        api()
          .post(`/requests/leave/${id}/decision`)
          .set(auth(boss.token))
          .send(body);

      await decide(first, {
        status: 'rejected',
        reasonCode: 'nonsense',
      }).expect(400);
      await decide(first, {
        status: 'rejected',
        reasonCode: 'coverage',
        notes: 'لا أحد مكانه',
      }).expect(201);
      const [row] = await dataSource.query<{ reasonCode: string }[]>(
        `SELECT "reasonCode" FROM request_approvals
          WHERE "requestId" = $1 AND kind = 'manager'`,
        [first],
      );
      expect(row.reasonCode).toBe('coverage');

      const second = data<{ id: string }>(await requestLeave(worker.token)).id;
      await decide(second, { status: 'approved', reasonCode: 'budget' }).expect(
        201,
      );
      const view = await detail(worker.token, 'leave', second);
      expect(view.steps[1]).toMatchObject({
        status: 'approved',
        reasonCode: null,
      });
    });

    // جولات: ترتيب الأحداث يتغيّر كل مرة، وجولة واحدة قد تنجح بالحظ
    it('records one decision only when people decide at the same moment', async () => {
      const boss = await person();
      const hr = await person({ permissions: [PERMS.LEAVE_APPROVE.name] });
      const worker = await person({
        permissions: self,
        managerId: boss.employee.id,
      });
      for (let round = 0; round < 8; round++) {
        const id = data<{ id: string }>(
          await requestLeave(worker.token, {
            startDate: dayKey(10 + round * 5),
            endDate: dayKey(12 + round * 5),
          }),
        ).id;
        const results = await Promise.all([
          api()
            .patch(`/leaves/${id}/status`)
            .set(auth(boss.token))
            .send({ status: 'approved' }),
          api()
            .patch(`/leaves/${id}/status`)
            .set(auth(hr.token))
            .send({ status: 'rejected' }),
          api()
            .post(`/requests/leave/${id}/decision`)
            .set(auth(boss.token))
            .send({ status: 'approved' }),
        ]);
        const statuses = results.map((r) => r.status);
        expect(statuses.filter((code) => code >= 500)).toEqual([]);
        const view = await detail(worker.token, 'leave', id);
        const decided = view.steps.filter((x) => x.kind !== 'submitted');
        // اعتماد ثم إلغاؤه انتقال مشروع (قرار ثانٍ بعد الأول)؛ غيره قرار واحد
        const reopened =
          decided.length === 2 &&
          decided[0].status === 'approved' &&
          decided[1].status === 'rejected';
        expect(decided.length === 1 || reopened).toBe(true);
        expect(view.status).toBe(decided.at(-1)!.status);
        expect(statuses.filter((code) => code < 300)).toHaveLength(
          decided.length,
        );
      }
    });

    it('never both withdraws and approves a resignation', async () => {
      const boss = await person();
      for (let round = 0; round < 5; round++) {
        const worker = await person({
          permissions: [PERMS.RESIGNATION_REQUEST_SELF.name],
          managerId: boss.employee.id,
        });
        const id = data<{ id: string }>(
          await api()
            .post('/resignations/my-request')
            .set(auth(worker.token))
            .send({
              lastWorkingDay: dayKey(60),
              reason: 'انتقال إلى مدينة أخرى مع الأسرة',
            })
            .expect(201),
        ).id;
        const results = await Promise.all([
          api()
            .post('/resignations/my-request/cancel')
            .set(auth(worker.token))
            .send({}),
          api()
            .post(`/requests/resignation/${id}/decision`)
            .set(auth(boss.token))
            .send({ status: 'approved' }),
        ]);
        expect(results.filter((r) => r.status < 300)).toHaveLength(1);
        expect(results.filter((r) => r.status >= 500)).toHaveLength(0);
        const { status } = await detail(worker.token, 'resignation', id);
        expect(status).toBe(results[0].status < 300 ? 'cancelled' : 'approved');
      }
    });
  });

  // ═══════════════════ مدير القسم ═══════════════════

  describe('department head approves his department (company option)', () => {
    const self = [PERMS.LEAVE_REQUEST_SELF.name];

    const department = async (name: string, managerId: string) =>
      dataSource
        .getRepository(Department)
        .save({ name, tenantId: tenant.tenantId, managerId });

    const inboxIds = async (token: string) =>
      data<{ data: { id: string }[] }>(
        await api().get('/requests/inbox').set(auth(token)).expect(200),
      ).data.map((r) => r.id);

    it('gives a department head nothing while the option is off', async () => {
      const head = await person({ name: 'مدير المبيعات' });
      const sales = await department('المبيعات', head.employee.id);
      const worker = await person({
        permissions: self,
        departmentId: sales.id,
      });
      const id = data<{ id: string }>(await requestLeave(worker.token)).id;

      expect(await inboxIds(head.token)).toEqual([]);
      await api()
        .get(`/requests/leave/${id}`)
        .set(auth(head.token))
        .expect(403);
    });

    it('lets him see and decide requests from his department only', async () => {
      await settings({ departmentHeadApproves: true });
      const head = await person({ name: 'مدير المبيعات' });
      const sales = await department('المبيعات', head.employee.id);
      const other = await person({ name: 'مدير المالية' });
      const finance = await department('المالية', other.employee.id);
      // بلا مدير في الهيكل: الطلب يصل مدير قسمه
      const worker = await person({
        permissions: self,
        departmentId: sales.id,
      });
      const outsider = await person({
        permissions: self,
        departmentId: finance.id,
      });
      const id = data<{ id: string }>(await requestLeave(worker.token)).id;
      const foreign = data<{ id: string }>(
        await requestLeave(outsider.token),
      ).id;

      const steps = (await detail(worker.token, 'leave', id)).steps;
      expect(steps.find((s) => s.kind === 'manager')?.approverName).toBe(
        'مدير المبيعات',
      );
      expect(await inboxIds(head.token)).toEqual([id]);
      // قسمه فقط
      await api()
        .get(`/requests/leave/${foreign}`)
        .set(auth(head.token))
        .expect(403);
      await api()
        .post(`/requests/leave/${foreign}/decision`)
        .set(auth(head.token))
        .send({ status: 'approved' })
        .expect(403);

      const view = await detail(head.token, 'leave', id);
      expect(view.decision).toMatchObject({
        allowed: true,
        capacity: 'department_head',
      });
      expect(
        data<{ team: number }>(
          await api().get('/requests/counts').set(auth(head.token)).expect(200),
        ).team,
      ).toBe(1);

      await api()
        .post(`/requests/leave/${id}/decision`)
        .set(auth(head.token))
        .send({ status: 'approved' })
        .expect(201);
      const done = await detail(worker.token, 'leave', id);
      expect(done.status).toBe('approved');
      expect(done.steps.find((s) => s.status === 'approved')?.capacity).toBe(
        'department_head',
      );
    });

    it('clears the manager stage above a team lead, leaving the final approval (sequential)', async () => {
      await settings({
        departmentHeadApproves: true,
        approvalMode: 'sequential',
        approvalLevels: 1,
      });
      const head = await person({ name: 'مدير المبيعات' });
      const sales = await department('المبيعات', head.employee.id);
      const lead = await person({
        name: 'قائد الفريق',
        departmentId: sales.id,
      });
      const worker = await person({
        permissions: self,
        departmentId: sales.id,
        managerId: lead.employee.id,
      });
      const id = data<{ id: string }>(await requestLeave(worker.token)).id;
      expect(
        (await detail(worker.token, 'leave', id)).steps.map((s) => s.kind),
      ).toEqual(['submitted', 'manager', 'final']);

      await api()
        .post(`/requests/leave/${id}/decision`)
        .set(auth(head.token))
        .send({ status: 'approved' })
        .expect(201);

      const view = await detail(worker.token, 'leave', id);
      expect(view.status).toBe('pending');
      expect(view.steps.map((s) => [s.kind, s.status])).toEqual([
        ['submitted', 'done'],
        ['manager', 'approved'],
        ['final', 'pending'],
      ]);
      // مرحلة المدير انتهت: لا يبتّ مرتين في نفس الطلب
      expect((await detail(head.token, 'leave', id)).decision.allowed).toBe(
        false,
      );
    });
  });

  // ═══════════════════ المرفقات والبديل ═══════════════════

  describe('leave attachments and substitute', () => {
    const self = [PERMS.LEAVE_REQUEST_SELF.name];
    const login = async (p: Person) => {
      const res = await api()
        .post('/auth/login')
        .send({ email: p.user.email, password: PASSWORD })
        .expect(201);
      const token = data<{ accessToken: string }>(res).accessToken;
      const payload = JSON.parse(
        Buffer.from(token.split('.')[1], 'base64url').toString(),
      ) as { role: { permissions: { name: string }[] } | null };
      return payload.role?.permissions.map((p) => p.name) ?? [];
    };

    it('stores attachments of the company only and returns signed links', async () => {
      const worker = await person({ permissions: self });
      const file = await storedFile('request');
      const id = data<{ id: string }>(
        await requestLeave(worker.token, { attachmentFileIds: [file.id] }),
      ).id;
      const view = await detail(worker.token, 'leave', id);
      expect(view.attachments).toHaveLength(1);
      expect(view.attachments[0].url).toContain(`/files/${file.id}/`);

      const other = await createTenantFixture(dataSource, {});
      const foreign = await dataSource.getRepository(StoredFile).save({
        tenantId: other.tenantId,
        category: 'request',
        storageKey: 'x/y.pdf',
        originalName: 'y.pdf',
        mimeType: 'application/pdf',
        size: 1,
        uploadedById: null,
      });
      await requestLeave(
        worker.token,
        {
          attachmentFileIds: [foreign.id],
          startDate: dayKey(20),
          endDate: dayKey(21),
        },
        400,
      );
    });

    it('gives the substitute the same permissions during the leave only', async () => {
      const worker = await person({
        permissions: [...self, PERMS.SALES_VIEW.name],
      });
      const stand = await person({ permissions: [PERMS.PRODUCT_VIEW.name] });

      const approve = async (from: number, to: number) => {
        const id = data<{ id: string }>(
          await requestLeave(worker.token, {
            startDate: dayKey(from),
            endDate: dayKey(to),
          }),
        ).id;
        await api()
          .patch(`/leaves/${id}/status`)
          .set(auth(tenant.adminToken))
          .send({
            status: 'approved',
            substitute: { employeeId: stand.employee.id, mode: 'same' },
          })
          .expect(200);
        return id;
      };

      // إجازة قادمة: لا شيء بعد
      await approve(20, 22);
      expect(await login(stand)).not.toContain(PERMS.SALES_VIEW.name);

      const current = await approve(-1, 2);
      const now = await login(stand);
      expect(now).toEqual(
        expect.arrayContaining([
          PERMS.SALES_VIEW.name,
          PERMS.PRODUCT_VIEW.name,
        ]),
      );
      expect(
        (await detail(worker.token, 'leave', current)).substitute,
      ).toMatchObject({ fullName: stand.employee.fullName, mode: 'same' });

      // إلغاء الاعتماد يلغي التفويض
      await api()
        .patch(`/leaves/${current}/status`)
        .set(auth(tenant.adminToken))
        .send({ status: 'rejected' })
        .expect(200);
      expect(await login(stand)).not.toContain(PERMS.SALES_VIEW.name);
    });

    it('grants a custom list, never what neither the grantor nor the absentee holds', async () => {
      const hr = await person({
        permissions: [PERMS.LEAVE_APPROVE.name, PERMS.LEAVE_VIEW.name],
      });
      const worker = await person({
        permissions: [...self, PERMS.SALES_VIEW.name],
      });
      const stand = await person();
      const id = data<{ id: string }>(
        await requestLeave(worker.token, {
          startDate: dayKey(0),
          endDate: dayKey(2),
        }),
      ).id;
      const approve = (substitute: Record<string, unknown>) =>
        api()
          .patch(`/leaves/${id}/status`)
          .set(auth(hr.token))
          .send({ status: 'approved', substitute });

      await permissionsNamed([PERMS.USER_DELETE.name]);
      await approve({
        employeeId: stand.employee.id,
        mode: 'custom',
        permissions: [PERMS.USER_DELETE.name],
      }).expect(403);
      // لنفسه ما لا يملك: لا
      await approve({ employeeId: hr.employee.id, mode: 'same' }).expect(403);
      await approve({
        employeeId: stand.employee.id,
        mode: 'custom',
        permissions: [PERMS.SALES_VIEW.name],
      }).expect(200);

      expect(await login(stand)).toContain(PERMS.SALES_VIEW.name);
      const options = data<{
        candidates: { id: string; onLeave: boolean }[];
        permissions: { name: string; held: boolean }[];
      }>(
        await api()
          .get(
            `/delegations/substitutes/${stand.employee.id}?from=${dayKey(1)}&to=${dayKey(1)}`,
          )
          .set(auth(hr.token))
          .expect(200),
      );
      expect(
        options.candidates.find((c) => c.id === worker.employee.id)?.onLeave,
      ).toBe(true);

      const delegation = await dataSource
        .getRepository(PermissionDelegation)
        .findOneByOrFail({ toEmployeeId: stand.employee.id });
      await api()
        .delete(`/delegations/${delegation.id}`)
        .set(auth(hr.token))
        .expect(204);
      expect(await login(stand)).not.toContain(PERMS.SALES_VIEW.name);
    });

    it('lets the substitute of an absent manager decide for the team', async () => {
      const boss = await person({ name: 'المدير الغائب', permissions: self });
      const stand = await person({ name: 'نائب المدير' });
      const worker = await person({
        permissions: self,
        managerId: boss.employee.id,
      });
      const bossLeave = data<{ id: string }>(
        await requestLeave(boss.token, {
          startDate: dayKey(0),
          endDate: dayKey(3),
        }),
      ).id;
      await api()
        .patch(`/leaves/${bossLeave}/status`)
        .set(auth(tenant.adminToken))
        .send({
          status: 'approved',
          substitute: { employeeId: stand.employee.id, mode: 'none' },
        })
        .expect(200);

      const id = data<{ id: string }>(await requestLeave(worker.token)).id;
      // من له القرار له اختيار البديل (كانت شاشته ترد 403)، ومن ليس له: لا
      const options = (token: string) =>
        api()
          .get(
            `/delegations/substitutes/${worker.employee.id}?from=${dayKey(0)}&to=${dayKey(1)}`,
          )
          .set(auth(token));
      await options(stand.token).expect(200);
      await options((await person()).token).expect(403);

      await api()
        .post(`/requests/leave/${id}/decision`)
        .set(auth(stand.token))
        .send({ status: 'approved' })
        .expect(201);
      const view = await detail(worker.token, 'leave', id);
      expect(view.steps[1]).toMatchObject({
        capacity: 'substitute',
        decidedByName: 'نائب المدير',
        onBehalfOf: 'المدير الغائب',
      });
    });

    it('accepts a substitute when HR registers the leave', async () => {
      const worker = await person();
      const stand = await person();
      const id = data<{ id: string }>(
        await api()
          .post(`/leaves/admin/${worker.employee.id}`)
          .set(auth(tenant.adminToken))
          .send({
            startDate: dayKey(0),
            endDate: dayKey(1),
            type: 'unpaid',
            substitute: { employeeId: stand.employee.id, mode: 'none' },
          })
          .expect(201),
      ).id;
      await api()
        .patch(`/leaves/${id}/status`)
        .set(auth(tenant.adminToken))
        .send({ status: 'approved' })
        .expect(200);
      const saved = await dataSource
        .getRepository(LeaveRequest)
        .findOneByOrFail({ id });
      expect(saved.substituteEmployeeId).toBe(stand.employee.id);
    });
  });

  // ═══════════════════ القروض ═══════════════════

  describe('loan limits', () => {
    const perms = [PERMS.LOAN_REQUEST_SELF.name];
    const loan = (totalAmount: number, installmentsCount: number) => ({
      totalAmount,
      installmentsCount,
      startDate: dayKey(1),
    });

    it('never lets a loan exceed the accrued end of service without the permission', async () => {
      // سنتان × نصف راتب 10000 = 10000
      const worker = await person({ permissions: perms, hiredDaysAgo: 731 });
      const limits = data<{ eosAccrued: number; monthlyCap: number }>(
        await api().get('/loans/my-limits').set(auth(worker.token)).expect(200),
      );
      expect(limits.eosAccrued).toBeGreaterThan(9990);
      expect(limits.eosAccrued).toBeLessThan(10_030);
      expect(limits.monthlyCap).toBe(2500);

      const post = (token: string, body: Record<string, unknown>) =>
        api().post('/loans/my-loans').set(auth(token)).send(body);
      const denied = await post(worker.token, loan(15_000, 12)).expect(403);
      expect(message(denied)).toContain('نهاية الخدمة');

      const id = data<{ id: string }>(
        await post(worker.token, loan(8000, 8)).expect(201),
      ).id;
      // القائم يُحسب: 8000 + 4000 فوق السقف
      await post(worker.token, loan(4000, 8)).expect(403);

      const trusted = await person({
        permissions: [PERMS.LOAN_CREATE_ADMIN.name, PERMS.LOAN_EXCEED_EOS.name],
      });
      const over = data<{ id: string }>(
        await api()
          .post(`/loans/admin/${worker.employee.id}`)
          .set(auth(trusted.token))
          .send(loan(8000, 8))
          .expect(201),
      ).id;
      const saved = await dataSource
        .getRepository(Loan)
        .findOneByOrFail({ id: over });
      expect(saved.exceedsEos).toBe(true);

      // من يعتمد المتجاوز يحتاج صلاحية التجاوز أيضاً
      const approver = await person({ permissions: [PERMS.LOAN_APPROVE.name] });
      await api()
        .patch(`/loans/${over}/status`)
        .set(auth(approver.token))
        .send({ status: 'approved' })
        .expect(403);
      await api()
        .patch(`/loans/${id}/status`)
        .set(auth(approver.token))
        .send({ status: 'rejected' })
        .expect(200);
    });

    it('only notices an installment above the monthly deduction cap', async () => {
      const worker = await person({ permissions: perms, hiredDaysAgo: 3000 });
      const request = async (total: number, count: number) =>
        data<{ notice: string | null }>(
          await api()
            .post('/loans/my-loans')
            .set(auth(worker.token))
            .send(loan(total, count))
            .expect(201),
        ).notice;
      // تنبيه لا يمنع: القرار لصاحب العمل
      expect(await request(9000, 3)).toContain('4 قسطاً');
      await dataSource.query(`DELETE FROM loans WHERE employee_id = $1`, [
        worker.employee.id,
      ]);
      expect(await request(9000, 4)).toBeNull();
      // بقي 250 شهرياً من 2500
      expect(await request(2000, 4)).toContain('المتاح للخصم شهرياً 250.00');

      await settings({ debtDeductionPercent: 40 });
      await api()
        .post('/loans/my-loans')
        .set(auth(worker.token))
        .send(loan(1000, 4))
        .expect(201)
        .expect((res) =>
          expect(data<{ notice: string | null }>(res).notice).toBeNull(),
        );
    });

    it('does not let simultaneous requests share the same room', async () => {
      const worker = await person({ permissions: perms, hiredDaysAgo: 3000 });
      for (let round = 0; round < 4; round++) {
        await dataSource.query(`DELETE FROM loans WHERE employee_id = $1`, [
          worker.employee.id,
        ]);
        const results = await Promise.all(
          [1, 2, 3].map(() =>
            api()
              .post('/loans/my-loans')
              .set(auth(worker.token))
              .send(loan(40_000, 40)),
          ),
        );
        expect(results.map((r) => r.status).sort()).toEqual([201, 403, 403]);
      }
    });
  });

  // ═══════════════════ المسير ═══════════════════

  describe('payroll', () => {
    const now = new Date();
    const month = now.getUTCMonth() + 1;
    const year = now.getUTCFullYear();
    const thisMonth = `${year}-${String(month).padStart(2, '0')}`;
    const firstDay = `${thisMonth}-01`;

    const generate = async () =>
      data<{ id: string }>(
        await api()
          .post(`/payroll/generate/${month}/${year}`)
          .set(auth(tenant.adminToken))
          .expect(201),
      ).id;
    const itemOf = (employeeId: string) =>
      dataSource.getRepository(PayrollItem).findOneByOrFail({ employeeId });
    it('deducts social insurance from basic + housing only, and books it', async () => {
      await saveAdmin();
      await settings({ insuranceEnabled: true });
      const saudi = await person({
        salary: { transportAllowance: 1000, totalSalary: 11_000 },
      });
      const foreigner = await person({
        employee: {
          nationalityType: 'non_saudi' as Employee['nationalityType'],
        },
      });
      const exempt = await person({ salary: { insuranceEnrolled: false } });
      const custom = await person({
        salary: { insuranceEmployeeRate: 10.5, insuranceEmployerRate: 12 },
      });
      await api()
        .post('/accounting/activate')
        .set(auth(tenant.adminToken))
        .send({})
        .expect(201);

      const payrollId = await generate();
      const a = await itemOf(saudi.employee.id);
      // 9.75% و11.75% من 10000 (بلا بدل النقل)
      expect(Number(a.insuranceBase)).toBe(10_000);
      expect(Number(a.insuranceDeduction)).toBe(975);
      expect(Number(a.insuranceEmployer)).toBe(1175);
      expect(Number(a.netSalary)).toBe(10_025);

      const b = await itemOf(foreigner.employee.id);
      expect(Number(b.insuranceDeduction)).toBe(0);
      expect(Number(b.insuranceEmployer)).toBe(200);
      expect(Number((await itemOf(exempt.employee.id)).netSalary)).toBe(10_000);
      const c = await itemOf(custom.employee.id);
      expect(Number(c.insuranceDeduction)).toBe(1050);
      expect(Number(c.insuranceEmployer)).toBe(1200);

      await api()
        .patch(`/payroll/${payrollId}/disburse`)
        .set(auth(tenant.adminToken))
        .expect(200);
      const sync = data<{ failed: number }>(
        await api()
          .post('/accounting/sync')
          .set(auth(tenant.adminToken))
          .send({})
          .expect(200),
      );
      expect(sync.failed).toBe(0);
      const accounts = data<{ id: string; systemKey: string }[]>(
        await api()
          .get('/accounting/accounts')
          .set(auth(tenant.adminToken))
          .expect(200),
      );
      const closing = async (key: string) =>
        data<{ closing: number }>(
          await api()
            .get(
              `/accounting/reports/ledger?accountId=${accounts.find((x) => x.systemKey === key)!.id}&from=2000-01-01&to=2099-12-31`,
            )
            .set(auth(tenant.adminToken))
            .expect(200),
        ).closing;
      // حصة المنشأة مصروف، والمستحق للتأمينات الحصتان معاً
      expect(await closing('social_insurance_expense')).toBe(2575);
      // (دائن: الكشف يعرض مدين − دائن)
      expect(await closing('social_insurance_payable')).toBe(-4600);
    });

    it('applies the insurance base limits', async () => {
      await settings({
        insuranceEnabled: true,
        insuranceMode: 'custom',
        insuranceBase: 'basic_housing',
        insuranceMaxBase: 5000,
        citizenEmployeeRate: 10,
      });
      const worker = await person();
      await generate();
      const item = await itemOf(worker.employee.id);
      expect(Number(item.insuranceBase)).toBe(5000);
      expect(Number(item.insuranceDeduction)).toBe(500);
    });

    it('caps loans and advances at 25% and carries the rest to the next payroll', async () => {
      await saveAdmin();
      const worker = await person();
      const loans = dataSource.getRepository(Loan);
      const loan = await loans.save({
        tenantId: tenant.tenantId,
        employeeId: worker.employee.id,
        totalAmount: 6000,
        installmentsCount: 4,
        monthlyInstallment: 1500,
        startDate: new Date(firstDay),
        status: 'approved' as Loan['status'],
      });
      const advance = await dataSource.getRepository(Advance).save({
        tenantId: tenant.tenantId,
        employeeId: worker.employee.id,
        amount: 4000,
        repaymentDate: new Date(firstDay),
        status: 'approved' as Advance['status'],
        reason: '',
      });

      const payrollId = await generate();
      const item = await itemOf(worker.employee.id);
      // 25% من 10000 = 2500: القسط 1500، ومن السلفة 1000، ويُرحَّل 3000
      expect(Number(item.loanDeduction)).toBe(1500);
      expect(Number(item.advanceDeduction)).toBe(1000);
      expect(Number(item.deferredDebt)).toBe(3000);
      expect(Number(item.netSalary)).toBe(7500);
      expect(item.notes).toContain('رُحّل 3000.00');

      await api()
        .patch(`/payroll/${payrollId}/disburse`)
        .set(auth(tenant.adminToken))
        .expect(200);
      const paidLoan = await loans.findOneByOrFail({ id: loan.id });
      expect(Number(paidLoan.paidAmount)).toBe(1500);
      expect(paidLoan.paidInstallments).toBe(1);
      const carried = await dataSource
        .getRepository(Advance)
        .findOneByOrFail({ id: advance.id });
      expect(Number(carried.repaidAmount)).toBe(1000);
      expect(carried.status).toBe('approved');
      const next =
        month === 12
          ? `${year + 1}-01`
          : `${year}-${String(month + 1).padStart(2, '0')}`;
      expect(String(carried.carriedTo).slice(0, 10)).toBe(`${next}-01`);
    });

    it('pays a direct bonus on its day with its entry, and leaves a note in the payroll', async () => {
      await saveAdmin();
      await api()
        .post('/accounting/activate')
        .set(auth(tenant.adminToken))
        .send({})
        .expect(201);
      const worker = await person();
      const today = dayKey(0);
      const bonus = data<{ id: string; isDisbursed: boolean }>(
        await api()
          .post('/bonuses')
          .set(auth(tenant.adminToken))
          .send({
            employeeId: worker.employee.id,
            amount: 750,
            payoutDate: today,
            status: 'approved',
            payoutMethod: 'direct',
            payoutPaymentMethod: 'bank_transfer',
          })
          .expect(201),
      );
      expect(bonus.isDisbursed).toBe(true);
      await api()
        .post('/bonuses')
        .set(auth(tenant.adminToken))
        .send({
          employeeId: worker.employee.id,
          amount: 200,
          payoutDate: today,
          status: 'approved',
        })
        .expect(201);
      const fine = data<{ id: string; status: string }>(
        await api()
          .post('/deductions')
          .set(auth(tenant.adminToken))
          .send({
            employeeId: worker.employee.id,
            name: 'تلف عهدة',
            totalAmount: 100,
            startDate: today,
            installmentsCount: 1,
            status: 'active',
            payoutMethod: 'direct',
          })
          .expect(201),
      );
      expect(fine.status).toBe('completed');

      await generate();
      const item = await itemOf(worker.employee.id);
      expect(Number(item.bonusesAmount)).toBe(950);
      expect(Number(item.prepaidBonuses)).toBe(750);
      expect(Number(item.otherDeductions)).toBe(0);
      expect(Number(item.netSalary)).toBe(10_200);
      expect(item.notes).toContain('مكافأة 750.00 صُرفت مباشرة');
      expect(item.notes).toContain('تحويل بنكي');
      expect(item.notes).toContain('خصم «تلف عهدة» 100.00 حُصّل مباشرة');

      const sync = data<{ posted: number; failed: number }>(
        await api()
          .post('/accounting/sync')
          .set(auth(tenant.adminToken))
          .send({})
          .expect(200),
      );
      expect(sync).toMatchObject({ posted: 2, failed: 0 });

      // صُرفت: لا تُعدَّل ولا تُحذف
      await api()
        .patch(`/bonuses/${bonus.id}`)
        .set(auth(tenant.adminToken))
        .send({ amount: 10 })
        .expect(400);
      await api()
        .delete(`/bonuses/${bonus.id}`)
        .set(auth(tenant.adminToken))
        .expect(400);
    });

    it('schedules a future direct payout and pays it on its date', async () => {
      await saveAdmin();
      const worker = await person();
      const bonus = data<{ id: string; isDisbursed: boolean }>(
        await api()
          .post('/bonuses')
          .set(auth(tenant.adminToken))
          .send({
            employeeId: worker.employee.id,
            amount: 300,
            payoutDate: dayKey(3),
            status: 'approved',
            payoutMethod: 'direct',
          })
          .expect(201),
      );
      expect(bonus.isDisbursed).toBe(false);
      const cron = app.get(DirectPayoutsCron);
      expect(await cron.run()).toBe(0);

      const bonuses = dataSource.getRepository(Bonus);
      await bonuses.update(bonus.id, { payoutDate: new Date(dayKey(0)) });
      expect(await cron.run()).toBe(1);
      expect(
        (await bonuses.findOneByOrFail({ id: bonus.id })).isDisbursed,
      ).toBe(true);
      expect(await cron.run()).toBe(0);
    });

    it('pays an end of service directly and never again with the payroll', async () => {
      await saveAdmin();
      const worker = await person();
      const eos = data<{ id: string; isDisbursed: boolean; eosAmount: number }>(
        await api()
          .post('/eos')
          .set(auth(tenant.adminToken))
          .send({
            employeeId: worker.employee.id,
            terminationDate: dayKey(0),
            payoutDate: dayKey(0),
            reason: 'انتهاء عقد',
            payoutMethod: 'direct',
          })
          .expect(201),
      );
      expect(eos.isDisbursed).toBe(true);
      await api()
        .patch(`/eos/${eos.id}/disburse`)
        .set(auth(tenant.adminToken))
        .send({})
        .expect(400);
      await generate();
      const item = await itemOf(worker.employee.id);
      expect(Number(item.eosAmount)).toBe(Number(eos.eosAmount));
      expect(Number(item.prepaidEos)).toBe(Number(eos.eosAmount));
      expect(Number(item.netSalary)).toBe(10_000);
    });

    it('never deducts a pending or cancelled deduction', async () => {
      const worker = await person();
      await dataSource.getRepository(Deduction).save({
        tenantId: tenant.tenantId,
        employeeId: worker.employee.id,
        name: 'معلّق',
        totalAmount: 500,
        monthlyAmount: 500,
        installmentsCount: 1,
        startDate: new Date(firstDay),
        status: 'pending' as Deduction['status'],
      });
      await generate();
      expect(Number((await itemOf(worker.employee.id)).otherDeductions)).toBe(
        0,
      );
    });
  });

  // ═══════════════════ التدقيق ═══════════════════

  describe('audit trail', () => {
    it('records who did every change, with before and after', async () => {
      const worker = await person({ name: 'قبل' });
      await api()
        .patch(`/employees/${worker.employee.id}`)
        .set(auth(tenant.adminToken))
        .send({ jobTitle: 'محاسب' })
        .expect(200);

      const trail = data<{
        data: {
          action: string;
          userId: string;
          changes: {
            entity: string;
            fields: { field: string; from: string | null; to: string | null }[];
          }[];
        }[];
      }>(
        await api()
          .get(`/audit/entity/employee/${worker.employee.id}`)
          .set(auth(tenant.adminToken))
          .expect(200),
      ).data;
      expect(trail).toHaveLength(1);
      expect(trail[0].action).toBe('update');
      expect(trail[0].userId).toBeTruthy();
      expect(
        trail[0].changes
          .find((c) => c.entity === 'employee')
          ?.fields.find((f) => f.field === 'jobTitle'),
      ).toMatchObject({ from: null, to: 'محاسب' });
    });

    it('links a request to its employee, marks decisions, and hides secrets', async () => {
      const boss = await person({ name: 'المدير' });
      const worker = await person({
        permissions: [PERMS.LEAVE_REQUEST_SELF.name],
        managerId: boss.employee.id,
      });
      const id = data<{ id: string }>(await requestLeave(worker.token)).id;
      await api()
        .post(`/requests/leave/${id}/decision`)
        .set(auth(boss.token))
        .send({ status: 'approved' })
        .expect(201);

      const logs = await dataSource.getRepository(AuditLog).find({
        where: { tenantId: tenant.tenantId },
        order: { createdAt: 'DESC' },
      });
      const decision = logs.find((l) => l.module === 'requests')!;
      expect(decision).toMatchObject({
        action: 'approve',
        userName: 'المدير',
        entityId: id,
      });
      expect(decision.targets).toEqual(
        expect.arrayContaining([
          `leave:${id}`,
          `employee:${worker.employee.id}`,
        ]),
      );

      await api()
        .patch(`/users/${worker.user.id}`)
        .set(auth(tenant.adminToken))
        .send({ password: 'NewSecret#999' })
        .expect(200);
      const dump = JSON.stringify(
        await dataSource.getRepository(AuditLog).find(),
      );
      expect(dump).not.toContain('argon2');
      expect(dump).not.toContain('NewSecret');
    });

    it('does not record a failed action, and is private to its company and permission', async () => {
      const worker = await person({
        permissions: [PERMS.LEAVE_REQUEST_SELF.name],
        hiredDaysAgo: 0,
      });
      await requestLeave(worker.token, {}, 400);
      expect(await dataSource.getRepository(AuditLog).count()).toBe(0);

      await api().get('/audit').set(auth(worker.token)).expect(403);
      const other = await createTenantFixture(dataSource, {});
      await settings({ requestEligibilityDays: 3 });
      expect(
        data<{ total: number }>(
          await api().get('/audit').set(auth(tenant.adminToken)).expect(200),
        ).total,
      ).toBe(1);
      expect(
        data<{ total: number }>(
          await api().get('/audit').set(auth(other.adminToken)).expect(200),
        ).total,
      ).toBe(0);
    });
  });

  // ═══════════════════ الإشعارات ═══════════════════

  describe('notifications', () => {
    it('delivers message attachments to recipients with signed links', async () => {
      await saveAdmin();
      const worker = await person({
        permissions: [PERMS.NOTIFICATION_VIEW.name],
      });
      const file = await storedFile('message');
      await api()
        .post('/notifications/messages')
        .set(auth(tenant.adminToken))
        .send({
          title: 'تعميم',
          body: 'راجع المرفق',
          audience: { kind: 'employees', ids: [worker.employee.id] },
          attachmentFileIds: [file.id],
        })
        .expect(201);

      const inbox = data<{
        data: { attachments: { id: string; name: string; url: string }[] }[];
      }>(await api().get('/notifications').set(auth(worker.token)).expect(200));
      const [attachment] = inbox.data[0].attachments;
      expect(attachment).toMatchObject({ id: file.id, name: 'تقرير.pdf' });
      expect(attachment.url).toContain('sig=');
    });

    it('tells the direct manager about a late employee, opening that employee', async () => {
      await dataSource
        .getRepository(Tenant)
        .update(tenant.tenantId, { timezone: 'Etc/UTC' });
      const boss = await person({
        permissions: [PERMS.NOTIFICATION_VIEW.name],
      });
      const shift = await dataSource.getRepository(Shift).save({
        name: 'صباحي',
        startTime: '08:00',
        endTime: '16:00',
        graceMinutes: 10,
        offDays: [],
        tenantId: tenant.tenantId,
      } as unknown as Shift);
      const worker = await person({
        name: 'المتأخر',
        managerId: boss.employee.id,
        employee: { shiftId: shift.id },
      });
      const today = dayKey(0);
      await dataSource.getRepository(AttendanceLog).save({
        tenantId: tenant.tenantId,
        employeeId: worker.employee.id,
        deviceUserId: worker.employee.employeeCode,
        punchTime: new Date(`${today}T08:45:00Z`),
        punchType: PunchType.CHECK_IN,
      } as unknown as AttendanceLog);

      const scanner = app.get(AttendanceLateScanner);
      const at = new Date(`${today}T09:30:00Z`);
      await scanner.scanTenant(tenant.tenantId, at);
      await scanner.scanTenant(tenant.tenantId, at);

      const inbox = data<{
        data: { type: string; title: string; link: string }[];
      }>(await api().get('/notifications').set(auth(boss.token)).expect(200));
      expect(inbox.data).toHaveLength(1);
      expect(inbox.data[0]).toMatchObject({
        type: 'late_arrival',
        link: `/dashboard/employees/${worker.employee.id}?tab=attendance`,
      });
      expect(inbox.data[0].title).toContain('المتأخر');
    });
  });
});
