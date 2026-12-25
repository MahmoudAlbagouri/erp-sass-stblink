import { INestApplication, ValidationPipe } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import { App } from 'supertest/types';
import { DataSource } from 'typeorm';
import { AppModule } from '../src/app.module';
import { PERMS } from '../src/common/constants/permissions';
import { Branch } from '../src/modules/branches/entities/branch.entity';
import {
  Contract,
  ContractType,
} from '../src/modules/contracts/entities/contract.entity';
import { Employee } from '../src/modules/employees/entities/employee.entity';
import { Salary } from '../src/modules/salaries/entities/salary.entity';
import {
  createRole,
  createTenantFixture,
  createUserToken,
  TenantFixture,
} from './utils/fixtures';
import { truncateAllTables } from './utils/test-database';

interface Field {
  label: string;
  value: string | number | null;
  type?: string;
  strong?: boolean;
}
interface Content {
  title: string;
  number: string;
  stamp: string | null;
  meta: Field[];
  sections: (
    | { kind: 'text'; text: string; tone?: string }
    | { kind: 'fields'; title?: string; items: Field[] }
    | { kind: 'signatures'; labels: string[] }
  )[];
}
interface Letter {
  id: string;
  number: string;
  title: string;
  type: string;
  acknowledgedAt: string | null;
  cancelledAt: string | null;
  content: Content;
}

const DAY_MS = 86_400_000;
const dayKey = (offset = 0) =>
  new Date(Date.now() + offset * DAY_MS).toISOString().slice(0, 10);

const texts = (content: Content) =>
  content.sections.flatMap((s) => (s.kind === 'text' ? [s.text] : []));
const fields = (content: Content) =>
  content.sections.flatMap((s) => (s.kind === 'fields' ? s.items : []));
const field = (content: Content, label: string) =>
  fields(content).find((f) => f.label === label)?.value;

/**
 * خطابات الموارد البشرية: المعاينة، الإصدار برقم وحقائق محفوظة، الإنذار وإقراره،
 * الإلغاء، منتهي الخدمة، الصلاحيات والفروع، وخطابات الموظف لنفسه.
 */
