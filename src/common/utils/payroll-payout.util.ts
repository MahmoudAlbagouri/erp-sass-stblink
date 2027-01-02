// ما يُصرف مع المسير (مكافأة، بدل إجازة، نهاية خدمة): بأي مسير صُرف، ومتى يدخل
// مسيراً لاحقاً إن فاته مسير شهره.
import { BadRequestException, NotFoundException } from '@nestjs/common';
import type { EntityManager, EntityTarget, FindOptionsWhere } from 'typeorm';
import { PayoutMethod } from '../enums/payout.enums';
import { formatDate } from './format.util';

/** المسير الذي صُرف معه المستحق، للعرض (بلا مبالغ المسير) */
export interface PaidPayrollRef {
  id: string;
  month: number;
  year: number;
  disbursedAt: Date | null;
}

/** حقول صرف مشتركة بين المستحقات */
export interface PayrollPayable {
  id: string;
  tenantId: string;
  employeeId: string;
  payoutMethod: PayoutMethod;
  isDisbursed: boolean;
  paidPayrollId?: string | null;
  carriedTo?: string | null;
}

/** صُرف: مباشرة، أو مع مسير */
export const isPaidOut = (
  item: Pick<PayrollPayable, 'isDisbursed' | 'paidPayrollId'>,
): boolean => item.isDisbursed || !!item.paidPayrollId;

export const paidWithPayrollText = (
  payroll: Pick<PaidPayrollRef, 'month' | 'year'>,
): string => `مع مسير ${payroll.month}/${payroll.year}`;

/** حالة الصرف في التقارير: متى وكيف صُرف، أو كيف سيُصرف */
export const payoutStatusText = (
  item: Pick<PayrollPayable, 'isDisbursed' | 'payoutMethod'> & {
    disbursedAt?: Date | null;
    paidPayroll?: PaidPayrollRef | null;
  },
): string => {
  if (item.paidPayroll) return `صُرف ${paidWithPayrollText(item.paidPayroll)}`;
  if (item.isDisbursed) {
    return item.disbursedAt
      ? `صُرف ${formatDate(item.disbursedAt)}`
      : 'صُرف مباشرة';
  }
  return item.payoutMethod === PayoutMethod.DIRECT
    ? 'صرف مباشر — لم يُصرف'
    : 'مع المسير — لم يُصرف';
};

/** يُلحق بكل مستحق المسير الذي صُرف معه */
export async function attachPaidPayrolls<
  T extends {
    paidPayrollId?: string | null;
    paidPayroll?: PaidPayrollRef | null;
  },
>(manager: EntityManager, tenantId: string, rows: T[]): Promise<T[]> {
  const ids = [...new Set(rows.map((r) => r.paidPayrollId).filter(Boolean))];
  const payrolls = ids.length
    ? await manager.query<PaidPayrollRef[]>(
        `SELECT "id", "month", "year", "disbursed_at" AS "disbursedAt"
           FROM payrolls WHERE "tenant_id" = $1 AND "id" = ANY($2::uuid[])`,
        [tenantId, ids],
      )
    : [];
  const byId = new Map(payrolls.map((p) => [p.id, p]));
  for (const row of rows) {
    row.paidPayroll = byId.get(row.paidPayrollId ?? '') ?? null;
  }
  return rows;
}

/**
 * مستحق مع المسير سُجّل أو اعتُمد بعد صرف مسير شهره: يدخل أول مسير بعده بدل أن
 * يضيع. null = مسير شهره لم يُصرف بعد، فيدخله.
 */
export async function carriedToOf(
  manager: EntityManager,
  item: Pick<PayrollPayable, 'tenantId' | 'employeeId' | 'payoutMethod'>,
  dueDate: Date | string,
): Promise<string | null> {
  if (item.payoutMethod === PayoutMethod.DIRECT) return null;
  const day =
    typeof dueDate === 'string'
      ? dueDate.slice(0, 10)
      : dueDate.toISOString().slice(0, 10);
  const [year, month] = day.split('-').map(Number);
  return (await isMonthPaid(
    manager,
    item.tenantId,
    item.employeeId,
    day.slice(0, 7),
  ))
    ? firstOfNextMonth(year, month)
    : null;
}

/** صُرف للموظف مسير هذا الشهر (YYYY-MM) */
export async function isMonthPaid(
  manager: EntityManager,
  tenantId: string,
  employeeId: string,
  monthKey: string,
): Promise<boolean> {
  const [year, month] = monthKey.split('-').map(Number);
  const rows = await manager.query<unknown[]>(
    `SELECT 1 FROM payroll_items i JOIN payrolls p ON p."id" = i."payroll_id"
      WHERE i."employee_id" = $1 AND p."tenant_id" = $2
        AND p."month" = $3 AND p."year" = $4 AND p."is_disbursed" LIMIT 1`,
    [employeeId, tenantId, month, year],
  );
  return rows.length > 0;
}

/** أول يوم في الشهر التالي (month من 1) */
export const firstOfNextMonth = (year: number, month: number): string =>
  new Date(Date.UTC(year, month, 1)).toISOString().slice(0, 10);

/**
 * يسجّل الصرف المباشر بقفل الصف: مسير يُصرف في اللحظة نفسها أو ضغطة ثانية لا
 * يصرفان المبلغ مرتين.
 */
export async function payDirectly<T extends PayrollPayable>(
  manager: EntityManager,
  entity: EntityTarget<T>,
  row: T,
  patch: Partial<T>,
): Promise<T> {
  return manager.transaction(async (tx) => {
    const fresh = await tx.findOne(entity, {
      where: { id: row.id, tenantId: row.tenantId } as FindOptionsWhere<T>,
      lock: { mode: 'pessimistic_write' },
    });
    if (!fresh) throw new NotFoundException('المستحق غير موجود');
    if (isPaidOut(fresh)) {
      throw new BadRequestException('صُرف هذا المبلغ من قبل');
    }
    return tx.save(entity, Object.assign(row, patch));
  });
}
