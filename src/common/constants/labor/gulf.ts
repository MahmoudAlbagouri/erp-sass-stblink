// قوانين العمل والتأمينات في دول الخليج. المصادر: docs/labor-by-country.md
import type { EosTier, InsuranceBranch, LaborProfile } from './labor.types';

const REVIEWED = '2026-11';

/** بداية ما قبل كل التواريخ: نسبة سارية من الأصل */
const ALWAYS = '2000-01';

/** السعودية: المعاشات ضمن حدّي أجر الاشتراك */
const SA_LIMITS = { floor: 1500, ceiling: 45_000 };
const SANED: InsuranceBranch = {
  key: 'saned',
  name: 'ساند (التعطل عن العمل)',
  rates: [{ from: ALWAYS, employee: 0.75, employer: 0.75, ...SA_LIMITS }],
};
const SA_HAZARDS: InsuranceBranch = {
  key: 'hazards',
  name: 'الأخطار المهنية',
  rates: [{ from: ALWAYS, employee: 0, employer: 2, ...SA_LIMITS }],
};

export const SA: LaborProfile = {
  code: 'SA',
  citizen: 'سعودي',
  sponsorship: true,
  residencyLabel: 'الإقامة',
  nationalIdLabel: 'رقم الهوية / الإقامة',
  nationalIdLength: 10,
  insurance: {
    name: 'التأمينات الاجتماعية (GOSI)',
    base: 'basic_housing',
    verified: true,
    citizen: [
      {
        key: 'legacy',
        name: 'النظام الحالي',
        hint: 'من له مدة اشتراك قبل 3 يوليو 2024',
        branches: [
          {
            key: 'annuities',
            name: 'المعاشات',
            rates: [{ from: ALWAYS, employee: 9, employer: 9, ...SA_LIMITS }],
          },
          SANED,
          SA_HAZARDS,
        ],
      },
      {
        key: 'new_2024',
        name: 'نظام التأمينات الجديد',
        hint: 'أول تسجيل له في 3 يوليو 2024 أو بعده — النسبة تزيد كل يوليو حتى 2028',
        branches: [
          {
            key: 'annuities',
            name: 'المعاشات',
            rates: [
              { from: '2024-07', employee: 9, employer: 9, ...SA_LIMITS },
              { from: '2025-07', employee: 9.5, employer: 9.5, ...SA_LIMITS },
              { from: '2026-07', employee: 10, employer: 10, ...SA_LIMITS },
              { from: '2027-07', employee: 10.5, employer: 10.5, ...SA_LIMITS },
              { from: '2028-07', employee: 11, employer: 11, ...SA_LIMITS },
            ],
          },
          SANED,
          SA_HAZARDS,
        ],
      },
    ],
    expat: [
      {
        key: 'default',
        name: 'غير السعودي',
        branches: [
          {
            key: 'hazards',
            name: 'الأخطار المهنية',
            rates: [
              {
                from: ALWAYS,
                employee: 0,
                employer: 2,
                ceiling: SA_LIMITS.ceiling,
              },
            ],
          },
        ],
      },
    ],
  },
  eos: {
    law: 'نظام العمل السعودي، المادتان 84 و85',
    basis: 'total',
    tiers: [{ toYears: 5, perYear: [1, 2] }, { perYear: [1, 1] }],
    appliesTo: 'all',
    accrues: true,
    resignation: [
      { belowYears: 2, factor: [0, 1] },
      { belowYears: 5, factor: [1, 3] },
      { belowYears: 10, factor: [2, 3] },
      { factor: [1, 1] },
    ],
  },
  salaryTax: false,
  minLoan: 500,
  annualLeave: {
    days: 21,
    steps: [{ afterYears: 5, days: 30 }],
    suggested: 30,
  },
  overtimePercent: 150,
  overtime: {
    // أجر الساعة الفعلي بالبدلات + نصف أجر ساعة الأساسي، ويوم الراحة والعيد مثله
    hourOn: 'total',
    premiumOn: 'basic',
    normal: 50,
    restDay: 50,
    holiday: 50,
    law: 'نظام العمل م107: أجر الساعة + 50% من أجر ساعة الأساسي، وساعات الراحة والأعياد إضافية',
  },
  loanDeduction: {
    percent: 10,
    of: 'total',
    law: 'نظام العمل: استرداد قروض صاحب العمل لا يتجاوز 10% من الأجر',
  },
  penalties: {
    days: 5,
    of: 'total',
    law: 'نظام العمل، المادة 70',
  },
  deductionsTotal: {
    percent: 50,
    of: 'total',
    law: 'نظام العمل، المادة 93',
  },
  bank: { iban: true, length: 24 },
  reviewedOn: REVIEWED,
};

