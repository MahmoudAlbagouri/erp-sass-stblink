import { INestApplication, ValidationPipe } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import { App } from 'supertest/types';
import { DataSource } from 'typeorm';
import { AppModule } from '../src/app.module';
import { PERMS } from '../src/common/constants/permissions';
import { Employee } from '../src/modules/employees/entities/employee.entity';
import {
  LeaveRequest,
  LeaveStatus,
  LeaveType,
} from '../src/modules/leaves/entities/leave-request.entity';
import { Role } from '../src/modules/roles/entities/role.entity';
import {
  createRole,
  createTenantFixture,
  createUserToken,
  ensurePermissions,
  TenantFixture,
} from './utils/fixtures';
import { leaveRow } from './utils/leaves';
import { truncateAllTables } from './utils/test-database';

/**
 * نطاق رؤية الموظفين على الدور: «كل الموظفين» (الافتراضي) أو «فريقه فقط».
 * الفريق = كل من تحته بكل المستويات + نفسه (+ من ينوب عنه، ورئيس القسم إن
 * فعّلته الشركة). القوائم مقيّدة، والسجل خارج الفريق 404، وإجراءات الشركة
 * كلها 403، وتغيير المدير يسري من الطلب التالي.
 *
 * الشجرة: M ← A ← B، وX خارجها.
 */
