// src/modules/payroll/payroll-review.service.ts
// مراجعة المسير قبل صرفه: من تغيّر راتبه عن الشهر السابق ولماذا، ومن تنقصه
// بيانات، ومن لا صافي له، ومن خارج المسير أصلاً. قراءة فقط: لا يمنع الصرف.
import { Injectable, NotFoundException } from '@nestjs/common';
import Decimal from 'decimal.js';
import { DataSource, In } from 'typeorm';
import { PaymentMethodEnum } from '../../common/enums/salary.enums';
import { moneyDecimalsOf, roundMoney } from '../../common/utils/money.util';
import { scopedBranchIds, scopedEmployeeIds } from '../branches/branch-scope';
import { Salary } from '../salaries/entities/salary.entity';
import { PayrollItem } from './entities/payroll-item.entity';
import type { Payroll } from './entities/payroll.entity';
import { PayrollService } from './payroll.service';
import { HrSettingsService } from '../hr-settings/hr-settings.service';
import { isPenalty } from '../../common/constants/pay-types';
import type { InstallmentDeferral } from '../hr-settings/entities/installment-deferral.entity';
import {
  deferralNote,
  deferralsOf,
} from '../hr-settings/installment-deferrals.service';
import { penaltyLimitOf, totalLimitOf } from '../deduction/deduction-limits';

/** ما يفسر فرق الصافي: أثره موجب (يزيده) أو سالب (ينقصه) */
export interface PayrollChangeReason {
  label: string;
  amount: number;
}

export interface PayrollChange {
  employeeId: string;
  name: string;
  code: string;
  /** new لم يكن في مسير الشهر السابق، left كان فيه وليس في هذا */
  kind: 'up' | 'down' | 'new' | 'left';
  previousNet: number | null;
  net: number | null;
  difference: number;
  reasons: PayrollChangeReason[];
}

export type PayrollIssueKind =
  | 'no_salary'
  | 'no_net'
  | 'no_bank_account'
  | 'no_national_id'
  | 'deferred_debt'
  | 'debt_over_limit'
  | 'deferred_deduction'
  | 'postponed_installment'
  | 'penalty_limit'
  | 'deductions_limit'
  | 'undelivered_debt'
  | 'partial_month'
  | 'deleted';

export interface PayrollIssue {
  kind: PayrollIssueKind;
  /** danger يُحل قبل الصرف، warning يُراجع، info للعلم */
  severity: 'danger' | 'warning' | 'info';
  employeeId: string;
  name: string;
  code: string;
  detail: string;
}

export interface PayrollReview {
  payrollId: string;
  previous: { month: number; year: number; net: number; count: number } | null;
  net: number;
  count: number;
  unchanged: number;
  changes: PayrollChange[];
  issues: PayrollIssue[];
  /** نشطون بلا أي مسير هذا الشهر (مسير الشركة أو الفرع وحده) */
  outside: { employeeId: string; name: string; code: string }[];
  /** طلبات معلّقة تخص هذا الشهر: اعتمادها بعد الصرف لا يدخله */
  pending: { leaves: number; bonuses: number; deductions: number };
}

const SEVERITY_ORDER = { danger: 0, warning: 1, info: 2 } as const;

const dec = (value: unknown) => new Decimal((value as Decimal.Value) || 0);

/** أجزاء الصافي بإشارتها: المستحقات موجبة والخصومات سالبة */
const PARTS: { label: string; of: (item: PayrollItem) => Decimal }[] = [
  {
    label: 'الراتب والبدلات',
    of: (i) =>
      dec(i.basicSalary)
        .plus(dec(i.housingAllowance))
        .plus(dec(i.transportAllowance))
        .plus(dec(i.otherAllowances)),
  },
  { label: 'العمل الإضافي', of: (i) => dec(i.overtimeAmount) },
  {
    label: 'المكافآت',
    of: (i) => dec(i.bonusesAmount).minus(dec(i.prepaidBonuses)),
  },
  {
    label: 'بدل الإجازات',
    of: (i) => dec(i.settlementsAmount).minus(dec(i.prepaidSettlements)),
  },
  {
    label: 'نهاية الخدمة',
    of: (i) => dec(i.eosAmount).minus(dec(i.prepaidEos)),
  },
  { label: 'الغياب', of: (i) => dec(i.absenceDeduction).neg() },
  { label: 'التأخير', of: (i) => dec(i.lateDeduction).neg() },
  { label: 'الإجازات', of: (i) => dec(i.unpaidLeaveDeduction).neg() },
  { label: 'القروض', of: (i) => dec(i.loanDeduction).neg() },
  { label: 'السلف', of: (i) => dec(i.advanceDeduction).neg() },
  { label: 'خصومات أخرى', of: (i) => dec(i.otherDeductions).neg() },
  {
    label: 'التأمينات والضريبة',
    of: (i) =>
      dec(i.insuranceDeduction)
        .plus(dec(i.incomeTax))
        .plus(dec(i.leviesDeduction))
        .neg(),
  },
];

