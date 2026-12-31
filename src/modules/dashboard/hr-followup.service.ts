// src/modules/dashboard/hr-followup.service.ts
// «محتاج متابعة»: ما على مسؤول الموارد البشرية أن يتحرك فيه الآن، بأسماء أصحابه
// وروابطهم — لا أرقاماً فقط كاللوحة الرئيسية. قراءة فقط.
import { Injectable } from '@nestjs/common';
import { DataSource } from 'typeorm';
import { FEATURES } from '../../common/constants/features';
import { PERMS } from '../../common/constants/permissions';
import type { CurrentUserData } from '../../common/types/auth.types';
import { tenantCalendarOf } from '../../common/utils/timezone.util';
import { scopedBranchIds, scopedEmployeeIds } from '../branches/branch-scope';
import { SubscriptionManagerService } from '../subscriptions/subscription-manager.service';

export type FollowupKind =
  | 'residency'
  | 'contract'
  | 'probation'
  | 'no_contract'
  | 'no_salary'
  | 'no_bank_account'
  | 'incomplete_file'
  | 'unpaid_advance'
  | 'undelivered_loan'
  | 'loan_collection'
  | 'advance_collection'
  | 'unpaid_bonus'
  | 'unpaid_settlement'
  | 'unpaid_eos';

export interface FollowupItem {
  /** معرّف السجل نفسه (العقد، السلفة…)، وإلا الموظف */
  id: string;
  employeeId: string;
  name: string;
  code: string;
  /** تاريخ الاستحقاق (YYYY-MM-DD) إن كان له تاريخ */
  dueDate: string | null;
  /** الأيام المتبقية: سالبة = مضى */
  daysLeft: number | null;
  amount: number | null;
  /** ما ينقص الملف (incomplete_file) */
  missing: string[] | null;
}

export interface FollowupGroup {
  kind: FollowupKind;
  total: number;
  /** أول 50: الأقرب استحقاقاً */
  items: FollowupItem[];
}

/** نوافذ التنبيه بالأيام */
const RESIDENCY_DAYS = 60;
const CONTRACT_DAYS = 60;
const PROBATION_DAYS = 30;
const MAX_ITEMS = 50;

interface Rule {
  kind: FollowupKind;
  permission: { name: string };
  feature: { name: string };
  /** SELECT بلا الترتيب: $1 الشركة، $2 اليوم، $3 الفروع، $4 الفريق */
  sql: string;
}

const PERSON = `e."id" AS "employeeId", e."fullName" AS name, e."employeeCode" AS code`;
const VISIBLE = `e."tenant_id" = $1 AND e."deletedAt" IS NULL
  AND ($3::uuid[] IS NULL OR e."branch_id" = ANY($3::uuid[]))
  AND ($4::uuid[] IS NULL OR e."id" = ANY($4::uuid[]))`;
const ACTIVE = `${VISIBLE} AND e."status" = 'active'`;

const employeeRule = (due: string, missing: string, where: string) =>
  `SELECT e."id" AS id, ${PERSON}, ${due}::date AS due, NULL::numeric AS amount,
          ${missing} AS missing
     FROM employees e
     LEFT JOIN employee_contracts c ON c."employee_id" = e."id"
     LEFT JOIN salaries s ON s."employee_id" = e."id"
    WHERE ${ACTIVE} AND ${where}`;

const paymentRule = (
  table: string,
  due: string,
  amount: string,
  where: string,
) =>
  `SELECT r."id" AS id, ${PERSON}, r."${due}"::date AS due, r."${amount}" AS amount,
          NULL::text[] AS missing
     FROM ${table} r JOIN employees e ON e."id" = r."employee_id"
    WHERE ${VISIBLE} AND r."is_disbursed" = false AND ${where}`;

/**
 * مباشر حان تاريخه، أو مع المسير وفاته مسير شهره (سُجّل بعد صرفه، أو لم يُعدّ
 * مسير للشهر) فلم يُصرف بعد.
 */
const dueOrMissed = (due: string) =>
  `((r."payout_method" = 'direct' AND r."${due}" <= $2::date)
    OR (r."payout_method" = 'payroll' AND r."paid_payroll_id" IS NULL
        AND (r."carried_to" IS NOT NULL
             OR r."${due}" < date_trunc('month', $2::date) - interval '1 month')))`;

/** أقساط قرض مباشر حلّت مواعيدها حتى اليوم */
const INSTALLMENTS_DUE = `(EXTRACT(YEAR FROM AGE($2::date, r."startDate")) * 12
  + EXTRACT(MONTH FROM AGE($2::date, r."startDate")) + 1)`;
const LOAN_DUE = `LEAST(${INSTALLMENTS_DUE} * r."monthlyInstallment", r."totalAmount") - r."paid_amount"`;

const NO_LIST = 'NULL::text[]';

