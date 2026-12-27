// src/common/constants/commerce-reasons.ts
//
// أسباب ثابتة لكل نقص أو رفض أو إلغاء في المستندات التجارية. تُسجَّل لحظة
// حدوثها لأن تحليلها لاحقاً (بحوث العمليات: جودة المورد، أسباب المرتجع، فشل
// التوصيل، خسارة العروض) لا يمكن من نص حر، ولا يُسترجع السبب بعد مروره.
// النص الحر يبقى بجانب السبب للتفاصيل. انظر docs/operations-research.md.
//
// كل الحقول التي تحمل هذه الأسباب اختيارية: جهاز قديم لا يرسلها يعمل كما هو.

/** لماذا أرجع العميل البضاعة (مرتجع بيع) */
export const SALES_RETURN_REASONS = [
  'defective',
  'wrong_item',
  'changed_mind',
  'damaged_in_delivery',
  'expired',
  'price_issue',
  'delivery_failed',
  'order_cancelled',
  'other',
] as const;
export type SalesReturnReason = (typeof SALES_RETURN_REASONS)[number];
export const SALES_RETURN_REASON_LABELS: Record<SalesReturnReason, string> = {
  defective: 'عيب أو عطل',
  wrong_item: 'صنف خطأ',
  changed_mind: 'غيّر رأيه',
  damaged_in_delivery: 'تلف في التوصيل',
  expired: 'منتهي الصلاحية',
  price_issue: 'خلاف على السعر',
  delivery_failed: 'لم يُسلَّم (توصيل)',
  order_cancelled: 'أُلغي الطلب',
  other: 'سبب آخر',
};

/** لماذا أرجعنا البضاعة للمورد (مرتجع شراء) — أساس تقييم جودة المورد */
export const PURCHASE_RETURN_REASONS = [
  'defective',
  'wrong_item',
  'expired',
  'excess_quantity',
  'price_difference',
  'late_delivery',
  'damaged_in_transit',
  'other',
] as const;
export type PurchaseReturnReason = (typeof PURCHASE_RETURN_REASONS)[number];
export const PURCHASE_RETURN_REASON_LABELS: Record<
  PurchaseReturnReason,
  string
> = {
  defective: 'عيب أو عطل',
  wrong_item: 'صنف غير المطلوب',
  expired: 'منتهي أو قريب الانتهاء',
  excess_quantity: 'كمية زائدة عن الطلب',
  price_difference: 'فرق سعر',
  late_delivery: 'تأخر التوريد',
  damaged_in_transit: 'تلف في النقل',
  other: 'سبب آخر',
};

/** لماذا لم يُسلَّم أوردر التوصيل */
export const DELIVERY_FAIL_REASONS = [
  'customer_refused',
  'no_answer',
  'wrong_address',
  'customer_unavailable',
  'customer_postponed',
  'damaged',
  'payment_issue',
  'other',
] as const;
export type DeliveryFailReason = (typeof DELIVERY_FAIL_REASONS)[number];
export const DELIVERY_FAIL_REASON_LABELS: Record<DeliveryFailReason, string> = {
  customer_refused: 'العميل رفض الاستلام',
  no_answer: 'لا يرد',
  wrong_address: 'عنوان خطأ',
  customer_unavailable: 'العميل غير موجود',
  customer_postponed: 'طلب التأجيل',
  damaged: 'البضاعة تلفت',
  payment_issue: 'مشكلة في الدفع',
  other: 'سبب آخر',
};

/** لماذا أُلغي أوردر التوصيل قبل خروجه */
export const DELIVERY_CANCEL_REASONS = [
  'customer_cancelled',
  'out_of_stock',
  'out_of_zone',
  'duplicate',
  'entry_error',
  'other',
] as const;
export type DeliveryCancelReason = (typeof DELIVERY_CANCEL_REASONS)[number];
export const DELIVERY_CANCEL_REASON_LABELS: Record<
  DeliveryCancelReason,
  string