interface Totals {
  net: Decimal;
  parts: Decimal[];
}

@Injectable()
export class PayrollReviewService {
  constructor(
    private readonly dataSource: DataSource,
    private readonly payrolls: PayrollService,
    private readonly settings: HrSettingsService,
  ) {}

  async review(id: string, tenantId: string): Promise<PayrollReview> {
    const payroll = await this.payrolls.findOneWithDetails(id, tenantId);
    if (!payroll) throw new NotFoundException('المسير غير موجود');

    const decimals = await moneyDecimalsOf(this.dataSource.manager, tenantId);
    const money = (value: Decimal.Value) => roundMoney(value, decimals);
    const team = scopedEmployeeIds();
    const items = (payroll.items ?? []).filter(
      (item) => !team || team.includes(item.employeeId),
    );
    const current = totalsByEmployee(items);
    const people = new Map(
      items.map((item) => [item.employeeId, personOf(item)]),
    );

    const [previousItems, thisMonth, salaries, outside, pending] =
      await Promise.all([
        this.previousItems(payroll, tenantId),
        this.inMonth(payroll, tenantId),
        this.dataSource.getRepository(Salary).find({
          where: { tenantId, employeeId: In([...current.keys(), NOBODY]) },
        }),
        this.outside(payroll, tenantId),
        this.pending(payroll, tenantId),
      ]);
    const previous = totalsByEmployee(previousItems);
    for (const item of previousItems) {
      if (!people.has(item.employeeId)) {
        people.set(item.employeeId, personOf(item));
      }
    }

    const changes: PayrollChange[] = [];
    let unchanged = 0;
    // بلا مسير للشهر السابق لا مقارنة: ليس كل الموظفين «جدداً»
    if (previousItems.length) {
      for (const [employeeId, now] of current) {
        const before = previous.get(employeeId);
        const difference = money(now.net.minus(before?.net ?? 0));
        if (before && difference === 0) {
          unchanged += 1;
          continue;
        }
        changes.push({
          employeeId,
          ...people.get(employeeId)!,
          kind: !before ? 'new' : difference > 0 ? 'up' : 'down',
          previousNet: before ? money(before.net) : null,
          net: money(now.net),
          difference,
          reasons: before ? reasonsOf(now, before, money) : [],
        });
      }
      if (payroll.scope !== 'final') {
        for (const [employeeId, before] of previous) {
          if (thisMonth.has(employeeId)) continue;
          changes.push({
            employeeId,
            ...people.get(employeeId)!,
            kind: 'left',
            previousNet: money(before.net),
            net: null,
            difference: money(before.net.neg()),
            reasons: [],
          });
        }
      }
      changes.sort((a, b) => Math.abs(b.difference) - Math.abs(a.difference));
    }

    const sum = (rows: PayrollItem[]) =>
      money(
        rows.reduce((total, i) => total.plus(dec(i.netSalary)), new Decimal(0)),
      );
    const { month, year } = previousMonth(payroll);
    return {
      payrollId: payroll.id,
      previous: previousItems.length
        ? { month, year, net: sum(previousItems), count: previous.size }
        : null,
      net: sum(items),
      count: current.size,
      unchanged,
      changes,
      issues: this.issues(payroll, items, salaries, {
        country: await this.settings.countryOf(tenantId),
        decimals,
        undelivered: await this.undelivered(payroll, tenantId),
        postponed: await deferralsOf(
          this.dataSource.manager,
          tenantId,
          items.map((item) => item.employeeId),
          `${payroll.year}-${String(payroll.month).padStart(2, '0')}`,
        ),
      }),
      outside,
      pending,
    };
  }

