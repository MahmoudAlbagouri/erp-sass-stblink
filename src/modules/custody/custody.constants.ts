// src/modules/custody/custody.constants.ts
// قوائم العهد الثابتة: الصنف، الحالة عند التسليم والاسترجاع، وسبب الفقد.
// قوائم لا نص حر: تُحلَّل لاحقاً (أي الأصناف تُفقد، ومتى، وعند من).

export const CUSTODY_CATEGORIES = [
  'laptop',
  'phone',
  'sim',
  'vehicle',
  'keys',
  'access_card',
  'tools',
  'equipment',
  'uniform',
  'documents',
  'other',
] as const;
export type CustodyCategory = (typeof CUSTODY_CATEGORIES)[number];

export const CUSTODY_CATEGORY_LABELS: Record<CustodyCategory, string> = {
  laptop: 'حاسب محمول',
  phone: 'جوال',
  sim: 'شريحة اتصال',
  vehicle: 'سيارة',
  keys: 'مفاتيح',
  access_card: 'بطاقة دخول',
  tools: 'أدوات عمل',
  equipment: 'معدات وأجهزة',
  uniform: 'زي العمل',
  documents: 'مستندات أصلية',
  other: 'أخرى',
};

export const CUSTODY_STATUSES = ['issued', 'returned', 'lost'] as const;
export type CustodyStatus = (typeof CUSTODY_STATUSES)[number];

export const CUSTODY_STATUS_LABELS: Record<CustodyStatus, string> = {
  issued: 'في عهدته',
  returned: 'أُعيدت',
  lost: 'مفقودة',
};

/** حالتها يوم التسليم */
export const ISSUE_CONDITIONS = ['new', 'good', 'fair', 'poor'] as const;
export type IssueCondition = (typeof ISSUE_CONDITIONS)[number];

/** حالتها يوم الاسترجاع */
export const RETURN_CONDITIONS = ['good', 'fair', 'damaged'] as const;
export type ReturnCondition = (typeof RETURN_CONDITIONS)[number];

export const CONDITION_LABELS: Record<
  IssueCondition | ReturnCondition,
  string
> = {
  new: 'جديدة',
  good: 'سليمة',
  fair: 'مستعملة',
  poor: 'بها عيوب',
  damaged: 'تالفة',
};

export const CUSTODY_LOSS_REASONS = [
  'lost',
  'stolen',
  'destroyed',
  'not_returned',
  'other',
] as const;
export type CustodyLossReason = (typeof CUSTODY_LOSS_REASONS)[number];

export const CUSTODY_LOSS_LABELS: Record<CustodyLossReason, string> = {
  lost: 'ضاعت',
  stolen: 'سُرقت',
  destroyed: 'تلفت تماماً',
  not_returned: 'لم يُعدها',
  other: 'سبب آخر',
};
