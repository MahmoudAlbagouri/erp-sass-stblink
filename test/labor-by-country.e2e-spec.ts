import { INestApplication, ValidationPipe } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import { App } from 'supertest/types';
import { DataSource } from 'typeorm';
import { AppModule } from '../src/app.module';
import { getCountry } from '../src/common/constants/countries';
import {
  Contract,
  ContractType,
} from '../src/modules/contracts/entities/contract.entity';
import {
  Employee,
  NationalityType,
} from '../src/modules/employees/entities/employee.entity';
import { HrSettings } from '../src/modules/hr-settings/entities/hr-settings.entity';
import { PayrollItem } from '../src/modules/payroll/entities/payroll-item.entity';
import { Salary } from '../src/modules/salaries/entities/salary.entity';
import { Tenant } from '../src/modules/tenants/entities/tenant.entity';
import { TenantsService } from '../src/modules/tenants/tenants.service';
import { createTenantFixture, TenantFixture } from './utils/fixtures';
import { truncateAllTables } from './utils/test-database';

/**
 * قانون العمل حسب دولة الشركة: كل شركة بتأميناتها ونهاية خدمتها ومسمياتها وحسابها
 * البنكي — والدولة التي اختارتها عند التسجيل هي وحدها ما يحددها.
 */
describe('Labor law by country (e2e)', () => {
  let app: INestApplication<App>;
  let dataSource: DataSource;
  let tenant: TenantFixture;

  const api = () => request(app.getHttpServer());
  const admin = () => ({ Authorization: `Bearer ${tenant.adminToken}` });
  const data = <T>(res: request.Response): T => (res.body as { data: T }).data;
  const message = (res: request.Response): string =>
    String((res.body as { message: unknown }).message);

  /** شهر ثابت: نسبه معلنة، فلا يتغير الاختبار بمرور الوقت */
  const MONTH = { year: 2026, month: 11 };
  const { SAUDI: CITIZEN, NON_SAUDI: EXPAT } = NationalityType;

  let sequence = 0;

  const company = async (country: string) => {
    tenant = await createTenantFixture(dataSource, {
      features: [
        'employees_module',
        'loans_module',
        'settlements_module',
        'payroll_module',
        'attendance_module',
        'reports_export',
      ],
    });
    const { currency, timezone } = getCountry(country);
    await dataSource
      .getRepository(Tenant)
      .update(tenant.tenantId, { country, currency, timezone });
  };

  const person = async (
    options: {
      nationality?: NationalityType;
      salary?: Partial<Salary>;
      startDate?: string;
    } = {},
  ): Promise<Employee> => {
    sequence += 1;
    const employee = await dataSource.getRepository(Employee).save({
      tenantId: tenant.tenantId,
      fullName: `موظف ${sequence}`,
      employeeCode: `LB${Date.now()}${sequence}`,
      nationalityType: options.nationality ?? CITIZEN,
      status: 'active',
    } as Partial<Employee>);
    await dataSource.getRepository(Contract).save({
      employeeId: employee.id,
      tenantId: tenant.tenantId,
      contractType: ContractType.PERMANENT,
      startDate: new Date(options.startDate ?? '2020-01-01'),
      annualLeaveDays: 30,
    });
    await dataSource.getRepository(Salary).save({
      employeeId: employee.id,
      tenantId: tenant.tenantId,
      basicSalary: 800,
      housingAllowance: 200,
      transportAllowance: 0,
      otherAllowances: 0,
      totalSalary: 1000,
      ...options.salary,
    });
    return employee;
  };

  const settings = (body: Record<string, unknown>, expected = 200) =>
    api().patch('/hr-settings').set(admin()).send(body).expect(expected);

  const generate = () =>
    api()
      .post(`/payroll/generate/${MONTH.month}/${MONTH.year}`)
      .set(admin())
      .expect(201);

  const itemOf = (employee: Employee) =>
    dataSource
      .getRepository(PayrollItem)
      .findOneByOrFail({ employeeId: employee.id });

  /** [خصم الموظف، حصة المنشأة، الصافي] */
  const insuranceOf = async (employee: Employee) => {
    const item = await itemOf(employee);
    return [
      Number(item.insuranceDeduction),
      Number(item.insuranceEmployer),
      Number(item.netSalary),
    ];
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

  afterAll(async () => {
    await app.close();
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
  });

  describe('التأمينات في المسير', () => {
    // راتب 1000 (أساسي 800 + سكن 200) بلا أي ضبط من الشركة
    it.each([
      ['SA', [146.25, 176.25], [0, 20]],
      ['EG', [297, 506.25], [297, 506.25]],
      ['KW', [105, 115], [0, 0]],
      ['AE', [50, 125], [0, 0]],
      ['QA', [70, 140], [0, 0]],
      ['BH', [80, 180], [10, 114]],
      ['OM', [80, 145], [0, 20]],
      ['JO', [75, 142.5], [75, 142.5]],
      ['IQ', [50, 120], [50, 200]],
      ['MA', [67.4, 210.9], [67.4, 210.9]],
      ['TN', [96.8, 170.7], [96.8, 170.7]],
      ['DZ', [90, 255], [90, 255]],
      ['LY', [61.25, 143.5], [61.25, 143.5]],
      ['PS', [0, 0], [0, 0]],
    ])('%s: بلا أي ضبط', async (country, citizen, expat) => {
      await company(country);
      const local = await person();
      const foreign = await person({ nationality: EXPAT });
      await generate();
      const [a, b, net] = await insuranceOf(local);
      expect([a, b]).toEqual(citizen);
      // مصر: ألف جنيه تحت حد الضريبة، وعليها صندوق الشهداء وحده
      expect(net).toBe(1000 - a - (country === 'EG' ? 0.5 : 0));
      expect((await insuranceOf(foreign)).slice(0, 2)).toEqual(expat);
    });

    it.each(['SY', 'YE', 'SD'])(
      '%s: نسب غير مؤكدة لا تُخصم حتى تفعّلها الشركة',
      async (country) => {
        await company(country);
        const worker = await person();
        await generate();
        expect(await insuranceOf(worker)).toEqual([0, 0, 1000]);
        const view = data<{
          insuranceEnabled: boolean;
          insuranceAuto: boolean;
        }>(await api().get('/hr-settings').set(admin()).expect(200));
        expect(view).toMatchObject({
          insuranceEnabled: false,
          insuranceAuto: true,
        });
      },
    );

    it('يحفظ الفروع بنسبها على البند: القسيمة تبقى كما كانت يومها', async () => {
      await company('MA');
      const worker = await person({ salary: salaryOf(10_000) });
      await generate();
      const { insuranceLines } = await itemOf(worker);
      expect(
        insuranceLines!.map((l) => [l.key, l.base, l.employee, l.employer]),
      ).toEqual([
        ['cnss', 6000, 268.8, 538.8],
        ['amo', 10_000, 226, 411],
        ['family', 10_000, 0, 640],
        ['training', 10_000, 0, 160],
      ]);
    });

    it('نظام الموظف (قديم/جديد) وأجر اشتراكه المسجّل', async () => {
      await company('SA');
      const legacy = await person({ salary: salaryOf(10_000) });
      const modern = await person({
        salary: { ...salaryOf(10_000), insuranceCohort: 'new_2024' },
      });
      const registered = await person({
        salary: { ...salaryOf(10_000), insuranceWage: 4000 },
      });
      await generate();
      expect((await insuranceOf(legacy)).slice(0, 2)).toEqual([975, 1175]);
      expect((await insuranceOf(modern)).slice(0, 2)).toEqual([1075, 1275]);
      expect((await insuranceOf(registered)).slice(0, 2)).toEqual([390, 470]);
    });

    it('النسب المخصصة تحل محل القانون، والعودة إليه بضغطة', async () => {
      await company('EG');
      const worker = await person({ salary: salaryOf(10_000) });
      await settings({
        insuranceMode: 'custom',
        insuranceBase: 'basic',
        citizenEmployeeRate: 10,
        citizenEmployerRate: 20,
        insuranceMaxBase: 5000,
      });
      await generate();
      expect((await insuranceOf(worker)).slice(0, 2)).toEqual([500, 1000]);

      await api()
        .delete(`/payroll/${(await itemOf(worker)).payrollId}`)
        .set(admin())
        .expect(200);
      await settings({ insuranceMode: 'law' });
      await generate();
      expect((await insuranceOf(worker)).slice(0, 2)).toEqual([1100, 1875]);
    });

    it('دولة بلا نظام: لا تُفعَّل نسب القانون، والمخصصة تعمل', async () => {
      await company('PS');
      const denied = await settings({ insuranceEnabled: true }, 400);
      expect(message(denied)).toContain('فلسطين');
      await settings({
        insuranceEnabled: true,
        insuranceMode: 'custom',
        citizenEmployeeRate: 7,
        citizenEmployerRate: 9,
      });
      const worker = await person();
      await generate();
      expect((await insuranceOf(worker)).slice(0, 2)).toEqual([70, 90]);
    });
  });

  const salaryOf = (total: number): Partial<Salary> => ({
    basicSalary: total * 0.8,
    housingAllowance: total * 0.2,
    totalSalary: total,
  });

  describe('مسميات الدولة ونماذجها', () => {
    interface View {
      country: string;
      sponsorship: boolean;
      labels: {
        nationality: Record<string, string>;
        nationalId: string;
        nationalIdLength: number | null;
      };
      bank: { iban: boolean; label: string; length: number | null };
      insurance: {
        name: string;
        verified: boolean;
        enabled: boolean;
        citizen: {
          key: string;
          employee: number;
          employer: number;
          branches: { key: string; next: { from: string } | null }[];
        }[];
        expat: unknown[];
      } | null;
      eos: { law: string; accrues: boolean } | null;
      annualLeave: { days: number; suggested: number };
      overtimePercent: number;
    }
    const labor = async () =>
      data<View>(
        await api().get('/hr-settings/labor').set(admin()).expect(200),
      );

    it('مصر', async () => {
      await company('EG');
      expect(await labor()).toMatchObject({
        country: 'EG',
        sponsorship: false,
        labels: {
          nationality: {
            saudi: 'مصري',
            non_saudi: 'غير مصري',
            outside_sponsorship: 'متعاقد خارجي',
          },
          nationalId: 'الرقم القومي',
          nationalIdLength: 14,
        },
        bank: { iban: true, length: 29 },
        insurance: { verified: true, enabled: true },
        eos: { accrues: false },
        annualLeave: { suggested: 21 },
        overtimePercent: 135,
      });
    });

    it('السعودية: النظامان، والتغيير القادم المعلن', async () => {
      await company('SA');
      const view = await labor();
      expect(view.labels.nationality.outside_sponsorship).toBe('خارج الكفالة');
      expect(view.insurance!.citizen.map((c) => c.key)).toEqual([
        'legacy',
        'new_2024',
      ]);
      expect(view.insurance!.citizen[0]).toMatchObject({
        employee: 9.75,
        employer: 11.75,
      });
      expect(view.annualLeave).toMatchObject({ days: 21, suggested: 30 });
    });

    it('المغرب بلا آيبان، وفلسطين بلا تأمينات، والجزائر بلا مكافأة', async () => {
      await company('MA');
      expect((await labor()).bank).toMatchObject({ iban: false, length: null });
      await company('PS');
      expect((await labor()).insurance).toBeNull();
      await company('DZ');
      expect((await labor()).eos).toBeNull();
    });

    it('معاينة التأمينات بنفس حساب المسير، ولا تُحفظ', async () => {
      await company('KW');
      const preview = data<{ employee: number; employer: number }>(
        await api()
          .post('/hr-settings/insurance-preview')
          .set(admin())
          .send({
            nationalityType: CITIZEN,
            basicSalary: 800,
            housingAllowance: 200,
            totalSalary: 1000,
          })
          .expect(200),
      );
      expect(preview).toMatchObject({ employee: 105, employer: 115 });
    });
  });

  describe('الحساب البنكي والإقامة', () => {
    const onboard = (
      body: Record<string, unknown>,
      salary: Record<string, unknown> = {},
      expected = 201,
    ) =>
      api()
        .post('/employees/onboard')
        .set(admin())
        .send({
          fullName: 'موظف جديد',
          nationalityType: CITIZEN,
          jobTitle: 'محاسب',
          salary: { basicSalary: 1000, paymentMethod: 'CASH', ...salary },
          contract: { contractType: 'دائم', startDate: '2026-01-01' },
          ...body,
        })
        .expect(expected);

    const bank = (iban: string) => ({ paymentMethod: 'BANK', iban });

    it('آيبان عُمان صحيح (كان يُرفض)، وخطأ فيه يُرفض', async () => {
      await company('OM');
      await onboard({}, bank('OM810180000001299123456'));
      const wrong = await onboard({}, bank('OM810180000001299123457'), 400);
      expect(message(wrong)).toContain('الآيبان');
    });

    it('المغرب يقبل RIB والسعودية لا تقبله', async () => {
      await company('MA');
      const rib = '011519000001205000534921';
      const created = data<{ salary: { iban: string } }>(
        await onboard({}, bank(rib)),
      );
      expect(created.salary.iban).toBe(rib);
      await company('SA');
      await onboard({}, bank(rib), 400);
    });

    it('الإقامة إلزامية للوافد في دول الكفالة وحدها', async () => {
      const expat = { nationalityType: EXPAT };
      await company('SA');
      const denied = await onboard(expat, {}, 400);
      expect(message(denied)).toContain('الإقامة');
      await onboard({ ...expat, iqamaExpiryDate: '2028-01-01' });
      await company('EG');
      await onboard(expat);
    });

    it('نظام تأمينات دولة أخرى مرفوض', async () => {
      await company('EG');
      const denied = await onboard({}, { insuranceCohort: 'new_2024' }, 400);
      expect(message(denied)).toContain('نظام التأمينات');
      await company('SA');
      await onboard({}, { insuranceCohort: 'new_2024', insuranceWage: 900 });
    });

    it('الإجازة السنوية المقترحة من قانون الدولة حين لا تُذكر', async () => {
      const days = async (country: string) => {
        await company(country);
        return data<{ contract: { annualLeaveDays: number } }>(
          await onboard({}),
        ).contract.annualLeaveDays;
      };
      expect(await days('EG')).toBe(21);
      expect(await days('JO')).toBe(14);
      expect(await days('SA')).toBe(30);
    });
  });

  describe('نهاية الخدمة', () => {
    interface Eos {
      id: string;
      eosAmount: string;
      calculatedAmount: string;
      calculation: { country: string; basis: string; months: number };
    }
    const body = (employee: Employee, over: Record<string, unknown> = {}) => ({
      employeeId: employee.id,
      terminationDate: '2026-01-01',
      reason: 'فسخ عقد',
      payoutDate: '2026-12-31',
      ...over,
    });
    const create = async (
      employee: Employee,
      over: Record<string, unknown> = {},
    ) =>
      data<Eos>(
        await api()
          .post('/eos')
          .set(admin())
          .send(body(employee, over))
          .expect(201),
      );

    // ست سنوات، أساسي 800 وإجمالي 1000
    it.each([
      ['SA', CITIZEN, 3500],
      ['AE', EXPAT, 3600],
      ['AE', CITIZEN, 0],
      ['KW', CITIZEN, 3884.615],
      ['QA', EXPAT, 3360],
      ['JO', CITIZEN, 0],
      ['PS', CITIZEN, 6000],
      ['EG', CITIZEN, 12_000],
      ['MA', CITIZEN, 3267.02],
      ['DZ', CITIZEN, 0],
    ])('%s (%s): %d', async (country, nationality, amount) => {
      await company(country);
      const eos = await create(await person({ nationality }));
      expect(Number(eos.eosAmount)).toBe(amount);
      expect(Number(eos.calculatedAmount)).toBe(amount);
      expect(eos.calculation.country).toBe(country);
    });

    it('المعاينة تشرح المبلغ بلا حفظ', async () => {
      await company('JO');
      const worker = await person();
      const preview = async () =>
        data<{ amount: number; law: string; note: string | null }>(
          await api()
            .post('/eos/preview')
            .set(admin())
            .send({
              employeeId: worker.id,
              terminationDate: '2026-01-01',
              reason: 'فسخ عقد',
            })
            .expect(200),
        );
      expect(await preview()).toMatchObject({
        amount: 0,
        note: expect.stringContaining('التأمينات') as string,
      });
      // غير المشمول بالضمان له شهر عن كل سنة
      await dataSource
        .getRepository(Salary)
        .update({ employeeId: worker.id }, { insuranceEnrolled: false });
      expect(await preview()).toMatchObject({ amount: 6000, note: null });
    });

    it('مبلغ تحدده الإدارة: يُحفظ ومعه المحسوب، ولا يضيع بتعديل السبب', async () => {
      await company('DZ');
      const worker = await person();
      const eos = await create(worker, { amount: 2500 });
      expect([Number(eos.eosAmount), Number(eos.calculatedAmount)]).toEqual([
        2500, 0,
      ]);
      const patched = data<Eos>(
        await api()
          .patch(`/eos/${eos.id}`)
          .set(admin())
          .send({ reason: 'استقالة' })
          .expect(200),
      );
      expect(Number(patched.eosAmount)).toBe(2500);
    });

    it('تعديل السبب أو التاريخ يعيد الحساب (كان المبلغ القديم يبقى)', async () => {
      await company('SA');
      const eos = await create(await person());
      const resigned = data<Eos>(
        await api()
          .patch(`/eos/${eos.id}`)
          .set(admin())
          .send({ reason: 'استقالة' })
          .expect(200),
      );
      // 3500 × ⅔
      expect(Number(resigned.eosAmount)).toBe(2333.33);
      const shorter = data<Eos>(
        await api()
          .patch(`/eos/${eos.id}`)
          .set(admin())
          .send({ terminationDate: '2024-01-01', reason: 'فسخ عقد' })
          .expect(200),
      );
      expect(Number(shorter.eosAmount)).toBe(2000);
    });
  });

  describe('سقف القرض', () => {
    const limits = async (employee: Employee) =>
      data<{ enforced: boolean; eosApplies: boolean; eosAccrued: number }>(
        await api()
          .get(`/loans/limits/${employee.id}`)
          .set(admin())
          .expect(200),
      );
    const loan = (employee: Employee, expected: number) =>
      api()
        .post(`/loans/admin/${employee.id}`)
        .set(admin())
        .send({
          totalAmount: 2000,
          installmentsCount: 10,
          startDate: '2026-12-01',
        })
        .expect(expected);

    it.each([
      ['SA', CITIZEN, true],
      ['AE', EXPAT, true],
      ['AE', CITIZEN, false],
      ['EG', CITIZEN, false],
      ['JO', CITIZEN, false],
      ['MA', CITIZEN, false],
      ['DZ', CITIZEN, false],
      ['BH', EXPAT, false],
      ['PS', CITIZEN, true],
    ])(
      '%s (%s): يُقاس على نهاية الخدمة؟ %s',
      async (country, nationality, applies) => {
        await company(country);
        const worker = await person({ nationality });
        expect(await limits(worker)).toMatchObject({
          eosApplies: applies,
          enforced: applies,
        });
      },
    );

    it('حيث لا مكافأة تتراكم لا يُرفض القرض (كان يُحسب بالقانون السعودي)', async () => {
      await company('EG');
      await loan(await person({ startDate: '2026-11-01' }), 201);
    });
  });

  describe('تغيير دولة الشركة', () => {
    it('ينقل قانون العمل، ولا يطبّق نسب الدولة السابقة', async () => {
      await company('SA');
      const worker = await person({
        salary: { ...salaryOf(10_000), insuranceCohort: 'new_2024' },
      });
      await settings({
        insuranceMode: 'custom',
        citizenEmployeeRate: 33,
        insuranceMaxBase: 100,
      });
      await app.get(TenantsService).update(tenant.tenantId, { country: 'EG' });
      const row = await dataSource
        .getRepository(HrSettings)
        .findOneByOrFail({ tenantId: tenant.tenantId });
      expect(row).toMatchObject({
        insuranceMode: 'law',
        insuranceMaxBase: null,
      });
      await generate();
      expect((await insuranceOf(worker)).slice(0, 2)).toEqual([1100, 1875]);
      const salary = await dataSource
        .getRepository(Salary)
        .findOneByOrFail({ employeeId: worker.id });
      expect(salary.insuranceCohort).toBeNull();
    });
  });

  it('من قفل التأمينات بيده لا يعيد تغيير الدولة تفعيلها', async () => {
    await company('SA');
    await settings({ insuranceEnabled: false });
    await app.get(TenantsService).update(tenant.tenantId, { country: 'EG' });
    const employee = await person();
    await generate();
    expect(Number((await itemOf(employee)).insuranceDeduction)).toBe(0);
  });

  it('لا تختلط شركتان: كل واحدة بقانونها', async () => {
    await company('KW');
    const kuwaiti = await person();
    await generate();
    await company('EG');
    const egyptian = await person({ salary: salaryOf(10_000) });
    await generate();
    expect((await insuranceOf(kuwaiti)).slice(0, 2)).toEqual([105, 115]);
    expect((await insuranceOf(egyptian)).slice(0, 2)).toEqual([1100, 1875]);
  });
});