describe('Team data scope (e2e)', () => {
  let app: INestApplication<App>;
  let dataSource: DataSource;
  let tenant: TenantFixture;
  let sequence = 0;

  let m: Employee;
  let a: Employee;
  let b: Employee;
  let x: Employee;
  /** توكن M بدور «فريقه فقط» */
  let teamToken: string;

  const api = () => request(app.getHttpServer());
  const auth = (token: string) => ({ Authorization: `Bearer ${token}` });
  const admin = () => auth(tenant.adminToken);
  const data = <T>(res: request.Response): T => (res.body as { data: T }).data;
  /** صفوف قائمة: مصفوفة مباشرة أو صفحة ‎{ data: [...] }‎ */
  const rowsOf = <T>(res: request.Response): T[] => {
    const body = data<T[] | { data: T[] }>(res);
    return Array.isArray(body) ? body : body.data;
  };
  const idsOf = (rows: { id: string }[]) => rows.map((r) => r.id).sort();
  const sorted = (...list: Employee[]) => list.map((e) => e.id).sort();

  const VIEW: string[] = [
    PERMS.EMPLOYEE_VIEW.name,
    PERMS.EMPLOYEE_CREATE.name,
    PERMS.LEAVE_VIEW.name,
    PERMS.LEAVE_APPROVE.name,
    PERMS.ORG_CHART_VIEW.name,
    PERMS.PAYROLL_VIEW.name,
    PERMS.HR_SETTINGS_MANAGE.name,
  ];

  const hire = async (extra: Partial<Employee> = {}) => {
    sequence += 1;
    return dataSource.getRepository(Employee).save({
      tenantId: tenant.tenantId,
      fullName: `موظف ${sequence}`,
      employeeCode: `TS${sequence}`,
      nationalityType: 'saudi',
      status: 'active',
      ...extra,
    } as Partial<Employee>);
  };

  /** حساب دخول بدور بهذه الصلاحيات والنطاق، مربوط بملف الموظف إن وُجد */
  const loginAs = async (
    employee: Employee | null,
    dataScope: 'all' | 'team',
    permissions = VIEW,
  ): Promise<string> => {
    const role = await createRole(dataSource, tenant.tenantId, permissions);
    await dataSource.getRepository(Role).update({ id: role.id }, { dataScope });
    const { userId, token } = await createUserToken(dataSource, {
      tenantId: tenant.tenantId,
      roleId: role.id,
    });
    if (employee) {
      await dataSource
        .getRepository(Employee)
        .update({ id: employee.id }, { user: { id: userId } });
    }
    return token;
  };

  const pendingLeave = (employee: Employee) =>
    dataSource.getRepository(LeaveRequest).save(
      leaveRow({
        employeeId: employee.id,
        tenantId: tenant.tenantId,
        type: LeaveType.ANNUAL,
        status: LeaveStatus.PENDING,
        startDate: new Date('2027-03-01'),
        endDate: new Date('2027-03-02'),
      }),
    );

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
      features: ['employees_module', 'leaves_module', 'payroll_module'],
    });
    m = await hire();
    a = await hire({ managerId: m.id });
    b = await hire({ managerId: a.id });
    x = await hire();
    teamToken = await loginAs(m, 'team');
  });

  afterAll(async () => {
    await app.close();
  });

  it('roles carry the scope: default all, team saved and returned, /auth/me shows it', async () => {
    const permissionIds = (
      await ensurePermissions(dataSource, [PERMS.EMPLOYEE_VIEW.name])
    ).map((p) => p.id);
    const plain = data<Role>(
      await api()
        .post('/roles')
        .set(admin())
        .send({ name: 'موظفون', permissionIds })
        .expect(201),
    );
    expect(plain.dataScope).toBe('all');

    const scoped = data<Role>(
      await api()
        .post('/roles')
        .set(admin())
        .send({ name: 'مدير فريق', permissionIds, dataScope: 'team' })
        .expect(201),
    );
    expect(scoped.dataScope).toBe('team');
    await api()
      .post('/roles')
      .set(admin())
      .send({ name: 'خطأ', permissionIds, dataScope: 'branch' })
      .expect(400);

    const me = data<{ dataScope: string }>(
      await api().get('/auth/me').set(auth(teamToken)).expect(200),
    );
    expect(me.dataScope).toBe('team');
    const allMe = data<{ dataScope: string }>(
      await api()
        .get('/auth/me')
        .set(auth(await loginAs(x, 'all')))
        .expect(200),
    );
    expect(allMe.dataScope).toBe('all');
  });

  it('employees: lists show himself and everyone under him; outsiders are 404', async () => {
    const list = rowsOf<Employee>(
      await api().get('/employees').set(auth(teamToken)).expect(200),
    );
    expect(idsOf(list)).toEqual(sorted(m, a, b));

    const filtered = rowsOf<Employee>(
      await api().get('/employees/filter').set(auth(teamToken)).expect(200),
    );
    expect(idsOf(filtered)).toEqual(sorted(m, a, b));

    await api().get(`/employees/${b.id}`).set(auth(teamToken)).expect(200);
    await api().get(`/employees/${x.id}`).set(auth(teamToken)).expect(404);
    // أي مسار يحمل معرّف موظف خارج الفريق: غير موجود
    await api()
      .get(`/leaves/balances/${x.id}`)
      .set(auth(teamToken))
      .expect(404);
    // ولا يضع موظفاً من فريقه تحت مدير من خارجه
    await api()
      .patch(`/employees/${b.id}`)
      .set(
        auth(
          await loginAs(null, 'team', [...VIEW, PERMS.EMPLOYEE_UPDATE.name]),
        ),
      )
      .send({ managerId: x.id })
      .expect(404);
  });

  it('the default scope (all) is unchanged', async () => {
    const token = await loginAs(x, 'all');
    const list = rowsOf<Employee>(
      await api().get('/employees').set(auth(token)).expect(200),
    );
    expect(idsOf(list)).toEqual(sorted(m, a, b, x));
    await api().get(`/employees/${m.id}`).set(auth(token)).expect(200);
  });

  it('leaves and the requests center: only the team, and an outsider request is 404', async () => {
    const bLeave = await pendingLeave(b);
    const xLeave = await pendingLeave(x);

    const leaves = rowsOf<LeaveRequest>(
      await api().get('/leaves').set(auth(teamToken)).expect(200),
    );
    expect(leaves.map((l) => l.id)).toEqual([bLeave.id]);

    const center = rowsOf<{ id: string }>(
      await api().get('/requests').set(auth(teamToken)).expect(200),
    );
    expect(center.map((r) => r.id)).toContain(bLeave.id);
    expect(center.map((r) => r.id)).not.toContain(xLeave.id);

    await api()
      .get(`/leaves/${xLeave.id}/export/pdf`)
      .set(auth(teamToken))
      .expect((res) => expect([403, 404]).toContain(res.status));
    await api()
      .patch(`/leaves/${xLeave.id}/status`)
      .set(auth(teamToken))
      .send({ status: 'approved' })
      .expect(404);
  });

  it('org chart and dashboard: his subtree and his team numbers', async () => {
    const chart = data<{ nodes: { id: string }[] }>(
      await api().get('/org-chart').set(auth(teamToken)).expect(200),
    );
    expect(idsOf(chart.nodes)).toEqual(sorted(m, a, b));

    await pendingLeave(b);
    await pendingLeave(x);
    const overview = data<{
      hr: {
        employees: { active: number };
        pending: { leaves: number };
        payroll: unknown;
      } | null;
    }>(await api().get('/dashboard/overview').set(auth(teamToken)).expect(200));
    expect(overview.hr).not.toBeNull();
    expect(overview.hr!.employees.active).toBe(3);
    expect(overview.hr!.pending.leaves).toBe(1);
    // المسير للشركة كلها: لا يظهر لنطاق الفريق
    expect(overview.hr!.payroll).toBeNull();
  });

  it('company-wide actions are 403 even with the permission', async () => {
    const forbidden = (res: request.Response) => {
      expect(res.status).toBe(403);
      expect(JSON.stringify(res.body)).toContain('فريقه فقط');
    };
    await api().get('/payroll').set(auth(teamToken)).expect(forbidden);
    await api()
      .patch('/hr-settings')
      .set(auth(teamToken))
      .send({ departmentHeadApproves: true })
      .expect(forbidden);
    await api()
      .post('/employees')
      .set(auth(teamToken))
      .send({ fullName: 'جديد' })
      .expect(forbidden);
    // القراءة اللازمة للنماذج تبقى متاحة
    await api().get('/hr-settings').set(auth(teamToken)).expect(200);
  });

  it('a manager change takes effect on the next request', async () => {
    await api().get(`/employees/${x.id}`).set(auth(teamToken)).expect(404);
    await api()
      .patch(`/employees/${x.id}`)
      .set(admin())
      .send({ managerId: b.id })
      .expect(200);
    await api().get(`/employees/${x.id}`).set(auth(teamToken)).expect(200);

    await api()
      .patch(`/employees/${a.id}`)
      .set(admin())
      .send({ managerId: null })
      .expect(200);
    // انفصل A ومعه B وX: يبقى M وحده
    const list = rowsOf<Employee>(
      await api().get('/employees').set(auth(teamToken)).expect(200),
    );
    expect(idsOf(list)).toEqual(sorted(m));
  });

  it('a team-scoped account without an employee file sees nobody', async () => {
    const token = await loginAs(null, 'team');
    const list = rowsOf<Employee>(
      await api().get('/employees').set(auth(token)).expect(200),
    );
    expect(list).toEqual([]);
    await api().get(`/employees/${m.id}`).set(auth(token)).expect(404);
  });
});
