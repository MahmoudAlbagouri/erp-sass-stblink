// التأمينات الاجتماعية حسب دولة الشركة (common/constants/labor): فروع بنسب مؤرَّخة
// على أجر الدولة ضمن حدّيه — أو النسب المخصصة التي ضبطتها الشركة.
import { BadRequestException } from '@nestjs/common';
import Decimal from 'decimal.js';
import {
  cohortOf,
  getLabor,
  type InsuranceBranch,
  type InsuranceRate,
  type NationalityGroup,
  type WageBase,
} from '../../common/constants/labor';
import { roundMoney } from '../../common/utils/money.util';
import { NationalityType } from '../employees/entities/employee.entity';
import type { HrPolicy } from './hr-settings.service';

export interface InsuranceInput {
  nationalityType?: NationalityType | string | null;
  basicSalary: Decimal.Value;
  housingAllowance: Decimal.Value;
  /** إجمالي الراتب (دول أجر اشتراكها الإجمالي) */
  totalSalary: Decimal.Value;
  /** false = غير مسجّل في التأمينات */
  enrolled: boolean;
  /** نظامه داخل فئته (قديم/جديد)؛ فارغ = الافتراضي */
  cohort?: string | null;
  /** أجر الاشتراك المسجّل إن اختلف عن راتبه */
  insuranceWage?: Decimal.Value | null;
  /** نسبتان خاصتان بالموظف تحلان محل نسبة القانون (فارغة = القانون) */
  employeeRate?: Decimal.Value | null;
  employerRate?: Decimal.Value | null;
  /** شهر المسير YYYY-MM: كل شهر بنسبته */
  month: string;
  /** سنوات خدمته آخر الشهر (فروع تتغير بها) */
  serviceYears?: number;
}

export interface InsuranceLine {
  key: string;
  name: string;
  base: number;
  employeeRate: number;
  employerRate: number;
  employee: number;
  employer: number;
}

export interface InsuranceShares {
  /** أكبر وعاء بين الفروع (للعرض) */
  base: number;
  /** مجموع النسب */
  employeeRate: number;
  employerRate: number;
  /** تُخصم من الراتب */
  employee: number;
  /** على المنشأة */
  employer: number;
  lines: InsuranceLine[];
}

export const NO_INSURANCE: InsuranceShares = {
  base: 0,
  employeeRate: 0,
  employerRate: 0,
  employee: 0,
  employer: 0,
  lines: [],
};

/** مواطن أو وافد؛ null = خارج الكفالة/متعاقد خارجي: ليس على تأمينات المنشأة */
export function groupOf(
  nationalityType?: NationalityType | string | null,
): NationalityGroup | null {
  if (nationalityType === NationalityType.SAUDI) return 'citizen';
  if (nationalityType === NationalityType.NON_SAUDI) return 'expat';
  return null;
}

/** آخر نسبة بدأت قبل الشهر أو فيه (null = لم تبدأ بعد) */
export function rateIn(
  branch: InsuranceBranch,
  month: string,
): InsuranceRate | null {
  let found: InsuranceRate | null = null;
  for (const rate of branch.rates) if (rate.from <= month) found = rate;
  return found;
}

/** نظام تأمينات مذكور لدولة الشركة (فارغ = الافتراضي) */
export function assertCohort(country: string, cohort?: string | null): void {
  if (!cohort) return;
  const scheme = getLabor(country).insurance;
  const known = [...(scheme?.citizen ?? []), ...(scheme?.expat ?? [])];
  if (!known.some((c) => c.key === cohort)) {
    throw new BadRequestException('نظام التأمينات غير معروف لدولة الشركة');
  }
}

/** الفروع السارية على الموظف في الشهر: من القانون، أو فرع واحد من نسب الشركة */
function branchesOf(
  policy: HrPolicy,
  group: NationalityGroup,
  input: InsuranceInput,
): { base: WageBase; branches: readonly InsuranceBranch[] } {
  const scheme = getLabor(policy.country).insurance;
  if (policy.insuranceMode === 'custom') {
    const citizen = group === 'citizen';
    return {
      base: policy.insuranceBase ?? scheme?.base ?? 'total',
      branches: [
        {
          key: 'custom',
          name: scheme?.name ?? 'التأمينات الاجتماعية',
          rates: [
            {
              from: '0000-00',
              employee: citizen
                ? policy.citizenEmployeeRate
                : policy.expatEmployeeRate,
              employer: citizen
                ? policy.citizenEmployerRate
                : policy.expatEmployerRate,
              floor: policy.insuranceMinBase ?? undefined,
              ceiling: policy.insuranceMaxBase ?? undefined,
            },
          ],
        },
      ],
    };
  }
  if (!scheme) return { base: 'total', branches: [] };
  const years = input.serviceYears ?? 0;
  return {
    base: scheme.base,
    branches: (cohortOf(scheme, group, input.cohort)?.branches ?? []).filter(
      ({ service }) =>
        !service ||
        (years >= (service.from ?? 0) && years < (service.to ?? Infinity)),
    ),
  };
}

