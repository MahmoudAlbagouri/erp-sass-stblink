// قانون عمل الدولة كما تعرضه الواجهة: مسمياته، ونسب هذا الشهر وما سيتغير بعده.
import { getCountry } from '../../common/constants/countries';
import {
  getLabor,
  type AnnualLeaveLaw,
  type InsuranceCohort,
  nationalityLabels,
  type OvertimeLaw,
  type WageBase,
} from '../../common/constants/labor';
import { overtimeLawOf } from '../attendance/utils/overtime';
import type { HrPolicy } from './hr-settings.service';
import { taxRateIn } from './income-tax.util';
import { rateIn } from './insurance.util';

export interface BranchView {
  key: string;
  name: string;
  base: WageBase;
  employee: number;
  employer: number;
  floor: number | null;
  ceiling: number | null;
  /** لسنوات خدمة بعينها */
  service: { from: number | null; to: number | null } | null;
  /** التغيير القادم المعلن */
  next: {
    from: string;
    employee: number;
    employer: number;
    floor: number | null;
    ceiling: number | null;
  } | null;
}

export interface CohortView {
  key: string;
  name: string;
  hint: string | null;
  branches: BranchView[];
  employee: number;
  employer: number;
}

export interface LaborView {
  country: string;
  countryName: string;
  month: string;
  labels: {
    nationality: ReturnType<typeof nationalityLabels>;
    residency: string;
    nationalId: string;
    nationalIdLength: number | null;
  };
  /** نظام كفالة: تاريخ انتهاء الإقامة إلزامي للوافد */
  sponsorship: boolean;
  bank: { iban: boolean; label: string; length: number | null; hint: string };
  insurance: {
    name: string;
    base: WageBase;
    verified: boolean;
    enabled: boolean;
    mode: HrPolicy['insuranceMode'];
    notes: string[];
    citizen: CohortView[];
    expat: CohortView[];
    /** نسب مخصصة سارية بدل القانون */
    custom: {
      base: WageBase;
      citizen: { employee: number; employer: number };
      expat: { employee: number; employer: number };
    } | null;
  } | null;
  eos: {
    law: string;
    basis: WageBase;
    accrues: boolean;
    appliesTo: 'all' | 'expat';
    uninsuredOnly: boolean;
    notes: string[];
  } | null;
  /** ضريبة الدخل على الرواتب؛ null = لا تُحسب (انظر salaryTax) */
  incomeTax: {
    name: string;
    law: string;
    enabled: boolean;
    exemption: number;
    disabledExemption: number;
    secondaryRate: number;
    privateInsurance: { percent: number; max: number };
    tables: {
      from: number;
      upTo: number | null;
      slabs: { from: number; upTo: number | null; rate: number }[];
    }[];
    levies: { name: string; percent: number }[];
    notes: string[];
  } | null;
  /** في الدولة ضريبة على الرواتب، ولو لم يحسبها النظام بعد */
  salaryTax: boolean;
  /** أقل قرض في دولة الشركة ما لم تحدده (0 = بلا حد) */
  minLoan: number;
  annualLeave: AnnualLeaveLaw & { suggested: number };
  overtimePercent: number;
  /** الإضافي بالقانون بنوعه (يوم عمل، ليل، راحة، عطلة) وأساسه ونافذة الليل */
  overtime: OvertimeLaw;
  loanDeduction: { percent: number; of: WageBase; law: string } | null;
  reviewedOn: string;
  /** مرّت سنة على مراجعة أرقامها: تُراجع */
  reviewDue: boolean;
}

const sum = (values: number[]): number =>
  Number(values.reduce((total, v) => total + v, 0).toFixed(3));

function cohortView(
  cohort: InsuranceCohort,
  base: WageBase,
  month: string,
): CohortView {
  const branches = cohort.branches.flatMap<BranchView>((branch) => {
    const rate = rateIn(branch, month);
    const next = branch.rates.find((r) => r.from > month) ?? null;
    if (!rate && !next) return [];
    return [
      {
        key: branch.key,
        name: branch.name,
        base: branch.base ?? base,
        employee: rate?.employee ?? 0,
        employer: rate?.employer ?? 0,
        floor: rate?.floor ?? null,
        ceiling: rate?.ceiling ?? null,
        service: branch.service
          ? {
              from: branch.service.from ?? null,
              to: branch.service.to ?? null,
            }
          : null,
        next: next && {
          from: next.from,
          employee: next.employee,
          employer: next.employer,
          floor: next.floor ?? null,
          ceiling: next.ceiling ?? null,
        },
      },
    ];
  });
  // فروع تتناوب بسنوات الخدمة لا تُجمع معاً: أولها في المجموع
  const counted = branches.filter((b) => !b.service?.from);
  return {
    key: cohort.key,
    name: cohort.name,
    hint: cohort.hint ?? null,
    branches,
    employee: sum(counted.map((b) => b.employee)),
    employer: sum(counted.map((b) => b.employer)),
  };
}

