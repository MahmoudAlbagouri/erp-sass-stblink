// src/modules/employees/termination-reasons.ts
// أسباب انتهاء الخدمة: قائمة ثابتة (لا نص حر) لتُحلَّل لاحقاً — معدل الدوران
// وأسبابه وتكلفته (بحوث العمليات). النص الحر في الملاحظة فقط.
import { EOSReason } from '../eos/entities/eos.entity';
import type { Employee } from './entities/employee.entity';

export const TERMINATION_REASONS = [
  'resignation', // استقالة
  'termination', // فسخ العقد من صاحب العمل
  'contract_end', // انتهاء مدة العقد
  'probation', // إنهاء خلال فترة التجربة
  'retirement', // تقاعد
  'absence', // انقطاع عن العمل
  'death', // وفاة
  'other',
] as const;
export type TerminationReason = (typeof TERMINATION_REASONS)[number];

export const TERMINATION_REASON_LABELS: Record<TerminationReason, string> = {
  resignation: 'استقالة',
  termination: 'فسخ العقد',
  contract_end: 'انتهاء العقد',
  probation: 'إنهاء خلال التجربة',
  retirement: 'تقاعد',
  absence: 'انقطاع عن العمل',
  death: 'وفاة',
  other: 'أخرى',
};

/** سبب نهاية الخدمة المقابل في حساب المكافأة */
export const EOS_REASON_FOR: Record<TerminationReason, EOSReason> = {
  resignation: EOSReason.RESIGNATION,
  termination: EOSReason.TERMINATION,
  contract_end: EOSReason.CONTRACT_END,
  probation: EOSReason.OTHER,
  retirement: EOSReason.RETIREMENT,
  absence: EOSReason.OTHER,
  death: EOSReason.OTHER,
  other: EOSReason.OTHER,
};

/** يمسح الإنهاء من ملف الموظف (إلغاء مجدول، أو إعادته للعمل) */
export function clearTermination(employee: Employee): void {
  employee.terminationDate = null;
  employee.terminationReason = null;
  employee.terminationNote = null;
  employee.terminationKeepAccount = false;
  employee.terminatedAt = null;
  employee.terminatedById = null;
  employee.terminatedByName = null;
  employee.terminationAppliedAt = null;
}
