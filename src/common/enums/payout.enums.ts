/**
 * كيف يُصرف ما يستحقه الموظف (مكافأة، بدل إجازة، نهاية خدمة) أو يُحصَّل منه
 * (خصم): مع مسير الرواتب، أو مباشرة في تاريخ بعينه بقيده المحاسبي — ويظهر في
 * المسير ملاحظةً بلا أثر على الصافي.
 */
export enum PayoutMethod {
  PAYROLL = 'payroll',
  DIRECT = 'direct',
}

/** من أين يُدفع الصرف المباشر */
export const PAYOUT_PAYMENT_METHODS = ['cash', 'bank_transfer'] as const;
export type PayoutPaymentMethod = (typeof PAYOUT_PAYMENT_METHODS)[number];

export const PAYOUT_PAYMENT_LABEL: Record<string, string> = {
  cash: 'نقداً',
  bank_transfer: 'تحويل بنكي',
};