/** الأجر الذي يدخل فرعاً: أجر الاشتراك المسجّل إن وُجد، وإلا من الراتب */
function wageOf(
  input: InsuranceInput,
  base: WageBase,
  housingCap?: number,
): Decimal {
  if (input.insuranceWage !== null && input.insuranceWage !== undefined) {
    return new Decimal(input.insuranceWage);
  }
  const basic = new Decimal(input.basicSalary || 0);
  if (base === 'basic') return basic;
  if (base === 'total') return new Decimal(input.totalSalary || 0);
  const housing = new Decimal(input.housingAllowance || 0);
  return basic.plus(
    housingCap === undefined ? housing : Decimal.min(housing, housingCap),
  );
}

const within = (wage: Decimal, rate: InsuranceRate): Decimal => {
  let base = wage;
  if (rate.floor !== undefined) base = Decimal.max(base, rate.floor);
  if (rate.ceiling !== undefined) base = Decimal.min(base, rate.ceiling);
  return base;
};

interface RawLine {
  key: string;
  name: string;
  base: Decimal;
  employeeRate: Decimal;
  employerRate: Decimal;
}

/** نسبة خاصة بالموظف: سطر واحد على وعاء أول فرع، والطرف غير المحدد كما هو */
function overridden(lines: RawLine[], input: InsuranceInput): RawLine[] {
  const employee = input.employeeRate ?? null;
  const employer = input.employerRate ?? null;
  if (employee === null && employer === null) return lines;
  const [first] = lines;
  const sum = (pick: (line: RawLine) => Decimal) =>
    lines.reduce((total, line) => total.plus(pick(line)), new Decimal(0));
  return [
    {
      key: 'own',
      name: 'نسبة خاصة بالموظف',
      base: first.base,
      employeeRate:
        employee === null ? sum((l) => l.employeeRate) : new Decimal(employee),
      employerRate:
        employer === null ? sum((l) => l.employerRate) : new Decimal(employer),
    },
  ];
}

export function insuranceShares(
  policy: HrPolicy,
  input: InsuranceInput,
  decimals: number,
): InsuranceShares {
  const group = groupOf(input.nationalityType);
  if (!policy.insuranceEnabled || !input.enrolled || !group) {
    return NO_INSURANCE;
  }
  const { base, branches } = branchesOf(policy, group, input);
  const raw: RawLine[] = [];
  for (const branch of branches) {
    const rate = rateIn(branch, input.month);
    const wage = wageOf(input, branch.base ?? base, branch.housingCap);
    if (!rate || wage.lte(0)) continue;
    const below = branch.employerBelow;
    raw.push({
      key: branch.key,
      name: branch.name,
      base: within(wage, rate),
      employeeRate: new Decimal(rate.employee),
      employerRate: new Decimal(
        below && wage.lt(below.wage) ? below.rate : rate.employer,
      ),
    });
  }
  // بلا فرع سارٍ: النسبة الخاصة بالموظف وحدها تُطبَّق على أجره
  if (!raw.length) {
    const wage = wageOf(input, base);
    const own = input.employeeRate ?? input.employerRate ?? null;
    if (own === null || wage.lte(0)) return NO_INSURANCE;
    raw.push({
      key: 'own',
      name: 'نسبة خاصة بالموظف',
      base: wage,
      employeeRate: new Decimal(0),
      employerRate: new Decimal(0),
    });
  }
  return totalsOf(overridden(raw, input), decimals);
}

/** المجموع يُقرَّب مرة واحدة، وفرق تقريب السطور على أكبرها: السطور تساوي المجموع */
function totalsOf(raw: RawLine[], decimals: number): InsuranceShares {
  const exact = (pick: (line: RawLine) => Decimal) =>
    raw.reduce(
      (sum, line) => sum.plus(line.base.times(pick(line)).div(100)),
      new Decimal(0),
    );
  const employee = roundMoney(
    exact((l) => l.employeeRate),
    decimals,
  );
  const employer = roundMoney(
    exact((l) => l.employerRate),
    decimals,
  );
  const lines = raw.map((line) => ({
    key: line.key,
    name: line.name,
    base: roundMoney(line.base, decimals),
    employeeRate: line.employeeRate.toNumber(),
    employerRate: line.employerRate.toNumber(),
    employee: roundMoney(line.base.times(line.employeeRate).div(100), decimals),
    employer: roundMoney(line.base.times(line.employerRate).div(100), decimals),
  }));
  const settle = (side: 'employee' | 'employer', total: number) => {
    const sum = lines.reduce((s, l) => s.plus(l[side]), new Decimal(0));
    const largest = lines.reduce((a, b) => (b[side] > a[side] ? b : a));
    largest[side] = new Decimal(largest[side])
      .plus(new Decimal(total).minus(sum))
      .toNumber();
  };
  settle('employee', employee);
  settle('employer', employer);

  const rates = (side: 'employeeRate' | 'employerRate') =>
    lines.reduce((s, l) => s.plus(l[side]), new Decimal(0)).toNumber();
  return {
    base: Math.max(...lines.map((l) => l.base)),
    employeeRate: rates('employeeRate'),
    employerRate: rates('employerRate'),
    employee,
    employer,
    lines,
  };
}