  private issues(
    payroll: Payroll,
    items: PayrollItem[],
    salaries: Salary[],
    legal: {
      country: string;
      decimals: number;
      undelivered: Map<string, number>;
      postponed: Map<string, InstallmentDeferral>;
    },
  ): PayrollIssue[] {
    const salaryOf = new Map(salaries.map((s) => [s.employeeId, s]));
    const issues: PayrollIssue[] = [];
    const postponedBy = new Map<string, InstallmentDeferral[]>();
    for (const row of legal.postponed.values()) {
      postponedBy.set(row.employeeId, [
        ...(postponedBy.get(row.employeeId) ?? []),
        row,
      ]);
    }
    for (const item of items) {
      const person = personOf(item);
      const add = (
        kind: PayrollIssueKind,
        severity: PayrollIssue['severity'],
        detail: string,
      ) =>
        issues.push({
          kind,
          severity,
          employeeId: item.employeeId,
          ...person,
          detail,
        });
      const salary = salaryOf.get(item.employeeId);
      const net = dec(item.netSalary);
      if ((item.employee as { deletedAt?: Date | null } | null)?.deletedAt) {
        add('deleted', 'danger', 'حُذف ملفه بعد إعداد المسير');
      }
      if (!salary) {
        add('no_salary', 'danger', 'لا راتب مسجل له');
      } else if (net.lte(0)) {
        // أقساط وخصومات أخذت راتبه كله: قرار الشركة، تنبيه لا خطأ
        const taken = dec(item.loanDeduction)
          .plus(dec(item.advanceDeduction))
          .plus(dec(item.otherDeductions));
        add(
          'no_net',
          taken.gt(0) ? 'info' : 'danger',
          'خصوماته استغرقت مستحقاته: لا صافي له',
        );
      }
      if (
        salary &&
        net.gt(0) &&
        salary.paymentMethod === PaymentMethodEnum.BANK &&
        !salary.iban
      ) {
        add('no_bank_account', 'danger', 'يُصرف بالبنك ولا حساب بنكي له');
      }
      if (!item.employee?.nationalId) {
        add('no_national_id', 'warning', 'رقم الهوية غير مسجل');
      }
      if (dec(item.deferredDebt).gt(0)) {
        add(
          'deferred_debt',
          'info',
          `رُحّل ${dec(item.deferredDebt).toFixed(2)} من أقساطه لشهر قادم`,
        );
      }
      if (dec(item.debtOverLimit).gt(0)) {
        add(
          'debt_over_limit',
          'info',
          `خُصم ${dec(item.debtOverLimit).toFixed(2)} من أقساطه فوق الحد الشهري`,
        );
      }
      const uncovered = (item.payLines ?? []).reduce(
        (sum, line) => sum.plus(dec(line.deferred)),
        new Decimal(0),
      );
      if (uncovered.gt(0)) {
        add(
          'deferred_deduction',
          'info',
          `رُحّل ${uncovered.toFixed(2)} من خصوماته لشهر قادم: لا يتسع لها راتبه`,
        );
      }
      // حدود القانون تنبيه لا يوقف الصرف: القرار لصاحب العمل
      // الجزاءات وحدها (وما لم يُصنَّف): تعويض التلفيات والعهدة ليس جزاءً
      const deductionLines = (item.payLines ?? []).filter(
        (line) => line.kind === 'deduction',
      );
      const fines = deductionLines.length
        ? deductionLines
            .filter((line) => isPenalty(line.type))
            .reduce((sum, line) => sum.plus(dec(line.amount)), new Decimal(0))
        : dec(item.otherDeductions);
      const penalty = salary
        ? penaltyLimitOf(legal.country, salary, legal.decimals)
        : null;
      if (penalty && fines.gt(penalty.amount)) {
        add(
          'penalty_limit',
          'info',
          `جزاءاته ${fines.toFixed(2)} أعلى من ${penalty.text} — ${penalty.law}`,
        );
      }
      const total = dec(item.otherDeductions)
        .plus(dec(item.loanDeduction))
        .plus(dec(item.advanceDeduction));
      const cap = salary
        ? totalLimitOf(legal.country, salary, legal.decimals)
        : null;
      if (cap && total.gt(cap.amount)) {
        add(
          'deductions_limit',
          'info',
          `خصوماته وأقساطه ${total.toFixed(2)} أعلى من ${cap.text} — ${cap.law}`,
        );
      }
      for (const row of postponedBy.get(item.employeeId) ?? []) {
        const inDraft =
          !payroll.isDisbursed &&
          [...(item.payLines ?? []), ...(item.breakdown ?? [])].some(
            (line) => line.id === row.sourceId,
          );
        add(
          'postponed_installment',
          'info',
          `${deferralNote(row)}${inDraft ? ': يخرج من قسيمته عند تأكيد الصرف' : ''}`,
        );
      }
      const waiting = legal.undelivered.get(item.employeeId);
      if (waiting) {
        add(
          'undelivered_debt',
          'info',
          'له سلفة أو قرض معتمد لم يُسجَّل تسليمه: لا يُخصم منه حتى يُسلَّم',
        );
      }
      const monthDays = new Date(payroll.year, payroll.month, 0).getDate();
      if (item.paidDays != null && item.paidDays < monthDays) {
        add('partial_month', 'info', `يُصرف له ${item.paidDays} يوماً`);
      }
    }
    return issues.sort(
      (a, b) => SEVERITY_ORDER[a.severity] - SEVERITY_ORDER[b.severity],
    );
  }