const RULES: Rule[] = [
  {
    kind: 'residency',
    permission: PERMS.EMPLOYEE_VIEW,
    feature: FEATURES.EMPLOYEES_MODULE,
    sql: employeeRule(
      'e."iqamaExpiryDate"',
      NO_LIST,
      `e."iqamaExpiryDate" <= $2::date + ${RESIDENCY_DAYS}`,
    ),
  },
  {
    kind: 'contract',
    permission: PERMS.CONTRACT_VIEW,
    feature: FEATURES.CONTRACTS_MODULE,
    sql: employeeRule(
      'c."endDate"',
      NO_LIST,
      `c."endDate" <= $2::date + ${CONTRACT_DAYS}`,
    ),
  },
  {
    kind: 'probation',
    permission: PERMS.CONTRACT_VIEW,
    feature: FEATURES.CONTRACTS_MODULE,
    sql: employeeRule(
      'c."probationEndDate"',
      NO_LIST,
      `c."probationEndDate" BETWEEN $2::date AND $2::date + ${PROBATION_DAYS}`,
    ),
  },
  {
    kind: 'no_contract',
    permission: PERMS.CONTRACT_VIEW,
    feature: FEATURES.CONTRACTS_MODULE,
    sql: employeeRule(
      'NULL',
      NO_LIST,
      `c."id" IS NULL AND $2::date IS NOT NULL`,
    ),
  },
  {
    kind: 'no_salary',
    permission: PERMS.SALARY_VIEW,
    feature: FEATURES.EMPLOYEES_MODULE,
    sql: employeeRule(
      'NULL',
      NO_LIST,
      `s."id" IS NULL AND $2::date IS NOT NULL`,
    ),
  },
  {
    kind: 'no_bank_account',
    permission: PERMS.SALARY_VIEW,
    feature: FEATURES.EMPLOYEES_MODULE,
    sql: employeeRule(
      'NULL',
      NO_LIST,
      `s."paymentMethod" = 'BANK' AND COALESCE(s."iban", '') = '' AND $2::date IS NOT NULL`,
    ),
  },
  {
    kind: 'incomplete_file',
    permission: PERMS.EMPLOYEE_VIEW,
    feature: FEATURES.EMPLOYEES_MODULE,
    sql: employeeRule(
      'NULL',
      `ARRAY_REMOVE(ARRAY[
         CASE WHEN COALESCE(e."nationalId", '') = '' THEN 'رقم الهوية' END,
         CASE WHEN COALESCE(e."phone", '') = '' THEN 'رقم الجوال' END,
         CASE WHEN COALESCE(e."jobTitle", '') = '' THEN 'المسمى الوظيفي' END,
         CASE WHEN e."department_id" IS NULL THEN 'القسم' END], NULL)`,
      `(COALESCE(e."nationalId", '') = '' OR COALESCE(e."phone", '') = ''
        OR COALESCE(e."jobTitle", '') = '' OR e."department_id" IS NULL)
        AND $2::date IS NOT NULL`,
    ),
  },
  {
    kind: 'unpaid_advance',
    permission: PERMS.ADVANCE_VIEW,
    feature: FEATURES.ADVANCES_MODULE,
    sql: paymentRule(
      'advances',
      'createdAt',
      'amount',
      `r."status" = 'approved' AND $2::date IS NOT NULL`,
    ),
  },
  // قرض معتمد لم يُسلَّم مبلغه: لا يُخصم منه قسط حتى يُسجَّل تسليمه
  {
    kind: 'undelivered_loan',
    permission: PERMS.LOAN_VIEW,
    feature: FEATURES.LOANS_MODULE,
    sql: paymentRule(
      'loans',
      'approvedAt',
      'totalAmount',
      `r."status" = 'approved' AND $2::date IS NOT NULL`,
    ),
  },
  // أقساط وسلف تُحصَّل مباشرة حلّ موعدها ولم تُسجَّل
  {
    kind: 'loan_collection',
    permission: PERMS.LOAN_VIEW,
    feature: FEATURES.LOANS_MODULE,
    sql: `SELECT r."id" AS id, ${PERSON},
                 (r."startDate" + make_interval(months =>
                   FLOOR(r."paid_amount" / NULLIF(r."monthlyInstallment", 0))::int))::date AS due,
                 ${LOAN_DUE} AS amount, NULL::text[] AS missing
            FROM loans r JOIN employees e ON e."id" = r."employee_id"
           WHERE ${VISIBLE} AND r."status" = 'approved' AND r."is_disbursed"
             AND r."repayment_method" = 'direct' AND r."startDate" <= $2::date
             AND ${LOAN_DUE} > 0`,
  },
  {
    kind: 'advance_collection',
    permission: PERMS.ADVANCE_VIEW,
    feature: FEATURES.ADVANCES_MODULE,
    sql: `SELECT r."id" AS id, ${PERSON}, r."repaymentDate"::date AS due,
                 r."amount" - r."repaid_amount" AS amount, NULL::text[] AS missing
            FROM advances r JOIN employees e ON e."id" = r."employee_id"
           WHERE ${VISIBLE} AND r."status" = 'approved' AND r."is_disbursed"
             AND r."repayment_method" = 'direct'
             AND r."repaymentDate" <= $2::date`,
  },
  // المباشر الذي حان، وما فاته المسير: ما يُصرف مع مسير قادم لا يُعدّ متأخراً
  {
    kind: 'unpaid_bonus',
    permission: PERMS.BONUS_VIEW,
    feature: FEATURES.BONUSES_MODULE,
    sql: paymentRule(
      'bonuses',
      'payoutDate',
      'amount',
      `r."status" = 'approved' AND ${dueOrMissed('payoutDate')}`,
    ),
  },
  {
    kind: 'unpaid_settlement',
    permission: PERMS.SETTLEMENT_VIEW,
    feature: FEATURES.SETTLEMENTS_MODULE,
    sql: paymentRule(
      'settlements',
      'settlement_date',
      'total_amount',
      dueOrMissed('settlement_date'),
    ),
  },
  {
    kind: 'unpaid_eos',
    permission: PERMS.EOS_VIEW,
    feature: FEATURES.SETTLEMENTS_MODULE,
    sql: paymentRule(
      'end_of_service',
      'payoutDate',
      'eosAmount',
      dueOrMissed('payoutDate'),
    ),
  },
];

