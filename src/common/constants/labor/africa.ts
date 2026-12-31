// قوانين العمل والتأمينات في مصر وليبيا والمغرب العربي والسودان.
// المصادر: docs/labor-by-country.md
import type {
  IncomeTaxScheme,
  InsuranceBranch,
  LaborProfile,
  TaxSlab,
  TaxTable,
} from './labor.types';

const REVIEWED = '2026-11';
const ALWAYS = '2000-01';

/**
 * حدّا أجر الاشتراك في مصر يزيدان كل يناير، ونسبة المعاشات نقطة كل سبع سنوات
 * تُقسم بالنصف (قانون 148 لسنة 2019): أولها يناير 2027.
 */
const EG_RATES: readonly (readonly [string, number, number, number, number])[] =
  [
    ['2025-01', 11, 18.75, 2300, 14_500],
    ['2026-01', 11, 18.75, 2700, 16_700],
    ['2027-01', 11.5, 19.25, 3200, 19_300],
  ];
const EG_BRANCHES: readonly InsuranceBranch[] = [
  {
    key: 'social',
    name: 'التأمينات الاجتماعية',
    rates: EG_RATES.map(([from, employee, employer, floor, ceiling]) => ({
      from,
      employee,
      employer,
      floor,
      ceiling,
    })),
  },
];

/** شرائح الوعاء السنوي كاملة، وما فوق 400 ألف 25% (قانون 7 لسنة 2024) */
const EG_SLABS: readonly TaxSlab[] = [
  { upTo: 40_000, rate: 0 },
  { upTo: 55_000, rate: 10 },
  { upTo: 70_000, rate: 15 },
  { upTo: 200_000, rate: 20 },
  { upTo: 400_000, rate: 22.5 },
  { rate: 25 },
];
/** لأصحاب الدخل الأعلى: أول شريحة من أول جنيه، وما بعدها كالجدول */
const egFrom = (first: number, upTo: number): TaxTable => ({
  upTo,
  slabs: EG_SLABS.slice(first).map((slab) => ({ ...slab })),
});
const EG_TAX: IncomeTaxScheme = {
  name: 'ضريبة كسب العمل',
  law: 'قانون 91 لسنة 2005 معدّلاً بالقانون 7 لسنة 2024',
  rates: [
    {
      from: '2024-03',
      exemption: 20_000,
      disabledExemption: 30_000,
      tables: [
        { upTo: 600_000, slabs: EG_SLABS },
        egFrom(1, 700_000),
        egFrom(2, 800_000),
        egFrom(3, 900_000),
        egFrom(4, 1_200_000),
        { slabs: [{ upTo: 1_200_000, rate: 25 }, { rate: 27.5 }] },
      ],
    },
  ],
  roundDownTo: 10,
  secondaryRate: 10,
  privateInsurance: { percent: 15, max: 10_000 },
  verified: true,
  notes: [
    'بطريقة منظومة توحيد احتساب الأجور: من أول السنة حتى الشهر، والشهر 30 يوماً والسنة 360.',
    'ما يزيد عن المستحق بعد مكافأة أو تغيّر راتب يُستنفد من الأشهر التالية، ويُرد ما بقي منه في ديسمبر أو شهر انتهاء الخدمة.',
    'نهاية الخدمة ورصيد الإجازات المصروف معها معفيان. الجزاءات لا تُنقص الوعاء، والغياب والتأخير ينقصانه.',
  ],
};

