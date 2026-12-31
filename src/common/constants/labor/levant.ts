// قوانين العمل والتأمينات في الشام والعراق واليمن. المصادر: docs/labor-by-country.md
import type { InsuranceBranch, LaborProfile } from './labor.types';

const REVIEWED = '2026-11';
const ALWAYS = '2000-01';

/** سقف الأجر الخاضع في الأردن يُعلن كل يناير */
const JO_CEILINGS: readonly (readonly [string, number])[] = [
  ['2025-01', 3668],
  ['2026-01', 3733],
];
const joBranch = (
  key: string,
  name: string,
  employee: number,
  employer: number,
): InsuranceBranch => ({
  key,
  name,
  rates: JO_CEILINGS.map(([from, ceiling]) => ({
    from,
    employee,
    employer,
    ceiling,
  })),
});
const JO_BRANCHES: readonly InsuranceBranch[] = [
  joBranch('pension', 'الشيخوخة والعجز والوفاة', 6.5, 11),
  joBranch('injury', 'إصابات العمل', 0, 2),
  joBranch('maternity', 'الأمومة', 0, 0.75),
  joBranch('unemployment', 'التعطل عن العمل', 1, 0.5),
];

export const JO: LaborProfile = {
  code: 'JO',
  citizen: 'أردني',
  sponsorship: false,
  residencyLabel: 'تصريح العمل',
  nationalIdLabel: 'الرقم الوطني',
  nationalIdLength: 10,
  insurance: {
    name: 'الضمان الاجتماعي',
    base: 'total',
    verified: true,
    citizen: [{ key: 'default', name: 'الأردني', branches: JO_BRANCHES }],
    expat: [{ key: 'default', name: 'غير الأردني', branches: JO_BRANCHES }],
    notes: ['سقف الأجر الخاضع يُعلن كل يناير (3,733 ديناراً لسنة 2026).'],
  },
  eos: {
    law: 'قانون العمل 8 لسنة 1996، المادة 32',
    basis: 'total',
    tiers: [{ perYear: [1, 1] }],
    appliesTo: 'all',
    uninsuredOnly: true,
    accrues: true,
    notes: ['لغير المشمولين بالضمان الاجتماعي فقط.'],
  },
  salaryTax: true,
  annualLeave: { days: 14, steps: [{ afterYears: 5, days: 21 }] },
  overtimePercent: 125,
  loanDeduction: {
    percent: 10,
    of: 'total',
    law: 'قانون العمل 8 لسنة 1996، المادة 47: القسط لا يتجاوز 10% من الأجر',
  },
  penalties: {
    days: 3,
    of: 'total',
    law: 'قانون العمل 8 لسنة 1996، المادة 48',
  },
  bank: { iban: true, length: 30 },
  reviewedOn: REVIEWED,
};

export const IQ: LaborProfile = {
  code: 'IQ',
  citizen: 'عراقي',
  sponsorship: false,
  residencyLabel: 'تصريح العمل',
  nationalIdLabel: 'رقم البطاقة الوطنية',
  nationalIdLength: 12,
  insurance: {
    name: 'الضمان الاجتماعي',
    base: 'total',
    verified: true,
    citizen: [
      {
        key: 'default',
        name: 'العراقي',
        branches: [
          {
            key: 'pension',
            name: 'التقاعد والضمان',
            rates: [{ from: ALWAYS, employee: 5, employer: 12 }],
          },
        ],
      },
      {
        key: 'oil',
        name: 'شركات النفط والغاز',
        branches: [
          {
            key: 'pension',
            name: 'التقاعد والضمان',
            rates: [{ from: ALWAYS, employee: 5, employer: 25 }],
          },
        ],
      },
    ],
    expat: [
      {
        key: 'default',
        name: 'غير العراقي',
        branches: [
          {
            key: 'pension',
            name: 'التقاعد والضمان',
            // 12% + 8% تتحملها الدولة عن العراقي وصاحب العمل عن غيره
            rates: [
              { from: ALWAYS, employee: 5, employer: 12 },
              { from: '2023-12', employee: 5, employer: 20 },
            ],
          },
        ],
      },
    ],
    notes: [
      'الأجر المقبول في الضمان بين الحد الأدنى للأجور وخمسة أمثاله: ثبّت «أجر الاشتراك» لمن يتجاوزه.',
    ],
  },
  eos: {
    law: 'قانون العمل 37 لسنة 2015، المادة 45',
    basis: 'total',
    tiers: [{ perYear: [14, 30] }],
    appliesTo: 'all',
    accrues: true,
  },
  salaryTax: true,
  annualLeave: {
    days: 21,
    steps: [
      { afterYears: 5, days: 23 },
      { afterYears: 10, days: 25 },
      { afterYears: 15, days: 28 },
    ],
  },
  overtimePercent: 150,
  bank: { iban: true, length: 23 },
  reviewedOn: REVIEWED,
};

