// أنواع الإجازة الجاهزة بقانون كل دولة. الشركة تنسخها إلى أنواعها ثم تعدّلها،
// فتعديل قالب هنا لا يغيّر نوعاً نسخته شركة. تُراجع سنوياً مع باقي قانون الدولة.
import { getCountry } from '../countries';
import type { LeaveCountMode, LeaveTypeTemplate } from './labor.types';

/** ثلاثة أنواع في كل شركة لا تُحذف: السنوية، وبدون راتب، وأخرى */
export const SYSTEM_LEAVE_TYPES: readonly LeaveTypeTemplate[] = [
  {
    code: 'annual',
    name: 'سنوية',
    kind: 'annual',
    allowHalfDay: true,
    verified: true,
  },
  {
    code: 'unpaid',
    name: 'بدون راتب',
    kind: 'unpaid',
    payTiers: [{ days: null, percent: 0 }],
    allowHalfDay: true,
    verified: true,
  },
  {
    code: 'other',
    name: 'أخرى',
    kind: 'other',
    // مدفوعة بلا حد: تسجلها الإدارة (والشركة تضع حدودها إن شاءت)
    selfService: false,
    verified: true,
  },
];

const SA: readonly LeaveTypeTemplate[] = [
  {
    code: 'sick',
    name: 'مرضية',
    kind: 'sick',
    payTiers: [
      { days: 30, percent: 100 },
      { days: 60, percent: 75 },
      { days: 30, percent: 0 },
    ],
    tierScope: 'year',
    requiresAttachment: true,
    law: 'نظام العمل م117: 30 يوماً بأجر كامل، ثم 60 بثلاثة أرباعه، ثم 30 بلا أجر في السنة',
    verified: true,
  },
  {
    code: 'maternity',
    name: 'وضع',
    kind: 'maternity',
    payTiers: [{ days: 84, percent: 100 }],
    tierScope: 'request',
    maxDaysPerRequest: 84,
    requiresAttachment: true,
    law: 'نظام العمل م151 (تعديل فبراير 2025): 12 أسبوعاً بأجر كامل، الستة بعد الوضع إلزامية',
    note: 'لها تمديد شهر بلا أجر: يُسجَّل إجازة بدون راتب',
    verified: true,
  },
  {
    code: 'paternity',
    name: 'مولود',
    kind: 'paternity',
    maxDaysPerRequest: 3,
    law: 'نظام العمل م113: ثلاثة أيام بأجر كامل خلال سبعة أيام من الولادة',
    verified: true,
  },
  {
    code: 'marriage',
    name: 'زواج',
    kind: 'marriage',
    maxDaysPerRequest: 5,
    law: 'نظام العمل م113: خمسة أيام بأجر كامل',
    verified: true,
  },
  {
    code: 'bereavement',
    name: 'وفاة',
    kind: 'bereavement',
    maxDaysPerRequest: 5,
    law: 'نظام العمل م113 (تعديل 2025): خمسة أيام لوفاة الزوج أو الأصول أو الفروع، وثلاثة للأخ أو الأخت',
    verified: true,
  },
  {
    code: 'hajj',
    name: 'حج',
    kind: 'hajj',
    maxDaysPerRequest: 15,
    maxTimesPerService: 1,
    minServiceMonths: 24,
    law: 'نظام العمل م114: من 10 إلى 15 يوماً بعيد الأضحى، مرة في الخدمة لمن لم يحج',
    note: 'شرط السنتين المتصلتين لم يُتحقق منه من النص الرسمي',
    verified: false,
  },
];