> = {
  customer_cancelled: 'العميل ألغى',
  out_of_stock: 'الصنف غير متوفر',
  out_of_zone: 'خارج نطاق التوصيل',
  duplicate: 'مسجّل مرتين',
  entry_error: 'خطأ إدخال',
  other: 'سبب آخر',
};

/** لماذا خسرنا عرض السعر (إلغاؤه، أو إغلاق عرض منتهٍ) */
export const QUOTE_LOST_REASONS = [
  'price',
  'competitor',
  'no_response',
  'out_of_stock',
  'delivery_time',
  'duplicate',
  'other',
] as const;
export type QuoteLostReason = (typeof QUOTE_LOST_REASONS)[number];
export const QUOTE_LOST_REASON_LABELS: Record<QuoteLostReason, string> = {
  price: 'السعر مرتفع',
  competitor: 'اشترى من منافس',
  no_response: 'لم يرد العميل',
  out_of_stock: 'الصنف غير متوفر',
  delivery_time: 'مدة التوريد',
  duplicate: 'عرض مكرر',
  other: 'سبب آخر',
};

/** لماذا وصل التحويل بين المخازن ناقصاً */
export const TRANSFER_SHORTAGE_REASONS = [
  'damaged_in_transit',
  'lost',
  'sent_short',
  'theft',
  'other',
] as const;
export type TransferShortageReason = (typeof TRANSFER_SHORTAGE_REASONS)[number];
export const TRANSFER_SHORTAGE_REASON_LABELS: Record<
  TransferShortageReason,
  string
> = {
  damaged_in_transit: 'تلف في النقل',
  lost: 'فُقد في الطريق',
  sent_short: 'أُرسل ناقصاً (خطأ عدّ عند المرسِل)',
  theft: 'سرقة',
  other: 'سبب آخر',
};

/** لماذا أُلغيت تسوية جهة التوصيل */
export const SETTLEMENT_CANCEL_REASONS = [
  'amount_error',
  'wrong_orders',
  'wrong_agent',
  'duplicate',
  'other',
] as const;
export type SettlementCancelReason = (typeof SETTLEMENT_CANCEL_REASONS)[number];
export const SETTLEMENT_CANCEL_REASON_LABELS: Record<
  SettlementCancelReason,
  string
> = {
  amount_error: 'خطأ في المبلغ',
  wrong_orders: 'أوردرات خطأ',
  wrong_agent: 'على غير الجهة',
  duplicate: 'مسجّلة مرتين',
  other: 'سبب آخر',
};

/** لماذا أُلغي أمر البيع كله قبل أي فاتورة عليه */
export const SALES_ORDER_CANCEL_REASONS = [
  'customer_cancelled',
  'out_of_stock',
  'price',
  'credit_hold',
  'delivery_time',
  'duplicate',
  'entry_error',
  'other',
] as const;
export type SalesOrderCancelReason =
  (typeof SALES_ORDER_CANCEL_REASONS)[number];
export const SALES_ORDER_CANCEL_REASON_LABELS: Record<
  SalesOrderCancelReason,
  string
> = {
  customer_cancelled: 'العميل ألغى',
  out_of_stock: 'الصنف غير متوفر',
  price: 'خلاف على السعر',
  credit_hold: 'تجاوز حد الائتمان',
  delivery_time: 'مدة التسليم',
  duplicate: 'أمر مكرر',
  entry_error: 'خطأ إدخال',
  other: 'سبب آخر',
};

/**
 * لماذا أُغلق أمر البيع قبل تسليم كل كمياته: الباقي طلب لم يُلبَّ (مبيعات
 * ضائعة إن كان السبب نفاد الصنف) — بيانات لا تُسترجع لتقدير الطلب الحقيقي.
 */
export const SALES_ORDER_CLOSE_REASONS = [
  'out_of_stock',
  'customer_declined',
  'price_changed',
  'discontinued',
  'other',
] as const;
export type SalesOrderCloseReason = (typeof SALES_ORDER_CLOSE_REASONS)[number];
export const SALES_ORDER_CLOSE_REASON_LABELS: Record<
  SalesOrderCloseReason,
  string