  /** سلف وقروض معتمدة حلّ خصمها ولم يُسجَّل تسليم مبلغها */
  private async undelivered(
    payroll: Payroll,
    tenantId: string,
  ): Promise<Map<string, number>> {
    if (payroll.isDisbursed) return new Map();
    const rows = await this.dataSource.query<{ id: string; count: number }[]>(
      `SELECT x."employee_id" AS id, COUNT(*)::int AS count FROM (
         SELECT "employee_id", "startDate" AS due, "status"::text AS status
           FROM loans WHERE "tenant_id" = $1 AND NOT "is_disbursed"
            AND "approvedAt" IS NOT NULL AND "repayment_method" = 'payroll'
         UNION ALL
         SELECT "employee_id", "repaymentDate", "status"::text
           FROM advances WHERE "tenant_id" = $1 AND NOT "is_disbursed"
            AND "approved_at" IS NOT NULL AND "repayment_method" = 'payroll') x
        WHERE x.status = 'approved' AND x.due <= $2::date
        GROUP BY x."employee_id"`,
      [tenantId, monthEndKey(payroll)],
    );
    return new Map(rows.map((row) => [row.id, row.count]));
  }

  /** بنود الشهر السابق في نطاق هذا المسير (كل مسيراته: شركة وفروع ونهائي) */
  private async previousItems(
    payroll: Payroll,
    tenantId: string,
  ): Promise<PayrollItem[]> {
    const { month, year } = previousMonth(payroll);
    const qb = this.dataSource
      .getRepository(PayrollItem)
      .createQueryBuilder('item')
      .innerJoin('item.payroll', 'payroll')
      // المحذوف يدخل: كان في الشهر السابق باسمه
      .withDeleted()
      .leftJoinAndSelect('item.employee', 'employee')
      .where('payroll.tenantId = :tenantId', { tenantId })
      .andWhere('payroll.month = :month AND payroll.year = :year', {
        month,
        year,
      });
    const branches = scopedBranchIds();
    if (branches)
      qb.andWhere('employee.branchId = ANY(:branches)', { branches });
    const team = scopedEmployeeIds();
    if (team) qb.andWhere('employee.id = ANY(:team)', { team });
    if (payroll.scope === 'branch') {
      qb.andWhere('employee.branchId = :branchId', {
        branchId: payroll.branchId,
      });
    }
    if (payroll.scope === 'final') {
      qb.andWhere('employee.id = ANY(:ids)', {
        ids: (payroll.items ?? []).map((item) => item.employeeId),
      });
    }
    return qb.getMany();
  }

  /** من في أي مسير لهذا الشهر: ليس «خارجاً» وإن لم يكن في هذا المسير */
  private async inMonth(
    payroll: Payroll,
    tenantId: string,
  ): Promise<Set<string>> {
    const rows = await this.dataSource.query<{ id: string }[]>(
      `SELECT DISTINCT i."employee_id" AS id
         FROM payroll_items i JOIN payrolls p ON p."id" = i."payroll_id"
        WHERE p."tenant_id" = $1 AND p."month" = $2 AND p."year" = $3`,
      [tenantId, payroll.month, payroll.year],
    );
    return new Set(rows.map((row) => row.id));
  }