const AE: readonly LeaveTypeTemplate[] = [
  {
    code: 'sick',
    name: 'مرضية',
    kind: 'sick',
    payTiers: [
      { days: 15, percent: 100 },
      { days: 30, percent: 50 },
      { days: 45, percent: 0 },
    ],
    tierScope: 'year',
    requiresAttachment: true,
    law: 'مرسوم بقانون 33/2021 م31: 15 يوماً بأجر كامل، ثم 30 بنصفه، ثم 45 بلا أجر — بعد فترة التجربة',
    verified: true,
  },
  {
    code: 'maternity',
    name: 'وضع',
    kind: 'maternity',
    payTiers: [
      { days: 45, percent: 100 },
      { days: 15, percent: 50 },
    ],
    tierScope: 'request',
    maxDaysPerRequest: 60,
    requiresAttachment: true,
    law: 'مرسوم بقانون 33/2021 م30: 45 يوماً بأجر كامل ثم 15 بنصفه',
    verified: true,
  },
  {
    code: 'paternity',
    name: 'والدية',
    kind: 'paternity',
    maxDaysPerRequest: 5,
    countMode: 'working',
    law: 'مرسوم بقانون 33/2021 م32: خمسة أيام عمل خلال ستة أشهر من الولادة',
    verified: true,
  },
  {
    code: 'bereavement',
    name: 'وفاة',
    kind: 'bereavement',
    maxDaysPerRequest: 5,
    law: 'مرسوم بقانون 33/2021 م32: خمسة أيام لوفاة الزوج، وثلاثة للوالدين والأبناء والإخوة والأجداد والأحفاد',
    verified: true,
  },
  {
    code: 'study',
    name: 'دراسية',
    kind: 'study',
    maxDaysPerYear: 10,
    minServiceMonths: 24,
    requiresAttachment: true,
    law: 'مرسوم بقانون 33/2021 م32: عشرة أيام في السنة للامتحانات لمن أمضى سنتين',
    verified: true,
  },
];

const EG: readonly LeaveTypeTemplate[] = [
  {
    code: 'casual',
    name: 'عارضة',
    kind: 'casual',
    maxDaysPerYear: 7,
    maxDaysPerRequest: 2,
    law: 'قانون العمل 14/2025: سبعة أيام في السنة، يومان في المرة، تُخصم من السنوية',
    verified: true,
  },
  {
    code: 'sick',
    name: 'مرضية',
    kind: 'sick',
    payTiers: [
      { days: 90, percent: 75 },
      { days: 90, percent: 85 },
    ],
    tierScope: 'year',
    requiresAttachment: true,
    law: 'قانون العمل 14/2025 م131 وقانون التأمينات 148/2019 م76: 75% من الأجر 90 يوماً ثم 85%، حتى 180 يوماً في السنة',
    note: 'التعويض من التأمينات: راجع هل تصرفه الشركة ثم تسترده، أم يُصرف مباشرة',
    verified: false,
  },
  {
    code: 'maternity',
    name: 'وضع',
    kind: 'maternity',
    payTiers: [{ days: 120, percent: 100 }],
    tierScope: 'request',
    maxDaysPerRequest: 120,
    maxTimesPerService: 3,
    requiresAttachment: true,
    law: 'قانون العمل 14/2025: أربعة أشهر، ثلاث مرات في مدة الخدمة',
    note: 'نسبة الأجر وجهة صرفه لم يُتحقق منهما من النص الرسمي',
    verified: false,
  },
  {
    code: 'paternity',
    name: 'مولود',
    kind: 'paternity',
    maxDaysPerRequest: 1,
    maxTimesPerService: 3,
    law: 'قانون العمل 14/2025: يوم بأجر كامل يوم الولادة، ثلاث مرات في الخدمة',
    verified: true,
  },
  {
    code: 'hajj',
    name: 'حج',
    kind: 'hajj',
    maxDaysPerRequest: 30,
    maxTimesPerService: 1,
    minServiceMonths: 60,
    law: 'قانون العمل 14/2025: شهر بأجر كامل مرة في الخدمة بعد خمس سنوات متصلة',
    note: 'لم يُتحقق منها من النص الرسمي',
    verified: false,
  },
];

/** لدول لم تُراجع إجازاتها بعد: المرضية بلا شرائح، وتضبطها الشركة */
const GENERIC: readonly LeaveTypeTemplate[] = [
  {
    code: 'sick',
    name: 'مرضية',
    kind: 'sick',
    requiresAttachment: true,
    note: 'حدد مدتها وشرائح أجرها بقانون دولتك',
    verified: false,
  },
];

const BY_COUNTRY: Record<string, readonly LeaveTypeTemplate[]> = { SA, AE, EG };

/** قوالب دولة الشركة (بلا الأنواع الثلاثة الثابتة) */
export function leaveTemplatesOf(code?: string | null): {
  templates: readonly LeaveTypeTemplate[];
  reviewed: boolean;
} {
  const templates = BY_COUNTRY[getCountry(code).code];
  return templates
    ? { templates, reviewed: true }
    : { templates: GENERIC, reviewed: false };
}

/**
 * طريقة عدّ السنوية بقانون الدولة لشركة جديدة. مصر: لا تُحسب فيها العطلات
 * الرسمية والأسبوعية. شركة قائمة تبقى على ما كانت عليه (أيام التقويم).
 */
export function annualCountModeOf(code?: string | null): LeaveCountMode {
  return getCountry(code).code === 'EG' ? 'working' : 'calendar';
}
