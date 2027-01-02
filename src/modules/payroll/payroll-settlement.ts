// أثر تأكيد صرف المسير على مصادره: المكافآت وبدل الإجازات ونهاية الخدمة تُعلَّم
// مصروفة معه، والخصومات والقروض والسلف تُسدَّد بما في القسائم بالضبط. ما تغيّر
// بعد إعداد المسودة يُصحَّح أو يوقف الصرف، وما لم يلحقها يُرحَّل لمسير قادم.
import { BadRequestException } from '@nestjs/common';
import Decimal from 'decimal.js';
import { Between, EntityManager, EntityTarget, In, IsNull } from 'typeorm';
import { PayoutMethod } from '../../common/enums/payout.enums';
import { roundMoney } from '../../common/utils/money.util';
import { firstOfNextMonth } from '../../common/utils/payroll-payout.util';
import { isDirect } from '../../common/utils/payout.util';
import { Advance, AdvanceStatus } from '../advances/entities/advance.entity';
import { Bonus, BonusStatus } from '../bonuses/entities/bonus.entity';
import { deductionDue, repayDeduction } from '../deduction/deduction-due';
import {
  Deduction,
  DeductionStatus,
} from '../deduction/entities/deduction.entity';
import { Employee } from '../employees/entities/employee.entity';
import { EndOfService } from '../eos/entities/eos.entity';
import type { InstallmentDeferral } from '../hr-settings/entities/installment-deferral.entity';
import {
  deferralNote,
  deferralsOf,
} from '../hr-settings/installment-deferrals.service';
import { repayAdvance, repayLoan } from '../hr-settings/debt-repayment.util';
import {
  advanceOutstanding,
  isHandedOver,
  loanOutstanding,
} from '../hr-settings/employment-rules.service';
import { Loan, LoanStatus } from '../loans/entities/loan.entity';
import { Settlement } from '../settlements/entities/settlement.entity';
import type { Payroll } from './entities/payroll.entity';
import {
  PayrollItem,
  type PayrollDebtLine,
  type PayrollPayLine,
} from './entities/payroll-item.entity';

type PaidLine = PayrollPayLine & { kind: 'bonus' | 'settlement' | 'eos' };

const PREPAID = {
  bonus: 'prepaidBonuses',
  settlement: 'prepaidSettlements',
  eos: 'prepaidEos',
} as const;

const dec = (value: unknown) => new Decimal((value as Decimal.Value) || 0);

/** الصافي قبل منعه من النزول تحت الصفر، من حقول البند نفسها */
export function rawNetOf(item: PayrollItem): Decimal {
  const plus = [
    item.basicSalary,
    item.housingAllowance,
    item.transportAllowance,
    item.otherAllowances,
    item.overtimeAmount,
    item.bonusesAmount,
    item.settlementsAmount,
    item.eosAmount,
  ];
  const minus = [
    item.insuranceDeduction,
    item.incomeTax,
    item.leviesDeduction,
    item.loanDeduction,
    item.advanceDeduction,
    item.unpaidLeaveDeduction,
    item.absenceDeduction,
    item.lateDeduction,
    item.otherDeductions,
    item.prepaidBonuses,
    item.prepaidSettlements,
    item.prepaidEos,
    item.prepaidAllowances,
  ];
  const sum = (values: unknown[]) =>
    values.reduce<Decimal>((total, v) => total.plus(dec(v)), new Decimal(0));
  return sum(plus).minus(sum(minus));
}

/** يقفل الصفوف بترتيب ثابت: صرف مباشر أو تحصيل في اللحظة نفسها ينتظر */
async function lockByIds<T extends { id: string }>(
  manager: EntityManager,
  entity: EntityTarget<T>,
  tenantId: string,
  ids: string[],
): Promise<Map<string, T>> {
  if (!ids.length) return new Map();
  const rows = await manager.find(entity, {
    where: { id: In(ids), tenantId } as never,
    order: { id: 'ASC' } as never,
    lock: { mode: 'pessimistic_write' },
  });
  return new Map(rows.map((row) => [row.id, row]));
}

/** مسودة أُعدّت قبل حفظ التفصيل: لا يُعرف ما فيها بعينه */
const lacksDetail = (item: PayrollItem): boolean =>
  (!item.payLines &&
    [
      item.bonusesAmount,
      item.settlementsAmount,
      item.eosAmount,
      item.otherDeductions,
    ].some((v) => dec(v).gt(0))) ||
  (!item.breakdown &&
    [item.loanDeduction, item.advanceDeduction].some((v) => dec(v).gt(0)));

