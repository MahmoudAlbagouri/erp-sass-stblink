// حالة موحّدة للمكافأة والخصم والسلفة والقرض: كلمة واحدة لنفس الحالة في كل
// الشاشات والتقارير، مهما اختلف اسمها في الجدول. مرآتها في الويب:
// app/utils/hr-money.ts
export type RequestState =
  | 'pending'
  | 'approved'
  | 'completed'
  | 'rejected'
  | 'cancelled';

export const REQUEST_STATE_LABEL: Record<RequestState, string> = {
  pending: 'بانتظار الاعتماد',
  approved: 'معتمد',
  completed: 'مكتمل',
  rejected: 'مرفوض',
  cancelled: 'ملغي',
};

export function requestStateOf(row: {
  status: string;
  /** أُلغي بعد اعتماده (الرفض قبل الاعتماد لا يضعه) */
  cancelledAt?: Date | string | null;
  /** صُرف المبلغ كله (مكافأة) */
  paid?: boolean;
}): RequestState {
  switch (row.status) {
    case 'approved':
    case 'active':
      return row.paid ? 'completed' : 'approved';
    case 'completed':
    case 'paid':
      return 'completed';
    case 'rejected':
    case 'cancelled':
      return row.cancelledAt ? 'cancelled' : 'rejected';
    default:
      return 'pending';
  }
}

export const requestStateText = (
  row: Parameters<typeof requestStateOf>[0],
): string => REQUEST_STATE_LABEL[requestStateOf(row)];
