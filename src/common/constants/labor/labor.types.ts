// قانون عمل كل دولة كما يحتاجه النظام: التأمينات، نهاية الخدمة، الإجازة السنوية،
// الإضافي، مسميات الجنسية والهوية، وحساب البنك. القيم في gulf.ts وlevant.ts
// وafrica.ts، ومصدر كل رقم في docs/labor-by-country.md.

/** من أي أجر تُحسب النسبة */
export type WageBase = 'basic' | 'basic_housing' | 'total';

/**
 * أجر ساعة الإضافي بالقانون: أجر الساعة العادية (من `hourOn`) + زيادة % من
 * أجر ساعة `premiumOn`. الزيادة تختلف بنوع الساعة؛ الغائب منها = زيادة اليوم العادي.
 */
export interface OvertimeLaw {
  hourOn: 'basic' | 'total';
  premiumOn: 'basic' | 'total';
  /** الزيادة % في يوم العمل */
  normal: number;
  /** الزيادة % لساعات نافذة الليل */
  night?: number;
  /** الزيادة % لكل ساعة في يوم الراحة الأسبوعية */
  restDay?: number;
  /** الزيادة % لكل ساعة في عطلة رسمية */
  holiday?: number;
  /** نافذة الليل HH:mm بتوقيت الشركة */
  nightFrom?: string;
  nightTo?: string;
  /** المادة، للعرض */
  law: string | null;
}

export const WAGE_BASES: readonly WageBase[] = [
  'basic',
  'basic_housing',
  'total',
];

/** مواطن دولة الشركة، أو وافد */
export type NationalityGroup = 'citizen' | 'expat';

/**
 * نسبة سارية من شهر (YYYY-MM): النسب تتغير بالقانون في تواريخ معلنة، فتُكتب
 * كلها مقدماً ويأخذ كل مسير نسبة شهره هو — مسير قديم لا يتغير بتحديثها.
 */
export interface InsuranceRate {
  from: string;
  /** حصة الموظف % */
  employee: number;
  /** حصة المنشأة % */
  employer: number;
  /** أقل وأقصى أجر تُحسب عليه */
  floor?: number;
  ceiling?: number;
}

/** فرع تأمين (معاشات، أخطار مهنية، بطالة…) */
export interface InsuranceBranch {
  key: string;
  name: string;
  /** أجر غير أجر النظام (مثل ادخار عُمان: من الأساسي) */
  base?: WageBase;
  /** أقصى ما يدخل من بدل السكن (قطر) */
  housingCap?: number;
  /** مرتبة من الأقدم: تسري آخر نسبة بدأت قبل الشهر أو فيه */
  rates: readonly InsuranceRate[];
  /** حصة المنشأة لأجر أقل من حد (الإمارات: الدولة تتحمل الفرق) */
  employerBelow?: { wage: number; rate: number };
  /** لسنوات خدمة بعينها [من، إلى) (مكافأة الوافد في البحرين) */
  service?: { from?: number; to?: number };
}

/** نظام من أنظمة الفئة (قديم/جديد حسب تاريخ أول تسجيل) — الأول هو الافتراضي */
export interface InsuranceCohort {
  key: string;
  name: string;
  hint?: string;
  branches: readonly InsuranceBranch[];
}

export interface InsuranceScheme {
  /** اسمه كما يعرفه أصحاب العمل: «التأمينات الاجتماعية (GOSI)» */
  name: string;
  base: WageBase;
  citizen: readonly InsuranceCohort[];
  expat: readonly InsuranceCohort[];
  /**
   * أرقامه مؤكدة من مصدر حديث: يُفعَّل تلقائياً. غير المؤكد يُعبّأ ويبقى مقفولاً
   * حتى تراجعه الشركة وتفعّله — لا يُخصم من راتب أحد برقم مشكوك فيه.
   */
  verified: boolean;
  /** ما يجب أن يعرفه من يراجعها */
  notes?: readonly string[];
}

/** أجر شهر ÷ مقام: [1, 2] نصف شهر، و[21, 30] واحد وعشرون يوماً */
export type MonthFraction = readonly [numerator: number, denominator: number];

/** لكل سنة خدمة حتى `toYears` (غيابه = ما بعدها) */
export interface EosTier {
  toYears?: number;
  perYear: MonthFraction;
}