/**
 * مستحق صُرف مباشرة بعد المسودة (أو مسودة أقدم من هذه القاعدة) قد يترك القسيمة
 * بخصم أكبر من مستحقها: ما لا يغطيه الراتب يُرحَّل، الخصومات أولاً ثم السلف
 * فالقروض، ولا يُعدّ مسدَّداً.
 */
function deferUncovered(item: PayrollItem, decimals: number): void {
  let short = rawNetOf(item).neg();
  const cut = (line: { amount: number; deferred?: number }) => {
    const amount = Decimal.min(short, line.amount);
    if (amount.lte(0)) return new Decimal(0);
    short = short.minus(amount);
    line.amount = roundMoney(dec(line.amount).minus(amount), decimals);
    line.deferred = roundMoney(dec(line.deferred).plus(amount), decimals);
    return amount;
  };
  const deductions = (item.payLines ?? []).filter(
    (line) => line.kind === 'deduction',
  );
  for (const line of deductions.reverse()) {
    item.otherDeductions = roundMoney(
      dec(item.otherDeductions).minus(cut(line)),
      decimals,
    );
  }
  for (const line of [...(item.breakdown ?? [])].reverse()) {
    const column = line.kind === 'loan' ? 'loanDeduction' : 'advanceDeduction';
    const amount = cut(line);
    item[column] = roundMoney(dec(item[column]).minus(amount), decimals);
    item.deferredDebt = roundMoney(
      dec(item.deferredDebt).plus(amount),
      decimals,
    );
  }
}

/**
 * قسط أُجّل بعد إعداد المسودة لا يُخصم: يخرج من القسيمة وصافيها يزيد به، ويبقى
 * على الموظف.
 */
function dropDeferred(
  item: PayrollItem,
  deferrals: Map<string, InstallmentDeferral>,
  decimals: number,
): void {
  const gone = [...(item.payLines ?? []), ...(item.breakdown ?? [])].filter(
    (line) => deferrals.has(line.id),
  );
  if (!gone.length) return;
  for (const line of gone) {
    const column =
      line.kind === 'loan'
        ? 'loanDeduction'
        : line.kind === 'advance'
          ? 'advanceDeduction'
          : 'otherDeductions';
    item[column] = roundMoney(
      Decimal.max(dec(item[column]).minus(line.amount), 0),
      decimals,
    );
    if (line.kind !== 'deduction') {
      item.deferredDebt = roundMoney(
        Decimal.max(dec(item.deferredDebt).minus(line.deferred ?? 0), 0),
        decimals,
      );
    }
    item.notes = [item.notes, deferralNote(deferrals.get(line.id)!)]
      .filter(Boolean)
      .join('\n');
  }
  item.payLines = item.payLines?.filter((line) => !deferrals.has(line.id));
  item.breakdown = item.breakdown?.filter((line) => !deferrals.has(line.id));
}