export const AE: LaborProfile = {
  code: 'AE',
  citizen: 'إماراتي',
  sponsorship: true,
  residencyLabel: 'الإقامة',
  nationalIdLabel: 'رقم الهوية الإماراتية',
  nationalIdLength: 15,
  insurance: {
    name: 'المعاشات والتأمينات (GPSSA)',
    base: 'total',
    verified: true,
    citizen: [
      {
        key: 'law_7_1999',
        name: 'القانون القديم (7 لسنة 1999)',
        hint: 'من كان مشتركاً قبل 31 أكتوبر 2023',
        branches: [
          {
            key: 'pension',
            name: 'المعاشات',
            rates: [
              { from: ALWAYS, employee: 5, employer: 12.5, ceiling: 50_000 },
            ],
          },
        ],
      },
      {
        key: 'law_57_2023',
        name: 'القانون الجديد (57 لسنة 2023)',
        hint: 'أول اشتراك له في 31 أكتوبر 2023 أو بعده',
        branches: [
          {
            key: 'pension',
            name: 'المعاشات',
            rates: [
              {
                from: '2023-10',
                employee: 11,
                employer: 15,
                floor: 3000,
                ceiling: 70_000,
              },
            ],
            // الدولة تتحمل 2.5% لمن أجره أقل من 20,000
            employerBelow: { wage: 20_000, rate: 12.5 },
          },
        ],
      },
      {
        key: 'abu_dhabi',
        name: 'صندوق أبوظبي للتقاعد',
        branches: [
          {
            key: 'pension',
            name: 'المعاشات',
            rates: [{ from: ALWAYS, employee: 5, employer: 15 }],
          },
        ],
      },
    ],
    expat: [],
    notes: [
      'أجر الاشتراك في القطاع الخاص يُعتمد من أجر يناير لكل السنة: ثبّته في «أجر الاشتراك» براتب الموظف إن تغيّر راتبه خلالها.',
    ],
  },
  eos: {
    law: 'المرسوم بقانون اتحادي 33 لسنة 2021، المادة 51',
    basis: 'basic',
    tiers: [{ toYears: 5, perYear: [21, 30] }, { perYear: [1, 1] }],
    minYears: 1,
    capMonths: 24,
    appliesTo: 'expat',
    accrues: true,
  },
  salaryTax: false,
  minLoan: 500,
  annualLeave: { days: 30 },
  overtimePercent: 125,
  overtime: {
    // ساعة الأساسي (الأساسي ÷ 30 ÷ 8)؛ الليلي لا يسري على عمال الورديات المتناوبة
    hourOn: 'basic',
    premiumOn: 'basic',
    normal: 25,
    night: 50,
    restDay: 50,
    holiday: 50,
    nightFrom: '22:00',
    nightTo: '04:00',
    law: 'مرسوم بقانون 33/2021 م19: +25%، ومن 10 مساءً إلى 4 فجراً +50%، والراحة +50% أو يوم بديل',
  },
  penalties: {
    percent: 5,
    of: 'total',
    law: 'المرسوم بقانون 33 لسنة 2021، المادة 25',
  },
  deductionsTotal: {
    percent: 50,
    of: 'total',
    law: 'المرسوم بقانون 33 لسنة 2021، المادة 25',
  },
  bank: { iban: true, length: 23 },
  reviewedOn: REVIEWED,
};

export const KW: LaborProfile = {
  code: 'KW',
  citizen: 'كويتي',
  sponsorship: true,
  residencyLabel: 'الإقامة',
  nationalIdLabel: 'الرقم المدني',
  nationalIdLength: 12,
  insurance: {
    name: 'التأمينات الاجتماعية (PIFSS)',
    base: 'total',
    verified: true,
    citizen: [
      {
        key: 'default',
        name: 'الكويتي',
        branches: [
          {
            key: 'basic',
            name: 'التأمين الأساسي والتكميلي',
            rates: [
              {
                from: ALWAYS,
                employee: 8,
                employer: 11.5,
                floor: 230,
                ceiling: 2750,
              },
            ],
          },
          {
            key: 'gratuity',
            name: 'المكافأة المالية',
            rates: [
              {
                from: '2015-01',
                employee: 2.5,
                employer: 0,
                floor: 230,
                ceiling: 1500,
              },
            ],
          },
        ],
      },
    ],
    expat: [],
  },
  eos: {
    law: 'قانون العمل 6 لسنة 2010، المواد 51 إلى 53',
    basis: 'total',
    // 15 يوماً بأجر اليوم ÷ 26
    tiers: [{ toYears: 5, perYear: [15, 26] }, { perYear: [1, 1] }],
    capMonths: 18,
    appliesTo: 'all',
    accrues: true,
    resignation: [
      { belowYears: 3, factor: [0, 1] },
      { belowYears: 5, factor: [1, 2] },
      { belowYears: 10, factor: [2, 3] },
      { factor: [1, 1] },
    ],
  },
  salaryTax: false,
  annualLeave: { days: 30 },
  overtimePercent: 125,
  loanDeduction: {
    percent: 10,
    of: 'total',
    law: 'قانون العمل 6 لسنة 2010، المادة 59: لا يتجاوز 10% من الأجر',
  },
  penalties: {
    days: 5,
    of: 'total',
    law: 'قانون العمل 6 لسنة 2010، المادة 38',
  },
  bank: { iban: true, length: 30 },
  reviewedOn: REVIEWED,
};

