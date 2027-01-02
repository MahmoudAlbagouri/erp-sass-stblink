// مركز الطلبات: كل طلبات الموظفين (إجازة، سلفة، قرض، استقالة) في مكان واحد —
// ما ينتظر قراري، وطلباتي، واستعراض أي طلب بمن وافق عليه حسب الهيكل.
import {
  BadRequestException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import { DataSource } from 'typeorm';
import { PERMS } from '../../common/constants/permissions';
import {
  type Paginated,
  paginated,
  resolvePagination,
} from '../../common/dto/pagination.dto';
import type { CurrentUserData } from '../../common/types/auth.types';
import { tenantCalendarOf } from '../../common/utils/timezone.util';
import { AdvancesService } from '../advances/advances.service';
import { auditSubject } from '../audit/audit-context';
import { actorOf, ApprovalsService } from '../approvals/approvals.service';
import {
  REQUEST_TYPES,
  type RequestApproval,
  type RequestType,
} from '../approvals/entities/request-approval.entity';
import {
  departmentHeadOf,
  managerChain,
  substitutedBy,
  teamMemberIds,
} from '../approvals/org.util';
import { calculateDurationDays } from '../../common/utils/date.utils';
import { Advance, AdvanceStatus } from '../advances/entities/advance.entity';
import {
  isBranchAllowed,
  isEmployeeAllowed,
  scopedBranchIds,
  scopedEmployeeIds,
} from '../branches/branch-scope';
import {
  requestStateOf,
  type RequestState,
} from '../../common/utils/request-state.util';
import {
  attachPaidPayrolls,
  isPaidOut,
  type PaidPayrollRef,
  paidWithPayrollText,
} from '../../common/utils/payroll-payout.util';
import {
  bonusTypeText,
  deductionTypeText,
} from '../../common/constants/pay-types';
import { Bonus } from '../bonuses/entities/bonus.entity';
import { Deduction } from '../deduction/entities/deduction.entity';
import { Employee } from '../employees/entities/employee.entity';
import { StoredFile } from '../files/entities/stored-file.entity';
import { HrSettingsService } from '../hr-settings/hr-settings.service';
import {
  LeaveRequest,
  LeaveStatus,
} from '../leaves/entities/leave-request.entity';
import { LeavesService } from '../leaves/leaves.service';
import { Loan } from '../loans/entities/loan.entity';
import { LoansService } from '../loans/loans.service';
import { Permission } from '../permissions/entities/permission.entity';
import { ResignationRequest } from '../resignations/entities/resignation.entity';
import { ResignationsService } from '../resignations/resignations.service';
import { AttendanceRequestsService } from '../attendance/attendance-requests.service';
import {
  ATTENDANCE_REQUEST_REASONS,
  ATTENDANCE_REQUEST_TYPE_LABELS,
  AttendanceRequest,
} from '../attendance/entities/attendance-request.entity';
import type { EntityManager } from 'typeorm';
import { In } from 'typeorm';
import type { ResignationStatus } from '../resignations/entities/resignation.entity';
import {
  CENTER_TYPES,
  type CenterType,
  type DecideCenterDto,
  type RequestsQueryDto,
} from './dto/requests.dto';

interface TypeRule {
  label: string;
  approve: string;
  view: string;
  /** جدوله وأعمدته في الاستعلام الموحّد */
  sql?: string;
}

const RULES: Record<RequestType, TypeRule> = {
  leave: {
    label: 'إجازة',
    approve: PERMS.LEAVE_APPROVE.name,
    view: PERMS.LEAVE_VIEW.name,
    sql: `SELECT 'leave' AS type, x.id, x."employeeId" AS "employeeId", x.status::text AS status,
                 x.tenant_id::text AS tenant, x."createdAt" AS "createdAt",
                 NULL::numeric AS amount, x."startDate"::text AS "startDate",
                 x."endDate"::text AS "endDate", COALESCE(lt.name, x.type::text) AS detail,
                 NULL::int AS count
            FROM leave_requests x LEFT JOIN leave_types lt ON lt.id = x.leave_type_id`,
  },
  advance: {
    label: 'سلفة',
    approve: PERMS.ADVANCE_APPROVE.name,
    view: PERMS.ADVANCE_VIEW.name,
    sql: `SELECT 'advance', x.id, x.employee_id, x.status::text, x.tenant_id::text,
                 x."createdAt", x.amount, x."repaymentDate"::text, NULL, NULL, NULL
            FROM advances x`,
  },
  loan: {
    label: 'قرض',
    approve: PERMS.LOAN_APPROVE.name,
    view: PERMS.LOAN_VIEW.name,
    sql: `SELECT 'loan', x.id, x.employee_id, x.status::text, x.tenant_id::text,
                 x."createdAt", x."totalAmount", x."startDate"::text, NULL, NULL,
                 x."installmentsCount"
            FROM loans x`,
  },
  resignation: {
    label: 'استقالة',
    approve: PERMS.RESIGNATION_APPROVE.name,
    view: PERMS.RESIGNATION_VIEW_ALL.name,
    sql: `SELECT 'resignation', x.id, x.employee_id, x.status::text, x.tenant_id::text,
                 x."createdAt", NULL, x."requestDate"::text, x."lastWorkingDay"::text,
                 NULL, NULL
            FROM resignation_requests x`,
  },
  attendance: {
    label: 'حضور',
    approve: PERMS.ATTENDANCE_REQUEST_APPROVE.name,
    view: PERMS.ATTENDANCE_REQUEST_VIEW.name,
    sql: `SELECT 'attendance', x.id, x.employee_id, x.status::text, x.tenant_id::text,
                 x.created_at, NULL, x.date::text, COALESCE(x.end_date, x.date)::text,
                 x.type::text, x.minutes
            FROM attendance_requests x`,
  },
  bonus: {
    label: 'مكافأة',
    approve: PERMS.BONUS_APPROVE.name,
    view: PERMS.BONUS_VIEW.name,
  },
  deduction: {
    label: 'خصم',
    approve: PERMS.DEDUCTION_APPROVE.name,
    view: PERMS.DEDUCTION_VIEW.name,
  },
};

const UNION_SQL = CENTER_TYPES.map((type) => RULES[type].sql).join(
  '\nUNION ALL\n',
);

const LEAVE_TYPE_LABEL: Record<string, string> = {
  annual: 'سنوية',
  unpaid: 'بدون راتب',
  other: 'أخرى',
  // أنواع طلبات الحضور (عمود التفاصيل نفسه)
  ...ATTENDANCE_REQUEST_TYPE_LABELS,
};

export interface RequestRow {
  type: CenterType;
  typeLabel: string;
  id: string;
  status: string;
  createdAt: Date;
  amount: number | null;
  startDate: string | null;
  endDate: string | null;
  detail: string | null;
  count: number | null;
  employee: {
    id: string;
    fullName: string;
    employeeCode: string;
    jobTitle: string | null;
    departmentName: string | null;
    branchName: string | null;
  };
  /** من عليه القرار الآن */
  awaiting: string | null;
}

/** سطر في تفاصيل الطلب: عنوان وقيمة وطريقة عرضها */
export interface RequestField {
  label: string;
  value: string | number | null;
  format?: 'text' | 'date' | 'datetime' | 'money';
}

export interface RequestDetail {
  type: RequestType;
  typeLabel: string;
  id: string;
  status: string;
  /** كلمة موحّدة للسلفة والقرض والمكافأة والخصم (تفرّق الملغي عن المرفوض) */
  state?: RequestState;
  createdAt: Date;
  reason: string | null;
  fields: RequestField[];
  employee: {
    id: string;
    fullName: string;
    employeeCode: string;
    jobTitle: string | null;
    departmentName: string | null;
    branchName: string | null;
    phone: string | null;
    photo: StoredFile | null;
    managerName: string | null;
  };
  attachments: StoredFile[];
  substitute: {
    id: string;
    fullName: string;
    mode: string;
    permissions: { name: string; labelAr: string }[];
  } | null;
  /** مسار الاعتماد: من قدّم، من كان عليه القرار، ومن قرر وبأي صفة */
  steps: RequestApproval[];
  approvalMode: string;
  /** هل لي أن أبتّ فيه الآن، وبأي صفة */
  decision: {
    allowed: boolean;
    capacity: string | null;
    onBehalfOf: string | null;
    /** إلغاء اعتماد سابق (إجازة أو سلفة لم تُسلَّم) */
    reopen: boolean;
  };
  /** مدة الإجازة (لاختيار البديل) */
  period: { from: string; to: string } | null;
}

interface UnionRow {
  type: CenterType;
  id: string;
  employeeId: string;
  status: string;
  createdAt: Date;
  amount: string | null;
  startDate: string | null;
  endDate: string | null;
  detail: string | null;
  count: number | null;
  fullName: string;
  employeeCode: string;
  jobTitle: string | null;
  departmentName: string | null;
  branchName: string | null;
  awaiting: string | null;
}

@Injectable()
export class RequestsService {
  constructor(
    @InjectDataSource() private readonly dataSource: DataSource,
    private readonly approvals: ApprovalsService,
    private readonly settings: HrSettingsService,
    private readonly leaves: LeavesService,
    private readonly advances: AdvancesService,
    private readonly loans: LoansService,
    private readonly resignations: ResignationsService,
    private readonly attendanceRequests: AttendanceRequestsService,
  ) {}

  /** ما ينتظر قراري: فريقي في الهيكل (ومن أنوب عنه)، وما تعتمده صلاحياتي */
  async inbox(
    user: CurrentUserData,
    query: RequestsQueryDto,
  ): Promise<Paginated<RequestRow>> {
    const manager = this.dataSource.manager;
    const policy = await this.settings.get(user.tenantId);
    const team = await this.teamOf(manager, user);
    const permitted = this.permittedTypes(user, 'approve');
    const sequential = policy.approvalMode === 'sequential';

    const params: unknown[] = [user.tenantId];
    const add = (value: unknown) => {
      params.push(value);
      return `$${params.length}`;
    };
    const conditions: string[] = [`r.status = 'pending'`];
    if (!user.isSuperAdmin) {
      const me = add(user.employeeId ?? null);
      const teamParam = add(team);
      const typesParam = add(permitted);
      // في المتتابعة: خطوة المدير لمن فوقه في الهيكل، والأخيرة لصاحب الصلاحية
      const managerTurn = sequential
        ? `COALESCE(s.kind, 'final') = 'manager'`
        : 'true';
      const finalTurn = sequential
        ? `COALESCE(s.kind, 'final') = 'final'`
        : 'true';
      const inBranch = scopeCondition(add);
      conditions.push(
        `r."employeeId" IS DISTINCT FROM ${me}::uuid`,
        `((r."employeeId" = ANY(${teamParam}::uuid[]) AND ${managerTurn})
          OR (r.type = ANY(${typesParam}::text[]) AND ${finalTurn} AND ${inBranch}))`,
      );
    }
    return this.page(query, conditions, params, add);
  }

  /** طلباتي كلها */
  mine(
    user: CurrentUserData,
    query: RequestsQueryDto,
  ): Promise<Paginated<RequestRow>> {
    const params: unknown[] = [user.tenantId, user.employeeId ?? null];
    const add = (value: unknown) => {
      params.push(value);
      return `$${params.length}`;
    };
    return this.page(query, [`r."employeeId" = $2::uuid`], params, add);
  }

  /** طلبات الشركة: الأنواع التي تملك صلاحية عرضها، وفريقك في الهيكل */
  async all(
    user: CurrentUserData,
    query: RequestsQueryDto,
  ): Promise<Paginated<RequestRow>> {
    const params: unknown[] = [user.tenantId];
    const add = (value: unknown) => {
      params.push(value);
      return `$${params.length}`;
    };
    const conditions: string[] = [];
    if (!user.isSuperAdmin) {
      const team = await this.teamOf(this.dataSource.manager, user);
      const inBranch = scopeCondition(add);
      conditions.push(
        `((r.type = ANY(${add(this.permittedTypes(user, 'view'))}::text[]) AND ${inBranch})
          OR r."employeeId" = ANY(${add(team)}::uuid[]))`,
      );
    }
    return this.page(query, conditions, params, add);
  }

  async counts(
    user: CurrentUserData,
  ): Promise<{ inbox: number; mine: number; team: number }> {
    const [inbox, mine, team] = await Promise.all([
      this.inbox(user, { page: 1, limit: 1 }),
      user.employeeId
        ? this.mine(user, { page: 1, limit: 1, status: 'pending' })
        : { total: 0 },
      this.teamOf(this.dataSource.manager, user),
    ]);
    return { inbox: inbox.total, mine: mine.total, team: team.length };
  }

  /** طلب كاملاً: بياناته، مرفقاته، بديله، ومن وافق عليه حسب الهيكل */
  async detail(
    user: CurrentUserData,
    type: string,
    id: string,
  ): Promise<RequestDetail> {
    const rule = this.ruleOf(type);
    const requestType = type as RequestType;
    const manager = this.dataSource.manager;
    const { tenantId } = user;
    const loaded = await this.load(manager, requestType, id, tenantId);
    const employee = await manager.findOne(Employee, {
      where: { id: loaded.employeeId, tenantId },
      relations: ['department', 'branch', 'photo', 'manager'],
      withDeleted: true,
    });
    if (!employee) throw new NotFoundException('صاحب الطلب غير موجود');
    await this.assertVisible(manager, user, rule, employee);

    const ref = {
      tenantId,
      type: requestType,
      requestId: id,
      employeeId: employee.id,
    };
    const [steps, capacity, policy] = await Promise.all([
      this.approvals.steps(ref),
      this.approvals.capacityOf(ref, actorOf(user), rule.approve),
      this.settings.get(tenantId),
    ]);
    const pending = loaded.status === 'pending';
    return {
      type: requestType,
      typeLabel: rule.label,
      id,
      status: loaded.status,
      ...(loaded.state && { state: loaded.state }),
      createdAt: loaded.createdAt,
      reason: loaded.reason,
      fields: loaded.fields,
      employee: {
        id: employee.id,
        fullName: employee.fullName,
        employeeCode: employee.employeeCode,
        jobTitle: employee.jobTitle ?? null,
        departmentName: employee.department?.name ?? null,
        branchName: employee.branch?.name ?? null,
        phone: employee.phone ?? null,
        photo: employee.photo ?? null,
        managerName: employee.manager?.fullName ?? null,
      },
      attachments: loaded.attachments,
      substitute: loaded.substitute,
      steps,
      approvalMode: policy.approvalMode,
      decision: {
        allowed:
          pending &&
          !!capacity &&
          (CENTER_TYPES as readonly string[]).includes(requestType),
        capacity: capacity?.capacity ?? null,
        onBehalfOf: capacity?.onBehalfOf ?? null,
        reopen: loaded.reopenable && !!capacity,
      },
      period: loaded.period,
    };
  }

  /** البتّ في طلب: لمديره في الهيكل، أو من ينوب عنه، أو صاحب صلاحية اعتماده */
  async decide(
    user: CurrentUserData,
    type: string,
    id: string,
    dto: DecideCenterDto,
  ): Promise<RequestDetail> {
    const rule = this.ruleOf(type);
    const manager = this.dataSource.manager;
    const requestType = type as RequestType;
    const loaded = await this.load(manager, requestType, id, user.tenantId);
    const employee = await manager.findOne(Employee, {
      where: { id: loaded.employeeId, tenantId: user.tenantId },
      select: { id: true, branchId: true, fullName: true },
    });
    if (!employee) throw new NotFoundException('صاحب الطلب غير موجود');
    await this.assertVisible(manager, user, rule, employee);
    // في سجل التدقيق: قرار من، وفي طلب من — لا «البتّ في طلب» وحدها
    auditSubject(
      { type: requestType, id, name: employee.fullName },
      `${dto.status === 'approved' ? 'اعتماد' : 'رفض'} طلب ${rule.label}`,
    );

    const decision = {
      status: dto.status,
      notes: dto.notes,
      reasonCode: dto.reasonCode,
    };
    switch (requestType) {
      case 'leave':
        await this.leaves.updateStatus(id, dto, user);
        break;
      case 'advance':
        await this.advances.updateStatus(id, decision, user);
        break;
      case 'loan':
        await this.loans.updateStatus(id, decision, user);
        break;
      case 'resignation':
        await this.resignations.makeDecision(
          id,
          {
            newStatus: dto.status as
              | ResignationStatus.APPROVED
              | ResignationStatus.REJECTED,
            managerNotes: dto.notes,
            reasonCode: dto.reasonCode,
          },
          user,
        );
        break;
      case 'attendance':
        await this.attendanceRequests.decide(id, decision, user);
        break;
      default:
        throw new BadRequestException(
          `يُبتّ في طلب ${rule.label} من صفحته مباشرة`,
        );
    }
    return this.detail(user, type, id);
  }

  // ─── الداخل ─────────────────────────────────────────

  private ruleOf(type: string): TypeRule {
    if (!(REQUEST_TYPES as readonly string[]).includes(type)) {
      throw new NotFoundException('نوع الطلب غير معروف');
    }
    return RULES[type as RequestType];
  }

  private permittedTypes(
    user: CurrentUserData,
    kind: 'approve' | 'view',
  ): CenterType[] {
    if (user.isSuperAdmin) return [...CENTER_TYPES];
    const own = new Set(user.permissions ?? []);
    return CENTER_TYPES.filter((type) => own.has(RULES[type][kind]));
  }

  /**
   * من تحتي في الهيكل، وموظفو قسمي إن كنت مديره (والشركة فعّلت ذلك)، ومثلهم
   * لمن أنوب عنه اليوم
   */
  private async teamOf(
    manager: EntityManager,
    user: CurrentUserData,
  ): Promise<string[]> {
    if (!user.employeeId) return [];
    const [{ today }, policy] = await Promise.all([
      tenantCalendarOf(manager, user.tenantId),
      this.settings.get(user.tenantId, manager),
    ]);
    return teamMemberIds(
      manager,
      user.tenantId,
      user.employeeId,
      today,
      policy.departmentHeadApproves,
    );
  }

  /**
   * صاحب الطلب، أو من يعرض نوعه (في فروعه)، أو مديره في الهيكل، أو مدير قسمه
   * (إن فعّلته الشركة)، أو من ينوب عن أحدهم
   */
  private async assertVisible(
    manager: EntityManager,
    user: CurrentUserData,
    rule: TypeRule,
    employee: Pick<Employee, 'id' | 'branchId'>,
  ): Promise<void> {
    if (user.isSuperAdmin || user.employeeId === employee.id) return;
    const own = user.permissions ?? [];
    if (
      (own.includes(rule.view) || own.includes(rule.approve)) &&
      isBranchAllowed(employee.branchId) &&
      isEmployeeAllowed(employee.id)
    ) {
      return;
    }
    if (user.employeeId) {
      const [{ today }, policy] = await Promise.all([
        tenantCalendarOf(manager, user.tenantId),
        this.settings.get(user.tenantId, manager),
      ]);
      const [chain, absent, head] = await Promise.all([
        managerChain(manager, user.tenantId, employee.id),
        substitutedBy(manager, user.tenantId, user.employeeId, today),
        policy.departmentHeadApproves
          ? departmentHeadOf(manager, user.tenantId, employee.id)
          : Promise.resolve(null),
      ]);
      const ids = new Set([
        user.employeeId,
        ...absent.map((a) => a.employeeId),
      ]);
      if (chain.some((m) => ids.has(m.employeeId))) return;
      // مدير قسمه (إن فعّلته الشركة): قسمه فقط
      if (head && ids.has(head.employeeId)) return;
    }
    throw new ForbiddenException('لا تملك عرض هذا الطلب');
  }

  private async page(
    query: RequestsQueryDto,
    conditions: string[],
    params: unknown[],
    add: (value: unknown) => string,
  ): Promise<Paginated<RequestRow>> {
    const { page, limit, skip } = resolvePagination(query);
    const where = [`r.tenant = ($1::uuid)::text`, ...conditions];
    if (query.type) where.push(`r.type = ${add(query.type)}::text`);
    if (query.status === 'done') {
      where.push(`r.status IN ('completed', 'paid', 'cancelled')`);
    } else if (query.status) {
      where.push(`r.status = ${add(query.status)}::text`);
    }
    const search = query.search?.trim();
    if (search) {
      const p = add(`%${search}%`);
      where.push(`(e."fullName" ILIKE ${p} OR e."employeeCode" ILIKE ${p})`);
    }
    const from = `
      FROM (${UNION_SQL}) r
      JOIN employees e ON e.id = r."employeeId"
      LEFT JOIN departments d ON d.id = e.department_id
      LEFT JOIN branches b ON b.id = e.branch_id
      LEFT JOIN LATERAL (
        SELECT a.kind, a."approverName" FROM request_approvals a
         WHERE a."requestId" = r.id AND a."requestType" = r.type
           AND a.status = 'pending'
         ORDER BY a.step LIMIT 1) s ON true
     WHERE ${where.join(' AND ')}`;
    const [{ total }] = await this.dataSource.query<{ total: string }[]>(
      `SELECT COUNT(*) AS total ${from}`,
      params,
    );
    const rows = await this.dataSource.query<UnionRow[]>(
      `SELECT r.*, e."fullName", e."employeeCode", e."jobTitle",
              d.name AS "departmentName", b.name AS "branchName",
              CASE WHEN r.status <> 'pending' THEN NULL
                   WHEN s.kind = 'manager' THEN s."approverName"
                   ELSE 'صاحب صلاحية الاعتماد' END AS awaiting
       ${from}
       ORDER BY (r.status = 'pending') DESC, r."createdAt" DESC
       LIMIT ${limit} OFFSET ${skip}`,
      params,
    );
    return paginated(rows.map(toRow), Number(total), page, limit);
  }

  private async load(
    manager: EntityManager,
    type: RequestType,
    id: string,
    tenantId: string,
  ): Promise<LoadedRequest> {
    const where = { id, tenantId };
    const missing = () => new NotFoundException('الطلب غير موجود');
    switch (type) {
      case 'leave': {
        const leave = await manager.findOne(LeaveRequest, {
          where,
          relations: ['attachments', 'substitute', 'leaveType'],
        });
        if (!leave) throw missing();
        const from = day(leave.startDate)!;
        const to = day(leave.endDate)!;
        return {
          employeeId: leave.employeeId,
          status: leave.status,
          createdAt: leave.createdAt,
          reason: leave.reason ?? null,
          fields: [
            {
              label: 'نوع الإجازة',
              value:
                leave.leaveType?.name ??
                LEAVE_TYPE_LABEL[leave.type] ??
                leave.type,
            },
            { label: 'من', value: from, format: 'date' },
            { label: 'إلى', value: to, format: 'date' },
            {
              label: 'المدة',
              value: leave.minutes
                ? `${leave.minutes} دقيقة`
                : leave.halfDay
                  ? `نصف يوم (${leave.halfDay === 'first' ? 'الأول' : 'الثاني'})`
                  : `${Number(leave.days) || calculateDurationDays(leave.startDate, leave.endDate, true)} يوم`,
            },
          ],
          attachments: leave.attachments ?? [],
          substitute: leave.substitute
            ? {
                id: leave.substitute.id,
                fullName: leave.substitute.fullName,
                mode: leave.substituteMode ?? 'none',
                permissions: await this.permissionLabels(
                  manager,
                  leave.substitutePermissions ?? [],
                ),
              }
            : null,
          reopenable: leave.status === LeaveStatus.APPROVED,
          period: { from, to },
        };
      }
      case 'advance': {
        const advance = await manager.findOne(Advance, {
          where,
          relations: ['disbursedBy'],
        });
        if (!advance) throw missing();
        return {
          ...NOTHING,
          employeeId: advance.employeeId,
          status: advance.status,
          state: requestStateOf(advance),
          createdAt: advance.createdAt,
          reason: advance.reason ?? null,
          fields: [
            { label: 'المبلغ', value: Number(advance.amount), format: 'money' },
            {
              label: 'تاريخ السداد',
              value: day(advance.repaymentDate),
              format: 'date',
            },
            {
              label: 'سُدد حتى الآن',
              value: Number(advance.repaidAmount),
              format: 'money',
            },
            repaymentField(advance.repaymentMethod),
            ...(advance.isDisbursed
              ? [
                  {
                    label: 'سُلّمت',
                    value: advance.disbursedAt?.toISOString() ?? null,
                    format: 'datetime' as const,
                  },
                  {
                    label: 'سلّمها',
                    value: advance.disbursedBy?.username ?? null,
                  },
                ]
              : []),
          ],
          reopenable:
            advance.status === AdvanceStatus.APPROVED &&
            !advance.isDisbursed &&
            Number(advance.repaidAmount) === 0,
        };
      }
      case 'loan': {
        const loan = await manager.findOne(Loan, { where });
        if (!loan) throw missing();
        return {
          ...NOTHING,
          employeeId: loan.employeeId,
          status: loan.status,
          state: requestStateOf(loan),
          createdAt: loan.createdAt,
          reason: loan.reason ?? null,
          fields: [
            {
              label: 'مبلغ القرض',
              value: Number(loan.totalAmount),
              format: 'money',
            },
            { label: 'عدد الأقساط', value: loan.installmentsCount },
            {
              label: 'القسط الشهري',
              value: Number(loan.monthlyInstallment),
              format: 'money',
            },
            {
              label: 'بداية السداد',
              value: day(loan.startDate),
              format: 'date',
            },
            {
              label: 'سُدد حتى الآن',
              value: Number(loan.paidAmount),
              format: 'money',
            },
            repaymentField(loan.repaymentMethod),
            ...(loan.eosAtRequest !== null && loan.eosAtRequest !== undefined
              ? [
                  {
                    label: 'نهاية خدمته يوم الطلب',
                    value: Number(loan.eosAtRequest),
                    format: 'money' as const,
                  },
                ]
              : []),
            ...(loan.exceedsEos
              ? [
                  {
                    label: 'تنبيه',
                    value: 'يتجاوز سقف نهاية الخدمة (باستثناء)',
                  },
                ]
              : []),
          ],
        };
      }
      case 'resignation': {
        const request = await manager.findOne(ResignationRequest, { where });
        if (!request) throw missing();
        return {
          ...NOTHING,
          employeeId: request.employeeId,
          status: request.status,
          createdAt: request.createdAt,
          reason: request.reason,
          fields: [
            {
              label: 'تاريخ التقديم',
              value: day(request.requestDate),
              format: 'date',
            },
            {
              label: 'آخر يوم عمل',
              value: day(request.lastWorkingDay),
              format: 'date',
            },
            ...(request.managerNotes
              ? [{ label: 'ملاحظات الإدارة', value: request.managerNotes }]
              : []),
          ],
        };
      }
      case 'attendance': {
        const request = await manager.findOne(AttendanceRequest, { where });
        if (!request) throw missing();
        const reasons: Record<string, string> =
          ATTENDANCE_REQUEST_REASONS[request.type];
        const when = (value?: Date | null) => value?.toISOString() ?? null;
        return {
          ...NOTHING,
          employeeId: request.employeeId,
          status: request.status,
          createdAt: request.createdAt,
          reason: request.note ?? null,
          fields: [
            {
              label: 'النوع',
              value: ATTENDANCE_REQUEST_TYPE_LABELS[request.type],
            },
            {
              label: 'السبب',
              value: reasons[request.reasonCode] ?? request.reasonCode,
            },
            { label: 'اليوم', value: day(request.date), format: 'date' },
            ...(request.endDate
              ? [
                  {
                    label: 'حتى',
                    value: day(request.endDate),
                    format: 'date' as const,
                  },
                ]
              : []),
            ...(request.punchTime
              ? [
                  {
                    label:
                      request.punchType === 'check_out'
                        ? 'وقت الانصراف المنسي'
                        : 'وقت البصمة المنسية',
                    value: when(request.punchTime),
                    format: 'datetime' as const,
                  },
                ]
              : []),
            ...(request.fromTime
              ? [
                  {
                    label: 'من',
                    value: when(request.fromTime),
                    format: 'datetime' as const,
                  },
                  {
                    label: 'إلى',
                    value: when(request.toTime),
                    format: 'datetime' as const,
                  },
                ]
              : []),
            ...(request.minutes
              ? [
                  {
                    label: 'الإضافي المطلوب',
                    value: `${request.minutes} دقيقة`,
                  },
                ]
              : []),
            ...(request.approvedMinutes
              ? [
                  {
                    label: 'الإضافي المعتمد',
                    value: `${request.approvedMinutes} دقيقة`,
                  },
                ]
              : []),
          ],
        };
      }
      case 'bonus': {
        const bonus = await manager.findOne(Bonus, {
          where,
          relations: ['disbursedBy'],
        });
        if (!bonus) throw missing();
        await attachPaidPayrolls(manager, bonus.tenantId, [bonus]);
        return {
          ...NOTHING,
          employeeId: bonus.employeeId,
          status: bonus.status,
          state: requestStateOf({ ...bonus, paid: isPaidOut(bonus) }),
          createdAt: bonus.createdAt,
          reason: bonus.notes ?? null,
          fields: [
            ...(bonus.type
              ? [{ label: 'النوع', value: bonusTypeText(bonus.type) }]
              : []),
            { label: 'المبلغ', value: Number(bonus.amount), format: 'money' },
            ...payoutFields(bonus, bonus.payoutDate, 'تاريخ الصرف'),
          ],
        };
      }
      case 'deduction': {
        const deduction = await manager.findOne(Deduction, {
          where,
          relations: ['disbursedBy'],
        });
        if (!deduction) throw missing();
        return {
          ...NOTHING,
          employeeId: deduction.employeeId,
          status: deduction.status,
          state: requestStateOf(deduction),
          createdAt: deduction.createdAt,
          reason: deduction.notes ?? null,
          fields: [
            { label: 'الخصم', value: deduction.name },
            ...(deduction.type
              ? [{ label: 'النوع', value: deductionTypeText(deduction.type) }]
              : []),
            {
              label: 'الإجمالي',
              value: Number(deduction.totalAmount),
              format: 'money',
            },
            {
              label: 'الأقساط',
              value: `${deduction.paidInstallments} من ${deduction.installmentsCount}`,
            },
            {
              label: 'خُصم حتى الآن',
              value: Number(deduction.paidAmount),
              format: 'money',
            },
            ...payoutFields(deduction, deduction.startDate, 'يبدأ من'),
          ],
        };
      }
    }
  }

  private async permissionLabels(
    manager: EntityManager,
    names: string[],
  ): Promise<{ name: string; labelAr: string }[]> {
    if (!names.length) return [];
    const rows = await manager.find(Permission, { where: { name: In(names) } });
    return rows.map((p) => ({
      name: p.name,
      labelAr: p.displayNameAr || p.name,
    }));
  }
}

interface LoadedRequest {
  employeeId: string;
  status: string;
  state?: RequestState;
  createdAt: Date;
  reason: string | null;
  fields: RequestField[];
  attachments: StoredFile[];
  substitute: RequestDetail['substitute'];
  reopenable: boolean;
  period: RequestDetail['period'];
}

const NOTHING = {
  attachments: [] as StoredFile[],
  substitute: null,
  reopenable: false,
  period: null,
};

const day = (value: Date | string | null | undefined): string | null =>
  value
    ? typeof value === 'string'
      ? value.slice(0, 10)
      : value.toISOString().slice(0, 10)
    : null;

const repaymentField = (method: string): RequestField => ({
  label: 'طريقة السداد',
  value: method === 'direct' ? 'يدفعها الموظف مباشرة' : 'خصم من مسير الرواتب',
});

const payoutFields = (
  item: {
    paidPayroll?: PaidPayrollRef | null;
    payoutMethod: string;
    isDisbursed: boolean;
    disbursedAt?: Date | null;
    disbursedBy?: { username: string } | null;
  },
  date: Date | string,
  label: string,
): RequestField[] => [
  { label, value: day(date), format: 'date' },
  {
    label: 'الطريقة',
    value:
      item.payoutMethod === 'direct' ? 'مباشرة بتاريخها' : 'مع مسير الرواتب',
  },
  ...(item.paidPayroll
    ? [{ label: 'تم الصرف', value: paidWithPayrollText(item.paidPayroll) }]
    : []),
  ...(item.isDisbursed
    ? [
        {
          label: 'تم في',
          value: item.disbursedAt?.toISOString() ?? null,
          format: 'datetime' as const,
        },
        { label: 'بواسطة', value: item.disbursedBy?.username ?? 'النظام' },
      ]
    : []),
];

const toRow = (row: UnionRow): RequestRow => ({
  type: row.type,
  typeLabel: RULES[row.type].label,
  id: row.id,
  status: row.status,
  createdAt: row.createdAt,
  amount: row.amount === null ? null : Number(row.amount),
  startDate: row.startDate,
  endDate: row.endDate,
  detail: row.detail ? (LEAVE_TYPE_LABEL[row.detail] ?? row.detail) : null,
  count: row.count,
  employee: {
    id: row.employeeId,
    fullName: row.fullName,
    employeeCode: row.employeeCode,
    jobTitle: row.jobTitle,
    departmentName: row.departmentName,
    branchName: row.branchName,
  },
  awaiting: row.awaiting,
});

/**
 * ما تتيحه الصلاحية مقيَّد بفروع المستخدم وبفريقه إن كان نطاق دوره «فريقه فقط»
 * (الفريق في الهيكل يمر بشرطه الخاص).
 */
function scopeCondition(add: (value: unknown) => string): string {
  const branchIds = scopedBranchIds();
  const employeeIds = scopedEmployeeIds();
  return (
    [
      branchIds && `e.branch_id = ANY(${add(branchIds)}::uuid[])`,
      employeeIds && `r."employeeId" = ANY(${add(employeeIds)}::uuid[])`,
    ]
      .filter(Boolean)
      .join(' AND ') || 'true'
  );
}