export const EG: LaborProfile = {
  code: 'EG',
  citizen: 'مصري',
  sponsorship: false,
  residencyLabel: 'تصريح العمل',
  nationalIdLabel: 'الرقم القومي',
  nationalIdLength: 14,
  insurance: {
    name: 'التأمينات الاجتماعية',
    base: 'total',
    verified: true,
    citizen: [{ key: 'default', name: 'المصري', branches: EG_BRANCHES }],
    expat: [{ key: 'default', name: 'غير المصري', branches: EG_BRANCHES }],
    notes: [
      'إن كان أجر الاشتراك المسجّل في التأمينات أقل من إجمالي الراتب فثبّته في «أجر الاشتراك» براتب الموظف.',
    ],
  },
  eos: {
    law: 'قانون العمل 14 لسنة 2025',
    basis: 'total',
    tiers: [{ perYear: [0, 1] }],
    appliesTo: 'all',
    // تعويض إنهاء لا مكافأة تتراكم: المؤمَّن عليه معاشه من التأمينات
    accrues: false,
    byReason: {
      // عقد محدد المدة تجاوز خمس سنوات
      contract_end: { tiers: [{ perYear: [1, 1] }], minYears: 5 },
      // إنهاء صاحب العمل عقداً غير محدد المدة بلا مبرر
      termination: { tiers: [{ perYear: [2, 1] }] },
      retirement: {
        tiers: [{ toYears: 5, perYear: [1, 2] }, { perYear: [1, 1] }],
        uninsuredOnly: true,
      },
    },
    notes: [
      'فسخ العقد: شهران عن كل سنة (إنهاء بلا مبرر مشروع). الفصل بخطأ جسيم لا تعويض فيه: عدّل المبلغ.',
      'انتهاء العقد: شهر عن كل سنة لعقد محدد تجاوز خمس سنوات.',
    ],
  },
  salaryTax: true,
  incomeTax: EG_TAX,
  levies: [
    {
      key: 'martyrs_fund',
      name: 'صندوق تكريم الشهداء',
      rates: [{ from: '2021-03', percent: 0.05 }],
    },
  ],
  annualLeave: {
    days: 15,
    steps: [
      { afterYears: 1, days: 21 },
      { afterYears: 10, days: 30 },
    ],
    suggested: 21,
  },
  overtimePercent: 135,
  overtime: {
    // الليل من الغروب إلى الشروق: نافذة تقريبية تعدّلها الشركة
    hourOn: 'basic',
    premiumOn: 'basic',
    normal: 35,
    night: 70,
    restDay: 100,
    holiday: 100,
    nightFrom: '19:00',
    nightTo: '06:00',
    law: 'قانون العمل 14/2025: +35% نهاراً و+70% ليلاً، والراحة والعطلة الرسمية أجر مضاعف',
  },
  loanDeduction: {
    percent: 10,
    of: 'total',
    law: 'قانون العمل 14 لسنة 2025، المادة 113: لا يتجاوز 10% من الأجر',
  },
  penalties: {
    days: 5,
    of: 'basic',
    law: 'قانون العمل 14 لسنة 2025، المادة 143',
  },
  bank: { iban: true, length: 29 },
  reviewedOn: REVIEWED,
};

const LY_BRANCHES: readonly InsuranceBranch[] = [
  {
    key: 'social',
    name: 'الضمان الاجتماعي',
    rates: [{ from: ALWAYS, employee: 5.125, employer: 14.35 }],
  },
  {
    key: 'solidarity',
    name: 'صندوق التضامن الاجتماعي',
    rates: [{ from: ALWAYS, employee: 1, employer: 0 }],
  },
];

export const LY: LaborProfile = {
  code: 'LY',
  citizen: 'ليبي',
  sponsorship: false,
  residencyLabel: 'الإقامة',
  nationalIdLabel: 'الرقم الوطني',
  nationalIdLength: 12,
  insurance: {
    name: 'الضمان الاجتماعي',
    base: 'total',
    verified: true,
    citizen: [{ key: 'default', name: 'الليبي', branches: LY_BRANCHES }],
    expat: [{ key: 'default', name: 'غير الليبي', branches: LY_BRANCHES }],
    notes: [
      'فرع شركة أجنبية: حصة المنشأة 15.375% — استعمل النسب المخصصة.',
      'مصادر تذكر نسباً أقدم (3.75% و11.25%): تأكد من صندوق الضمان.',
    ],
  },
  eos: {
    law: 'قانون علاقات العمل 12 لسنة 2010، المادة 78',
    basis: 'total',
    tiers: [{ toYears: 5, perYear: [1, 2] }, { perYear: [1, 1] }],
    appliesTo: 'expat',
    uninsuredOnly: true,
    accrues: true,
  },
  salaryTax: true,
  annualLeave: { days: 30, steps: [{ afterYears: 20, days: 45 }] },
  overtimePercent: 150,
  bank: { iban: true, length: 25 },
  reviewedOn: REVIEWED,
};

