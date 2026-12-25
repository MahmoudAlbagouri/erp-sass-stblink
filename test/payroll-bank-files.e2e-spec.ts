import { INestApplication, ValidationPipe } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import { App } from 'supertest/types';
import { DataSource } from 'typeorm';
import { AppModule } from '../src/app.module';
import { PERMS } from '../src/common/constants/permissions';
import {
  Contract,
  ContractType,
} from '../src/modules/contracts/entities/contract.entity';
import { Employee } from '../src/modules/employees/entities/employee.entity';
import { Salary } from '../src/modules/salaries/entities/salary.entity';
import { Tenant } from '../src/modules/tenants/entities/tenant.entity';
import { createTenantFixture, TenantFixture } from './utils/fixtures';
import { truncateAllTables } from './utils/test-database';

interface Check {
  ready: boolean;
  count: number;
  total: number;
  issues: {
    employeeId: string | null;
    name: string | null;
    missing: string[];
  }[];
  excluded: { employeeId: string; reason: string }[];
}

/**
 * ملفات رواتب البنوك من المسير: الفحص قبل الإصدار، والإصدار بصيغة البنك (SIF
 * الإماراتي، حماية الأجور السعودي، CSV)، وسجلّ ما أُرسل، والصلاحية.
 */
describe('Payroll bank files (e2e)', () => {
  let app: INestApplication<App>;
  let dataSource: DataSource;
  let tenant: TenantFixture;
  let sequence = 0;
  const api = () => request(app.getHttpServer());
  const admin = () => ({ Authorization: `Bearer ${tenant.adminToken}` });
  const data = <T>(res: request.Response): T => (res.body as { data: T }).data;

  const hire = async (options: {
    pay: 'BANK' | 'CASH';
    iban?: string;
    routing?: string | null;
    personId?: string | null;
    nationalId?: string;
    basic?: number;
  }) => {
    sequence += 1;
    const employee = await dataSource.getRepository(Employee).save({
      tenantId: tenant.tenantId,
      fullName: `موظف ${sequence}`,
      employeeCode: `BF${sequence}`,
      nationalityType: 'non_saudi',
      status: 'active',
      nationalId: options.nationalId,
      laborPersonId: options.personId ?? null,
    } as Partial<Employee>);
    await dataSource.getRepository(Contract).save({
      employeeId: employee.id,
      tenantId: tenant.tenantId,
      contractType: ContractType.PERMANENT,
      startDate: new Date('2024-01-01'),
      annualLeaveDays: 30,
    });
    const basic = options.basic ?? 5000;
    await dataSource.getRepository(Salary).save({
      employeeId: employee.id,
      tenantId: tenant.tenantId,
      basicSalary: basic,
      housingAllowance: 1000,
      transportAllowance: 0,
      otherAllowances: 0,
      totalSalary: basic + 1000,
      paymentMethod: options.pay,
      iban: options.iban ?? null,
      bankRoutingCode: options.routing ?? null,
      insuranceEnrolled: false,
    } as Partial<Salary>);
    return employee;
  };

  const novemberPayroll = async () => {
    await api()
      .post('/payroll/generate/11/2026')
      .set(admin())
      .send({})
      .expect(201);
    const list = data<{ id: string }[]>(
      await api().get('/payroll?year=2026&month=11').set(admin()).expect(200),
    );
    return list[0].id;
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
      features: ['employees_module', 'contracts_module', 'payroll_module'],
    });
    await dataSource
      .getRepository(Tenant)
      .update(tenant.tenantId, { timezone: 'Asia/Dubai', country: 'AE' });
  });

  afterAll(async () => {
    await app?.close();
  });

  it('UAE SIF: checks what is missing, refuses an incomplete file, issues it without them on request, and logs it', async () => {
    const ready = await hire({
      pay: 'BANK',
      iban: 'AE070331234567890123456',
      routing: '803320101',
      personId: '12345678901234',
    });
    const noPersonId = await hire({
      pay: 'BANK',
      iban: 'AE070331234567890123456',
      routing: '803320101',
    });
    const cash = await hire({ pay: 'CASH' });
    const payrollId = await novemberPayroll();
    const check = (format: string) =>
      api()
        .get(`/payroll/${payrollId}/bank-file/check?format=${format}`)
        .set(admin());

    // المنشأة بلا رقمها في الوزارة ولا رمز بنكها
    let result = data<Check>(await check('uae_sif').expect(200));
    expect(result.ready).toBe(false);
    expect(
      result.issues.find((i) => i.employeeId === null)?.missing,
    ).toHaveLength(2);
    await api()
      .get(`/payroll/${payrollId}/bank-file?format=uae_sif&skipInvalid=true`)
      .set(admin())
      .expect(400);

    await api()
      .patch('/hr-settings')
      .set(admin())
      .send({ wpsEmployerId: '445776', wpsRoutingCode: '803320101' })
      .expect(200);
    result = data<Check>(await check('uae_sif').expect(200));
    expect(result).toMatchObject({ ready: false, count: 1, total: 6000 });
    expect(result.issues).toEqual([
      expect.objectContaining({
        employeeId: noPersonId.id,
        missing: ['الرقم الشخصي في الوزارة (14 رقماً)'],
      }),
    ]);
    expect(result.excluded).toEqual([
      { employeeId: cash.id, name: cash.fullName, reason: 'يُصرف نقداً' },
    ]);

    // ناقص بيانات: لا يصدر الملف إلا بتخطيه صراحة
    await api()
      .get(`/payroll/${payrollId}/bank-file?format=uae_sif`)
      .set(admin())
      .expect(400);
    const file = await api()
      .get(`/payroll/${payrollId}/bank-file?format=uae_sif&skipInvalid=true`)
      .set(admin())
      .buffer(true)
      .parse((res, done) => {
        let body = '';
        res.on('data', (chunk: Buffer) => (body += chunk.toString('utf8')));
        res.on('end', () => done(null, body));
      })
      .expect(200);
    expect(file.headers['content-disposition']).toMatch(
      /filename="0000000445776\d{12}\.SIF"/,
    );
    const lines = (file.body as string).split('\r\n');
    expect(lines[0]).toBe(
      'EDR,12345678901234,803320101,AE070331234567890123456,2026-11-01,2026-11-30,30,6000.00,0.00,0',
    );
    expect(lines[1]).toMatch(
      /^SCR,0000000445776,803320101,\d{4}-\d{2}-\d{2},\d{4},112026,1,6000\.00,AED,$/,
    );

    const history = data<
      {
        format: string;
        employeeCount: number;
        total: number;
        skippedCount: number;
      }[]
    >(
      await api()
        .get(`/payroll/${payrollId}/bank-files`)
        .set(admin())
        .expect(200),
    );
    expect(history).toEqual([
      expect.objectContaining({
        format: 'uae_sif',
        employeeCount: 1,
        total: 6000,
        skippedCount: 2,
      }),
    ]);
    expect(ready.id).toBeDefined();
  });

  it('Saudi WPS: national ID and a Saudi IBAN for each employee', async () => {
    await dataSource
      .getRepository(Tenant)
      .update(tenant.tenantId, { timezone: 'Asia/Riyadh', country: 'SA' });
    await hire({
      pay: 'BANK',
      iban: 'SA0380000000608010167519',
      nationalId: '2123456789',
    });
    await hire({ pay: 'BANK', iban: 'SA0380000000608010167519' });
    const payrollId = await novemberPayroll();

    const result = data<Check>(
      await api()
        .get(`/payroll/${payrollId}/bank-file/check?format=sa_wps`)
        .set(admin())
        .expect(200),
    );
    expect(result.count).toBe(1);
    expect(result.issues[0].missing).toEqual([
      'رقم الهوية أو الإقامة (10 أرقام)',
    ]);
    const file = await api()
      .get(`/payroll/${payrollId}/bank-file?format=sa_wps&skipInvalid=true`)
      .set(admin())
      .expect(200);
    expect(file.text.split('\r\n')[0]).toBe(
      'Employee ID,Employee Name,Bank Code,IBAN,Basic Salary,Housing Allowance,Other Earnings,Deductions,Net Salary',
    );
    expect(file.text).toContain('2123456789,');
  });

  it('needs its own permission and a known format', async () => {
    await hire({ pay: 'BANK', iban: 'AE070331234567890123456' });
    const payrollId = await novemberPayroll();
    const viewer = await tenant.tokenWith([PERMS.PAYROLL_VIEW.name]);
    await api()
      .get(`/payroll/${payrollId}/bank-file/check?format=csv`)
      .set({ Authorization: `Bearer ${viewer}` })
      .expect(403);
    await api()
      .get(`/payroll/${payrollId}/bank-file/check?format=pdf`)
      .set(admin())
      .expect(400);
    const csv = data<Check>(
      await api()
        .get(`/payroll/${payrollId}/bank-file/check?format=csv`)
        .set(admin())
        .expect(200),
    );
    expect(csv).toMatchObject({ ready: true, count: 1 });
  });
});