export const QA: LaborProfile = {
  code: 'QA',
  citizen: 'قطري',
  sponsorship: true,
  residencyLabel: 'الإقامة',
  nationalIdLabel: 'الرقم الشخصي',
  nationalIdLength: 11,
  insurance: {
    name: 'التأمينات الاجتماعية (GRSIA)',
    base: 'basic_housing',
    verified: true,
    citizen: [
      {
        key: 'default',
        name: 'القطري',
        branches: [
          {
            key: 'pension',
            name: 'التقاعد',
            housingCap: 6000,
            rates: [
              { from: '2023-01', employee: 7, employer: 14, ceiling: 100_000 },
            ],
          },
        ],
      },
    ],
    expat: [],
    notes: [
      'الأجر: الأساسي والعلاوة الاجتماعية وبدل السكن (حتى 6,000). إن كانت له علاوة اجتماعية فثبّت «أجر الاشتراك» في راتبه.',
    ],
  },
  eos: {
    law: 'قانون العمل 14 لسنة 2004، المادة 54',
    basis: 'basic',
    tiers: [{ perYear: [21, 30] }],
    minYears: 1,
    appliesTo: 'expat',
    accrues: true,
  },
  salaryTax: false,
  minLoan: 500,
  annualLeave: { days: 21, steps: [{ afterYears: 5, days: 28 }] },
  overtimePercent: 125,
  loanDeduction: {
    percent: 10,
    of: 'total',
    law: 'قانون العمل 14 لسنة 2004، المادة 70: لا يتجاوز 10% من الأجر',
  },
  penalties: {
    days: 5,
    of: 'total',
    law: 'قانون العمل 14 لسنة 2004، المادة 60',
  },
  deductionsTotal: {
    percent: 50,
    of: 'total',
    law: 'قانون العمل 14 لسنة 2004، المادة 70',
  },
  bank: { iban: true, length: 29 },
  reviewedOn: REVIEWED,
};

const BH_CEILING = { ceiling: 4000 };
const BH_EOS_TIERS: readonly EosTier[] = [
  { toYears: 3, perYear: [1, 2] },
  { perYear: [1, 1] },
];

export const BH: LaborProfile = {
  code: 'BH',
  citizen: 'بحريني',
  sponsorship: true,
  residencyLabel: 'الإقامة',
  nationalIdLabel: 'الرقم الشخصي',
  nationalIdLength: 9,
  insurance: {
    name: 'التأمين الاجتماعي (SIO)',
    base: 'total',
    verified: true,
    citizen: [
      {
        key: 'default',
        name: 'البحريني',
        branches: [
          {
            key: 'pension',
            name: 'التقاعد والإصابات والتعطل',
            // حصة المنشأة تزيد 1% كل يناير حتى 2028
            rates: [
              { from: '2025-01', employee: 8, employer: 17, ...BH_CEILING },
              { from: '2026-01', employee: 8, employer: 18, ...BH_CEILING },
              { from: '2027-01', employee: 8, employer: 19, ...BH_CEILING },
              { from: '2028-01', employee: 8, employer: 20, ...BH_CEILING },
            ],
          },
        ],
      },
    ],
    expat: [
      {
        key: 'default',
        name: 'غير البحريني',
        branches: [
          {
            key: 'injury',
            name: 'الإصابات والتعطل',
            rates: [{ from: ALWAYS, employee: 1, employer: 3, ...BH_CEILING }],
          },
          {
            key: 'eos_first',
            name: 'مكافأة نهاية الخدمة (أول 3 سنوات)',
            service: { to: 3 },
            rates: [{ from: '2024-03', employee: 0, employer: 4.2 }],
          },
          {
            key: 'eos_after',
            name: 'مكافأة نهاية الخدمة (بعد 3 سنوات)',
            service: { from: 3 },
            rates: [{ from: '2024-03', employee: 0, employer: 8.4 }],
          },
        ],
      },
    ],
  },
  eos: {
    law: 'قانون العمل 36 لسنة 2012، المادة 116',
    basis: 'basic',
    tiers: BH_EOS_TIERS,
    appliesTo: 'expat',
    accrues: true,
    // من مارس 2024 تُدفع شهرياً للتأمينات ويصرفها الموظف منها
    accruesUntil: '2024-03-01',
    notes: [
      'مدة الخدمة من مارس 2024 يصرفها الموظف من التأمينات (SIO)؛ على المنشأة ما قبلها.',
    ],
  },
  salaryTax: false,
  annualLeave: { days: 30 },
  overtimePercent: 125,
  loanDeduction: {
    percent: 10,
    of: 'total',
    law: 'قانون العمل 36 لسنة 2012، المادة 44: لا يتجاوز 10% من الأجر',
  },
  penalties: {
    days: 5,
    of: 'total',
    law: 'قانون العمل 36 لسنة 2012، المادة 78',
  },
  bank: { iban: true, length: 22 },
  reviewedOn: REVIEWED,
};

