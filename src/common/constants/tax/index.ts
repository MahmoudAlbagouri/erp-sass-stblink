// src/common/constants/tax/index.ts
//
// الملف الضريبي لكل دولة — المصدر الوحيد لشكل الرقم الضريبي، ونسبة ضريبة القيمة
// المضافة بتاريخ سريانها، ومسميات الفاتورة، ورمز QR والربط الحكومي، وعطلة الأسبوع
// الافتراضية. لا تكتب شيئاً من هذا لدولة بعينها في موديول: خذه من getTaxProfile.
//
// مالك المنصة يعدّل أغلبها من لوحة التحكم (موديول countries): تعديله يُحفظ في
// country_settings ويُطبَّق فوق القيم هنا في ذاكرة العملية (setCountryOverrides).
import { COUNTRIES, getCountry } from '../countries';

export interface TaxNumberRule {
  /** اسمه كما يُكتب في النماذج */
  label: string;
  minLength: number;
  maxLength: number;
  /** أرقام فقط؛ false = حروف لاتينية وأرقام و - / */
  digitsOnly: boolean;
  /** شرح قصير يظهر داخل الحقل */
  hint: string;
}

export interface VatRateEntry {
  /** أول يوم تسري فيه (YYYY-MM-DD) */
  from: string;
  rate: number;
}

export interface InvoiceTitles {
  /** لعميل له رقم ضريبي (منشأة) */
  standard: string;
  /** لعميل فرد */
  simplified: string;
}

export interface CountryTaxProfile {
  code: string;
  taxNumber: TaxNumberRule;
  /** من الأقدم للأحدث. فارغة = لا ضريبة قيمة مضافة */
  vatRates: readonly VatRateEntry[];
  invoiceTitles: InvoiceTitles;
  /**
   * الربط الحكومي الذي يدعمه النظام: رمز QR على الفاتورة والمرحلة الثانية.
   * 'zatca' للسعودية وحدها. null = لا رمز ولا صفحة ربط.
   */
  eInvoicing: 'zatca' | null;
  /** أيام العطلة الافتراضية للحضور: 0 الأحد … 6 السبت */
  weeklyOffDays: readonly number[];
}

/** ما غيّره مالك المنصة لدولة (null أو غائب = القيمة الأصلية) */
export interface CountryOverride {
  /** false = لا تسجّل شركة جديدة بهذه الدولة */
  isOpen: boolean;
  /** false = لا ربط جديد بالهيئة (المربوط يبقى يعمل) */
  eInvoicingOpen: boolean;
  taxNumber?: TaxNumberRule | null;
  vatRates?: VatRateEntry[] | null;
  invoiceTitles?: InvoiceTitles | null;
  weeklyOffDays?: number[] | null;
}

/** ما تحتاجه النماذج والطباعة في الويب والكاشير (يصل مع دولة الشركة) */
export interface TaxView {
  taxNumber: TaxNumberRule;
  invoiceTitles: InvoiceTitles;
  eInvoicing: 'zatca' | null;
  /** هل يُعرض الربط لشركة غير مربوطة؟ */
  eInvoicingOpen: boolean;
}

/** أطول رقم تتسع له أعمدة قاعدة البيانات */
export const TAX_NUMBER_MAX = 20;

const digits = (length: number): TaxNumberRule => ({
  label: 'الرقم الضريبي',
  minLength: length,
  maxLength: length,
  digitsOnly: true,
  hint: `${length} رقماً`,
});

/** دولة لم نتحقق من صيغة رقمها: يُقبل أي رقم معقول ولا يُمنع صحيح */
const ANY_TAX_NUMBER: TaxNumberRule = {
  label: 'الرقم الضريبي',
  minLength: 4,
  maxLength: TAX_NUMBER_MAX,
  digitsOnly: false,
  hint: 'كما في شهادة التسجيل الضريبي',
};

const GULF_TITLES: InvoiceTitles = {
  standard: 'فاتورة ضريبية',
  simplified: 'فاتورة ضريبية مبسطة',
};

/** «المبسطة» مصطلح خليجي: باقي الدول تكتب للفرد "فاتورة مبيعات" */
const TITLES: InvoiceTitles = {
  standard: 'فاتورة ضريبية',
  simplified: 'فاتورة مبيعات',
};

const FRIDAY = [5];
const SUNDAY = [0];
/** نسبة لا نعرف بداية سريانها بدقة: من قبل أي مستند في النظام */
const ALWAYS = '2000-01-01';

type Extra = Partial<Omit<CountryTaxProfile, 'code'>>;