const TN_BRANCHES: readonly InsuranceBranch[] = [
  {
    key: 'cnss',
    name: 'الضمان الاجتماعي (CNSS)',
    rates: [
      { from: ALWAYS, employee: 9.18, employer: 16.57 },
      // منها 0.5% لكل طرف لصندوق التأمين على فقدان الشغل
      { from: '2025-01', employee: 9.68, employer: 17.07 },
    ],
  },
];

export const TN: LaborProfile = {
  code: 'TN',
  citizen: 'تونسي',
  sponsorship: false,
  residencyLabel: 'بطاقة الإقامة',
  nationalIdLabel: 'رقم بطاقة التعريف',
  nationalIdLength: 8,
  insurance: {
    name: 'الضمان الاجتماعي (CNSS)',
    base: 'total',
    verified: true,
    citizen: [{ key: 'default', name: 'التونسي', branches: TN_BRANCHES }],
    expat: [{ key: 'default', name: 'غير التونسي', branches: TN_BRANCHES }],
    notes: [
      'تُضاف على المنشأة نسبة حوادث الشغل حسب نشاطها (0.4% إلى 4%): تُضبط في النسب المخصصة.',
      'الشركات المصدّرة كلياً: حصة المنشأة أقل بـ0.5%.',
    ],
  },
  eos: {
    law: 'مجلة الشغل، الفصل 22',
    basis: 'total',
    // أجر يوم عن كل شهر خدمة، بحد ثلاثة أشهر
    tiers: [{ perYear: [12, 30] }],
    capMonths: 3,
    appliesTo: 'all',
    accrues: false,
    onlyFor: ['termination'],
    notes: ['منحة الطرد فقط، ولا تُستحق بالخطأ الفادح.'],
  },
  salaryTax: true,
  annualLeave: {
    days: 15,
    steps: [
      { afterYears: 5, days: 16 },
      { afterYears: 10, days: 17 },
      { afterYears: 15, days: 18 },
    ],
  },
  overtimePercent: 150,
  bank: { iban: true, length: 24 },
  reviewedOn: REVIEWED,
};

const DZ_BRANCHES: readonly InsuranceBranch[] = [
  {
    key: 'cnas',
    name: 'الضمان الاجتماعي (CNAS)',
    rates: [{ from: ALWAYS, employee: 9, employer: 25 }],
  },
  {
    key: 'works',
    name: 'الخدمات الاجتماعية',
    rates: [{ from: ALWAYS, employee: 0, employer: 0.5 }],
  },
];

export const DZ: LaborProfile = {
  code: 'DZ',
  citizen: 'جزائري',
  sponsorship: false,
  residencyLabel: 'رخصة العمل',
  nationalIdLabel: 'رقم التعريف الوطني',
  nationalIdLength: 18,
  insurance: {
    name: 'الضمان الاجتماعي (CNAS)',
    base: 'total',
    verified: true,
    citizen: [{ key: 'default', name: 'الجزائري', branches: DZ_BRANCHES }],
    expat: [{ key: 'default', name: 'غير الجزائري', branches: DZ_BRANCHES }],
    notes: ['بعض المصادر تجمع حصة المنشأة 26%: تأكد من الصندوق.'],
  },
  // لا مكافأة نظامية عامة: تحددها الاتفاقيات الجماعية
  eos: null,
  salaryTax: true,
  annualLeave: { days: 30 },
  overtimePercent: 150,
  bank: {
    iban: false,
    label: 'رقم الحساب (RIB / CCP)',
    pattern: /^[A-Z0-9]{10,34}$/,
    hint: '20 رقماً',
  },
  reviewedOn: REVIEWED,
};

