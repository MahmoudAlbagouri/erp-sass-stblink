import { INestApplication, ValidationPipe } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import { App } from 'supertest/types';
import { DataSource } from 'typeorm';
import { AppModule } from '../src/app.module';
import { getCountry } from '../src/common/constants/countries';
import { PERMS } from '../src/common/constants/permissions';
import type { CurrentUserData } from '../src/common/types/auth.types';
import { Account } from '../src/modules/accounting/entities/accounting.entity';
import {
  Contract,
  ContractType,
} from '../src/modules/contracts/entities/contract.entity';
import {
  Employee,
  NationalityType,
} from '../src/modules/employees/entities/employee.entity';
import { LoansService } from '../src/modules/loans/loans.service';
import { MyPayslipsService } from '../src/modules/payroll/my-payslips.service';
import { PayrollItem } from '../src/modules/payroll/entities/payroll-item.entity';
import type { TaxStatement } from '../src/modules/payroll/payroll-tax.service';
import { Salary } from '../src/modules/salaries/entities/salary.entity';
import { Tenant } from '../src/modules/tenants/entities/tenant.entity';
import { TenantsService } from '../src/modules/tenants/tenants.service';
import { createTenantFixture, TenantFixture } from './utils/fixtures';
import { truncateAllTables } from './utils/test-database';

/**
 * ضريبة الدخل على الرواتب (مصر أولاً): من المسير إلى القسيمة والقيد والكشف السنوي،
 * وأقل قرض تحدده كل شركة.
 */
