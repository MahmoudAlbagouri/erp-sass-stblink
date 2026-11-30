/**
 * صلاحيات الموظف البديل خلال الإجازة:
 * none = يُسجَّل بديلاً بلا صلاحيات إضافية · same = نفس صلاحيات الغائب ·
 * custom = قائمة محددة.
 */
export const SUBSTITUTE_MODES = ['none', 'same', 'custom'] as const;
export type SubstituteMode = (typeof SUBSTITUTE_MODES)[number];
