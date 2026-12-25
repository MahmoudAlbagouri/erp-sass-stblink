// src/modules/notifications/listeners/hr-requests.listener.ts
// طلبات الموظفين: الجديد لمن يعتمده (في فرع الموظف)، والقرار لصاحبه.
import { Injectable } from '@nestjs/common';
import { OnEvent } from '@nestjs/event-emitter';
import { PERMS } from '../../../common/constants/permissions';
import type {
  DayValue,
  DomainEventMap,
} from '../../../common/events/domain-events';
import type { NotificationDetail } from '../entities/notification.entity';
import { Audience } from '../notification-audience.service';
import {
  dayKey,
  dayText,
  employeeDetail,
  type EmployeeRef,
  NotificationLookupService,
} from '../notification-lookup.service';
import type { NotificationSeverity } from '../notification-types';
import { NotificationLink } from '../notification-links';
import { NotifierService } from '../notifier.service';
import { ApprovalsService } from '../../approvals/approvals.service';
import { HrSettingsService } from '../../hr-settings/hr-settings.service';
import type { RequestType } from '../../approvals/entities/request-approval.entity';

const LEAVE_TYPE_LABEL: Record<string, string> = {
  annual: 'إجازة سنوية',
  unpaid: 'إجازة بدون راتب',
  other: 'إجازة',
};

const DECISION: Record<
  string,
  { word: string; severity: NotificationSeverity } | undefined
> = {
  approved: { word: 'اعتُمد', severity: 'success' },
  rejected: { word: 'رُفض', severity: 'danger' },
};

/** عدد أيام فترة شاملة طرفيها */
const daysBetween = (start: DayValue, end: DayValue): number =>
  Math.round(
    (Date.parse(dayKey(end)) - Date.parse(dayKey(start))) / 86_400_000,
  ) + 1;

const EVENT = { async: true } as const;

const REQUEST_RULE: Record<
  'leave' | 'advance' | 'loan' | 'resignation' | 'attendance',
  { label: string; permission: string }
> = {
  leave: { label: 'إجازة', permission: PERMS.LEAVE_APPROVE.name },
  advance: { label: 'سلفة', permission: PERMS.ADVANCE_APPROVE.name },
  loan: { label: 'قرض', permission: PERMS.LOAN_APPROVE.name },
  resignation: {
    label: 'استقالة',
    permission: PERMS.RESIGNATION_APPROVE.name,
  },
  attendance: {
    label: 'حضور',
    permission: PERMS.ATTENDANCE_REQUEST_APPROVE.name,
  },
};

const ATTENDANCE_TYPE_LABEL: Record<string, string> = {
  correction: 'تصحيح بصمة',
  permission: 'إذن',
  mission: 'مأمورية',
  overtime: 'إضافي',
};

/** سجّلته الإدارة باسم الموظف (لا هو بنفسه) */
const onBehalf = (
  actorUserId: string | null | undefined,
  employee: EmployeeRef,
): boolean => !!actorUserId && employee.userId !== actorUserId;

@Injectable()
export class HrRequestsListener {
  constructor(
    private readonly notifier: NotifierService,
    private readonly lookup: NotificationLookupService,
    private readonly approvals: ApprovalsService,
    private readonly settings: HrSettingsService,
  ) {}

  /**
   * من يصله الطلب الجديد: مديره في الهيكل (أو بديله في إجازته)، ومعه أصحاب
   * صلاحية الاعتماد — إلا في الدورة المتتابعة: يصلهم بعد موافقة المدير.
   */
  private async approversOf(
    tenantId: string,
    type: RequestType,
    requestId: string,
    permission: string,
    branchId: string | null,
  ): Promise<Audience[]> {
    const [managers, policy] = await Promise.all([
      this.approvals.currentApproverUserIds({ tenantId, type, requestId }),
      this.settings.get(tenantId),
    ]);
    const to: Audience[] = [Audience.users(...managers)];
    if (policy.approvalMode === 'single' || !managers.length) {
      to.push(Audience.can(permission, branchId));
    }
    return to;
  }

