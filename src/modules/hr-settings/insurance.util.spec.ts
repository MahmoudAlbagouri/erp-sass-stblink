import { NationalityType } from '../employees/entities/employee.entity';
import type { HrPolicy } from './hr-settings.service';
import {
  type InsuranceInput,
  insuranceShares,
  NO_INSURANCE,
} from './insurance.util';

const policy = (country: string, over: Partial<HrPolicy> = {}): HrPolicy => ({
  country,
  insuranceEnabled: true,
  insuranceAuto: true,
  insuranceMode: 'law',
  insuranceBase: null,
  citizenEmployeeRate: 9.75,
  citizenEmployerRate: 11.75,
  expatEmployeeRate: 0,
  expatEmployerRate: 2,
  insuranceMinBase: null,
  insuranceMaxBase: null,
  incomeTaxEnabled: false,
  incomeTaxAuto: true,
  minLoanAmount: null,
  minLoan: 0,
  debtDeductionPercent: 25,
  debtExcess: 'defer',
  debtDeductionAuto: true,
  debtDeductionOf: 'total',
  loanEosLimit: true,
  requestEligibilityDays: 5,
  approvalMode: 'single',
  approvalLevels: 1,
  departmentHeadApproves: false,
  notifyLate: true,
  auditRetentionMonths: 24,
  dayRateWage: 'basic',
  dayRateDivisor: 'thirty',
  wpsEmployerId: null,
  wpsRoutingCode: null,
  wpsReference: null,
  ...over,
});

const EXPAT = { nationalityType: NationalityType.NON_SAUDI };

/** أساسي وسكن، والإجمالي مجموعهما */
const wage = (
  basic: number,
  housing = 0,
  over: Partial<InsuranceInput> = {},
): InsuranceInput => ({
  nationalityType: NationalityType.SAUDI,
  basicSalary: basic,
  housingAllowance: housing,
  totalSalary: basic + housing,
  enrolled: true,
  month: '2026-11',
  ...over,
});

/** [حصة الموظف، حصة المنشأة] */
const sides = (
  country: string,
  input: InsuranceInput,
  decimals = 2,
  over: Partial<HrPolicy> = {},
) => {
  const shares = insuranceShares(policy(country, over), input, decimals);
  return [shares.employee, shares.employer];
};

