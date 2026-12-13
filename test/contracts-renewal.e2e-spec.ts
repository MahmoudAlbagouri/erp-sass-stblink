import { INestApplication, ValidationPipe } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { addMonths } from 'date-fns';
import request from 'supertest';
import { App } from 'supertest/types';
import { DataSource } from 'typeorm';
import { AppModule } from '../src/app.module';
import { dayKeyOf } from '../src/common/utils/date.utils';
import { Employee } from '../src/modules/employees/entities/employee.entity';
import { Salary } from '../src/modules/salaries/entities/salary.entity';
import { Tenant } from '../src/modules/tenants/entities/tenant.entity';
import { createTenantFixture, TenantFixture } from './utils/fixtures';
import { truncateAllTables } from './utils/test-database';

interface Renewal {
  previousEndDate: string;
  newEndDate: string;
  durationMonths: number;
  renewedByName: string | null;
  notes: string | null;
}

interface ContractView {
  id: string;
  endDate: string | null;
  contractDurationMonths: number | null;
  annualLeaveDays: number;
  notes: string | null;
  employeeId: string;
  renewals?: Renewal[];
}

const DAY_MS = 24 * 60 * 60 * 1000;
/** يوم بتقويم UTC (منطقة الشركة في الاختبار) */
const dayKey = (offset = 0) =>
  new Date(Date.now() + offset * DAY_MS).toISOString().slice(0, 10);
const plusMonths = (day: string, months: number) =>
  dayKeyOf(addMonths(new Date(`${day}T00:00:00`), months));
const day = (value: string | null) => (value ? value.slice(0, 10) : null);

/**
 * تجديد العقد من نهايته وسجلّه، وتعديله بلا نقله لموظف آخر، وتاريخ تسوية نهاية
 * الخدمة وبدل الإجازة: اليوم أو قبله، لا المستقبل.
 */