  private async outside(payroll: Payroll, tenantId: string) {
    if (payroll.scope === 'final') return [];
    return this.dataSource.query<
      { employeeId: string; name: string; code: string }[]
    >(
      `SELECT e."id" AS "employeeId", e."fullName" AS name, e."employeeCode" AS code
         FROM employees e
         LEFT JOIN employee_contracts c ON c."employee_id" = e."id"
        WHERE e."tenant_id" = $1 AND e."deletedAt" IS NULL AND e."status" = 'active'
          AND ($2::uuid[] IS NULL OR e."branch_id" = ANY($2::uuid[]))
          AND ($3::uuid[] IS NULL OR e."id" = ANY($3::uuid[]))
          AND ($4::uuid IS NULL OR e."branch_id" = $4::uuid)
          AND (c."startDate" IS NULL OR c."startDate" <= $7::date)
          AND NOT EXISTS (
            SELECT 1 FROM payroll_items i JOIN payrolls p ON p."id" = i."payroll_id"
             WHERE i."employee_id" = e."id" AND p."month" = $5 AND p."year" = $6)
        ORDER BY e."fullName"`,
      [
        tenantId,
        scopedBranchIds(),
        scopedEmployeeIds(),
        payroll.scope === 'branch' ? payroll.branchId : null,
        payroll.month,
        payroll.year,
        monthEndKey(payroll),
      ],
    );
  }

  private async pending(payroll: Payroll, tenantId: string) {
    const from = `${payroll.year}-${String(payroll.month).padStart(2, '0')}-01`;
    const to = monthEndKey(payroll);
    const count = async (
      table: 'leave_requests' | 'bonuses' | 'deductions',
      column: 'employeeId' | 'employee_id',
      when: string,
    ) => {
      const [row] = await this.dataSource.query<{ count: number }[]>(
        `SELECT COUNT(*)::int AS count
           FROM ${table} r JOIN employees e ON e."id" = r."${column}"
          WHERE r."tenant_id" = $1 AND r."status" = 'pending' AND ${when}
            AND ($4::uuid[] IS NULL OR e."branch_id" = ANY($4::uuid[]))
            AND ($5::uuid[] IS NULL OR e."id" = ANY($5::uuid[]))`,
        [tenantId, from, to, scopedBranchIds(), scopedEmployeeIds()],
      );
      return row.count;
    };
    const [leaves, bonuses, deductions] = await Promise.all([
      count(
        'leave_requests',
        'employeeId',
        `r."startDate" <= $3::date AND r."endDate" >= $2::date`,
      ),
      count(
        'bonuses',
        'employee_id',
        `r."payoutDate" BETWEEN $2::date AND $3::date`,
      ),
      count(
        'deductions',
        'employee_id',
        `r."startDate" <= $3::date AND $2::date IS NOT NULL`,
      ),
    ]);
    return { leaves, bonuses, deductions };
  }
}

const NOBODY = '00000000-0000-0000-0000-000000000000';

const previousMonth = ({ month, year }: { month: number; year: number }) =>
  month === 1 ? { month: 12, year: year - 1 } : { month: month - 1, year };

const monthEndKey = ({ month, year }: { month: number; year: number }) =>
  new Date(Date.UTC(year, month, 0)).toISOString().slice(0, 10);

const personOf = (item: PayrollItem) => ({
  name: (item.employee as { fullName?: string } | null)?.fullName ?? '-',
  code:
    (item.employee as { employeeCode?: string } | null)?.employeeCode ?? '-',
});

function totalsByEmployee(items: PayrollItem[]): Map<string, Totals> {
  const map = new Map<string, Totals>();
  for (const item of items) {
    const row = map.get(item.employeeId) ?? {
      net: new Decimal(0),
      parts: PARTS.map(() => new Decimal(0)),
    };
    map.set(item.employeeId, {
      net: row.net.plus(dec(item.netSalary)),
      parts: row.parts.map((part, i) => part.plus(PARTS[i].of(item))),
    });
  }
  return map;
}

/** الأسباب من الأكبر أثراً للأصغر */
function reasonsOf(
  now: Totals,
  before: Totals,
  money: (value: Decimal.Value) => number,
): PayrollChangeReason[] {
  return PARTS.map((part, i) => ({
    label: part.label,
    amount: money(now.parts[i].minus(before.parts[i])),
  }))
    .filter((reason) => reason.amount !== 0)
    .sort((a, b) => Math.abs(b.amount) - Math.abs(a.amount));
}
