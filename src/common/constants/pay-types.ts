// أنواع المكافآت والخصومات: قائمة ثابتة للتقارير والتحليل. النوع اختياري: ما
// سُجّل قبلها يبقى بلا نوع («غير مصنّف»). مرآتها في الويب: app/utils/hr-money.ts

export const BONUS_TYPES = [
  'performance',
  'sales',
  'holiday',
  'annual',
  'attendance',
  'other',
] as const;
export type BonusType = (typeof BONUS_TYPES)[number];

export const BONUS_TYPE_LABEL: Record<BonusType, string> = {
  performance: 'أداء',
  sales: 'مبيعات',
  holiday: 'عيد ومناسبات',
  annual: 'سنوية',
  attendance: 'انتظام وحضور',
  other: 'أخرى',
};

export const DEDUCTION_TYPES = [
  'penalty',
  'damage',
  'custody',
  'overpayment',
  'services',
  'other',
] as const;
export type DeductionType = (typeof DEDUCTION_TYPES)[number];

export const DEDUCTION_TYPE_LABEL: Record<DeductionType, string> = {
  penalty: 'جزاء',
  damage: 'تلفيات',
  custody: 'عجز عهدة',
  overpayment: 'استرداد مبلغ زائد',
  services: 'سكن أو خدمات',
  other: 'أخرى',
};

export const UNCLASSIFIED_LABEL = 'غير مصنّف';

export const bonusTypeText = (type?: string | null): string =>
  BONUS_TYPE_LABEL[type as BonusType] ?? UNCLASSIFIED_LABEL;

export const deductionTypeText = (type?: string | null): string =>
  DEDUCTION_TYPE_LABEL[type as DeductionType] ?? UNCLASSIFIED_LABEL;

/**
 * يدخل في حد الجزاءات القانوني: الجزاء، وما لم يُصنَّف (قد يكون جزاءً). تعويض
 * التلفيات والعهدة واسترداد الزائد ليست جزاءات.
 */
export const isPenalty = (type?: string | null): boolean =>
  !type || type === 'penalty';