const OM_CEILING = { ceiling: 3000 };
const OM_MATERNITY: InsuranceBranch = {
  key: 'maternity',
  name: 'الأمومة',
  rates: [{ from: '2024-07', employee: 0, employer: 1 }],
};
const OM_SICK: InsuranceBranch = {
  key: 'sick',
  name: 'الإجازات المرضية وغير الاعتيادية',
  rates: [{ from: '2026-07', employee: 0, employer: 1 }],
};

export const OM: LaborProfile = {
  code: 'OM',
  citizen: 'عُماني',
  sponsorship: true,
  residencyLabel: 'بطاقة الإقامة',
  nationalIdLabel: 'الرقم المدني',
  insurance: {
    name: 'صندوق الحماية الاجتماعية',
    base: 'total',
    verified: true,
    citizen: [
      {
        key: 'default',
        name: 'العُماني',
        branches: [
          {
            key: 'pension',
            name: 'كبار السن والعجز والوفاة',
            rates: [
              { from: '2024-01', employee: 7.5, employer: 11, ...OM_CEILING },
            ],
          },
          {
            key: 'injury',
            name: 'إصابات العمل',
            rates: [
              { from: '2024-01', employee: 0, employer: 1, ...OM_CEILING },
            ],
          },
          {
            key: 'job_security',
            name: 'الأمان الوظيفي',
            rates: [{ from: '2024-01', employee: 0.5, employer: 0.5 }],
          },
          OM_MATERNITY,
          OM_SICK,
        ],
      },
    ],
    expat: [
      {
        key: 'default',
        name: 'غير العُماني',
        branches: [
          OM_MATERNITY,
          OM_SICK,
          {
            key: 'injury',
            name: 'إصابات العمل',
            rates: [
              { from: '2028-07', employee: 0, employer: 1, ...OM_CEILING },
            ],
          },
          {
            key: 'savings',
            name: 'نظام الادخار (بدل نهاية الخدمة)',
            base: 'basic',
            rates: [{ from: '2027-07', employee: 0, employer: 9 }],
          },
        ],
      },
    ],
    notes: [
      'نظام الادخار للوافدين (9% من الأساسي) يبدأ في موعد يحدده الصندوق لا يتجاوز 19 يوليو 2027.',
      'إصابات العمل للوافدين: المصادر تختلف بين سريانها الآن وبدئها في يوليو 2028 — راجع الصندوق.',
    ],
  },
  eos: {
    law: 'قانون العمل (المرسوم 53/2023)، المادة 61',
    basis: 'basic',
    tiers: [{ perYear: [1, 1] }],
    appliesTo: 'expat',
    accrues: true,
    accruesUntil: '2027-07-19',
    notes: [
      'مدة الخدمة قبل يوليو 2023 كانت بقانون سابق (15 يوماً لأول 3 سنوات): راجع المبلغ لمن بدأ قبلها.',
    ],
  },
  salaryTax: false,
  annualLeave: { days: 30 },
  overtimePercent: 125,
  loanDeduction: {
    percent: 25,
    of: 'total',
    law: 'قانون العمل (المرسوم 53/2023)، المادة 96: ربع الأجر',
  },
  penalties: {
    days: 5,
    of: 'total',
    law: 'قانون العمل (المرسوم 53/2023)، المادة 65',
  },
  bank: { iban: true, length: 23 },
  reviewedOn: REVIEWED,
};