  /** اعتمد المدير خطوته: الطلب عند من بعده */
  @OnEvent('request.step_approved', EVENT)
  async onStepApproved(
    e: DomainEventMap['request.step_approved'],
  ): Promise<void> {
    const employee = await this.lookup.employee(e.tenantId, e.employeeId);
    if (!employee) return;
    const { label, permission } = REQUEST_RULE[e.type];
    const by = await this.lookup.userName(e.actorUserId);
    await this.notifier.notifySafe({
      tenantId: e.tenantId,
      type: 'request_step',
      title: `طلب ${label} من ${employee.fullName} وصل دورك`,
      body: `وافق عليه ${by ?? 'المدير'} — بانتظار اعتمادك`,
      details: [
        employeeDetail(employee),
        ...(by ? [{ label: 'وافق قبلك', value: by }] : []),
      ],
      entity: { type: e.type, id: e.requestId },
      link: NotificationLink.request(e.type, e.requestId),
      to: await this.approversOf(
        e.tenantId,
        e.type,
        e.requestId,
        permission,
        employee.branchId,
      ),
      exclude: [e.actorUserId, employee.userId],
    });
  }

  /** اختير بديلاً عن زميله: متى، وبأي صلاحيات */
  @OnEvent('leave.substitute_assigned', EVENT)
  async onSubstituteAssigned(
    e: DomainEventMap['leave.substitute_assigned'],
  ): Promise<void> {
    const employee = await this.lookup.employee(e.tenantId, e.employeeId);
    if (!employee) return;
    const period = `من ${dayText(e.startDate)} إلى ${dayText(e.endDate)}`;
    const access =
      e.mode === 'same'
        ? 'نفس صلاحياته'
        : e.mode === 'custom'
          ? 'صلاحيات محددة'
          : 'بلا صلاحيات إضافية';
    await this.notifier.notifySafe({
      tenantId: e.tenantId,
      type: 'substitute_assigned',
      title: `أنت بديل ${employee.fullName} في إجازته`,
      body: `${period} — ${access}`,
      details: [
        employeeDetail(employee),
        { label: 'من', value: dayKey(e.startDate), format: 'date' },
        { label: 'إلى', value: dayKey(e.endDate), format: 'date' },
        { label: 'الصلاحيات', value: access },
      ],
      entity: { type: 'leave', id: e.leaveId },
      link: NotificationLink.profile('delegations'),
      to: Audience.employee(e.substituteEmployeeId),
      exclude: [e.actorUserId],
      dedupeKey: `substitute:${e.leaveId}:${e.substituteEmployeeId}`,
    });
  }

  // ─── الإجازات ───────────────────────────────────────

  @OnEvent('leave.requested', EVENT)
  async onLeaveRequested(e: DomainEventMap['leave.requested']): Promise<void> {
    const employee = await this.lookup.employee(e.tenantId, e.employeeId);
    if (!employee) return;
    const label = e.leaveTypeName
      ? `إجازة ${e.leaveTypeName}`
      : (LEAVE_TYPE_LABEL[e.leaveType] ?? 'إجازة');
    const days = daysBetween(e.startDate, e.endDate);
    const period = `من ${dayText(e.startDate)} إلى ${dayText(e.endDate)} (${days} يوم)`;
    const details: NotificationDetail[] = [
      employeeDetail(employee),
      { label: 'النوع', value: label },
      { label: 'من', value: dayKey(e.startDate), format: 'date' },
      { label: 'إلى', value: dayKey(e.endDate), format: 'date' },
      { label: 'المدة', value: `${days} يوم` },
    ];
    const entity = { type: 'leave', id: e.leaveId };

    await this.notifier.notifySafe({
      tenantId: e.tenantId,
      type: 'leave_request',
      title: `طلب ${label} من ${employee.fullName}`,
      body: `${period} — بانتظار الاعتماد`,
      details,
      entity,
      link: NotificationLink.request('leave', e.leaveId),
      to: await this.approversOf(
        e.tenantId,
        'leave',
        e.leaveId,
        PERMS.LEAVE_APPROVE.name,
        employee.branchId,
      ),
      exclude: [e.actorUserId, employee.userId],
      dedupeKey: `leave_request:${e.leaveId}`,
    });

    if (onBehalf(e.actorUserId, employee)) {
      await this.notifier.notifySafe({
        tenantId: e.tenantId,
        type: 'leave_decision',
        title: `سُجّل طلب ${label} باسمك`,
        body: `${period} — بانتظار الاعتماد`,
        details,
        entity,
        link: NotificationLink.request('leave', e.leaveId),
        to: Audience.employee(e.employeeId),
        exclude: [e.actorUserId],
      });
    }
  }