const LB_BRANCHES: readonly InsuranceBranch[] = [
  {
    key: 'sickness',
    name: 'المرض والأمومة',
    rates: [
      { from: '2024-04', employee: 3, employer: 8, ceiling: 90_000_000 },
      { from: '2025-08', employee: 3, employer: 8, ceiling: 120_000_000 },
    ],
  },
  {
    key: 'family',
    name: 'التعويضات العائلية',
    rates: [
      { from: '2025-07', employee: 0, employer: 6, ceiling: 18_000_000 },
      { from: '2026-05', employee: 0, employer: 6, ceiling: 28_000_000 },
    ],
  },
  {
    key: 'eos',
    name: 'تعويض نهاية الخدمة',
    rates: [{ from: ALWAYS, employee: 0, employer: 8.5 }],
  },
];

export const LB: LaborProfile = {
  code: 'LB',
  citizen: 'لبناني',
  sponsorship: false,
  residencyLabel: 'إجازة العمل',
  nationalIdLabel: 'رقم الهوية',
  insurance: {
    name: 'الضمان الاجتماعي (NSSF)',
    base: 'total',
    verified: true,
    citizen: [{ key: 'default', name: 'اللبناني', branches: LB_BRANCHES }],
    expat: [{ key: 'default', name: 'غير اللبناني', branches: LB_BRANCHES }],
    notes: [
      'سقوف الفروع بالليرة تتغير بمراسيم: راجعها كل فترة (آخرها المرسوم 2923 — نيسان 2026).',
    ],
  },
  eos: {
    law: 'قانون العمل، المادة 54 (لغير المشمولين بفرع نهاية الخدمة)',
    basis: 'total',
    tiers: [{ perYear: [1, 1] }],
    appliesTo: 'all',
    uninsuredOnly: true,
    accrues: true,
    resignation: [{ factor: [0, 1] }],
    notes: ['المشمول بالضمان يقبض تعويضه من الصندوق (8.5% تدفعها المنشأة).'],
  },
  salaryTax: true,
  annualLeave: { days: 15 },
  overtimePercent: 150,
  bank: { iban: true, length: 28 },
  reviewedOn: REVIEWED,
};

export const SY: LaborProfile = {
  code: 'SY',
  citizen: 'سوري',
  sponsorship: false,
  residencyLabel: 'رخصة العمل',
  nationalIdLabel: 'الرقم الوطني',
  nationalIdLength: 11,
  insurance: {
    name: 'التأمينات الاجتماعية',
    base: 'total',
    // النسب لم تتأكد من مصدر حديث: تُراجع ثم تُفعَّل
    verified: false,
    citizen: [
      {
        key: 'default',
        name: 'السوري',
        branches: [
          {
            key: 'pension',
            name: 'الشيخوخة والعجز والوفاة والإصابات',
            rates: [{ from: ALWAYS, employee: 7, employer: 17.1 }],
          },
        ],
      },
    ],
    expat: [
      {
        key: 'default',
        name: 'غير السوري',
        branches: [
          {
            key: 'pension',
            name: 'الشيخوخة والعجز والوفاة والإصابات',
            rates: [{ from: ALWAYS, employee: 7, employer: 17.1 }],
          },
        ],
      },
    ],
    notes: [
      'من 1 حزيران 2026: أجر الاشتراك بين 12,560 و211,400 ليرة جديدة (القرار 1394) — تُضبط في النسب المخصصة بعملة رواتبك.',
    ],
  },
  eos: {
    law: 'قانون العمل 17 لسنة 2010 (لغير المشمولين بالتأمينات)',
    basis: 'total',
    tiers: [{ perYear: [1, 1] }],
    appliesTo: 'all',
    uninsuredOnly: true,
    accrues: true,
    notes: ['لم تتأكد صيغتها من نص القانون: راجع المبلغ قبل صرفه.'],
  },
  salaryTax: true,
  annualLeave: {
    days: 14,
    steps: [
      { afterYears: 5, days: 21 },
      { afterYears: 10, days: 30 },
    ],
  },
  overtimePercent: 125,
  loanDeduction: {
    percent: 20,
    of: 'total',
    law: 'قانون العمل 17 لسنة 2010، المادة 83: لا يتجاوز 20% من الأجر',
  },
  penalties: {
    days: 5,
    of: 'basic',
    law: 'قانون العمل 17 لسنة 2010، المادة 98',
  },
  bank: {
    iban: false,
    label: 'رقم الحساب البنكي',
    pattern: /^[A-Z0-9]{6,34}$/,
    hint: '6 خانات أو أكثر',
  },
  reviewedOn: REVIEWED,
};