const MA_BRANCHES: readonly InsuranceBranch[] = [
  {
    key: 'cnss',
    name: 'التعويضات الاجتماعية (CNSS)',
    rates: [{ from: ALWAYS, employee: 4.48, employer: 8.98, ceiling: 6000 }],
  },
  {
    key: 'amo',
    name: 'التغطية الصحية (AMO)',
    rates: [{ from: ALWAYS, employee: 2.26, employer: 4.11 }],
  },
  {
    key: 'family',
    name: 'التعويضات العائلية',
    rates: [{ from: ALWAYS, employee: 0, employer: 6.4 }],
  },
  {
    key: 'training',
    name: 'التكوين المهني',
    rates: [{ from: ALWAYS, employee: 0, employer: 1.6 }],
  },
];

export const MA: LaborProfile = {
  code: 'MA',
  citizen: 'مغربي',
  sponsorship: false,
  residencyLabel: 'بطاقة الإقامة',
  nationalIdLabel: 'رقم البطاقة الوطنية',
  insurance: {
    name: 'الضمان الاجتماعي (CNSS)',
    base: 'total',
    verified: true,
    citizen: [{ key: 'default', name: 'المغربي', branches: MA_BRANCHES }],
    expat: [{ key: 'default', name: 'غير المغربي', branches: MA_BRANCHES }],
  },
  eos: {
    law: 'مدونة الشغل، المادة 53',
    basis: 'total',
    // ساعات أجر عن كل سنة، وساعات الشهر 191
    tiers: [
      { toYears: 5, perYear: [96, 191] },
      { toYears: 10, perYear: [144, 191] },
      { toYears: 15, perYear: [192, 191] },
      { perYear: [240, 191] },
    ],
    minYears: 0.5,
    appliesTo: 'all',
    accrues: false,
    onlyFor: ['termination'],
    notes: ['تعويض الفصل فقط، ولا يُستحق بالخطأ الجسيم.'],
  },
  salaryTax: true,
  annualLeave: {
    days: 18,
    steps: [
      { afterYears: 5, days: 19.5 },
      { afterYears: 10, days: 21 },
      { afterYears: 15, days: 22.5 },
    ],
  },
  overtimePercent: 125,
  bank: {
    iban: false,
    label: 'رقم الحساب (RIB)',
    pattern: /^[A-Z0-9]{10,34}$/,
    hint: '24 رقماً',
  },
  reviewedOn: REVIEWED,
};

export const SD: LaborProfile = {
  code: 'SD',
  citizen: 'سوداني',
  sponsorship: false,
  residencyLabel: 'الإقامة',
  nationalIdLabel: 'الرقم الوطني',
  nationalIdLength: 11,
  insurance: {
    name: 'التأمين الاجتماعي',
    base: 'total',
    verified: false,
    citizen: [
      {
        key: 'default',
        name: 'السوداني',
        branches: [
          {
            key: 'pension',
            name: 'المعاشات',
            rates: [{ from: ALWAYS, employee: 8, employer: 17 }],
          },
        ],
      },
    ],
    expat: [],
    notes: ['النسب من مصدر 2019: راجعها مع الصندوق قبل التفعيل.'],
  },
  eos: {
    law: 'قانون العمل لسنة 1997، المادتان 60 و61',
    basis: 'basic',
    tiers: [
      { toYears: 10, perYear: [1, 1] },
      { toYears: 15, perYear: [3, 2] },
      { perYear: [7, 4] },
    ],
    minYears: 3,
    capMonths: 36,
    appliesTo: 'all',
    uninsuredOnly: true,
    accrues: true,
    resignation: [
      { belowYears: 5, factor: [1, 4] },
      { belowYears: 15, factor: [1, 2] },
      { belowYears: 20, factor: [3, 4] },
      { factor: [1, 1] },
    ],
  },
  salaryTax: true,
  annualLeave: {
    days: 20,
    steps: [
      { afterYears: 8, days: 25 },
      { afterYears: 15, days: 30 },
    ],
  },
  overtimePercent: 150,
  loanDeduction: {
    percent: 15,
    of: 'basic',
    law: 'قانون العمل لسنة 1997، المادة 37: الحسم لا يتجاوز 15% من الأساسي',
  },
  bank: { iban: true, length: 18 },
  reviewedOn: REVIEWED,
};