interface Row {
  id: string;
  employeeId: string;
  name: string;
  code: string;
  dueDate: string | null;
  daysLeft: number | null;
  amount: string | null;
  missing: string[] | null;
  total: number;
}

@Injectable()
export class HrFollowupService {
  constructor(
    private readonly dataSource: DataSource,
    private readonly subscriptions: SubscriptionManagerService,
  ) {}

  async list(user: CurrentUserData) {
    const { tenantId } = user;
    const owned = new Set(user.permissions ?? []);
    const can = (permission: { name: string }) =>
      user.isSuperAdmin || user.isSystemAdmin || owned.has(permission.name);
    const { today } = await tenantCalendarOf(this.dataSource.manager, tenantId);
    const features = new Map<string, Promise<boolean>>();
    const has = (feature: { name: string }) => {
      const known =
        features.get(feature.name) ??
        this.subscriptions
          .hasFeature(tenantId, feature.name)
          .catch(() => false);
      features.set(feature.name, known);
      return known;
    };

    const groups = await Promise.all(
      RULES.filter((rule) => can(rule.permission)).map(async (rule) =>
        (await has(rule.feature)) ? this.group(rule, tenantId, today) : null,
      ),
    );
    return {
      today,
      groups: groups.filter((group): group is FollowupGroup => !!group?.total),
      payroll:
        can(PERMS.PAYROLL_VIEW) &&
        !scopedBranchIds() &&
        !scopedEmployeeIds() &&
        (await has(FEATURES.PAYROLL_MODULE))
          ? await this.lastPayroll(tenantId, today)
          : null,
    };
  }

  private async group(
    rule: Rule,
    tenantId: string,
    today: string,
  ): Promise<FollowupGroup> {
    const rows = await this.dataSource.query<Row[]>(
      `SELECT x.id, x."employeeId", x.name, x.code, x.missing, x.amount,
              x.due::text AS "dueDate", (x.due - $2::date)::int AS "daysLeft",
              COUNT(*) OVER ()::int AS total
         FROM (${rule.sql}) x
        ORDER BY x.due ASC NULLS LAST, x.name ASC
        LIMIT ${MAX_ITEMS}`,
      [tenantId, today, scopedBranchIds(), scopedEmployeeIds()],
    );
    return {
      kind: rule.kind,
      total: rows[0]?.total ?? 0,
      items: rows.map((row) => ({
        id: row.id,
        employeeId: row.employeeId,
        name: row.name,
        code: row.code,
        dueDate: row.dueDate,
        daysLeft: row.daysLeft,
        amount: row.amount === null ? null : Number(row.amount),
        missing: row.missing,
      })),
    };
  }

  /** مسير الشهر السابق: لم يُعدّ، أو مسودات لم تُصرف. null = تم كله */
  private async lastPayroll(tenantId: string, today: string) {
    const [year, month] = today.split('-').map(Number);
    const last =
      month === 1 ? { year: year - 1, month: 12 } : { year, month: month - 1 };
    const [counts] = await this.dataSource.query<
      { payrolls: number; drafts: number; employees: number }[]
    >(
      `SELECT
         (SELECT COUNT(*)::int FROM payrolls
           WHERE "tenant_id" = $1 AND "year" = $2 AND "month" = $3) AS payrolls,
         (SELECT COUNT(*)::int FROM payrolls
           WHERE "tenant_id" = $1 AND "year" = $2 AND "month" = $3
             AND "is_disbursed" = false) AS drafts,
         (SELECT COUNT(*)::int FROM employees
           WHERE "tenant_id" = $1 AND "status" = 'active' AND "deletedAt" IS NULL
         ) AS employees`,
      [tenantId, last.year, last.month],
    );
    if (!counts.employees) return null;
    if (!counts.payrolls) return { ...last, state: 'missing' as const };
    return counts.drafts ? { ...last, state: 'draft' as const } : null;
  }
}
