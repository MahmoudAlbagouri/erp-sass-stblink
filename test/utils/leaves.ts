// طلب إجازة كما يحفظه النظام (أيامه وخطة أجره) لاختبارات تكتب في القاعدة مباشرة
import type { LeaveRequest } from '../../src/modules/leaves/entities/leave-request.entity';

export function leaveRow(
  fields: Partial<LeaveRequest> & { startDate: Date; endDate: Date },
): Partial<LeaveRequest> {
  const from = fields.startDate.toISOString().slice(0, 10);
  const to = fields.endDate.toISOString().slice(0, 10);
  const days = Math.round((Date.parse(to) - Date.parse(from)) / 86_400_000) + 1;
  return {
    days,
    payPlan: [
      {
        from,
        to,
        share: 1,
        percent: fields.type === 'unpaid' ? 0 : 100,
      },
    ],
    ...fields,
  };
}