/** سبب انتهاء الخدمة (مفاتيح ثابتة لقيم EOSReason العربية) */
export type EosReasonKey =
  | 'resignation'
  | 'termination'
  | 'contract_end'
  | 'retirement'
  | 'other';

export interface EosRule {
  /** «نظام العمل، المادتان 84 و85» */
  law: string;
  basis: WageBase;
  tiers: readonly EosTier[];
  /** أقل خدمة تُستحق بها */
  minYears?: number;
  /** سقف المكافأة بعدد الأشهر */
  capMonths?: number;
  /** المواطن مشمول بالمعاش فلا مكافأة له */
  appliesTo: 'all' | 'expat';
  /** لا تُستحق لمن تشمله التأمينات */
  uninsuredOnly?: boolean;
  /** مدة الخدمة بعد هذا التاريخ تدفعها جهة أخرى (صندوق ادخار) */
  accruesUntil?: string;
  /**
   * حق يتراكم ويُدفع بانتهاء الخدمة أياً كان سببها تقريباً: به يُحسب سقف القرض.
   * التعويض عن الفصل وحده (المغرب، تونس، مصر) ليس مستحقاً يُقترض عليه.
   */
  accrues: boolean;
  /** ما يبقى منها بالاستقالة حسب الخدمة (فارغ = كاملة) */
  resignation?: readonly { belowYears?: number; factor: MonthFraction }[];
  /** أسباب تُستحق بها فقط (غيابه = كلها) */
  onlyFor?: readonly EosReasonKey[];
  /** قواعد تختلف بالسبب */
  byReason?: Partial<
    Record<
      EosReasonKey,
      {
        tiers: readonly EosTier[];
        minYears?: number;
        uninsuredOnly?: boolean;
      }
    >
  >;
  notes?: readonly string[];
}

/** أيام الإجازة السنوية النظامية، وزيادتها بالخدمة */
export interface AnnualLeaveLaw {
  days: number;
  steps?: readonly { afterYears: number; days: number }[];
  /** ما يُقترح في العقد الجديد (غيابه = days) */
  suggested?: number;
}

/**
 * أنواع الإجازة الثابتة: تحدد سلوك النوع (رصيد سنوي، بلا أجر يُسقط من الخدمة…)،
 * وتُحفظ على الطلب كما هي للتحليل. الشركة تسمّي أنواعها بحرية فوقها.
 */
export const LEAVE_KINDS = [
  'annual',
  'casual',
  'unpaid',
  'sick',
  'maternity',
  'paternity',
  'marriage',
  'bereavement',
  'hajj',
  'study',
  'other',
] as const;
export type LeaveKind = (typeof LEAVE_KINDS)[number];

/** الأنواع التي تُخصم من رصيد الإجازة السنوية (العارضة في مصر منها) */
export const ANNUAL_BALANCE_KINDS: readonly LeaveKind[] = ['annual', 'casual'];

/** شريحة أجر: أيامها (null = ما بقي بلا حد) ونسبة الأجر فيها */
export interface LeavePayTier {
  days: number | null;
  percent: number;
}

/** year: الشرائح تُعدّ في سنة الخدمة · request: تبدأ من أولها مع كل طلب */
export type LeaveTierScope = 'year' | 'request';

/** calendar: كل الأيام · working: بلا أيام الراحة والعطلات الرسمية */
export type LeaveCountMode = 'calendar' | 'working';

/** نوع إجازة جاهز بقانون الدولة: تنسخه الشركة ثم تعدّله */
export interface LeaveTypeTemplate {
  code: string;
  name: string;
  kind: LeaveKind;
  payTiers?: readonly LeavePayTier[];
  tierScope?: LeaveTierScope;
  maxDaysPerYear?: number;
  maxDaysPerRequest?: number;
  maxTimesPerService?: number;
  minServiceMonths?: number;
  countMode?: LeaveCountMode;
  allowHalfDay?: boolean;
  allowHours?: boolean;
  requiresAttachment?: boolean;
  /** يطلبها الموظف لنفسه (غيابه = نعم) */
  selfService?: boolean;
  law?: string;
  /** أرقامها مؤكدة من مصدر حديث؛ غير المؤكد يُنسخ ومعه تنبيه بالمراجعة */
  verified: boolean;
  note?: string;
}

/** حساب الراتب البنكي: آيبان، أو رقم حساب محلي في دول لا تستعمله */
export type BankAccountRule =
  | { iban: true; length: number }
  | { iban: false; label: string; pattern: RegExp; hint: string };