export const YE: LaborProfile = {
  code: 'YE',
  citizen: 'يمني',
  sponsorship: false,
  residencyLabel: 'الإقامة',
  nationalIdLabel: 'الرقم الوطني',
  insurance: {
    name: 'التأمينات الاجتماعية',
    base: 'total',
    verified: false,
    citizen: [
      {
        key: 'default',
        name: 'اليمني',
        branches: [
          {
            key: 'pension',
            name: 'الشيخوخة والعجز والوفاة',
            rates: [{ from: ALWAYS, employee: 6, employer: 9 }],
          },
        ],
      },
    ],
    expat: [],
    notes: [
      'النسب من مصدر قديم (2016)، وبعض المصادر تضيف 4% على المنشأة لإصابات العمل: راجعها قبل التفعيل.',
    ],
  },
  eos: {
    law: 'قانون العمل 5 لسنة 1995، المادة 120',
    basis: 'total',
    tiers: [{ perYear: [1, 1] }],
    appliesTo: 'all',
    uninsuredOnly: true,
    accrues: true,
    notes: ['لغير المشمولين بالتأمينات، بأجر آخر شهر.'],
  },
  salaryTax: true,
  annualLeave: { days: 30 },
  overtimePercent: 150,
  penalties: {
    percent: 20,
    of: 'basic',
    law: 'قانون العمل 5 لسنة 1995، المادة 93',
  },
  bank: { iban: true, length: 30 },
  reviewedOn: REVIEWED,
};

export const PS: LaborProfile = {
  code: 'PS',
  citizen: 'فلسطيني',
  sponsorship: false,
  residencyLabel: 'تصريح العمل',
  nationalIdLabel: 'رقم الهوية',
  nationalIdLength: 9,
  // قانون الضمان للقطاع الخاص موقوف منذ 2019
  insurance: null,
  eos: {
    law: 'قانون العمل 7 لسنة 2000، المادتان 42 و45',
    basis: 'total',
    tiers: [{ perYear: [1, 1] }],
    minYears: 1,
    appliesTo: 'all',
    accrues: true,
    resignation: [
      { belowYears: 5, factor: [1, 3] },
      { belowYears: 10, factor: [2, 3] },
      { factor: [1, 1] },
    ],
  },
  salaryTax: true,
  annualLeave: { days: 14, steps: [{ afterYears: 5, days: 21 }] },
  overtimePercent: 150,
  loanDeduction: {
    percent: 10,
    of: 'basic',
    law: 'قانون العمل 7 لسنة 2000، المادة 83: الحسم لا يتجاوز 10% من الأساسي',
  },
  penalties: {
    days: 3,
    of: 'total',
    law: 'قانون العمل 7 لسنة 2000، المادة 84',
  },
  deductionsTotal: {
    percent: 15,
    of: 'basic',
    law: 'قانون العمل 7 لسنة 2000، المادة 83',
  },
  bank: { iban: true, length: 29 },
  reviewedOn: REVIEWED,
};