const monthsBetween = (from: string, to: string): number => {
  const [y1, m1] = from.split('-').map(Number);
  const [y2, m2] = to.split('-').map(Number);
  return (y2 - y1) * 12 + (m2 - m1);
};

/** حدود متتابعة: كل صف يبدأ من نهاية سابقه */
const ranged = <T extends { upTo?: number }>(list: readonly T[]) =>
  list.map((item, index) => ({
    ...item,
    from: index === 0 ? 0 : (list[index - 1].upTo ?? 0),
    upTo: item.upTo ?? null,
  }));

function incomeTaxView(
  policy: HrPolicy,
  month: string,
): LaborView['incomeTax'] {
  const { incomeTax: scheme, levies = [] } = getLabor(policy.country);
  const rate = scheme && taxRateIn(scheme, month);
  if (!scheme || !rate) return null;
  return {
    name: scheme.name,
    law: scheme.law,
    enabled: policy.incomeTaxEnabled,
    exemption: rate.exemption,
    disabledExemption: rate.disabledExemption,
    secondaryRate: scheme.secondaryRate,
    privateInsurance: scheme.privateInsurance,
    tables: ranged(rate.tables).map(({ from, upTo, slabs }) => ({
      from,
      upTo,
      slabs: ranged(slabs),
    })),
    levies: levies.flatMap((levy) => {
      const now = levy.rates.filter((r) => r.from <= month).at(-1);
      return now ? [{ name: levy.name, percent: now.percent }] : [];
    }),
    notes: [...(scheme.notes ?? [])],
  };
}

export function laborViewOf(policy: HrPolicy, month: string): LaborView {
  const labor = getLabor(policy.country);
  const { insurance: scheme, eos, bank } = labor;
  return {
    country: labor.code,
    countryName: getCountry(labor.code).nameAr,
    month,
    labels: {
      nationality: nationalityLabels(labor),
      residency: labor.residencyLabel,
      nationalId: labor.nationalIdLabel,
      nationalIdLength: labor.nationalIdLength ?? null,
    },
    sponsorship: labor.sponsorship,
    bank: bank.iban
      ? {
          iban: true,
          label: 'رقم الآيبان (IBAN)',
          length: bank.length,
          hint: `${bank.length} خانة تبدأ بـ ${labor.code}`,
        }
      : { iban: false, label: bank.label, length: null, hint: bank.hint },
    insurance:
      scheme || policy.insuranceMode === 'custom'
        ? {
            name: scheme?.name ?? 'التأمينات الاجتماعية',
            base: scheme?.base ?? 'total',
            verified: scheme?.verified ?? false,
            enabled: policy.insuranceEnabled,
            mode: policy.insuranceMode,
            notes: [...(scheme?.notes ?? [])],
            citizen: (scheme?.citizen ?? []).map((c) =>
              cohortView(c, scheme!.base, month),
            ),
            expat: (scheme?.expat ?? []).map((c) =>
              cohortView(c, scheme!.base, month),
            ),
            custom:
              policy.insuranceMode === 'custom'
                ? {
                    base: policy.insuranceBase ?? scheme?.base ?? 'total',
                    citizen: {
                      employee: policy.citizenEmployeeRate,
                      employer: policy.citizenEmployerRate,
                    },
                    expat: {
                      employee: policy.expatEmployeeRate,
                      employer: policy.expatEmployerRate,
                    },
                  }
                : null,
          }
        : null,
    eos: eos && {
      law: eos.law,
      basis: eos.basis,
      accrues: eos.accrues,
      appliesTo: eos.appliesTo,
      uninsuredOnly: eos.uninsuredOnly ?? false,
      notes: [...(eos.notes ?? [])],
    },
    incomeTax: incomeTaxView(policy, month),
    salaryTax: labor.salaryTax,
    minLoan: labor.minLoan ?? 0,
    annualLeave: {
      ...labor.annualLeave,
      suggested: labor.annualLeave.suggested ?? labor.annualLeave.days,
    },
    overtimePercent: labor.overtimePercent,
    overtime: overtimeLawOf(labor.code),
    loanDeduction: labor.loanDeduction ?? null,
    reviewedOn: labor.reviewedOn,
    reviewDue: monthsBetween(labor.reviewedOn, month) >= 12,
  };
}