  @OnEvent('leave.decided', EVENT)
  async onLeaveDecided(e: DomainEventMap['leave.decided']): Promise<void> {
    const decision = DECISION[e.status];
    if (!decision) return;
    const label = e.leaveTypeName
      ? `إجازة ${e.leaveTypeName}`
      : (LEAVE_TYPE_LABEL[e.leaveType] ?? 'إجازة');
    await this.notifier.notifySafe({
      tenantId: e.tenantId,
      type: 'leave_decision',
      severity: decision.severity,
      title: `${decision.word} طلب ${label}`,
      body: `طلبك من ${dayText(e.startDate)} إلى ${dayText(e.endDate)} ${decision.word}`,
      details: [
        { label: 'النوع', value: label },
        { label: 'من', value: dayKey(e.startDate), format: 'date' },
        { label: 'إلى', value: dayKey(e.endDate), format: 'date' },
        { label: 'المدة', value: `${daysBetween(e.startDate, e.endDate)} يوم` },
      ],
      entity: { type: 'leave', id: e.leaveId },
      link: NotificationLink.request('leave', e.leaveId),
      to: Audience.employee(e.employeeId),
      exclude: [e.actorUserId],
    });
  }

  // ─── السلف ──────────────────────────────────────────

  @OnEvent('advance.requested', EVENT)
  async onAdvanceRequested(
    e: DomainEventMap['advance.requested'],
  ): Promise<void> {
    const employee = await this.lookup.employee(e.tenantId, e.employeeId);
    if (!employee) return;
    const amount = await this.lookup.money(e.tenantId, e.amount);
    const details: NotificationDetail[] = [
      employeeDetail(employee),
      { label: 'المبلغ', value: e.amount, format: 'money' },
      { label: 'تاريخ السداد', value: dayKey(e.repaymentDate), format: 'date' },
    ];

    await this.notifier.notifySafe({
      tenantId: e.tenantId,
      type: 'advance_request',
      title: `طلب سلفة من ${employee.fullName}`,
      body: `سلفة بمبلغ ${amount} — بانتظار الاعتماد`,
      details,
      entity: { type: 'advance', id: e.advanceId },
      link: NotificationLink.request('advance', e.advanceId),
      to: await this.approversOf(
        e.tenantId,
        'advance',
        e.advanceId,
        PERMS.ADVANCE_APPROVE.name,
        employee.branchId,
      ),
      exclude: [e.actorUserId, employee.userId],
      dedupeKey: `advance_request:${e.advanceId}`,
    });

    if (onBehalf(e.actorUserId, employee)) {
      await this.notifier.notifySafe({
        tenantId: e.tenantId,
        type: 'advance_decision',
        title: 'سُجّل طلب سلفة باسمك',
        body: `سلفة بمبلغ ${amount} — بانتظار الاعتماد`,
        details,
        entity: { type: 'advance', id: e.advanceId },
        link: NotificationLink.request('advance', e.advanceId),
        to: Audience.employee(e.employeeId),
        exclude: [e.actorUserId],
      });
    }
  }

  @OnEvent('advance.decided', EVENT)
  async onAdvanceDecided(e: DomainEventMap['advance.decided']): Promise<void> {
    const decision = DECISION[e.status];
    if (!decision) return;
    const amount = await this.lookup.money(e.tenantId, e.amount);
    await this.notifier.notifySafe({
      tenantId: e.tenantId,
      type: 'advance_decision',
      severity: decision.severity,
      title: `${decision.word} طلب السلفة`,
      body: `طلب سلفتك بمبلغ ${amount} ${decision.word}`,
      details: [{ label: 'المبلغ', value: e.amount, format: 'money' }],
      entity: { type: 'advance', id: e.advanceId },
      link: NotificationLink.request('advance', e.advanceId),
      to: Audience.employee(e.employeeId),
      exclude: [e.actorUserId],
    });
  }