/** شريحة: ما يقع من الوعاء تحت `upTo` (غيابه = ما فوقها) بنسبتها */
export interface TaxSlab {
  upTo?: number;
  rate: number;
}

/** جدول شرائح لمن صافيه السنوي حتى `upTo`: الأعلى دخلاً تسقط شرائحه الأدنى */
export interface TaxTable {
  upTo?: number;
  slabs: readonly TaxSlab[];
}

/** قانون ساري من شهر (YYYY-MM): مسير قديم يبقى على قانون شهره */
export interface IncomeTaxRate {
  from: string;
  /** إعفاء شخصي سنوي */
  exemption: number;
  /** لذي الإعاقة ومن يرعاه */
  disabledExemption: number;
  tables: readonly TaxTable[];
}

/**
 * ضريبة الدخل على الرواتب. الطريقة «مجمّعة»: وعاء الموظف من أول السنة يُحوَّل
 * سنوياً، وضريبته تُنسب لأيامه، ويُخصم منها ما سبق خصمه — فتستقر المكافآت وتغيّر
 * الراتب وحدها خلال السنة، وتطابق منظومة مصلحة الضرائب.
 */
export interface IncomeTaxScheme {
  /** «ضريبة كسب العمل» */
  name: string;
  law: string;
  rates: readonly IncomeTaxRate[];
  /** الوعاء السنوي يُقرَّب لأقرب مضاعف أقل */
  roundDownTo: number;
  /** من جهة عمل غير أصلية: نسبة واحدة بلا إعفاء ولا خصم */
  secondaryRate: number;
  /** تأمين خاص (حياة، صحي، صندوق): أقل الحدّين يُطرح من الوعاء */
  privateInsurance: { percent: number; max: number };
  verified: boolean;
  notes?: readonly string[];
}

/** استقطاع قانوني صغير من الأجر (صندوق الشهداء في مصر) */
export interface PayrollLevy {
  key: string;
  name: string;
  rates: readonly { from: string; percent: number }[];
}

export interface LaborProfile {
  /** رمز الدولة (countries.ts) */
  code: string;
  /** «سعودي»، «مصري»: مواطن الدولة */
  citizen: string;
  /** نظام كفالة: الوافد له إقامة على المنشأة يُلزَم بتاريخ انتهائها */
  sponsorship: boolean;
  /** «الإقامة»، «تصريح العمل» */
  residencyLabel: string;
  /** «الهوية الوطنية»، «الرقم القومي» */
  nationalIdLabel: string;
  nationalIdLength?: number;
  insurance: InsuranceScheme | null;
  /** null = لا مكافأة نظامية على صاحب العمل */
  eos: EosRule | null;
  /** ضريبة الرواتب. غيابه مع `salaryTax` = عليها ضريبة لا يحسبها النظام بعد */
  incomeTax?: IncomeTaxScheme;
  /** في الدولة ضريبة دخل على الرواتب (الخليج: لا) */
  salaryTax: boolean;
  levies?: readonly PayrollLevy[];
  /** أقل قيمة لقرض ما لم تحددها الشركة (غيابه = بلا حد) */
  minLoan?: number;
  annualLeave: AnnualLeaveLaw;
  /** أجر ساعة الإضافي في يوم عادي % من الساعة العادية */
  overtimePercent: number;
  /** تفصيل الإضافي بنوعه (غيابه = `overtimePercent` من الأساسي لكل الأنواع) */
  overtime?: OvertimeLaw;
  /** أقصى ما يُخصم لاسترداد قروض صاحب العمل بالقانون (للتنبيه) */
  loanDeduction?: { percent: number; of: WageBase; law: string };
  /** أقصى ما يُخصم جزاءاتٍ في الشهر: أجر أيام أو نسبة (للتنبيه؛ غيابه = لم يُؤكَّد) */
  penalties?: { law: string; of: 'basic' | 'total' } & (
    | { days: number }
    | { percent: number }
  );
  /** أقصى مجموع لما يُخصم من الأجر في الشهر (للتنبيه؛ غيابه = لم يُؤكَّد) */
  deductionsTotal?: { percent: number; of: 'basic' | 'total'; law: string };
  bank: BankAccountRule;
  /** آخر مراجعة لأرقامها (YYYY-MM): تُذكَّر الشركة بمراجعتها بعد سنة */
  reviewedOn: string;
}
