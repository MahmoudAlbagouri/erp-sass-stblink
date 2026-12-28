// src/modules/leaves/leave-allowance-history.ts
//
// قراءة سجل بدل الإجازة داخل أي معاملة. الكتابة في LeaveAllowanceService: كل
// تغيير يعيد حساب المرحَّل ويطابق العقد والدورة المفتوحة.
import { EntityManager, IsNull, Not } from 'typeorm';
import type { Contract } from '../contracts/entities/contract.entity';
import { dayKeyOf } from '../../common/utils/date.utils';
import { BEFORE_HISTORY } from '../salaries/salary-history';
import { LeaveAllowanceChange } from './entities/leave-allowance-change.entity';
import { LeaveBalance } from './entities/leave-balance.entity';

/** أيام سنوية تسري من تاريخ حتى الفترة التالية */
export interface AllowancePeriod {
  from: string;
  days: number;
}

type ContractRef = Pick<
  Contract,
  'employeeId' | 'tenantId' | 'startDate' | 'annualLeaveDays'
>;

/** الأيام السارية في يوم (الفترة الأولى تغطي ما قبلها) */
export const allowanceOn = (periods: AllowancePeriod[], day: string): number =>
  (periods.findLast((period) => period.from <= day) ?? periods[0]).days;

/**
 * المدة [from, until) مقطّعة حيث تغيّر البدل فعلاً: أول قطعة تبدأ من `from`
 * بالساري فيها.
 */
export function allowanceSpans(
  periods: AllowancePeriod[],
  from: string,
  until: string,
): AllowancePeriod[] {
  const spans = [{ from, days: allowanceOn(periods, from) }];
  for (const period of periods) {
    if (period.from <= from) continue;
    if (period.from >= until) break;
    if (period.days !== spans[spans.length - 1].days) spans.push({ ...period });
  }
  return spans;
}

/**
 * موظف بلا سجل بعد: فتراته من دورات رصيده (كل دورة بسقفها)، وبلا دورات من عقده.
 * الأولى من بداية العقد.
 */
export async function periodsFromCycles(
  manager: EntityManager,
  contract: ContractRef,
): Promise<AllowancePeriod[]> {
  const { employeeId, tenantId } = contract;
  const start = dayKeyOf(contract.startDate);
  const cycles = await manager.find(LeaveBalance, {
    where: { employeeId, tenantId, accrualStartDate: Not(IsNull()) },
    order: { accrualStartDate: 'ASC', year: 'DESC' },
  });
  const periods: AllowancePeriod[] = [
    {
      from: start,
      days: cycles[0]?.totalAllowance ?? contract.annualLeaveDays,
    },
  ];
  for (const { accrualStartDate, totalAllowance } of cycles) {
    const from = dayKeyOf(accrualStartDate!);
    const last = periods[periods.length - 1];
    if (from <= last.from) last.days = totalAllowance;
    else if (totalAllowance !== last.days)
      periods.push({ from, days: totalAllowance });
  }
  return periods;
}

/** فترات بدل الإجازة من الأقدم؛ الأولى تغطي ما قبلها */
export async function allowancePeriodsOf(
  manager: EntityManager,
  contract: ContractRef,
): Promise<AllowancePeriod[]> {
  const rows = await manager.find(LeaveAllowanceChange, {
    select: { effectiveFrom: true, days: true },
    where: { employeeId: contract.employeeId, tenantId: contract.tenantId },
    order: { effectiveFrom: 'ASC' },
  });
  const periods = rows.length
    ? rows.map((row) => ({ from: dayKeyOf(row.effectiveFrom), days: row.days }))
    : await periodsFromCycles(manager, contract);
  periods[0] = { ...periods[0], from: BEFORE_HISTORY };
  return periods;
}