describe('Contract renewal, editing, and settlement dates (e2e)', () => {
  let app: INestApplication<App>;
  let dataSource: DataSource;
  let tenant: TenantFixture;
  let sequence = 0;

  const api = () => request(app.getHttpServer());
  const auth = (token: string) => ({ Authorization: `Bearer ${token}` });
  const admin = () => auth(tenant.adminToken);
  const data = <T>(res: request.Response): T => (res.body as { data: T }).data;

  /** موظف براتب */
  const employee = async () => {
    sequence += 1;
    const saved = await dataSource.getRepository(Employee).save({
      tenantId: tenant.tenantId,
      fullName: `موظف ${sequence}`,
      employeeCode: `CR${Date.now()}${sequence}`,
      nationalityType: 'saudi',
      status: 'active',
    } as Partial<Employee>);
    await dataSource.getRepository(Salary).save({
      employeeId: saved.id,
      tenantId: tenant.tenantId,
      basicSalary: 6000,
      housingAllowance: 1500,
      transportAllowance: 0,
      otherAllowances: 0,
      totalSalary: 7500,
    });
    return saved;
  };

  const contractFor = async (
    employeeId: string,
    body: Record<string, unknown>,
  ) =>
    data<ContractView>(
      await api()
        .post('/contracts')
        .set(admin())
        .send({
          employeeId,
          contractType: 'دائم',
          annualLeaveDays: 30,
          ...body,
        })
        .expect(201),
    );

  const renew = (id: string, body: Record<string, unknown>, token?: string) =>
    api()
      .post(`/contracts/${id}/renew`)
      .set(token ? auth(token) : admin())
      .send(body);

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
      features: ['employees_module', 'contracts_module', 'settlements_module'],
    });
    await dataSource
      .getRepository(Tenant)
      .update(tenant.tenantId, { timezone: 'Etc/UTC' });
  });

  afterAll(async () => {
    await app?.close();
  });

  describe('renewal', () => {
    it('extends from the current end date with no gap, and keeps every renewal', async () => {
      const worker = await employee();
      const start = dayKey(-350);
      const contract = await contractFor(worker.id, {
        startDate: start,
        contractDurationMonths: 12,
      });
      const end = plusMonths(start, 12);
      expect(day(contract.endDate)).toBe(end);
      // المدة تُحفظ: منها تقترح شاشة التجديد مدته
      expect(contract.contractDurationMonths).toBe(12);

      const once = data<ContractView>(
        await renew(contract.id, {
          durationMonths: 12,
          notes: 'أداء ممتاز',
        }).expect(201),
      );
      expect(day(once.endDate)).toBe(plusMonths(end, 12));
      expect(once.renewals).toHaveLength(1);
      expect(once.renewals![0]).toMatchObject({
        previousEndDate: end,
        newEndDate: plusMonths(end, 12),
        durationMonths: 12,
        notes: 'أداء ممتاز',
      });
      expect(once.renewals![0].renewedByName).toBeTruthy();

      const twice = data<ContractView>(
        await renew(contract.id, { durationMonths: 6 }).expect(201),
      );
      expect(day(twice.endDate)).toBe(plusMonths(plusMonths(end, 12), 6));
      // الأحدث أولاً
      expect(twice.renewals!.map((r) => r.durationMonths)).toEqual([6, 12]);
    });

    it('refuses an open-ended contract, and a renewal that still ends before today', async () => {
      const open = await contractFor((await employee()).id, {
        startDate: dayKey(-100),
      });
      expect(open.endDate).toBeNull();
      await renew(open.id, { durationMonths: 12 }).expect(400);

      // انتهى منذ أكثر من سنة: ستة أشهر من نهايته لا تصل لليوم
      const start = dayKey(-800);
      const expired = await contractFor((await employee()).id, {
        startDate: start,
        contractDurationMonths: 12,
      });
      await renew(expired.id, { durationMonths: 6 }).expect(400);
      const renewed = data<ContractView>(
        await renew(expired.id, { durationMonths: 24 }).expect(201),
      );
      expect(day(renewed.endDate)).toBe(plusMonths(plusMonths(start, 12), 24));
    });

    it('needs the contract update permission and a sane duration', async () => {
      const contract = await contractFor((await employee()).id, {
        startDate: dayKey(-300),
        contractDurationMonths: 12,
      });
      const viewer = await tenant.tokenWith(['view_contracts']);
      await renew(contract.id, { durationMonths: 12 }, viewer).expect(403);
      await renew(contract.id, { durationMonths: 0 }).expect(400);
      await renew(contract.id, { durationMonths: 121 }).expect(400);
    });
  });

  describe('editing', () => {
    it('edits the terms but never moves the contract to another employee', async () => {
      const worker = await employee();
      const other = await employee();
      const contract = await contractFor(worker.id, {
        startDate: dayKey(-30),
        contractDurationMonths: 24,
      });

      await api()
        .patch(`/contracts/${contract.id}`)
        .set(admin())
        .send({ employeeId: other.id })
        .expect(400);

      const edited = data<ContractView>(
        await api()
          .patch(`/contracts/${contract.id}`)
          .set(admin())
          .send({ annualLeaveDays: 21, notes: 'تعديل بند الإجازة' })
          .expect(200),
      );
      expect(edited).toMatchObject({
        annualLeaveDays: 21,
        notes: 'تعديل بند الإجازة',
        employeeId: worker.id,
      });

      const viewer = await tenant.tokenWith(['view_contracts']);
      await api()
        .patch(`/contracts/${contract.id}`)
        .set(auth(viewer))
        .send({ annualLeaveDays: 40 })
        .expect(403);
    });
  });

  describe('settlement dates', () => {
    it('never settles end of service on a future date', async () => {
      const worker = await employee();
      await contractFor(worker.id, {
        startDate: dayKey(-700),
        contractDurationMonths: 24,
      });
      const preview = (terminationDate: string) =>
        api().post('/eos/preview').set(admin()).send({
          employeeId: worker.id,
          terminationDate,
          reason: 'انتهاء عقد',
        });

      await preview(dayKey(1)).expect(400);
      await preview(dayKey(0)).expect(200);
      await preview(dayKey(-30)).expect(200);
    });

    it('calculates leave encashment up to the chosen day, never a future one', async () => {
      const worker = await employee();
      const start = dayKey(-400);
      const contract = await contractFor(worker.id, {
        startDate: start,
        contractDurationMonths: 12,
      });
      const contractEnd = day(contract.endDate)!;
      const calculate = (body: Record<string, unknown>) =>
        api()
          .post(`/settlements/calculate/${worker.id}`)
          .set(admin())
          .send(body);

      await calculate({ settlementDate: dayKey(1) }).expect(400);

      const today = data<{ settlementDate: string; serviceDays: number }>(
        await calculate({}).expect(201),
      );
      expect(today.settlementDate).toBe(dayKey(0));

      const atEnd = data<{ settlementDate: string; serviceDays: number }>(
        await calculate({ settlementDate: contractEnd }).expect(201),
      );
      expect(atEnd.settlementDate).toBe(contractEnd);
      // العقد انتهى ولم يُجدَّد: اليوم لا يزيد عن نهايته
      expect(atEnd.serviceDays).toBe(today.serviceDays);
      const earlier = data<{ serviceDays: number }>(
        await calculate({ settlementDate: dayKey(-200) }).expect(201),
      );
      expect(earlier.serviceDays).toBe(200);

      await api()
        .post('/settlements/confirm')
        .set(admin())
        .send({
          employeeId: worker.id,
          settlementDate: dayKey(2),
          settlementType: 'FULL',
        })
        .expect(400);
    });
  });
});
