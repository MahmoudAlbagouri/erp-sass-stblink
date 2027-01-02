// src/modules/zatca/core/codes.ts
// قوائم هيئة الزكاة والضريبة الثابتة (XML Implementation Standard 11.2).

/** هوية المشتري حين لا رقم ضريبياً له، بترتيب أولوية الهيئة */
export const BUYER_ID_SCHEMES = [
  'TIN',
  'CRN',
  'MOM',
  'MLS',
  '700',
  'SAG',
  'NAT',
  'GCC',
  'IQA',
  'PAS',
  'OTH',
] as const;
export type BuyerIdScheme = (typeof BUYER_ID_SCHEMES)[number];

/** هويات الأفراد: فاتورتهم مبسطة، وما عداها منشأة فاتورتها ضريبية */
const PERSONAL_IDS: readonly string[] = ['NAT', 'GCC', 'IQA', 'PAS'];

/** منشأة (B2B): برقم ضريبي، أو بهوية منشأة حين لا تكون مسجّلة */
export function isBusinessCustomer(
  customer?: {
    taxNumber?: string | null;
    idScheme?: string | null;
    idNumber?: string | null;
  } | null,
): boolean {
  if (!customer) return false;
  if (customer.taxNumber) return true;
  return !!(
    customer.idScheme &&
    customer.idNumber &&
    !PERSONAL_IDS.includes(customer.idScheme)
  );
}

export interface TaxExemption {
  category: 'Z' | 'E' | 'O';
  ar: string;
  en: string;
}

/** أسباب عدم خضوع الصنف للضريبة الأساسية */
export const TAX_EXEMPTIONS: Record<string, TaxExemption> = {
  'VATEX-SA-29': {
    category: 'E',
    ar: 'الخدمات المالية',
    en: 'Financial services mentioned in Article 29 of the VAT Regulations',
  },
  'VATEX-SA-29-7': {
    category: 'E',
    ar: 'التأمين على الحياة',
    en: 'Life insurance services mentioned in Article 29 of the VAT Regulations',
  },
  'VATEX-SA-30': {
    category: 'E',
    ar: 'التوريدات العقارية',
    en: 'Real estate transactions mentioned in Article 30 of the VAT Regulations',
  },
  'VATEX-SA-32': { category: 'Z', ar: 'تصدير السلع', en: 'Export of goods' },
  'VATEX-SA-33': {
    category: 'Z',
    ar: 'تصدير الخدمات',
    en: 'Export of services',
  },
  'VATEX-SA-34-1': {
    category: 'Z',
    ar: 'النقل الدولي للسلع',
    en: 'The international transport of Goods',
  },
  'VATEX-SA-34-2': {
    category: 'Z',
    ar: 'النقل الدولي للركاب',
    en: 'International transport of passengers',
  },
  'VATEX-SA-34-3': {
    category: 'Z',
    ar: 'خدمات مرتبطة بنقل الركاب الدولي',
    en: 'Services directly connected and incidental to a Supply of international passenger transport',
  },
  'VATEX-SA-34-4': {
    category: 'Z',
    ar: 'توريد وسيلة نقل مؤهلة',
    en: 'Supply of a qualifying means of transport',
  },
  'VATEX-SA-34-5': {
    category: 'Z',
    ar: 'خدمات متعلقة بنقل السلع أو الركاب',
    en: 'Any services relating to Goods or passenger transportation, as defined in article twenty five of these Regulations',
  },
  'VATEX-SA-35': {
    category: 'Z',
    ar: 'الأدوية والمعدات الطبية',
    en: 'Medicines and medical equipment',
  },
  'VATEX-SA-36': {
    category: 'Z',
    ar: 'المعادن المؤهلة',
    en: 'Qualifying metals',
  },
  'VATEX-SA-EDU': {
    category: 'Z',
    ar: 'التعليم الأهلي للمواطنين',
    en: 'Private education to citizen',
  },
  'VATEX-SA-HEA': {
    category: 'Z',
    ar: 'الرعاية الصحية الأهلية للمواطنين',
    en: 'Private healthcare to citizen',
  },
  'VATEX-SA-MLTRY': {
    category: 'Z',
    ar: 'توريد سلع عسكرية مؤهلة',
    en: 'Supply of qualified military goods',
  },
  'VATEX-SA-OOS': {
    category: 'O',
    ar: 'خارج نطاق الضريبة',
    en: 'Not subject to VAT',
  },
};