export async function settlePayrollSources(
  manager: EntityManager,
  payroll: Payroll,
  decimals: number,
): Promise<void> {
  const { tenantId, items } = payroll;
  if (!items.length) return;
  if (items.some(lacksDetail)) {
    throw new BadRequestException(
      'أُعدّت هذه المسودة قبل تحديث المسير: احذفها وأعد إعدادها ثم أكّد صرفها',
    );
  }

  const payLines = items.flatMap((i) => i.payLines ?? []);
  const debtLines = items.flatMap((i) => i.breakdown ?? []);
  const idsOf = (lines: { kind: string; id: string }[], kind: string) =>
    lines.filter((l) => l.kind === kind).map((l) => l.id);
  const lock = <T extends { id: string }>(
    entity: EntityTarget<T>,
    ids: string[],
  ) => lockByIds(manager, entity, tenantId, ids);

  // بالتتابع: المعاملة على اتصال واحد
  const sources = {
    bonus: await lock(Bonus, idsOf(payLines, 'bonus')),
    settlement: await lock(Settlement, idsOf(payLines, 'settlement')),
    eos: await lock(EndOfService, idsOf(payLines, 'eos')),
  };
  const deductions = await lock(Deduction, idsOf(payLines, 'deduction'));
  const loans = await lock(Loan, idsOf(debtLines, 'loan'));
  const advances = await lock(Advance, idsOf(debtLines, 'advance'));

  // بعد القفل: تأجيل يُسجَّل في اللحظة نفسها ينتظر، أو يُقرأ هنا
  const deferrals = await deferralsOf(
    manager,
    tenantId,
    items.map((i) => i.employeeId),
    `${payroll.year}-${String(payroll.month).padStart(2, '0')}`,
  );

  const nextMonth = firstOfNextMonth(payroll.year, payroll.month);
  const stale: { employeeId: string; label: string }[] = [];
  const same = (a: Decimal.Value, b: Decimal.Value) =>
    roundMoney(a, decimals) === roundMoney(b, decimals);

  /** المبلغ كما هو في مصدره الآن، أو null إن حُذف أو رُفض */
  const amountNow = (line: PaidLine): number | null => {
    if (line.kind === 'bonus') {
      const row = sources.bonus.get(line.id);
      return row?.status === BonusStatus.APPROVED ? row.amount : null;
    }
    if (line.kind === 'settlement') {
      return sources.settlement.get(line.id)?.totalAmount ?? null;
    }
    return sources.eos.get(line.id)?.eosAmount ?? null;
  };

  const settlePayable = (item: PayrollItem, line: PaidLine) => {
    const amount = amountNow(line);
    if (amount === null || !same(amount, line.amount)) {
      stale.push({ employeeId: item.employeeId, label: line.label });
      return;
    }
    const row = sources[line.kind].get(line.id)!;
    const direct = row.isDisbursed || !!row.paidPayrollId || isDirect(row);
    if (direct !== !!line.direct) {
      const column = PREPAID[line.kind];
      item[column] = roundMoney(
        direct
          ? dec(item[column]).plus(line.amount)
          : Decimal.max(dec(item[column]).minus(line.amount), 0),
        decimals,
      );
      line.direct = direct;
    }
    if (!direct) {
      row.paidPayrollId = payroll.id;
      row.carriedTo = null;
    }
  };

  /** خصم أُلغي أو حُصّل مباشرة بعد المسودة لا يُخصم، والباقي يُسدَّد بما خُصم */
  const settleDeduction = (item: PayrollItem, line: PayrollPayLine) => {
    const row = deductions.get(line.id);
    const due =
      row?.status === DeductionStatus.ACTIVE && !isDirect(row)
        ? deductionDue(row)
        : new Decimal(0);
    if (!row || due.lte(0)) {
      item.otherDeductions = roundMoney(
        Decimal.max(dec(item.otherDeductions).minus(line.amount), 0),
        decimals,
      );
      line.amount = 0;
      line.deferred = 0;
      return;
    }
    if (!same(due, dec(line.amount).plus(line.deferred ?? 0))) {
      stale.push({ employeeId: item.employeeId, label: line.label });
      return;
    }
    repayDeduction(row, line.amount);
  };

  /** ما خُصم من قرض أو سلفة: لا يزيد على ما بقي عليه لحظة الصرف */
  const settleDebt = (item: PayrollItem, line: PayrollDebtLine) => {
    const debt =
      line.kind === 'loan' ? loans.get(line.id) : advances.get(line.id);
    const left = !debt
      ? new Decimal(0)
      : debt instanceof Loan
        ? loanOutstanding(debt)
        : advanceOutstanding(debt);
    const inPayroll =
      !!debt &&
      isHandedOver(debt) &&
      debt.repaymentMethod !== PayoutMethod.DIRECT &&
      (debt.status === LoanStatus.APPROVED ||
        debt.status === AdvanceStatus.APPROVED);
    const amount = inPayroll ? Decimal.min(line.amount, left) : new Decimal(0);
    if (!amount.eq(line.amount)) {
      const column =
        line.kind === 'loan' ? 'loanDeduction' : 'advanceDeduction';
      item[column] = roundMoney(
        Decimal.max(dec(item[column]).minus(line.amount).plus(amount), 0),
        decimals,
      );
      line.amount = roundMoney(amount, decimals);
    }
    const after = left.minus(amount);
    const deferred = inPayroll
      ? Decimal.min(line.deferred, after)
      : new Decimal(0);
    if (!deferred.eq(line.deferred)) {
      item.deferredDebt = roundMoney(
        Decimal.max(
          dec(item.deferredDebt).minus(line.deferred).plus(deferred),
          0,
        ),
        decimals,
      );
      line.deferred = roundMoney(deferred, decimals);
    }
    line.remaining = roundMoney(after, decimals);
    if (!debt || !inPayroll) return;
    if (debt instanceof Loan) {
      repayLoan(debt, amount);
    } else {
      repayAdvance(debt, amount);
      if (debt.status === AdvanceStatus.APPROVED) debt.carriedTo = nextMonth;
    }
  };

  let total = dec(payroll.totalNetSalary);
  const debtOf = (item: PayrollItem) =>
    dec(item.loanDeduction).plus(dec(item.advanceDeduction));
  for (const item of items) {
    const before = rawNetOf(item);
    const debtBefore = debtOf(item);
    dropDeferred(item, deferrals, decimals);
    const lines = item.payLines ?? [];
    for (const line of lines) {
      if (line.kind !== 'deduction') settlePayable(item, line as PaidLine);
    }
    deferUncovered(item, decimals);
    for (const line of lines) {
      if (line.kind === 'deduction') settleDeduction(item, line);
    }
    for (const line of item.breakdown ?? []) settleDebt(item, line);
    // خصم رُحّل كله يبقى في القسيمة: كان مستحقاً ولم يتسع له الراتب
    item.payLines = item.payLines?.filter(
      (l) => dec(l.amount).gt(0) || dec(l.deferred).gt(0),
    );
    item.debtOverLimit = roundMoney(
      Decimal.max(
        dec(item.debtOverLimit).minus(debtBefore.minus(debtOf(item))),
        0,
      ),
      decimals,
    );

    const after = rawNetOf(item);
    if (!after.eq(before)) {
      const net = roundMoney(
        Decimal.max(
          before.lt(0) ? after : dec(item.netSalary).plus(after.minus(before)),
          0,
        ),
        decimals,
      );
      total = total.minus(item.netSalary).plus(net);
      item.netSalary = net;
    }
  }

  if (stale.length) throw await staleDraft(manager, stale);

  payroll.totalNetSalary = roundMoney(total, decimals);
  await manager.save(PayrollItem, items);
  await manager.save(Bonus, [...sources.bonus.values()]);
  await manager.save(Settlement, [...sources.settlement.values()]);
  await manager.save(EndOfService, [...sources.eos.values()]);
  await manager.save(Deduction, [...deductions.values()]);
  await manager.save(Loan, [...loans.values()]);
  await manager.save(Advance, [...advances.values()]);
  await carryMissed(manager, payroll, nextMonth);
}