> = {
  out_of_stock: 'نفد الصنف',
  customer_declined: 'العميل اكتفى بما استلم',
  price_changed: 'تغيّر السعر',
  discontinued: 'الصنف أُوقف',
  other: 'سبب آخر',
};

/** لماذا أُلغي أمر الشراء قبل أي استلام عليه */
export const PURCHASE_ORDER_CANCEL_REASONS = [
  'supplier_unavailable',
  'price',
  'better_offer',
  'not_needed',
  'duplicate',
  'entry_error',
  'other',
] as const;
export type PurchaseOrderCancelReason =
  (typeof PURCHASE_ORDER_CANCEL_REASONS)[number];
export const PURCHASE_ORDER_CANCEL_REASON_LABELS: Record<
  PurchaseOrderCancelReason,
  string
> = {
  supplier_unavailable: 'المورد لا يملك البضاعة',
  price: 'السعر',
  better_offer: 'عرض أفضل من مورد آخر',
  not_needed: 'لم نعد نحتاجه',
  duplicate: 'أمر مكرر',
  entry_error: 'خطأ إدخال',
  other: 'سبب آخر',
};

/**
 * لماذا أُغلق أمر الشراء قبل استلام كل كمياته — أساس نسبة تلبية المورد
 * (fill rate) وموثوقيته.
 */
export const PURCHASE_ORDER_CLOSE_REASONS = [
  'supplier_short',
  'late_delivery',
  'quality',
  'not_needed',
  'other',
] as const;
export type PurchaseOrderCloseReason =
  (typeof PURCHASE_ORDER_CLOSE_REASONS)[number];
export const PURCHASE_ORDER_CLOSE_REASON_LABELS: Record<
  PurchaseOrderCloseReason,
  string
> = {
  supplier_short: 'المورد لا يملك الباقي',
  late_delivery: 'تأخر المورد',
  quality: 'رفضنا الباقي للجودة',
  not_needed: 'لم نعد نحتاج الباقي',
  other: 'سبب آخر',
};

/** حالة البضاعة المرتجعة من العميل: السليمة تعود للبيع، والتالفة تُشطب */
export const RETURN_CONDITIONS = ['sellable', 'damaged'] as const;
export type ReturnCondition = (typeof RETURN_CONDITIONS)[number];

export const REASON_MESSAGE = 'السبب غير معروف — اختر من القائمة';

// ══════════════════════ التكاليف الإضافية للشراء ══════════════════════

/**
 * نوع التكلفة الإضافية على بضاعة مشتراة (شحن، جمارك…) — قائمة ثابتة: بها
 * يُعرف لاحقاً كم يكلّف الاستيراد من كل مورد وطريق، فوق سعر الفاتورة.
 */
export const LANDED_CHARGE_TYPES = [
  'freight',
  'customs',
  'clearance',
  'insurance',
  'port_fees',
  'inland_transport',
  'other',
] as const;
export type LandedChargeType = (typeof LANDED_CHARGE_TYPES)[number];
export const LANDED_CHARGE_TYPE_LABELS: Record<LandedChargeType, string> = {
  freight: 'شحن دولي',
  customs: 'رسوم جمركية',
  clearance: 'تخليص جمركي',
  insurance: 'تأمين الشحنة',
  port_fees: 'رسوم موانئ وأرضيات',
  inland_transport: 'نقل داخلي',
  other: 'تكلفة أخرى',
};

/** لماذا أُلغيت تكاليف إضافية معتمدة */
export const LANDED_COST_CANCEL_REASONS = [
  'amount_error',
  'wrong_invoices',
  'charge_refunded',
  'duplicate',
  'entry_error',
  'other',
] as const;
export type LandedCostCancelReason =
  (typeof LANDED_COST_CANCEL_REASONS)[number];
export const LANDED_COST_CANCEL_REASON_LABELS: Record<
  LandedCostCancelReason,
  string
> = {
  amount_error: 'مبلغ خاطئ',
  wrong_invoices: 'وُزّعت على فواتير خاطئة',
  charge_refunded: 'استُرد المبلغ',
  duplicate: 'مسجّلة مرتين',
  entry_error: 'خطأ إدخال',
  other: 'سبب آخر',
};
