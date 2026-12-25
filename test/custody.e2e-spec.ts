import { INestApplication, ValidationPipe } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import { App } from 'supertest/types';
import { DataSource } from 'typeorm';
import { AppModule } from '../src/app.module';
import { PERMS } from '../src/common/constants/permissions';
import { Branch } from '../src/modules/branches/entities/branch.entity';
import {
  Deduction,
  DeductionStatus,
} from '../src/modules/deduction/entities/deduction.entity';
import { Employee } from '../src/modules/employees/entities/employee.entity';
import {
  createRole,
  createTenantFixture,
  createUserToken,
  TenantFixture,
} from './utils/fixtures';
import { truncateAllTables } from './utils/test-database';

interface CustodyView {
  id: string;
  employeeId: string;
  status: string;
  name: string;
  issuedOn: string;
  acknowledgedAt: string | null;
  returnCondition: string | null;
  lossReason: string | null;
  chargeAmount: number | null;
  deductionId: string | null;
  overdue: boolean;
  employee: { id: string; fullName: string } | null;
}

const DAY_MS = 86_400_000;
// الشركة بلا منطقة = الرياض (UTC+3): الفرق لا يغيّر أياماً بعيدة عن الحد
const dayKey = (offset = 0) =>
  new Date(Date.now() + offset * DAY_MS).toISOString().slice(0, 10);

/**
 * عهد الموظفين: التسليم وإقرار الموظف، التعديل والحذف قبل الإقرار، الاسترجاع
 * بالتلف مع تحميله خصماً معلّقاً، الفقد وسببه، إخلاء الطرف، الصلاحيات والفروع.
 */