describe('Income tax (e2e)', () => {
  let app: INestApplication<App>;
  let dataSource: DataSource;
  let tenant: TenantFixture;

  const api = () => request(app.getHttpServer());
  const admin = () => ({ Authorization: `Bearer ${tenant.adminToken}` });
  const data = <T>(res: request.Response): T => (res.body as { data: T }).data;
  const message = (res: request.Response): string =>
    String((res.body as { message: unknown }).message);

  let sequence = 0;

  const company = async (country: string) => {
    tenant = await createTenantFixture(dataSource, {
      features: [
        'employees_module',
        'loans_module',
        'settlements_module',
        'payroll_module',
        'attendance_module',
        'bonuses_module',
        'accounting_module',
        'reports_export',
      ],
    });
    const { currency, timezone } = getCountry(country);
    await dataSource
      .getRepository(Tenant)
      .update(tenant.tenantId, { country, currency, timezone });
  };

  const salaryOf = (total: number): Partial<Salary> => ({
    basicSalary: total * 0.8,
    housingAllowance: total * 0.2,
    totalSalary: total,
  });

  const person = async (
    total = 10_000,
    options: { salary?: Partial<Salary>; startDate?: string } = {},
  ): Promise<Employee> => {
    sequence += 1;
    const employee = await dataSource.getRepository(Employee).save({
      tenantId: tenant.tenantId,
      fullName: `موظف ${String(sequence).padStart(3, '0')}`,
      employeeCode: `TX${Date.now()}${sequence}`,
      nationalityType: NationalityType.SAUDI,
      status: 'active',
    } as Partial<Employee>);
    await dataSource.getRepository(Contract).save({
      employeeId: employee.id,
      tenantId: tenant.tenantId,
      contractType: ContractType.PERMANENT,
      startDate: new Date(options.startDate ?? '2020-01-01'),
      annualLeaveDays: 21,
    });
    await dataSource.getRepository(Salary).save({
      employeeId: employee.id,
      tenantId: tenant.tenantId,
      transportAllowance: 0,
      otherAllowances: 0,
      ...salaryOf(total),
      ...options.salary,
    });
    return employee;
  };

  const settings = (body: Record<string, unknown>, expected = 200) =>
    api().patch('/hr-settings').set(admin()).send(body).expect(expected);

  const generate = async (month = 11, year = 2026): Promise<string> =>
    data<{ id: string }>(
      await api()
        .post(`/payroll/generate/${month}/${year}`)
        .set(admin())
        .expect(201),
    ).id;

  /** المستخدم الذي يصرف موجود فعلاً (مفتاح أجنبي) */
  const withAdminUser = async () => {
    const { sub } = JSON.parse(
      Buffer.from(tenant.adminToken.split('.')[1], 'base64url').toString(),
    ) as { sub: string };
    await dataSource.query(
      `INSERT INTO users ("id", "username", "email", "password", "isSuperAdmin", "tenant_id")
       VALUES ($1, 'admin', $2, 'x', true, $3) ON CONFLICT DO NOTHING`,
      [sub, `admin-${sub}@test.local`, tenant.tenantId],
    );
  };
  const disburse = (id: string) =>
    api().patch(`/payroll/${id}/disburse`).set(admin()).expect(200);

  const itemsOf = (employee: Employee) =>
    dataSource.getRepository(PayrollItem).find({
      where: { employeeId: employee.id },
      relations: ['payroll'],
      order: { payroll: { year: 'ASC', month: 'ASC' } },
    });
  const itemOf = async (employee: Employee) =>
    (await itemsOf(employee)).at(-1)!;
  /** [التأمينات، الضريبة، الشهداء، الصافي] */
  const figures = async (employee: Employee) => {
    const item = await itemOf(employee);
    return [
      Number(item.insuranceDeduction),
      Number(item.incomeTax),
      Number(item.leviesDeduction),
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

  describe('شهر في المسير', () => {
    it('مصر بلا أي ضبط: تأمينات ثم ضريبة ثم صندوق الشهداء', async () => {
      await company('EG');
      const worker = await person(10_000);
      const senior = await person(18_000);
      const low = await person(5000);
      await generate();

      expect(await figures(worker)).toEqual([1100, 592.5, 5, 8302.5]);
      expect(await figures(senior)).toEqual([1837, 2045, 9, 14_109]);
      expect(await figures(low)).toEqual([550, 0, 2.5, 4447.5]);

      const { incomeTaxCalc, levyLines } = await itemOf(worker);
      expect(incomeTaxCalc).toMatchObject({
        name: 'ضريبة كسب العمل',
        days: 30,
        base: 8900,
        annualNet: 86_800,
        annualTax: 7110,
        exemption: 20_000,
      });
      expect(levyLines).toMatchObject([{ key: 'martyrs_fund', amount: 5 }]);
    });

    it('المعاملة الضريبية لكل موظف', async () => {
      await company('EG');
      const disabled = await person(10_000, {
        salary: { taxCategory: 'disabled' },
      });
      const secondary = await person(3000, {
        salary: { taxCategory: 'secondary' },
      });
      const exempt = await person(50_000, {
        salary: { taxCategory: 'exempt' },
      });
      const insured = await person(10_000, {
        salary: { taxPrivateInsurance: 500 },
      });
      await generate();
      expect((await figures(disabled))[1]).toBe(425.83);
      expect((await figures(secondary))[1]).toBe(300);
      expect((await figures(exempt))[1]).toBe(0);
      // 106,800 − 6,000 − 20,000 = 80,800 ← 5,910 ÷ 12
      expect((await figures(insured))[1]).toBe(492.5);
    });

    it('المكافأة خاضعة ولو صُرفت مباشرة، ونهاية الخدمة ورصيد إجازاتها لا', async () => {
      await company('EG');
      const bonus = await person(10_000);
      const direct = await person(10_000);
      const leaver = await person(10_000);
      const encashed = await person(10_000);
      const row = (employeeId: string, over: Record<string, unknown>) => ({
        employeeId,
        tenantId: tenant.tenantId,
        ...over,
      });
      const bonuses = dataSource.getRepository('Bonus');
      for (const [employee, payoutMethod] of [
        [bonus, 'payroll'],
        [direct, 'direct'],
      ] as const) {
        await bonuses.save(
          row(employee.id, {
            amount: 2000,
            status: 'approved',
            payoutDate: '2026-11-15',
            payoutMethod,
          }),
        );
      }
      const settlements = dataSource.getRepository('Settlement');
      for (const employee of [leaver, encashed]) {
        await settlements.save(
          row(employee.id, {
            settlementType: 'FULL',
            unusedLeaveDays: 6,
            dailyRate: 333.333,
            totalAmount: 2000,
            settlementDate: '2026-11-20',
          }),
        );
      }
      await dataSource.getRepository('EndOfService').save(
        row(leaver.id, {
          reason: 'استقالة',
          terminationDate: '2026-11-30',
          payoutDate: '2026-11-30',
          serviceYears: 6.9,
          lastBasicSalary: 8000,
          eosAmount: 30_000,
        }),
      );
      await generate();

      // 12,000 × 12 − 13,200 − 20,000 = 110,800 ← 11,910 ÷ 12
      expect((await figures(bonus))[1]).toBe(992.5);
      expect((await figures(direct))[1]).toBe(992.5);
      expect((await figures(encashed))[1]).toBe(992.5);
      expect((await figures(leaver))[1]).toBe(592.5);
    });

    it('من التحق في منتصف الشهر: أيامه، وإعفاؤها', async () => {
      await company('EG');
      const worker = await person(10_000, { startDate: '2026-11-16' });
      await generate();
      const { incomeTaxCalc } = await itemOf(worker);
      // يُصرف عن 15 يوماً: 5,000 − تأمين الشهر كاملاً 1,100 = 3,900 لـ 15 يوماً
      expect(incomeTaxCalc).toMatchObject({ days: 15, annualBase: 93_600 });
    });
  });

  describe('السنة', () => {
    it('تتراكم من مسير لمسير، وديسمبر يرد ما زاد', async () => {
      await company('EG');
      const worker = await person(40_000);
      const steady = await person(10_000);
      await generate(1, 2025);
      await generate(2, 2025);
      await dataSource
        .getRepository(Salary)
        .update({ employeeId: worker.id }, salaryOf(3000));
      await dataSource
        .getRepository(Salary)
        .update({ employeeId: steady.id }, salaryOf(12_000));
      for (let month = 3; month <= 12; month++) await generate(month, 2025);

      const months = await itemsOf(worker);
      const taxes = months.map((i) => Number(i.incomeTax));
      expect(taxes[0]).toBeGreaterThan(0);
      expect(taxes[10]).toBe(0);
      expect(taxes[11]).toBeLessThan(0);
      expect(months[11].notes).toContain('زاد خصمه');
      expect(Number(months[11].netSalary)).toBeGreaterThan(3000 - 330);

      // مجموع السنة = ضريبة ما تقاضاه فعلاً، لكلٍّ منهما
      for (const employee of [worker, steady]) {
        const items = await itemsOf(employee);
        const paid = items.reduce((sum, i) => sum + Number(i.incomeTax), 0);
        const last = items.at(-1)!.incomeTaxCalc!;
        expect(last.ytdDays).toBe(360);
        expect(Math.abs(paid - last.annualTax)).toBeLessThan(0.02);
      }
    });

    it('شركة بدأت في منتصف السنة: رصيد ما قبل النظام', async () => {
      await company('EG');
      // عشرة أشهر بعشرة آلاف قبل النظام، خُصم منها ما يطابقها
      const opened = await person(10_000, {
        salary: {
          taxOpening: { year: 2026, days: 300, base: 89_000, tax: 5925 },
        },
      });
      const underpaid = await person(10_000, {
        salary: {
          taxOpening: { year: 2026, days: 300, base: 89_000, tax: 5000 },
        },
      });
      const stale = await person(10_000, {
        salary: { taxOpening: { year: 2025, days: 360, base: 1, tax: 9999 } },
      });
      await generate();
      expect((await figures(opened))[1]).toBe(592.5);
      expect((await figures(underpaid))[1]).toBe(1517.5);
      expect((await figures(stale))[1]).toBe(592.5);
    });

    it('حذف مسودة وإعادتها لا يضاعف ما مضى', async () => {
      await company('EG');
      const worker = await person(10_000);
      await generate(10);
      const id = await generate(11);
      await api().delete(`/payroll/${id}`).set(admin()).expect(200);
      await generate(11);
      const { incomeTaxCalc } = await itemOf(worker);
      expect(incomeTaxCalc).toMatchObject({ ytdDays: 60, tax: 592.5 });
    });
  });

  describe('الدولة والإعداد', () => {
    it('دولة بلا ضريبة رواتب لا يُخصم فيها شيء ولا تُفعَّل', async () => {
      await company('SA');
      const worker = await person(10_000);
      await generate();
      const item = await itemOf(worker);
      expect(Number(item.incomeTax)).toBe(0);
      expect(item.incomeTaxCalc).toBeNull();
      const denied = await settings({ incomeTaxEnabled: true }, 400);
      expect(message(denied)).toContain('لا ضريبة دخل');
    });

    it('دولة ضريبتها لم تُكتب بعد: تقول ذلك ولا تخصم رقماً غلط', async () => {
      await company('JO');
      const worker = await person(1000);
      await generate();
      expect((await figures(worker))[1]).toBe(0);
      const denied = await settings({ incomeTaxEnabled: true }, 400);
      expect(message(denied)).toContain('لا يحسبها النظام بعد');
      const labor = data<{ salaryTax: boolean; incomeTax: unknown }>(
        await api().get('/hr-settings/labor').set(admin()).expect(200),
      );
      expect(labor).toMatchObject({ salaryTax: true, incomeTax: null });
    });

    it('شركة أوقفتها: لا ضريبة ولا صندوق، ولا يعيدها تغيير الدولة', async () => {
      await company('EG');
      await settings({ incomeTaxEnabled: false });
      // النقل قبل أول مسير: بعده تمنعه المبالغ المسجّلة (countries.e2e)
      await app.get(TenantsService).update(tenant.tenantId, { country: 'SA' });
      await app.get(TenantsService).update(tenant.tenantId, { country: 'EG' });
      const kept = data<{ incomeTaxEnabled: boolean }>(
        await api().get('/hr-settings').set(admin()).expect(200),
      );
      expect(kept.incomeTaxEnabled).toBe(false);

      const worker = await person(10_000);
      await generate();
      expect(await figures(worker)).toEqual([1100, 0, 0, 8900]);
    });

    it('الشرائح كما تعرضها الواجهة، والمعاينة بنفس حساب المسير', async () => {
      await company('EG');
      const labor = data<{
        incomeTax: {
          enabled: boolean;
          tables: { upTo: number | null; slabs: { rate: number }[] }[];
        };
      }>(await api().get('/hr-settings/labor').set(admin()).expect(200));
      expect(labor.incomeTax.enabled).toBe(true);
      expect(labor.incomeTax.tables.map((t) => t.upTo)).toEqual([
        600_000,
        700_000,
        800_000,
        900_000,
        1_200_000,
        null,
      ]);
      const preview = data<{
        net: number;
        insurance: { employee: number };
        tax: { tax: number };
        levies: { amount: number }[];
      }>(
        await api()
          .post('/hr-settings/pay-preview')
          .set(admin())
          .send({
            nationalityType: 'saudi',
            basicSalary: 8000,
            housingAllowance: 2000,
            totalSalary: 10_000,
          })
          .expect(200),
      );
      // المعاينة بشهر اليوم، وحصة الموظف تزيد نصفاً في المئة كل سبع سنوات
      // (11% حتى 2026 ثم 11.5%): كل 50 أكثر في الاشتراك تقلّل الضريبة 10
      const raised = new Date().getFullYear() >= 2027;
      expect(preview.insurance.employee).toBe(raised ? 1150 : 1100);
      expect(preview.tax.tax).toBe(raised ? 582.5 : 592.5);
      expect(preview.net).toBe(raised ? 8262.5 : 8302.5);
      expect(preview.levies[0].amount).toBe(5);

      // غير مشترك في التأمينات: وعاؤه راتبه كله
      const uninsured = data<{ insurance: { employee: number } }>(
        await api()
          .post('/hr-settings/pay-preview')
          .set(admin())
          .send({
            nationalityType: 'saudi',
            basicSalary: 8000,
            totalSalary: 10_000,
            insuranceEnrolled: false,
          })
          .expect(200),
      );
      expect(uninsured.insurance.employee).toBe(0);
    });
  });

  describe('القسيمة والكشف والقيد', () => {
    it('القسيمة تقول ما خُصم ولماذا', async () => {
      await company('EG');
      await withAdminUser();
      const worker = await person(10_000);
      const payrollId = await generate();
      await disburse(payrollId);
      const user = {
        employeeId: worker.id,
        tenantId: tenant.tenantId,
      } as CurrentUserData;
      const payslips = app.get(MyPayslipsService, { strict: false });
      const [{ id }] = await payslips.list(user);
      const slip = await payslips.detail(user, id);
      expect(slip.deductions.map((d) => [d.label, Number(d.amount)])).toEqual([
        ['التأمينات الاجتماعية', 1100],
        ['ضريبة كسب العمل', 592.5],
        ['صندوق تكريم الشهداء', 5],
      ]);
      expect(slip.incomeTax).toMatchObject({ annualNet: 86_800 });
    });

    it('الكشف السنوي: ما يُورَّد كل شهر، وتسوية كل موظف', async () => {
      await company('EG');
      await withAdminUser();
      const worker = await person(10_000);
      await person(3000, { salary: { taxCategory: 'secondary' } });
      const opened = await person(10_000, {
        salary: {
          taxOpening: { year: 2026, days: 270, base: 80_100, tax: 5000 },
        },
      });
      for (const month of [10, 11]) await disburse(await generate(month));
      // مسودة لا تدخل الكشف
      await generate(9);

      const statement = data<TaxStatement>(
        await api().get('/payroll-tax/2026').set(admin()).expect(200),
      );
      expect(statement.name).toBe('ضريبة كسب العمل');
      expect(statement.levyName).toBe('صندوق تكريم الشهداء');
      expect(statement.months.map((m) => [m.month, m.employees])).toEqual([
        [10, 3],
        [11, 3],
      ]);
      const row = (employee: Employee) =>
        statement.rows.find((r) => r.employeeId === employee.id)!;
      expect(row(worker)).toMatchObject({ days: 60, tax: '1185', due: '1185' });
      expect(row(worker).difference).toBe('0');
      expect(row(opened)).toMatchObject({ days: 330, openingTax: '5000' });
      expect(Number(row(opened).difference)).toBe(0);
      expect(
        statement.rows.find((r) => r.category === 'secondary'),
      ).toMatchObject({ tax: '600', due: '600', difference: '0' });

      await api()
        .get('/payroll-tax/2026/export/excel')
        .set(admin())
        .expect(200);
      await api()
        .get('/payroll-tax/2026')
        .set({ Authorization: `Bearer ${await tenant.tokenWith([])}` })
        .expect(403);
      await api()
        .get('/payroll-tax/2026')
        .set({
          Authorization: `Bearer ${await tenant.tokenWith([PERMS.PAYROLL_VIEW.name])}`,
        })
        .expect(200);
    });

    it('الكشف من القسائم: رصيد كُتب بعدها أو معاملة تغيّرت لا تخلق فرقاً', async () => {
      await company('EG');
      await withAdminUser();
      const late = await person(10_000);
      const moved = await person(3000, {
        salary: { taxCategory: 'secondary' },
      });
      const list = await api().get('/salaries').set(admin()).expect(200);
      const salaryId = (employee: Employee) =>
        data<{ id: string; employeeId: string }[]>(list).find(
          (s) => s.employeeId === employee.id,
        )!.id;
      const patch = (employee: Employee, body: Record<string, unknown>) =>
        api()
          .patch(`/salaries/${salaryId(employee)}`)
          .set(admin())
          .send({ paymentMethod: 'CASH', ...body })
          .expect(200);
      await disburse(await generate(10));
      await patch(late, {
        taxOpening: { year: 2026, days: 270, base: 80_100, tax: 5000 },
      });
      await patch(moved, { taxCategory: 'main' });

      const statement = async () =>
        data<TaxStatement>(
          await api().get('/payroll-tax/2026').set(admin()).expect(200),
        );
      const row = async (employee: Employee) =>
        (await statement()).rows.find((r) => r.employeeId === employee.id)!;
      // تعديل حقل واحد لا يمس بدلاً لم يُرسل
      const kept = await dataSource
        .getRepository(Salary)
        .findOneByOrFail({ employeeId: late.id });
      expect([kept.housingAllowance, kept.totalSalary].map(Number)).toEqual([
        2000, 10_000,
      ]);
      expect(await row(late)).toMatchObject({
        days: 30,
        openingTax: '0',
        difference: '0',
      });

      // المسير التالي يأخذ الرصيد، والمعاملة الجديدة من شهرها
      await disburse(await generate(11));
      expect(await row(late)).toMatchObject({
        days: 330,
        openingBase: '80100',
        openingTax: '5000',
        difference: '0',
      });
      expect(await row(moved)).toMatchObject({
        category: 'main',
        days: 60,
        tax: '300',
        due: '300',
        difference: '0',
      });
    });

    it('القيد: المستقطع التزام للمصلحة وللصندوق، ومتزن', async () => {
      await company('EG');
      await withAdminUser();
      await api()
        .post('/accounting/activate')
        .set(admin())
        .send({})
        .expect(201);
      await person(10_000);
      await person(18_000);
      await disburse(await generate(11));
      const synced = data<{ posted: number; failed: number }>(
        await api().post('/accounting/sync').set(admin()).expect(200),
      );
      expect(synced).toMatchObject({ posted: 1, failed: 0 });
      const balance = async (systemKey: string) => {
        const [row] = await dataSource.query<{ value: string }[]>(
          `SELECT COALESCE(SUM(l.credit - l.debit), 0) AS value
             FROM journal_lines l JOIN accounts a ON a.id = l."accountId"
            WHERE a."tenantId" = $1 AND a."systemKey" = $2`,
          [tenant.tenantId, systemKey],
        );
        return Number(row.value);
      };
      expect(await balance('payroll_tax_payable')).toBe(592.5 + 2045);
      expect(await balance('payroll_levies_payable')).toBe(14);
      expect(await balance('cash')).toBe(8302.5 + 14_109);
    });

    it('شركة فعّلت المحاسبة قبل الضريبة: يُتبنّى حسابها ولا يُكرَّر', async () => {
      await company('EG');
      await withAdminUser();
      await api()
        .post('/accounting/activate')
        .set(admin())
        .send({})
        .expect(201);
      const accounts = dataSource.getRepository(Account);
      const where = { tenantId: tenant.tenantId };
      const before = await accounts.findOneByOrFail({
        ...where,
        systemKey: 'payroll_tax_payable',
      });
      // كما كانت شجرتها: الحساب موجود بلا مفتاح، والصندوق لم يكن فيها
      await accounts.update({ id: before.id }, { systemKey: null });
      await accounts.delete({
        ...where,
        systemKey: 'payroll_levies_payable',
      });

      await person(10_000);
      await disburse(await generate(11));
      await api().post('/accounting/sync').set(admin()).expect(200);
      const taxAccounts = await accounts.findBy({
        ...where,
        name: before.name,
      });
      expect(taxAccounts.map((a) => [a.id, a.systemKey])).toEqual([
        [before.id, 'payroll_tax_payable'],
      ]);
      expect(
        await accounts.countBy({
          ...where,
          systemKey: 'payroll_levies_payable',
        }),
      ).toBe(1);
    });
  });

  describe('أقل قرض', () => {
    const limits = (employee: Employee) =>
      app
        .get(LoansService, { strict: false })
        .limits(tenant.tenantId, employee.id);
    const loan = (employee: Employee, totalAmount: number) =>
      api()
        .post(`/loans/admin/${employee.id}`)
        .set(admin())
        .send({ totalAmount, installmentsCount: 4, startDate: '2026-12-01' });

    it('لدول الريال 500 كما كان، ولغيرها بلا حد', async () => {
      await company('SA');
      const saudi = await person(10_000);
      expect((await limits(saudi)).minAmount).toBe(500);
      const denied = await loan(saudi, 400).expect(400);
      expect(message(denied)).toContain('500');
      await loan(saudi, 600).expect(201);

      await company('KW');
      const kuwaiti = await person(1000);
      expect((await limits(kuwaiti)).minAmount).toBe(0);
      await loan(kuwaiti, 60).expect(201);
      await loan(kuwaiti, 0).expect(400);
      await loan(kuwaiti, -5).expect(400);
    });

    it('تحدده الشركة، ويعود لأصل دولتها بإفراغه', async () => {
      await company('EG');
      const worker = await person(20_000);
      await settings({ minLoanAmount: 5000 });
      expect((await limits(worker)).minAmount).toBe(5000);
      const denied = await loan(worker, 4000).expect(400);
      expect(message(denied)).toContain('5000');
      await settings({ minLoanAmount: null });
      await loan(worker, 4000).expect(201);

      await company('SA');
      await settings({ minLoanAmount: 0 });
      expect((await limits(await person(10_000))).minAmount).toBe(0);
    });
  });
});
