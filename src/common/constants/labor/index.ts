// قانون عمل دولة الشركة — المصدر الوحيد (الواجهة تقرؤه من GET /hr-settings/labor).
// دولة جديدة في countries.ts تحتاج ملفها هنا: labor.spec.ts يفشل بدونه.
import { getCountry } from '../countries';
import { DZ, EG, LY, MA, SD, TN } from './africa';
import { AE, BH, KW, OM, QA, SA } from './gulf';
import type {
  InsuranceCohort,
  InsuranceScheme,
  LaborProfile,
  NationalityGroup,
} from './labor.types';
import { IQ, JO, LB, PS, SY, YE } from './levant';

export * from './labor.types';
export * from './leave-templates';

const PROFILES = new Map<string, LaborProfile>(
  [SA, AE, KW, QA, BH, OM, JO, IQ, LB, SY, YE, PS, EG, LY, TN, DZ, MA, SD].map(
    (profile) => [profile.code, profile],
  ),
);

export const findLabor = (code?: string | null): LaborProfile | undefined =>
  code ? PROFILES.get(code.toUpperCase()) : undefined;

/** قانون عمل الدولة؛ دولة غير معروفة تأخذ الافتراضية كبقية إعداداتها */
export const getLabor = (code?: string | null): LaborProfile =>
  PROFILES.get(getCountry(code).code)!;

/** نظام الموظف داخل فئته: المختار له، وإلا الافتراضي (الأول) */
export function cohortOf(
  scheme: InsuranceScheme,
  group: NationalityGroup,
  key?: string | null,
): InsuranceCohort | null {
  const cohorts = scheme[group];
  return cohorts.find((c) => c.key === key) ?? cohorts[0] ?? null;
}

/**
 * وثيقة الوافد في جملة: «إقامتك تنتهي»، «تصريح عمل أحمد ينتهي»، «بطاقة إقامتك».
 * آخر كلمة تأخذ الضمير، وأول كلمة تحدد التذكير.
 */
export function residencyNoun(labor: LaborProfile) {
  const words = labor.residencyLabel.replace(/(^| )ال/g, '$1').split(' ');
  const bare = words.join(' ');
  return {
    own: bare.endsWith('ة') ? `${bare.slice(0, -1)}تك` : `${bare}ك`,
    of: (name: string) => `${bare} ${name}`,
    verb: words[0].endsWith('ة')
      ? { future: 'تنتهي', past: 'انتهت' }
      : { future: 'ينتهي', past: 'انتهى' },
  };
}

/** مسميات فئات الجنسية بلغة الدولة: «مصري» و«غير مصري» */
export const nationalityLabels = (labor: LaborProfile) => ({
  saudi: labor.citizen,
  non_saudi: `غير ${labor.citizen}`,
  outside_sponsorship: labor.sponsorship ? 'خارج الكفالة' : 'متعاقد خارجي',
});