describe('HR letters (e2e)', () => {
  let app: INestApplication<App>;
  let dataSource: DataSource;
  let tenant: TenantFixture;
  let sequence = 0;
  const api = () => request(app.getHttpServer());
  const admin = () => ({ Authorization: `Bearer ${tenant.adminToken}` });
  const auth = (token: string) => ({ Authorization: `Bearer ${token}` });
  const data = <T>(res: request.Response): T => (res.body as { data: T }).data;

  const hire = async (
    options: { branchId?: string; salary?: boolean } = {},
  ) => {
    sequence += 1;
    const employee = await dataSource.getRepository(Employee).save({
      tenantId: tenant.tenantId,
      fullName: `موظف ${sequence}`,
      employeeCode: `HL${sequence}`,
      nationalityType: 'saudi',
      nationalId: `10000000${sequence}`.slice(0, 10),
      jobTitle: 'محاسب',
      status: 'active',
      branchId: options.branchId ?? null,
    } as Partial<Employee>);
    await dataSource.getRepository(Contract).save({
      employeeId: employee.id,
      tenantId: tenant.tenantId,
      contractType: ContractType.PERMANENT,
      startDate: new Date('2024-03-01'),
      annualLeaveDays: 30,
    });
    if (options.salary !== false) {
      await dataSource.getRepository(Salary).save({
        employeeId: employee.id,
        tenantId: tenant.tenantId,
        basicSalary: 5000,
        housingAllowance: 1000,
        transportAllowance: 0,
        otherAllowances: 0,
        totalSalary: 6000,
        paymentMethod: 'CASH',
        insuranceEnrolled: false,
      } as Partial<Salary>);
    }
    return employee;
  };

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
    api().post('/hr-letters').set(auth(token)).send(body);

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
      features: ['employees_module', 'contracts_module'],
    });
  });

  afterAll(async () => {
    await app?.close();
  });

  it('previews then issues a numbered salary certificate that keeps its facts', async () => {
    const employee = await hire();
    const token = await loginOf(employee);
    const body = {
      employeeId: employee.id,
      type: 'salary_certificate',
      addressee: 'بنك الاختبار',
    };

    const preview = data<Content>(
      await api()
        .post('/hr-letters/preview')
        .set(admin())
        .send(body)
        .expect(201),
    );
    expect(preview.stamp).toContain('معاينة');
    expect(preview.number).toBe('—');

    const letter = data<Letter>(await issue(body).expect(201));
    expect(letter.number).toBe('HL-000001');
    expect(letter.content.title).toBe('تعريف بالراتب');
    expect(letter.content.stamp).toBeNull();
    expect(letter.content.meta).toContainEqual({
      label: 'الموجّه إليه',
      value: 'بنك الاختبار',
    });
    expect(texts(letter.content)[0]).toContain('منذ 2024/03/01');
    expect(field(letter.content, 'إجمالي الراتب الشهري')).toBe(6000);
    expect(field(letter.content, 'بدل السكن')).toBe(1000);
    // بدل بلا قيمة لا يُطبع
    expect(field(letter.content, 'بدل النقل')).toBeUndefined();
    expect(field(letter.content, 'الجنسية')).toBe('سعودي');

    // الراتب تغيّر بعده: الخطاب يبقى كما صدر
    await dataSource
      .getRepository(Salary)
      .update({ employeeId: employee.id }, { basicSalary: 9000 });
    const again = data<Letter>(
      await api().get(`/hr-letters/${letter.id}`).set(admin()).expect(200),
    );
    expect(field(again.content, 'إجمالي الراتب الشهري')).toBe(6000);

    const second = data<Letter>(
      await issue({
        employeeId: employee.id,
        type: 'employment_certificate',
      }).expect(201),
    );
    expect(second.number).toBe('HL-000002');
    expect(second.content.meta).toContainEqual({
      label: 'الموجّه إليه',
      value: 'إلى من يهمه الأمر',
    });
    expect(field(second.content, 'إجمالي الراتب الشهري')).toBeUndefined();

    const salaryOnly = data<Letter[]>(
      await api()
        .get('/hr-letters?type=salary_certificate')
        .set(admin())
        .expect(200),
    );
    expect(salaryOnly.map((l) => l.id)).toEqual([letter.id]);

    // الموظف يرى خطاباته ويطبعها
    const mine = data<Letter[]>(
      await api().get('/hr-letters/me').set(auth(token)).expect(200),
    );
    expect(mine).toHaveLength(2);
    const own = data<Letter>(
      await api()
        .get(`/hr-letters/me/${letter.id}`)
        .set(auth(token))
        .expect(200),
    );
    expect(own.content.number).toBe('HL-000001');

    // بلا راتب مسجّل لا تعريف بالراتب
    const noSalary = await hire({ salary: false });
    await issue({ employeeId: noSalary.id, type: 'salary_certificate' }).expect(
      400,
    );
  });

  it('issues a warning the employee acknowledges, and cancels a letter issued by mistake', async () => {
    const employee = await hire();
    const token = await loginOf(employee);

    await issue({ employeeId: employee.id, type: 'warning' }).expect(400);
    await issue({
      employeeId: employee.id,
      type: 'warning',
      warningReason: 'lateness',
      warningLevel: 'first',
      incidentOn: dayKey(3),
    }).expect(400);
    await issue({
      employeeId: employee.id,
      type: 'warning',
      warningReason: 'other',
      warningLevel: 'first',
      incidentOn: dayKey(-1),
    }).expect(400);

    const warning = data<Letter>(
      await issue({
        employeeId: employee.id,
        type: 'warning',
        warningReason: 'absence',
        warningLevel: 'final',
        incidentOn: '2026-11-03',
        details: 'غاب يومي 3 و4 نوفمبر دون إبلاغ',
        addressee: 'يُتجاهل للإنذار',
      }).expect(201),
    );
    expect(warning.title).toBe('إنذار نهائي');
    expect(warning.content.meta).toContainEqual({
      label: 'الموجّه إليه',
      value: `إلى الموظف: ${employee.fullName}`,
    });
    expect(texts(warning.content).join(' ')).toContain('2026/11/03');
    expect(texts(warning.content)).toContain('غاب يومي 3 و4 نوفمبر دون إبلاغ');
    expect(warning.content.sections).toContainEqual({
      kind: 'signatures',
      labels: ['إدارة الموارد البشرية', 'توقيع الموظف بالاستلام'],
    });

    const acknowledged = data<Letter>(
      await api()
        .post(`/hr-letters/me/${warning.id}/acknowledge`)
        .set(auth(token))
        .expect(201),
    );
    expect(acknowledged.acknowledgedAt).not.toBeNull();

    const certificate = data<Letter>(
      await issue({
        employeeId: employee.id,
        type: 'experience_certificate',
      }).expect(201),
    );
    await api()
      .post(`/hr-letters/me/${certificate.id}/acknowledge`)
      .set(auth(token))
      .expect(400);

    const cancelled = data<Letter>(
      await api()
        .post(`/hr-letters/${certificate.id}/cancel`)
        .set(admin())
        .send({ reason: 'wrong_data' })
        .expect(201),
    );
    expect(cancelled.content.stamp).toBe('ملغى');
    await api()
      .post(`/hr-letters/${certificate.id}/cancel`)
      .set(admin())
      .send({ reason: 'duplicate' })
      .expect(409);
    // الملغى يبقى في السجل، ويختفي من خطابات الموظف
    expect(
      data<Letter[]>(await api().get('/hr-letters').set(admin()).expect(200)),
    ).toHaveLength(2);
    const mine = data<Letter[]>(
      await api().get('/hr-letters/me').set(auth(token)).expect(200),
    );
    expect(mine.map((l) => l.id)).toEqual([warning.id]);
    await api()
      .get(`/hr-letters/me/${certificate.id}`)
      .set(auth(token))
      .expect(404);
  });

  it('a leaver gets an experience certificate for the period, not a salary certificate or a warning', async () => {
    const leaver = await hire();
    await dataSource
      .getRepository(Employee)
      .update(
        { id: leaver.id },
        { status: 'terminated', terminationDate: '2026-10-31' },
      );
    await issue({ employeeId: leaver.id, type: 'salary_certificate' }).expect(
      400,
    );
    await issue({
      employeeId: leaver.id,
      type: 'warning',
      warningReason: 'absence',
      warningLevel: 'first',
      incidentOn: '2026-10-01',
    }).expect(400);
    const certificate = data<Letter>(
      await issue({
        employeeId: leaver.id,
        type: 'experience_certificate',
      }).expect(201),
    );
    expect(texts(certificate.content)[0]).toContain(
      'في الفترة من 2024/03/01 إلى 2026/10/31، بوظيفة محاسب',
    );
  });

  it('needs its permissions and stays inside the user branches', async () => {
    const north = await dataSource
      .getRepository(Branch)
      .save({ tenantId: tenant.tenantId, name: 'الشمال' });
    const south = await dataSource
      .getRepository(Branch)
      .save({ tenantId: tenant.tenantId, name: 'الجنوب' });
    const inNorth = await hire({ branchId: north.id });
    const inSouth = await hire({ branchId: south.id });
    const southLetter = data<Letter>(
      await issue({
        employeeId: inSouth.id,
        type: 'employment_certificate',
      }).expect(201),
    );
    await issue({
      employeeId: inNorth.id,
      type: 'employment_certificate',
    }).expect(201);

    const nobody = await tenant.tokenWith([PERMS.EMPLOYEE_VIEW.name]);
    await api().get('/hr-letters').set(auth(nobody)).expect(403);

    const viewer = await tenant.tokenWith([PERMS.HR_LETTER_VIEW.name]);
    await api()
      .get(`/hr-letters/${southLetter.id}`)
      .set(auth(viewer))
      .expect(200);
    await issue(
      { employeeId: inNorth.id, type: 'employment_certificate' },
      viewer,
    ).expect(403);

    const northHr = await tenant.tokenWith(
      [PERMS.HR_LETTER_VIEW.name, PERMS.HR_LETTER_ISSUE.name],
      [north.id],
    );
    const seen = data<Letter[]>(
      await api().get('/hr-letters').set(auth(northHr)).expect(200),
    );
    expect(seen).toHaveLength(1);
    await api()
      .get(`/hr-letters/${southLetter.id}`)
      .set(auth(northHr))
      .expect(404);
    await issue(
      { employeeId: inSouth.id, type: 'employment_certificate' },
      northHr,
    ).expect(404);
  });
});