describe('Employee custody (e2e)', () => {
  let app: INestApplication<App>;
  let dataSource: DataSource;
  let tenant: TenantFixture;
  let sequence = 0;
  const api = () => request(app.getHttpServer());
  const admin = () => ({ Authorization: `Bearer ${tenant.adminToken}` });
  const auth = (token: string) => ({ Authorization: `Bearer ${token}` });
  const data = <T>(res: request.Response): T => (res.body as { data: T }).data;

  const hire = async (branchId?: string) => {
    sequence += 1;
    return dataSource.getRepository(Employee).save({
      tenantId: tenant.tenantId,
      fullName: `موظف ${sequence}`,
      employeeCode: `CU${sequence}`,
      nationalityType: 'saudi',
      status: 'active',
      branchId: branchId ?? null,
    } as Partial<Employee>);
  };

  /** حساب دخول للموظف (بلا صلاحيات: العهد لنفسه لا تحتاج صلاحية) */
  const loginOf = async (employee: Employee): Promise<string> => {
    const role = await createRole(dataSource, tenant.tenantId, []);
    const { userId, token } = await createUserToken(dataSource, {
      tenantId: tenant.tenantId,
      roleId: role.id,
    });
    await dataSource
      .getRepository(Employee)
      .update({ id: employee.id }, { user: { id: userId } });
    return token;
  };

  const issue = (body: Record<string, unknown>, token = tenant.adminToken) =>
    api().post('/custody').set(auth(token)).send(body);

  const list = async (query = '') =>
    data<CustodyView[]>(
      await api().get(`/custody${query}`).set(admin()).expect(200),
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
      features: ['employees_module'],
    });
  });

  afterAll(async () => {
    await app?.close();
  });

  it('issues custody, the employee sees and acknowledges it once, and acknowledged facts are locked', async () => {
    const employee = await hire();
    const token = await loginOf(employee);

    await issue({
      employeeId: employee.id,
      category: 'laptop',
      name: 'حاسب',
      issuedOn: dayKey(5),
    }).expect(400);
    const laptop = data<CustodyView>(
      await issue({
        employeeId: employee.id,
        category: 'laptop',
        name: 'حاسب Dell 5440',
        serialNumber: 'SN-1',
        value: 4500,
        issuedOn: dayKey(-30),
        expectedReturnOn: dayKey(-2),
      }).expect(201),
    );
    expect(laptop).toMatchObject({
      status: 'issued',
      acknowledgedAt: null,
      overdue: true,
      employee: { id: employee.id },
    });

    const mine = data<CustodyView[]>(
      await api().get('/custody/me').set(auth(token)).expect(200),
    );
    expect(mine.map((c) => c.id)).toEqual([laptop.id]);

    const acknowledged = data<CustodyView>(
      await api()
        .post(`/custody/me/${laptop.id}/acknowledge`)
        .set(auth(token))
        .expect(201),
    );
    expect(acknowledged.acknowledgedAt).not.toBeNull();
    // مرة واحدة: إعادة الإقرار لا تغيّر وقته
    const again = data<CustodyView>(
      await api()
        .post(`/custody/me/${laptop.id}/acknowledge`)
        .set(auth(token))
        .expect(201),
    );
    expect(again.acknowledgedAt).toBe(acknowledged.acknowledgedAt);

    // موظف آخر لا يقرّ بعهدة غيره
    const other = await loginOf(await hire());
    await api()
      .post(`/custody/me/${laptop.id}/acknowledge`)
      .set(auth(other))
      .expect(404);

    // بعد الإقرار: يوم التسليم لا يتغير، والوصف يتغير، والحذف مرفوض
    await api()
      .patch(`/custody/${laptop.id}`)
      .set(admin())
      .send({ issuedOn: dayKey(-20) })
      .expect(409);
    const renamed = data<CustodyView>(
      await api()
        .patch(`/custody/${laptop.id}`)
        .set(admin())
        .send({ name: 'حاسب Dell Latitude 5440', expectedReturnOn: null })
        .expect(200),
    );
    expect(renamed).toMatchObject({
      name: 'حاسب Dell Latitude 5440',
      overdue: false,
    });
    await api().delete(`/custody/${laptop.id}`).set(admin()).expect(409);

    // قبل الإقرار: سُجّلت خطأً فتُحذف
    const wrong = data<CustodyView>(
      await issue({
        employeeId: employee.id,
        category: 'keys',
        name: 'مفتاح المخزن',
      }).expect(201),
    );
    await api().delete(`/custody/${wrong.id}`).set(admin()).expect(200);
    expect((await list()).map((c) => c.id)).toEqual([laptop.id]);
    expect((await list('?search=latitude')).map((c) => c.id)).toEqual([
      laptop.id,
    ]);
    expect(await list('?search=nothing')).toEqual([]);
  });

  it('returns damaged custody with a pending deduction, records a loss with its reason, and clearance follows', async () => {
    const employee = await hire();
    const phone = data<CustodyView>(
      await issue({
        employeeId: employee.id,
        category: 'phone',
        name: 'جوال',
        value: 900,
        issuedOn: dayKey(-60),
      }).expect(201),
    );
    const card = data<CustodyView>(
      await issue({
        employeeId: employee.id,
        category: 'access_card',
        name: 'بطاقة الدخول',
        issuedOn: dayKey(-10),
      }).expect(201),
    );

    // يوم الإغلاق لا يسبق التسليم ولا يكون في المستقبل
    await api()
      .post(`/custody/${card.id}/return`)
      .set(admin())
      .send({ condition: 'good', closedOn: dayKey(-11) })
      .expect(400);
    await api()
      .post(`/custody/${card.id}/return`)
      .set(admin())
      .send({ condition: 'good', closedOn: dayKey(3) })
      .expect(400);

    const returned = data<CustodyView>(
      await api()
        .post(`/custody/${phone.id}/return`)
        .set(admin())
        .send({
          condition: 'damaged',
          chargeAmount: 300,
          chargeInstallments: 3,
          note: 'شاشة مكسورة',
        })
        .expect(201),
    );
    expect(returned).toMatchObject({
      status: 'returned',
      returnCondition: 'damaged',
      chargeAmount: 300,
    });
    const deduction = await dataSource
      .getRepository(Deduction)
      .findOneByOrFail({ id: returned.deductionId! });
    expect(deduction).toMatchObject({
      employeeId: employee.id,
      status: DeductionStatus.PENDING,
      installmentsCount: 3,
    });
    expect(Number(deduction.totalAmount)).toBe(300);
    expect(deduction.name).toContain('جوال');

    // أُغلقت: لا استرجاع ثانٍ ولا تحميل مرتين
    await api()
      .post(`/custody/${phone.id}/return`)
      .set(admin())
      .send({ condition: 'good', chargeAmount: 100 })
      .expect(409);
    expect(await dataSource.getRepository(Deduction).count()).toBe(1);

    // إخلاء الطرف: العهدة الباقية تمنع اكتماله
    await api()
      .post(`/employees/${employee.id}/terminate`)
      .set(admin())
      .send({ lastWorkingDay: dayKey(0), reason: 'resignation' })
      .expect(201);
    const custodyItem = async () =>
      data<{ items: { key: string; done: boolean; detail: string | null }[] }>(
        await api()
          .get(`/employees/${employee.id}/offboarding`)
          .set(admin())
          .expect(200),
      ).items.find((i) => i.key === 'custody');
    expect(await custodyItem()).toMatchObject({ done: false });

    // منتهي الخدمة لا يتسلم عهدة جديدة
    await issue({
      employeeId: employee.id,
      category: 'tools',
      name: 'عدة',
    }).expect(400);

    const lost = data<CustodyView>(
      await api()
        .post(`/custody/${card.id}/lost`)
        .set(admin())
        .send({ reason: 'not_returned' })
        .expect(201),
    );
    expect(lost).toMatchObject({
      status: 'lost',
      lossReason: 'not_returned',
      deductionId: null,
    });
    expect(await custodyItem()).toMatchObject({ done: true });
    expect((await list('?status=lost')).map((c) => c.id)).toEqual([card.id]);
  });

  it('needs its permissions and stays inside the user branches', async () => {
    const north = await dataSource
      .getRepository(Branch)
      .save({ tenantId: tenant.tenantId, name: 'الشمال' });
    const south = await dataSource
      .getRepository(Branch)
      .save({ tenantId: tenant.tenantId, name: 'الجنوب' });
    const inNorth = await hire(north.id);
    const inSouth = await hire(south.id);
    const southItem = data<CustodyView>(
      await issue({
        employeeId: inSouth.id,
        category: 'vehicle',
        name: 'سيارة',
      }).expect(201),
    );
    await issue({
      employeeId: inNorth.id,
      category: 'uniform',
      name: 'زي',
    }).expect(201);

    const nobody = await tenant.tokenWith([PERMS.EMPLOYEE_VIEW.name]);
    await api().get('/custody').set(auth(nobody)).expect(403);

    const viewer = await tenant.tokenWith([PERMS.CUSTODY_VIEW.name]);
    expect(
      data<CustodyView[]>(
        await api().get('/custody').set(auth(viewer)).expect(200),
      ),
    ).toHaveLength(2);
    await issue(
      { employeeId: inNorth.id, category: 'sim', name: 'شريحة' },
      viewer,
    ).expect(403);

    const northManager = await tenant.tokenWith(
      [PERMS.CUSTODY_VIEW.name, PERMS.CUSTODY_MANAGE.name],
      [north.id],
    );
    const seen = data<CustodyView[]>(
      await api().get('/custody').set(auth(northManager)).expect(200),
    );
    expect(seen.map((c) => c.employeeId)).toEqual([inNorth.id]);
    await api()
      .post(`/custody/${southItem.id}/return`)
      .set(auth(northManager))
      .send({ condition: 'good' })
      .expect(404);
    await issue(
      { employeeId: inSouth.id, category: 'sim', name: 'شريحة' },
      northManager,
    ).expect(404);
  });
});