describe('التأمينات بقانون الدولة', () => {
  describe('السعودية: الأساسي والسكن', () => {
    it('النظام الحالي 9.75% و11.75%، وفروعه تساوي مجموعه', () => {
      const shares = insuranceShares(
        policy('SA'),
        wage(8000, 2000, { totalSalary: 11_000 }),
        2,
      );
      expect(shares).toMatchObject({
        base: 10_000,
        employeeRate: 9.75,
        employerRate: 11.75,
        employee: 975,
        employer: 1175,
      });
      expect(shares.lines.map((l) => [l.key, l.employee, l.employer])).toEqual([
        ['annuities', 900, 900],
        ['saned', 75, 75],
        ['hazards', 0, 200],
      ]);
    });

    it.each([
      ['2024-08', 9.75, 11.75],
      ['2025-07', 10.25, 12.25],
      ['2026-06', 10.25, 12.25],
      ['2026-07', 10.75, 12.75],
      ['2027-07', 11.25, 13.25],
      ['2028-07', 11.75, 13.75],
      ['2035-01', 11.75, 13.75],
    ])('النظام الجديد في %s', (month, employee, employer) => {
      const shares = insuranceShares(
        policy('SA'),
        wage(10_000, 0, { cohort: 'new_2024', month }),
        2,
      );
      expect([shares.employeeRate, shares.employerRate]).toEqual([
        employee,
        employer,
      ]);
    });

    it('غير السعودي 2% على المنشأة وحدها، والحدّان', () => {
      expect(sides('SA', wage(8000, 2000, EXPAT))).toEqual([0, 200]);
      expect(sides('SA', wage(50_000, 10_000))).toEqual([4387.5, 5287.5]);
      expect(sides('SA', wage(1000))).toEqual([146.25, 176.25]);
    });
  });

  describe('بقية الخليج', () => {
    it('الإمارات: القديم، والجديد بدعم الدولة تحت 20000، وأبوظبي', () => {
      const modern = { cohort: 'law_57_2023' };
      expect(sides('AE', wage(10_000, 5000))).toEqual([750, 1875]);
      expect(sides('AE', wage(15_000, 0, modern))).toEqual([1650, 1875]);
      expect(sides('AE', wage(20_000, 0, modern))).toEqual([2200, 3000]);
      expect(sides('AE', wage(90_000, 0, modern))).toEqual([7700, 10_500]);
      const abuDhabi = { cohort: 'abu_dhabi' };
      expect(sides('AE', wage(10_000, 0, abuDhabi))).toEqual([500, 1500]);
      expect(sides('AE', wage(9000, 0, EXPAT))).toEqual([0, 0]);
    });

    it('الكويت: 8% حتى 2750 و2.5% حتى 1500، بثلاث خانات', () => {
      expect(sides('KW', wage(1000), 3)).toEqual([105, 115]);
      expect(sides('KW', wage(4000), 3)).toEqual([257.5, 316.25]);
      expect(sides('KW', wage(100), 3)).toEqual([24.15, 26.45]);
      expect(sides('KW', wage(1000, 0, EXPAT), 3)).toEqual([0, 0]);
    });

    it('قطر: السكن لا يدخل منه فوق 6000', () => {
      expect(sides('QA', wage(20_000, 10_000))).toEqual([1820, 3640]);
    });

    it('البحرين: حصة المنشأة تزيد كل يناير، ومكافأة الوافد بسنوات خدمته', () => {
      const at = (month: string) => sides('BH', wage(1000, 0, { month }), 3);
      expect(at('2026-11')).toEqual([80, 180]);
      expect(at('2027-01')).toEqual([80, 190]);
      expect(at('2028-03')).toEqual([80, 200]);
      const expat = (serviceYears: number) =>
        sides('BH', wage(1000, 0, { ...EXPAT, serviceYears }), 3);
      expect(expat(1)).toEqual([10, 72]);
      expect(expat(3)).toEqual([10, 114]);
    });

    it('عُمان: المرضية من يوليو 2026، وادخار الوافد من يوليو 2027', () => {
      const june = wage(1000, 0, { month: '2026-06' });
      expect(sides('OM', june, 3)).toEqual([80, 135]);
      expect(sides('OM', wage(1000), 3)).toEqual([80, 145]);
      // المعاش والإصابة بسقف 3000، والباقي بلا سقف
      expect(sides('OM', wage(5000), 3)).toEqual([250, 485]);
      expect(sides('OM', wage(400, 100, EXPAT), 3)).toEqual([0, 10]);
      const savings = { ...EXPAT, month: '2027-07' };
      expect(sides('OM', wage(400, 100, savings), 3)).toEqual([0, 46]);
    });
  });

  describe('الشام والعراق', () => {
    it('الأردن 7.5% و14.25% بسقف السنة، لكل الجنسيات', () => {
      expect(sides('JO', wage(1000), 3)).toEqual([75, 142.5]);
      expect(sides('JO', wage(5000), 3)).toEqual([279.975, 531.953]);
      expect(sides('JO', wage(1000, 0, EXPAT), 3)).toEqual([75, 142.5]);
    });

    it('العراق: الوافد تتحمل المنشأة عنه 20%', () => {
      expect(sides('IQ', wage(1_000_000), 3)).toEqual([50_000, 120_000]);
      expect(sides('IQ', wage(1_000_000, 0, EXPAT), 3)).toEqual([
        50_000, 200_000,
      ]);
    });

    it('لبنان: لكل فرع سقفه', () => {
      // 120م×3% — 120م×8% + 28م×6% + 200م×8.5%
      expect(sides('LB', wage(200_000_000))).toEqual([3_600_000, 28_280_000]);
    });

    it('فلسطين بلا ضمان', () => {
      expect(insuranceShares(policy('PS'), wage(5000), 2)).toBe(NO_INSURANCE);
    });
  });

  describe('مصر والمغرب العربي', () => {
    it('مصر بحدّي السنة، ونقطة المعاشات من يناير 2027', () => {
      expect(sides('EG', wage(10_000))).toEqual([1100, 1875]);
      expect(sides('EG', wage(30_000))).toEqual([1837, 3131.25]);
      expect(sides('EG', wage(2000))).toEqual([297, 506.25]);
      const next = wage(30_000, 0, { month: '2027-01' });
      expect(sides('EG', next)).toEqual([2219.5, 3715.25]);
    });

    it('المغرب: سقف CNSS وحده', () => {
      // 6000×4.48% + 10000×2.26% = 494.80 (مثال المصدر)
      expect(sides('MA', wage(10_000))).toEqual([494.8, 1749.8]);
    });

    it('تونس قبل 2025 وبعدها، والجزائر، وليبيا', () => {
      expect(sides('TN', wage(2000), 3)).toEqual([193.6, 341.4]);
      const before = wage(2000, 0, { month: '2024-12' });
      expect(sides('TN', before, 3)).toEqual([183.6, 331.4]);
      expect(sides('DZ', wage(100_000))).toEqual([9000, 25_500]);
      expect(sides('LY', wage(2000), 3)).toEqual([122.5, 287]);
    });
  });

  describe('قواعد عامة', () => {
    it('مغلقة، غير مسجّل، خارج الكفالة، راتب صفر: لا تأمينات', () => {
      const off = policy('SA', { insuranceEnabled: false });
      expect(insuranceShares(off, wage(5000), 2)).toBe(NO_INSURANCE);
      const outside = NationalityType.OUTSIDE_SPONSORSHIP;
      for (const input of [
        wage(5000, 0, { enrolled: false }),
        wage(5000, 0, { nationalityType: outside }),
        wage(0),
      ]) {
        expect(insuranceShares(policy('SA'), input, 2)).toBe(NO_INSURANCE);
      }
    });

    it('أجر الاشتراك المسجّل بدل الراتب، وبحدّيه', () => {
      const low = wage(30_000, 0, { insuranceWage: 5000 });
      expect(sides('EG', low)).toEqual([550, 937.5]);
      const high = wage(30_000, 0, { insuranceWage: '99999' });
      expect(sides('EG', high)).toEqual([1837, 3131.25]);
    });

    it('نسبة خاصة (ولو صفراً) تسبق القانون، والطرف الآخر كما هو', () => {
      const own = wage(10_000, 0, { employeeRate: 10.25 });
      expect(sides('SA', own)).toEqual([1025, 1175]);
      const zero = wage(10_000, 0, { employeeRate: 0 });
      expect(sides('SA', zero)).toEqual([0, 1175]);
    });

    it('خليجي بنظام دولته: لا فرع له هنا، ونسبته الخاصة تُطبَّق', () => {
      const gulf = { ...EXPAT, employeeRate: 5, employerRate: 12.5 };
      expect(sides('AE', wage(10_000, 0, gulf))).toEqual([500, 1250]);
    });

    it('النسب المخصصة تحل محل القانون بأجرها وحدّيها', () => {
      const custom: Partial<HrPolicy> = {
        insuranceMode: 'custom',
        insuranceBase: 'basic',
        citizenEmployeeRate: 7,
        citizenEmployerRate: 17.1,
        insuranceMinBase: 1000,
        insuranceMaxBase: 4000,
      };
      expect(sides('SY', wage(3000, 2000), 2, custom)).toEqual([210, 513]);
      expect(sides('SY', wage(9000), 2, custom)).toEqual([280, 684]);
      expect(sides('SY', wage(500), 2, custom)).toEqual([70, 171]);
      // دولة بلا نظام: المخصصة تعمل
      expect(sides('PS', wage(2000), 2, custom)).toEqual([140, 342]);
    });

    it('السطور تساوي المجموع بعد التقريب', () => {
      const shares = insuranceShares(policy('MA'), wage(7777.77), 2);
      const total = (pick: 'employee' | 'employer') =>
        Number(shares.lines.reduce((s, l) => s + l[pick], 0).toFixed(2));
      expect(total('employee')).toBe(shares.employee);
      expect(total('employer')).toBe(shares.employer);
    });
  });
});
