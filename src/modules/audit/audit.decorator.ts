import { SetMetadata } from '@nestjs/common';

export const AUDIT_OPTIONS = 'audit:options';

export interface AuditOptions {
  /** false: لا يُسجَّل (حساب أو معاينة بلا حفظ) */
  enabled?: boolean;
  /** وصف عربي ثابت بدل المستنتج */
  label?: string;
  /** نوع الكيان الرئيسي بدل المستنتج من المسار */
  entity?: string;
}

/** يضبط تدقيق مسار: وصفه أو نوع كيانه. بدونه يُستنتج كل شيء من المسار */
export const Audited = (options: AuditOptions = {}) =>
  SetMetadata(AUDIT_OPTIONS, options);

/** مسار لا يُسجَّل: لا يغيّر شيئاً رغم أنه POST (معاينة، حساب) */
export const NoAudit = () => SetMetadata(AUDIT_OPTIONS, { enabled: false });