const EXTRAS: Record<string, Extra> = {
  SA: {
    taxNumber: digits(15),
    invoiceTitles: GULF_TITLES,
    eInvoicing: 'zatca',
    vatRates: [
      { from: '2018-01-01', rate: 5 },
      { from: '2020-07-01', rate: 15 },
    ],
  },
  EG: {
    taxNumber: {
      ...digits(9),
      label: 'رقم التسجيل الضريبي',
      hint: '9 أرقام',
    },
  },
  AE: {
    taxNumber: { ...digits(15), label: 'رقم التسجيل الضريبي (TRN)' },
    invoiceTitles: GULF_TITLES,
    vatRates: [{ from: '2018-01-01', rate: 5 }],
    weeklyOffDays: [6, 0],
  },
  BH: {
    taxNumber: digits(15),
    invoiceTitles: GULF_TITLES,
    vatRates: [
      { from: '2019-01-01', rate: 5 },
      { from: '2022-01-01', rate: 10 },
    ],
  },
  OM: {
    // المصادر تختلف: OM ثم 10 أرقام، أو 9 أرقام وخانة أخيرة. نقبل الاثنين
    taxNumber: {
      label: 'الرقم الضريبي (VATIN)',
      minLength: 10,
      maxLength: 12,
      digitsOnly: false,
      hint: 'OM ثم 10 خانات',
    },
    invoiceTitles: GULF_TITLES,
    vatRates: [{ from: '2021-04-16', rate: 5 }],
  },
  LB: { weeklyOffDays: SUNDAY },
  TN: { weeklyOffDays: SUNDAY },
  MA: { weeklyOffDays: SUNDAY },
};

const PROFILES = new Map<string, CountryTaxProfile>(
  COUNTRIES.map((country) => [
    country.code,
    {
      code: country.code,
      taxNumber: ANY_TAX_NUMBER,
      vatRates:
        country.vatRate > 0 ? [{ from: ALWAYS, rate: country.vatRate }] : [],
      invoiceTitles: TITLES,
      eInvoicing: null,
      weeklyOffDays: FRIDAY,
      ...EXTRAS[country.code],
    },
  ]),
);

// ══════════════════════ تعديلات مالك المنصة ══════════════════════

let overrides: ReadonlyMap<string, CountryOverride> = new Map();

/** يستدعيها موديول countries عند التشغيل وبعد كل حفظ (العملية واحدة) */
export function setCountryOverrides(
  next: ReadonlyMap<string, CountryOverride>,
): void {
  overrides = next;
}

const overrideOf = (code: string): CountryOverride | undefined =>
  overrides.get(code);

/** القيم الأصلية في الكود بلا تعديلات المالك */
export const baseTaxProfile = (code: string): CountryTaxProfile =>
  PROFILES.get(getCountry(code).code)!;

/** الملف الضريبي الساري: الأصل وفوقه ما عدّله مالك المنصة */
export function getTaxProfile(code?: string | null): CountryTaxProfile {
  const base = PROFILES.get(getCountry(code).code)!;
  const own = overrideOf(base.code);
  if (!own) return base;
  return {
    ...base,
    taxNumber: own.taxNumber ?? base.taxNumber,
    vatRates: own.vatRates ?? base.vatRates,
    invoiceTitles: own.invoiceTitles ?? base.invoiceTitles,
    weeklyOffDays: own.weeklyOffDays ?? base.weeklyOffDays,
  };
}

export const isCountryOpen = (code: string): boolean =>
  overrideOf(getCountry(code).code)?.isOpen ?? true;

/** هل تقدر شركة في هذه الدولة أن تبدأ ربطاً حكومياً جديداً؟ */
export const isEInvoicingOpen = (code?: string | null): boolean => {
  const profile = getTaxProfile(code);
  return (
    profile.eInvoicing !== null &&
    (overrideOf(profile.code)?.eInvoicingOpen ?? true)
  );
};

/** النسبة السارية في يوم (YYYY-MM-DD) من قائمة مرتبة أو غير مرتبة */
export function rateOn(rates: readonly VatRateEntry[], day: string): number {
  let current: VatRateEntry | undefined;
  for (const entry of rates) {
    if (entry.from <= day && (!current || entry.from > current.from)) {
      current = entry;
    }
  }
  return current?.rate ?? 0;
}

/** اليوم في منطقة الدولة الزمنية (YYYY-MM-DD) */
export function countryToday(code?: string | null, now = new Date()): string {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: getCountry(code).timezone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(now);
}

/** نسبة ضريبة القيمة المضافة الأساسية في الدولة: اليوم، أو في يوم محدد */
export const vatRateOf = (code?: string | null, day?: string): number =>
  rateOn(getTaxProfile(code).vatRates, day ?? countryToday(code));

export function taxViewOf(code?: string | null): TaxView {
  const { taxNumber, invoiceTitles, eInvoicing } = getTaxProfile(code);
  return {
    taxNumber,
    invoiceTitles,
    eInvoicing,
    eInvoicingOpen: isEInvoicingOpen(code),
  };
}