async function staleDraft(
  manager: EntityManager,
  stale: { employeeId: string; label: string }[],
): Promise<BadRequestException> {
  const people = await manager.find(Employee, {
    where: { id: In(stale.map((s) => s.employeeId)) },
    select: { id: true, fullName: true },
    withDeleted: true,
  });
  const names = new Map(people.map((p) => [p.id, p.fullName]));
  const list = stale
    .slice(0, 5)
    .map((s) => `${s.label} — ${names.get(s.employeeId) ?? 'موظف'}`)
    .join('، ');
  return new BadRequestException(
    `تغيّر أو حُذف بعد إعداد المسودة: ${list}${stale.length > 5 ? ' وغيرها' : ''}. احذف المسودة وأعد إعدادها`,
  );
}

/**
 * مستحق هذا الشهر سُجّل أو اعتُمد بعد إعداد المسودة: ليس في قسائمها، فيدخل
 * المسير القادم ولا يضيع.
 */
async function carryMissed(
  manager: EntityManager,
  payroll: Payroll,
  nextMonth: string,
): Promise<void> {
  const { tenantId, year, month } = payroll;
  const employeeId = In(payroll.items.map((i) => i.employeeId));
  const mm = String(month).padStart(2, '0');
  const lastDay = new Date(Date.UTC(year, month, 0)).getUTCDate();
  const inMonth = Between(`${year}-${mm}-01`, `${year}-${mm}-${lastDay}`);
  const unpaid = {
    tenantId,
    employeeId,
    payoutMethod: PayoutMethod.PAYROLL,
    isDisbursed: false,
    paidPayrollId: IsNull(),
    carriedTo: IsNull(),
  };
  const patch = { carriedTo: nextMonth };
  await manager.update(
    Bonus,
    { ...unpaid, status: BonusStatus.APPROVED, payoutDate: inMonth as never },
    patch,
  );
  await manager.update(
    Settlement,
    { ...unpaid, settlementDate: inMonth as never },
    patch,
  );
  await manager.update(
    EndOfService,
    { ...unpaid, payoutDate: inMonth as never },
    patch,
  );
  await manager.update(
    Advance,
    {
      tenantId,
      employeeId,
      status: AdvanceStatus.APPROVED,
      repaymentMethod: PayoutMethod.PAYROLL,
      carriedTo: IsNull(),
      repaymentDate: inMonth as never,
    },
    patch,
  );
}
