// لماذا رُفض الطلب: قائمة ثابتة (بحوث العمليات: أين يضيع وقت القرارات ولماذا)
// بجانب الملاحظة الحرة. اختياري: طلب رُفض بلا سبب يُقبل.
export const REJECT_REASONS = [
  'coverage',
  'workload',
  'balance',
  'budget',
  'policy',
  'documents',
  'duplicate',
  'mistake',
  'withdrawn',
  'other',
] as const;
export type RejectReason = (typeof REJECT_REASONS)[number];

export const REJECT_REASON_LABEL: Record<RejectReason, string> = {
  coverage: 'لا بديل يغطي مكانه',
  workload: 'ضغط عمل في هذه الفترة',
  balance: 'الرصيد أو السقف لا يسمح',
  budget: 'لا تتسع له الميزانية',
  policy: 'يخالف سياسة الشركة',
  documents: 'مستندات ناقصة',
  duplicate: 'طلب مكرر',
  mistake: 'سُجّل بالخطأ',
  withdrawn: 'لم يعد الموظف يحتاجه',
  other: 'سبب آخر',
};
