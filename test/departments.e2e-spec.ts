import { INestApplication, ValidationPipe } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import { App } from 'supertest/types';
import { DataSource } from 'typeorm';
import { AppModule } from '../src/app.module';
import { UserStatus } from '../src/common/enums/user.enums';
import { Branch } from '../src/modules/branches/entities/branch.entity';
import { Department } from '../src/modules/departments/entities/department.entity';
import { Employee } from '../src/modules/employees/entities/employee.entity';
import { User } from '../src/modules/users/entities/user.entity';
import { createTenantFixture, TenantFixture } from './utils/fixtures';
import { truncateAllTables } from './utils/test-database';

interface Overview {
  departmentHeadApproves: boolean;
  departments: {
    id: string;
    name: string;
    color: string | null;
    employeesCount: number;
    withoutManagerCount: number;
    linkedCount: number;
    head: {
      employeeId: string;
      fullName: string;
      canDecide: boolean;
      issue: string | null;
    } | null;
  }[];
}

/**
 * لوحة الأقسام (GET /departments/overview): من يرأس كل قسم وهل يستطيع أن
 * يعتمد فعلاً، ومن في القسم بلا مدير مباشر، وحالة خيار اعتماد رئيس القسم.
 */
describe('Departments overview (e2e)', () => {
  let app: INestApplication<App>;
  let dataSource: DataSource;
  let tenant: TenantFixture;
  let sequence = 0;

  const api = () => request(app.getHttpServer());
  const auth = (token: string) => ({ Authorization: `Bearer ${token}` });

  const overview = async (token: string) =>
    (
      (await api().get('/departments/overview').set(auth(token)).expect(200))
        .body as { data: Overview }
    ).data;

  const byName = (result: Overview, name: string) => {
    const found = result.departments.find((d) => d.name === name);
    if (!found) throw new Error(`القسم ${name} غير موجود في الرد`);
    return found;
  };

  const department = (name: string, managerId: string | null = null) =>
    dataSource
      .getRepository(Department)
      .save({ name, tenantId: tenant.tenantId, managerId });

  /** موظف، وحساب دخول بالحالة المطلوبة (null = بلا حساب) */
  const employee = async (
    options: {
      departmentId?: string;
      managerId?: string | null;
      status?: Employee['status'];
      account?: UserStatus | null;
      branchId?: string;
    } = {},
  ): Promise<Employee> => {
    sequence += 1;
    const user =
      options.account === null
        ? null
        : await dataSource.getRepository(User).save({
            username: `dept-${sequence}`,
            email: `dept-${sequence}-${Date.now()}@test.local`,
            password: 'x',
            tenantId: tenant.tenantId,
            status: options.account ?? UserStatus.ACTIVE,
            isDisclaimerAccepted: true,
          });
    return dataSource.getRepository(Employee).save({
      tenantId: tenant.tenantId,
      fullName: `موظف ${sequence}`,
      employeeCode: `DP${Date.now()}${sequence}`,
      nationalityType: 'saudi',
      status: options.status ?? 'active',
      managerId: options.managerId ?? null,
      departmentId: options.departmentId,
      branchId: options.branchId,
      ...(user ? { user } : {}),
    } as Partial<Employee>);
  };

  const setHead = (departmentId: string, managerId: string) =>
    dataSource.getRepository(Department).update(departmentId, { managerId });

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
      features: ['employees_module'],
    });
  });

  afterAll(async () => {
    await app?.close();
  });

  it('tells which head can decide, and why not', async () => {
    const sales = await department('المبيعات');
    const head = await employee({ departmentId: sales.id });
    await setHead(sales.id, head.id);
    await employee({ departmentId: sales.id, managerId: head.id });
    await employee({ departmentId: sales.id });
    await employee({ departmentId: sales.id, status: 'terminated' });

    const stores = await department('المخازن');
    await setHead(stores.id, (await employee({ account: null })).id);
    const accounts = await department('الحسابات');
    await setHead(
      accounts.id,
      (await employee({ account: UserStatus.SUSPENDED })).id,
    );
    const maintenance = await department('الصيانة');
    await setHead(
      maintenance.id,
      (await employee({ status: 'terminated' })).id,
    );
    await department('الجودة');

    const result = await overview(tenant.adminToken);

    expect(result.departmentHeadApproves).toBe(false);
    expect(byName(result, 'المبيعات')).toMatchObject({
      // المنتهية خدمته خارج العدّ، لكنه ما زال مربوطاً بالقسم
      employeesCount: 3,
      // الرئيس نفسه بلا مدير لكنه لا يُحسب
      withoutManagerCount: 1,
      linkedCount: 4,
      head: { employeeId: head.id, canDecide: true, issue: null },
    });
    expect(byName(result, 'المخازن').head).toMatchObject({
      canDecide: false,
      issue: 'no_account',
    });
    expect(byName(result, 'الحسابات').head).toMatchObject({
      canDecide: false,
      issue: 'account_inactive',
    });
    expect(byName(result, 'الصيانة').head).toMatchObject({
      canDecide: false,
      issue: 'employee_inactive',
    });
    expect(byName(result, 'الجودة')).toMatchObject({
      employeesCount: 0,
      head: null,
    });
  });

  it('shows the company option, and counts within the user branches only', async () => {
    await api()
      .patch('/hr-settings')
      .set(auth(tenant.adminToken))
      .send({ departmentHeadApproves: true })
      .expect(200);
    const [riyadh, jeddah] = await dataSource.getRepository(Branch).save([
      { tenantId: tenant.tenantId, name: 'الرياض' },
      { tenantId: tenant.tenantId, name: 'جدة' },
    ]);
    const sales = await department('المبيعات');
    await employee({ departmentId: sales.id, branchId: riyadh.id });
    await employee({ departmentId: sales.id, branchId: jeddah.id });
    await employee({ departmentId: sales.id, branchId: jeddah.id });

    const restricted = await tenant.tokenWith(
      ['view_departments'],
      [riyadh.id],
    );
    const result = await overview(restricted);

    expect(result.departmentHeadApproves).toBe(true);
    expect(byName(result, 'المبيعات')).toMatchObject({
      employeesCount: 1,
      withoutManagerCount: 1,
    });
    expect(
      byName(await overview(tenant.adminToken), 'المبيعات').employeesCount,
    ).toBe(3);
  });

  it('is private to its company and needs the view permission', async () => {
    await department('المبيعات');
    const other = await createTenantFixture(dataSource, {
      features: ['employees_module'],
    });

    expect((await overview(other.adminToken)).departments).toEqual([]);
    await api()
      .get('/departments/overview')
      .set(auth(await tenant.tokenWith(['view_employees'])))
      .expect(403);
  });

  it('saves a color on create and rename, and refuses a bad one', async () => {
    const created = (
      await api()
        .post('/departments')
        .set(auth(tenant.adminToken))
        .send({ name: 'التسويق', color: '#336699' })
        .expect(201)
    ).body as { data: { id: string; color: string } };
    expect(created.data.color).toBe('#336699');

    await api()
      .patch(`/departments/${created.data.id}`)
      .set(auth(tenant.adminToken))
      .send({ name: 'التسويق الرقمي', color: null })
      .expect(200);
    expect(
      byName(await overview(tenant.adminToken), 'التسويق الرقمي').color,
    ).toBeNull();

    await api()
      .post('/departments')
      .set(auth(tenant.adminToken))
      .send({ name: 'المشتريات', color: 'blue' })
      .expect(400);
  });
});