  // ─── القروض ─────────────────────────────────────────

  @OnEvent('loan.requested', EVENT)
  async onLoanRequested(e: DomainEventMap['loan.requested']): Promise<void> {
    const employee = await this.lookup.employee(e.tenantId, e.employeeId);
    if (!employee) return;
    const amount = await this.lookup.money(e.tenantId, e.amount);
    const details: NotificationDetail[] = [
      employeeDetail(employee),
      { label: 'المبلغ', value: e.amount, format: 'money' },
      { label: 'عدد الأقساط', value: e.installments },
    ];

    await this.notifier.notifySafe({
      tenantId: e.tenantId,
      type: 'loan_request',
      title: `طلب قرض من ${employee.fullName}`,
      body: `قرض بمبلغ ${amount} على ${e.installments} قسط — بانتظار الاعتماد`,
      details,
      entity: { type: 'loan', id: e.loanId },
      link: NotificationLink.request('loan', e.loanId),
      to: await this.approversOf(
        e.tenantId,
        'loan',
        e.loanId,
        PERMS.LOAN_APPROVE.name,
        employee.branchId,
      ),
      exclude: [e.actorUserId, employee.userId],
      dedupeKey: `loan_request:${e.loanId}`,
    });

    if (onBehalf(e.actorUserId, employee)) {
      await this.notifier.notifySafe({
        tenantId: e.tenantId,
        type: 'loan_decision',
        title: 'سُجّل طلب قرض باسمك',
        body: `قرض بمبلغ ${amount} على ${e.installments} قسط — بانتظار الاعتماد`,
        details,
        entity: { type: 'loan', id: e.loanId },
        link: NotificationLink.request('loan', e.loanId),
        to: Audience.employee(e.employeeId),
        exclude: [e.actorUserId],
      });
    }
  }

  @OnEvent('loan.decided', EVENT)
  async onLoanDecided(e: DomainEventMap['loan.decided']): Promise<void> {
    const decision = DECISION[e.status];
    if (!decision) return;
    const amount = await this.lookup.money(e.tenantId, e.amount);
    const installment = await this.lookup.money(
      e.tenantId,
      e.monthlyInstallment,
    );
    await this.notifier.notifySafe({
      tenantId: e.tenantId,
      type: 'loan_decision',
      severity: decision.severity,
      title: `${decision.word} طلب القرض`,
      body:
        e.status === 'approved'
          ? `اعتُمد قرضك بمبلغ ${amount}، ويُخصم ${installment} شهرياً من راتبك`
          : `رُفض طلب قرضك بمبلغ ${amount}`,
      details: [
        { label: 'المبلغ', value: e.amount, format: 'money' },
        { label: 'القسط الشهري', value: e.monthlyInstallment, format: 'money' },
      ],
      entity: { type: 'loan', id: e.loanId },
      link: NotificationLink.request('loan', e.loanId),
      to: Audience.employee(e.employeeId),
      exclude: [e.actorUserId],
    });
  }

  // ─── الاستقالات ─────────────────────────────────────

  @OnEvent('attendance_request.submitted', EVENT)
  async onAttendanceRequestSubmitted(
    e: DomainEventMap['attendance_request.submitted'],
  ): Promise<void> {
    const employee = await this.lookup.employee(e.tenantId, e.employeeId);
    if (!employee) return;
    const label = ATTENDANCE_TYPE_LABEL[e.type] ?? 'حضور';
    await this.notifier.notifySafe({
      tenantId: e.tenantId,
      type: 'attendance_request',
      title: `طلب ${label} من ${employee.fullName}`,
      body: `ليوم ${dayText(e.date)} — بانتظار القرار`,
      details: [
        employeeDetail(employee),
        { label: 'النوع', value: label },
        { label: 'اليوم', value: dayKey(e.date), format: 'date' },
      ],
      entity: { type: 'attendance', id: e.requestId },
      link: NotificationLink.request('attendance', e.requestId),
      to: await this.approversOf(
        e.tenantId,
        'attendance',
        e.requestId,
        PERMS.ATTENDANCE_REQUEST_APPROVE.name,
        employee.branchId,
      ),
      exclude: [e.actorUserId, employee.userId],
      dedupeKey: `attendance_request:${e.requestId}`,
    });
  }

