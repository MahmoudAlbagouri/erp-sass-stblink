// src/common/constants/payment-cancel-reasons.ts
//
// سبب إلغاء سند قبض من عميل أو سداد لمورد (أو تصحيحه): قائمة ثابتة لا نص حر،
// فتُعدّ لاحقاً — كم سنداً صُحّح لخطأ في المبلغ، وعلى أي وردية أو مستخدم.
// الملاحظة الحرة تبقى بجانبه (`cancelNote`).

export const PAYMENT_CANCEL_REASONS = [
  'amount_error',
  'wrong_party',
  'wrong_method',
  'wrong_date',
  'duplicate',
  'bounced_cheque',
  'other',
] as const;

export type PaymentCancelReason = (typeof PAYMENT_CANCEL_REASONS)[number];

export const PAYMENT_CANCEL_REASON_LABELS: Record<PaymentCancelReason, string> =
  {
    amount_error: 'خطأ في المبلغ',
    wrong_party: 'سُجّل على غير صاحبه',
    wrong_method: 'خطأ في طريقة الدفع',
    wrong_date: 'خطأ في التاريخ',
    duplicate: 'مسجّل مرتين',
    bounced_cheque: 'شيك مرتد',
    other: 'سبب آخر',
  };

export const PAYMENT_CANCEL_REASON_MESSAGE = 'سبب الإلغاء غير صحيح';
