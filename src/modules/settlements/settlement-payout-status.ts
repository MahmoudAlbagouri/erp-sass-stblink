// حالة صرف تسوية الإجازة: واحدة للموظف في ملفه، وللمدير في ملف الموظف
// وصفحة التسويات.
import type { EntityManager } from 'typeorm';
import { dayKeyOf } from '../../common/utils/date.utils';
import {
  attachPaidPayrolls,
  isPaidOut,
  paidWithPayrollText,
} from '../../common/utils/payroll-payout.util';
import { formatDate } from '../../common/utils/format.util';
import { isDirect } from '../../common/utils/payout.util';
import type { Settlement } from './entities/settlement.entity';

/**
 * صُرفت، أو تنتظر مسير شهرها، أو دخلت مسيراً لم يُؤكَّد صرفه بعد، أو تُصرف مباشرة
 * في تاريخها. (التسوية معتمدة من لحظة تأكيدها: لا رفض لها)
 */
export type PendingSettlementStatus =
  | 'awaiting_payroll'
  | 'payroll_review'
  | 'scheduled';
export type SettlementPayoutStatus = 'paid' | PendingSettlementStatus;

/** أسماء الحالات كما تعرضها الواجهة (`utils/settlement-status.ts` في الويب) */
const PAYOUT_STATUS_LABEL: Record<SettlementPayoutStatus, string> = {
  paid: 'مصروفة',
  awaiting_payroll: 'معتمدة، بانتظار الصرف',
  payroll_review: 'قيد المراجعة مع المسير',
  scheduled: 'معتمدة، لها موعد صرف',
};

/** حالة التسوية وموعدها في التقارير (بعد attachPayoutStatus) */
export const payoutStatusCells = (
  row: Settlement,
): { status: string; when: string } => {
  const payroll = row.paidPayroll ?? row.duePayroll;
  const day = row.isDisbursed
    ? row.disbursedAt
    : (row.payoutDate ?? row.settlementDate);
  return {
    status: PAYOUT_STATUS_LABEL[row.payoutStatus ?? 'awaiting_payroll'],
    when: payroll ? paidWithPayrollText(payroll) : day ? formatDate(day) : '-',
  };
};

/** التسويات الداخلة في مسير أُعدّ ولم يُؤكَّد صرفه: شهر المسير بمعرّف التسوية */
async function draftPayrollsOfSettlements(
  manager: EntityManager,
  tenantId: string,
  settlementIds: string[],
): Promise<Map<string, { month: number; year: number }>> {
  if (!settlementIds.length) return new Map();
  // الشركة مرتين: نوع عمودها يختلف بين الجدولين
  const rows = await manager.query<
    { id: string; month: number; year: number }[]
  >(
    `SELECT s."id", p."month", p."year"
       FROM settlements s
       JOIN payroll_items i ON i."employee_id" = s."employee_id"
        AND i."pay_lines" @> jsonb_build_array(
              jsonb_build_object('kind', 'settlement', 'id', s."id"))
       JOIN payrolls p ON p."id" = i."payroll_id"
      WHERE s."tenant_id" = $1 AND s."id" = ANY($2::uuid[])
        AND p."tenant_id" = $3 AND NOT p."is_disbursed"
      ORDER BY p."year" DESC, p."month" DESC`,
    [tenantId, settlementIds, tenantId],
  );
  // الأقدم أخيراً فيبقى: أول مسير يُصرف يأخذها
  return new Map(
    rows.map(({ id, month, year }) => [
      id,
      { month: Number(month), year: Number(year) },
    ]),
  );
}

/** يُلحق بكل تسوية حالة صرفها، والمسير الذي صُرفت أو تُصرف معه */
export async function attachPayoutStatus(
  manager: EntityManager,
  tenantId: string,
  rows: Settlement[],
): Promise<Settlement[]> {
  await attachPaidPayrolls(manager, tenantId, rows);
  const drafts = await draftPayrollsOfSettlements(
    manager,
    tenantId,
    rows.filter((r) => !isPaidOut(r) && !isDirect(r)).map((r) => r.id),
  );
  for (const row of rows) {
    row.duePayroll = null;
    if (isPaidOut(row)) {
      row.payoutStatus = 'paid';
    } else if (isDirect(row)) {
      row.payoutStatus = 'scheduled';
    } else {
      const draft = drafts.get(row.id);
      const [year, month] = (row.carriedTo ?? dayKeyOf(row.settlementDate))
        .split('-')
        .map(Number);
      row.payoutStatus = draft ? 'payroll_review' : 'awaiting_payroll';
      row.duePayroll = draft ?? { month, year };
    }
  }
  return rows;
}