  @OnEvent('attendance_request.decided', EVENT)
  async onAttendanceRequestDecided(
    e: DomainEventMap['attendance_request.decided'],
  ): Promise<void> {
    const decision = DECISION[e.status];
    if (!decision) return;
    const label = ATTENDANCE_TYPE_LABEL[e.type] ?? 'حضور';
    await this.notifier.notifySafe({
      tenantId: e.tenantId,
      type: 'attendance_request_decision',
      severity: decision.severity,
      title: `${decision.word} طلب ${label} ليوم ${dayText(e.date)}`,
      body: e.notes ? `ملاحظة: ${e.notes}` : 'راجع حضورك للتفاصيل',
      details: e.notes ? [{ label: 'ملاحظة', value: e.notes }] : [],
      entity: { type: 'attendance', id: e.requestId },
      link: NotificationLink.request('attendance', e.requestId),
      to: Audience.employee(e.employeeId),
      exclude: [e.actorUserId],
    });
  }

  @OnEvent('resignation.submitted', EVENT)
  async onResignationSubmitted(
    e: DomainEventMap['resignation.submitted'],
  ): Promise<void> {
    const employee = await this.lookup.employee(e.tenantId, e.employeeId);
    if (!employee) return;
    await this.notifier.notifySafe({
      tenantId: e.tenantId,
      type: 'resignation_request',
      severity: 'warning',
      title: `طلب استقالة من ${employee.fullName}`,
      body: `آخر يوم عمل مطلوب: ${dayText(e.lastWorkingDay)} — بانتظار القرار`,
      details: [
        employeeDetail(employee),
        {
          label: 'آخر يوم عمل',
          value: dayKey(e.lastWorkingDay),
          format: 'date',
        },
        ...(e.reason ? [{ label: 'السبب', value: e.reason }] : []),
      ],
      entity: { type: 'resignation', id: e.requestId },
      link: NotificationLink.request('resignation', e.requestId),
      to: await this.approversOf(
        e.tenantId,
        'resignation',
        e.requestId,
        PERMS.RESIGNATION_APPROVE.name,
        employee.branchId,
      ),
      exclude: [e.actorUserId, employee.userId],
      dedupeKey: `resignation_request:${e.requestId}`,
    });
  }

  @OnEvent('resignation.decided', EVENT)
  async onResignationDecided(
    e: DomainEventMap['resignation.decided'],
  ): Promise<void> {
    const decision = DECISION[e.status];
    if (!decision) return;
    await this.notifier.notifySafe({
      tenantId: e.tenantId,
      type: 'resignation_decision',
      severity: decision.severity,
      title: `${e.status === 'approved' ? 'قُبل' : 'رُفض'} طلب استقالتك`,
      body: e.notes
        ? `ملاحظات الإدارة: ${e.notes}`
        : 'راجع صفحة الاستقالات للتفاصيل',
      details: e.notes ? [{ label: 'ملاحظات الإدارة', value: e.notes }] : [],
      entity: { type: 'resignation', id: e.requestId },
      link: NotificationLink.request('resignation', e.requestId),
      to: Audience.employee(e.employeeId),
      exclude: [e.actorUserId],
    });
  }

  @OnEvent('resignation.cancelled', EVENT)
  async onResignationCancelled(
    e: DomainEventMap['resignation.cancelled'],
  ): Promise<void> {
    const employee = await this.lookup.employee(e.tenantId, e.employeeId);
    if (!employee) return;
    await this.notifier.notifySafe({
      tenantId: e.tenantId,
      type: 'resignation_request',
      title: `${employee.fullName} سحب طلب استقالته`,
      body: 'أُلغي طلب الاستقالة من الموظف نفسه',
      details: [employeeDetail(employee)],
      entity: { type: 'resignation', id: e.requestId },
      link: NotificationLink.request('resignation', e.requestId),
      to: Audience.can(PERMS.RESIGNATION_APPROVE.name, employee.branchId),
      exclude: [e.actorUserId, employee.userId],
      dedupeKey: `resignation_cancelled:${e.requestId}`,
    });
  }
}
