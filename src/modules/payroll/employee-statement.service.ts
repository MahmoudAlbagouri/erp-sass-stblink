// كشف حساب الموظف: كل حركة بتاريخها — ما سُلّم له، وما خُصم من راتبه أو دفعه،
// والمكافآت وبدل الإجازات — وما بقي عليه بعد كل حركة. قراءة فقط من المستندات
// نفسها. الراتب الشهري ليس منه: له قسيمته.
import {
  BadRequestException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import Decimal from 'decimal.js';
import { DataSource, EntityManager, IsNull } from 'typeorm';
import {
  bonusTypeText,
  deductionTypeText,
} from '../../common/constants/pay-types';
import { PAYOUT_PAYMENT_LABEL } from '../../common/enums/payout.enums';
import type { ReportDefinition } from '../../common/reports/report.service';
import { formatAmount, formatDate } from '../../common/utils/format.util';
import { moneyDecimalsOf, roundMoney } from '../../common/utils/money.util';
import {
  dayKeyInZone,
  tenantCalendarOf,
} from '../../common/utils/timezone.util';
import { Advance, AdvanceStatus } from '../advances/entities/advance.entity';
import { Bonus } from '../bonuses/entities/bonus.entity';
import { assertEmployeeVisible } from '../branches/branch-scope';
import { deductionOutstanding } from '../deduction/deduction-due';
import {
  Deduction,
  DeductionStatus,
} from '../deduction/entities/deduction.entity';
import { Employee } from '../employees/entities/employee.entity';
import { EndOfService } from '../eos/entities/eos.entity';
import {
  advanceOutstanding,
  isHandedOver,
  loanOutstanding,
} from '../hr-settings/employment-rules.service';
import { EmployeeDebtPayment } from '../hr-settings/entities/employee-debt-payment.entity';
import {
  DEFERRAL_REASON_LABEL,
  InstallmentDeferral,
  type InstallmentKind,
} from '../hr-settings/entities/installment-deferral.entity';
import { monthText } from '../hr-settings/installment-deferrals.service';
import { Loan, LoanStatus } from '../loans/entities/loan.entity';
import { Settlement } from '../settlements/entities/settlement.entity';
import type { StatementQueryDto } from './dto/statement-query.dto';
import { PayrollItem } from './entities/payroll-item.entity';

export type StatementKind = InstallmentKind | 'bonus' | 'settlement' | 'eos';

export interface StatementMovement {
  /** يوم الحركة بتوقيت الشركة */
  date: string;
  kind: StatementKind;
  /** القرض أو السلفة أو الخصم أو المستحق الذي تخصه */
  sourceId: string;
  /**
   * charge صار عليه · repay سُدّد منه · paid صُرف له · deferred أُجّل قسطه
   * (بلا مبلغ)
   */
  type: 'charge' | 'repay' | 'paid' | 'deferred';
  label: string;
  detail: string | null;
  amount: number;
  /** ما بقي عليه بعد الحركة */
  balance: number;
}

export interface StatementDebt {
  kind: InstallmentKind;
  id: string;
  label: string;
  total: number;
  paid: number;
  remaining: number;
}

export interface EmployeeStatement {
  employee: { id: string; fullName: string; employeeCode: string };
  /** null = من أول حركة */
  from: string | null;
  to: string;
  /** ما كان عليه قبل بداية الفترة، وما عليه في آخرها */
  opening: number;
  closing: number;
  /** مجاميع الفترة: صار عليه، وسُدّد منه، وصُرف له */
  totals: { charged: number; repaid: number; paid: number };
  /** ما عليه الآن بعينه */
  open: StatementDebt[];
  movements: StatementMovement[];
}

type Draft = Omit<StatementMovement, 'balance' | 'amount'> & {
  amount: Decimal;
};
type PaidLine = { date: string; amount: Decimal; month: string };

const ORDER = { charge: 0, deferred: 1, repay: 2, paid: 3 } as const;

@Injectable()
export class EmployeeStatementService {
  constructor(private readonly dataSource: DataSource) {}

  /** لموظف يراه المستخدم (فروعه وفريقه) */
  async forEmployee(
    tenantId: string,
    employeeId: string,
    query: StatementQueryDto,
  ): Promise<EmployeeStatement> {
    const employee = await this.employeeOf(tenantId, employeeId);
    assertEmployeeVisible(employee, 'الموظف غير موجود');
    return this.build(tenantId, employee, query);
  }

  /** للموظف نفسه */
  async forSelf(
    tenantId: string,
    employeeId: string | null | undefined,
    query: StatementQueryDto,
  ): Promise<EmployeeStatement> {
    if (!employeeId) {
      throw new NotFoundException('حسابك غير مرتبط بملف موظف');
    }
    return this.build(
      tenantId,
      await this.employeeOf(tenantId, employeeId),
      query,
    );
  }

  private async employeeOf(tenantId: string, id: string): Promise<Employee> {
    const employee = await this.dataSource.getRepository(Employee).findOne({
      where: { id, tenantId },
      withDeleted: true,
    });
    if (!employee) throw new NotFoundException('الموظف غير موجود');
    return employee;
  }

  private async build(
    tenantId: string,
    employee: Employee,
    { from = undefined, to = undefined }: StatementQueryDto,
  ): Promise<EmployeeStatement> {
    const { manager } = this.dataSource;
    const { zone, today } = await tenantCalendarOf(manager, tenantId);
    const start = from?.slice(0, 10) ?? null;
    const end = to?.slice(0, 10) ?? today;
    if (start && start > end) {
      throw new BadRequestException('بداية الفترة بعد نهايتها');
    }
    const decimals = await moneyDecimalsOf(manager, tenantId);
    const money = (value: Decimal.Value) => roundMoney(value, decimals);
    const { drafts, open } = await this.collect(
      manager,
      tenantId,
      employee.id,
      (at) => dayKeyInZone(at, zone),
    );
    drafts.sort(
      (a, b) => a.date.localeCompare(b.date) || ORDER[a.type] - ORDER[b.type],
    );

    let balance = new Decimal(0);
    let opening = new Decimal(0);
    const totals = {
      charge: new Decimal(0),
      repay: new Decimal(0),
      paid: new Decimal(0),
    };
    const movements: StatementMovement[] = [];
    for (const row of drafts) {
      if (row.date > end) break;
      if (row.type === 'charge') balance = balance.plus(row.amount);
      if (row.type === 'repay') balance = balance.minus(row.amount);
      if (start && row.date < start) {
        opening = balance;
        continue;
      }
      if (row.type !== 'deferred') {
        totals[row.type] = totals[row.type].plus(row.amount);
      }
      movements.push({
        ...row,
        amount: money(row.amount),
        balance: money(balance),
      });
    }
    return {
      employee: {
        id: employee.id,
        fullName: employee.fullName,
        employeeCode: employee.employeeCode,
      },
      from: start,
      to: end,
      opening: money(opening),
      closing: money(balance),
      totals: {
        charged: money(totals.charge),
        repaid: money(totals.repay),
        paid: money(totals.paid),
      },
      open: open.map((debt) => ({
        ...debt,
        total: money(debt.total),
        paid: money(debt.paid),
        remaining: money(debt.remaining),
      })),
      movements,
    };
  }

  private async collect(
    manager: EntityManager,
    tenantId: string,
    employeeId: string,
    dayOf: (at: Date) => string,
  ): Promise<{ drafts: Draft[]; open: StatementDebt[] }> {
    const mine = { tenantId, employeeId };
    const [
      loans,
      advances,
      deductions,
      bonuses,
      settlements,
      eos,
      payments,
      deferrals,
      items,
    ] = await Promise.all([
      manager.findBy(Loan, mine),
      manager.findBy(Advance, mine),
      manager.findBy(Deduction, mine),
      manager.findBy(Bonus, mine),
      manager.findBy(Settlement, mine),
      manager.findBy(EndOfService, mine),
      manager.findBy(EmployeeDebtPayment, { ...mine, cancelledAt: IsNull() }),
      manager.findBy(InstallmentDeferral, { ...mine, cancelledAt: IsNull() }),
      manager.find(PayrollItem, {
        where: { employeeId, payroll: { tenantId, isDisbursed: true } },
        relations: { payroll: true },
      }),
    ]);

    const drafts: Draft[] = [];
    const open: StatementDebt[] = [];
    /** ما خُصم من كل مصدر في المسيرات المصروفة */
    const taken = new Map<string, PaidLine[]>();
    const payrolls = new Map<string, { date: string; month: string }>();
    for (const item of items) {
      const { payroll } = item;
      const when = {
        date: payroll.disbursedAt
          ? dayOf(payroll.disbursedAt)
          : String(payroll.paymentDate).slice(0, 10),
        month: `${payroll.month}/${payroll.year}`,
      };
      payrolls.set(payroll.id, when);
      const lines = [
        ...(item.breakdown ?? []),
        ...(item.payLines ?? []).filter((line) => line.kind === 'deduction'),
      ];
      for (const line of lines) {
        const amount = new Decimal(line.amount);
        if (amount.lte(0)) continue;
        taken.set(line.id, [
          ...(taken.get(line.id) ?? []),
          { ...when, amount },
        ]);
      }
    }

    /** دين واحد: صار عليه، وما سُدّد منه، وما بقي */
    const addDebt = (debt: {
      kind: InstallmentKind;
      id: string;
      label: string;
      detail: string | null;
      date: string;
      total: Decimal.Value;
      paid: Decimal.Value;
      /** ما حُصّل خارج المسير غير تحصيلات القروض والسلف */
      direct?: { date: string; amount: Decimal.Value; detail: string } | null;
      closed?: { date: string; label: string; detail: string | null } | null;
    }) => {
      const { kind, id, label } = debt;
      const base = { kind, sourceId: id };
      const total = new Decimal(debt.total);
      const paid = new Decimal(debt.paid || 0);
      drafts.push({
        ...base,
        type: 'charge',
        date: debt.date,
        label,
        detail: debt.detail,
        amount: total,
      });
      let recorded = new Decimal(0);
      const repay = (
        date: string,
        amount: Decimal.Value,
        text: string,
        detail: string | null,
      ) => {
        recorded = recorded.plus(amount);
        drafts.push({
          ...base,
          type: 'repay',
          date,
          label: text,
          detail,
          amount: new Decimal(amount),
        });
      };
      for (const line of taken.get(id) ?? []) {
        repay(line.date, line.amount, `خُصم من راتب ${line.month}`, label);
      }
      for (const p of payments.filter((row) => row.debtId === id)) {
        repay(
          String(p.paidOn).slice(0, 10),
          p.amount,
          `دفعة مباشرة ${PAYOUT_PAYMENT_LABEL[p.paymentMethod] ?? 'نقداً'}`,
          [label, p.note].filter(Boolean).join(' — '),
        );
      }
      if (debt.direct) {
        repay(debt.direct.date, debt.direct.amount, debt.direct.detail, label);
      }
      // سداد أقدم من حفظ تفصيله في القسائم: يظهر سطراً واحداً فيبقى الرصيد صحيحاً
      const before = paid.minus(recorded);
      if (before.gt(0)) {
        repay(debt.date, before, 'سداد سابق (بلا تفصيل مسيراته)', label);
      }
      const remaining = Decimal.max(total.minus(paid), 0);
      if (debt.closed) {
        if (remaining.gt(0)) {
          repay(
            debt.closed.date,
            remaining,
            debt.closed.label,
            debt.closed.detail,
          );
        }
      } else if (remaining.gt(0)) {
        open.push({
          kind,
          id,
          label,
          total: total.toNumber(),
          paid: paid.toNumber(),
          remaining: remaining.toNumber(),
        });
      }
    };

    for (const loan of loans) {
      const live =
        [LoanStatus.APPROVED, LoanStatus.COMPLETED].includes(loan.status) &&
        isHandedOver(loan);
      const returned = !live && !!loan.cancelledAt && loan.isDisbursed;
      if (!live && !returned) continue;
      addDebt({
        kind: 'loan',
        id: loan.id,
        label: 'قرض',
        detail: loan.reason?.trim() || null,
        date: dayOf(loan.disbursedAt ?? loan.approvedAt ?? loan.createdAt),
        total: loan.totalAmount,
        paid: new Decimal(loan.totalAmount).minus(loanOutstanding(loan)),
        closed: returned
          ? {
              date: dayOf(loan.cancelledAt!),
              label: 'أُلغي القرض وأُعيد مبلغه',
              detail: null,
            }
          : null,
      });
    }
    for (const advance of advances) {
      const live =
        [AdvanceStatus.APPROVED, AdvanceStatus.PAID].includes(advance.status) &&
        isHandedOver(advance);
      const returned = !live && !!advance.cancelledAt && advance.isDisbursed;
      if (!live && !returned) continue;
      addDebt({
        kind: 'advance',
        id: advance.id,
        label: 'سلفة',
        detail: advance.reason?.trim() || null,
        date: dayOf(
          advance.disbursedAt ?? advance.approvedAt ?? advance.createdAt,
        ),
        total: advance.amount,
        paid: new Decimal(advance.amount).minus(advanceOutstanding(advance)),
        closed: returned
          ? {
              date: dayOf(advance.cancelledAt!),
              label: 'أُلغيت السلفة وأُعيد مبلغها',
              detail: null,
            }
          : null,
      });
    }
    for (const deduction of deductions) {
      const live = [DeductionStatus.ACTIVE, DeductionStatus.COMPLETED].includes(
        deduction.status,
      );
      // المرفوض قبل اعتماده لم يكن عليه يوماً
      if (!live && !deduction.cancelledAt) continue;
      const created = dayOf(deduction.createdAt);
      const starts = String(deduction.startDate).slice(0, 10);
      addDebt({
        kind: 'deduction',
        id: deduction.id,
        label: `خصم: ${deduction.name}`,
        detail: deduction.type ? deductionTypeText(deduction.type) : null,
        date: starts < created ? starts : created,
        total: deduction.totalAmount,
        paid: new Decimal(deduction.totalAmount).minus(
          deductionOutstanding(deduction),
        ),
        direct:
          deduction.isDisbursed && deduction.disbursedAt
            ? {
                date: dayOf(deduction.disbursedAt),
                amount: deduction.totalAmount,
                detail: `دفعه الموظف ${PAYOUT_PAYMENT_LABEL[deduction.payoutPaymentMethod ?? ''] ?? 'نقداً'}`,
              }
            : null,
        closed: live
          ? null
          : {
              date: dayOf(deduction.cancelledAt!),
              label: 'أُلغي ما بقي من الخصم',
              detail: deduction.name,
            },
      });
    }

    const addPaid = (
      kind: 'bonus' | 'settlement' | 'eos',
      row: {
        id: string;
        isDisbursed: boolean;
        disbursedAt?: Date | null;
        paidPayrollId?: string | null;
        payoutPaymentMethod?: string | null;
      },
      amount: Decimal.Value,
      label: string,
      note?: string | null,
    ) => {
      const payroll = payrolls.get(row.paidPayrollId ?? '');
      const date = payroll
        ? payroll.date
        : row.isDisbursed && row.disbursedAt
          ? dayOf(row.disbursedAt)
          : null;
      if (!date || new Decimal(amount).lte(0)) return;
      const how = payroll
        ? `مع راتب ${payroll.month}`
        : `صرف مباشر ${PAYOUT_PAYMENT_LABEL[row.payoutPaymentMethod ?? ''] ?? ''}`.trim();
      drafts.push({
        kind,
        sourceId: row.id,
        type: 'paid',
        date,
        label,
        detail: [how, note?.trim()].filter(Boolean).join(' — '),
        amount: new Decimal(amount),
      });
    };
    for (const b of bonuses) {
      addPaid(
        'bonus',
        b,
        b.amount,
        b.type && b.type !== 'other'
          ? `مكافأة ${bonusTypeText(b.type)}`
          : 'مكافأة',
        b.notes,
      );
    }
    for (const s of settlements) {
      addPaid('settlement', s, s.totalAmount, 'بدل إجازة');
    }
    for (const e of eos) {
      addPaid('eos', e, e.eosAmount, 'مكافأة نهاية خدمة');
    }

    const shown = new Set(drafts.map((row) => row.sourceId));
    for (const row of deferrals) {
      if (!shown.has(row.sourceId)) continue;
      drafts.push({
        kind: row.kind,
        sourceId: row.sourceId,
        type: 'deferred',
        date: dayOf(row.createdAt),
        label: `أُجّل قسط ${monthText(row.month)}`,
        detail: [DEFERRAL_REASON_LABEL[row.reason], row.note]
          .filter(Boolean)
          .join(' — '),
        amount: new Decimal(0),
      });
    }
    return { drafts, open };
  }

  /** الكشف جدولاً للطباعة والتصدير */
  report(statement: EmployeeStatement): ReportDefinition & {
    filename: string;
  } {
    const { employee, from, to } = statement;
    const amount = (value: number) => (value ? formatAmount(value) : '');
    return {
      title: `كشف حساب: ${employee.fullName} (${employee.employeeCode}) — ${from ? `من ${formatDate(from)} ` : ''}حتى ${formatDate(to)}`,
      columns: [
        { header: 'التاريخ', key: 'date' },
        { header: 'الحركة', key: 'label' },
        { header: 'التفاصيل', key: 'detail' },
        { header: 'صُرف له', key: 'paid' },
        { header: 'عليه', key: 'charged' },
        { header: 'سُدّد', key: 'repaid' },
        { header: 'الباقي عليه', key: 'balance' },
      ],
      rows: [
        ...(from
          ? [
              {
                date: formatDate(from),
                label: 'رصيد سابق',
                balance: formatAmount(statement.opening),
              },
            ]
          : []),
        ...statement.movements.map((m) => ({
          date: formatDate(m.date),
          label: m.label,
          detail: m.detail ?? '',
          paid: m.type === 'paid' ? amount(m.amount) : '',
          charged: m.type === 'charge' ? amount(m.amount) : '',
          repaid: m.type === 'repay' ? amount(m.amount) : '',
          balance: formatAmount(m.balance),
        })),
      ],
      totals: [
        {
          date: 'الإجمالي',
          paid: formatAmount(statement.totals.paid),
          charged: formatAmount(statement.totals.charged),
          repaid: formatAmount(statement.totals.repaid),
          balance: formatAmount(statement.closing),
        },
      ],
      filename: `statement_${employee.employeeCode}`,
    };
  }
}
