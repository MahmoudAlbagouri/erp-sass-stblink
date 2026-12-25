// src/modules/notifications/listeners/employees.listener.ts
// ملف الموظف: انضمامه، تجديد عقده، وتعديل حضوره.
import { Injectable } from '@nestjs/common';
import { OnEvent } from '@nestjs/event-emitter';
import { PERMS } from '../../../common/constants/permissions';
import type { DomainEventMap } from '../../../common/events/domain-events';
import { formatDate, formatDateTime } from '../../../common/utils/format.util';
import {
  PUNCH_TYPE_LABELS_AR,
  PunchType,
} from '../../attendance/entities/attendance-log.entity';
import type { NotificationDetail } from '../entities/notification.entity';
import { Audience } from '../notification-audience.service';
import {
  dayKey,
  dayText,
  employeeDetail,
  NotificationLookupService,
} from '../notification-lookup.service';
import { NotificationLink } from '../notification-links';
import { NotifierService } from '../notifier.service';
import {
  CUSTODY_CATEGORY_LABELS,
  type CustodyCategory,
} from '../../custody/custody.constants';

const EVENT = { async: true } as const;

@Injectable()
export class EmployeesListener {
  constructor(
    private readonly notifier: NotifierService,
    private readonly lookup: NotificationLookupService,
  ) {}

  @OnEvent('employee.onboarded', EVENT)
  async onOnboarded(e: DomainEventMap['employee.onboarded']): Promise<void> {
    const employee = await this.lookup.employee(e.tenantId, e.employeeId);
    if (!employee) return;
    const by = await this.lookup.userName(e.actorUserId);

    // فريق الموارد البشرية (عدا من سجّله)
    await this.notifier.notifySafe({
      tenantId: e.tenantId,
      type: 'employee_onboarded',
      title: `انضم موظف جديد: ${employee.fullName}`,
      body: `سُجّل ${employee.fullName} (${employee.employeeCode})${by ? ` بواسطة ${by}` : ''}`,
      details: [
        employeeDetail(employee),
        ...(by ? [{ label: 'سجّله', value: by }] : []),
      ],
      entity: { type: 'employee', id: employee.id },
      link: NotificationLink.employee(employee.id),
      to: Audience.can(PERMS.EMPLOYEE_ONBOARD.name, employee.branchId),
      exclude: [e.actorUserId, e.userId],
      dedupeKey: `employee_onboarded:${employee.id}`,
    });

    // ترحيب بالموظف نفسه إن أُنشئ له حساب
    if (e.userId) {
      const company = await this.lookup.companyName(e.tenantId);
      await this.notifier.notifySafe({
        tenantId: e.tenantId,
        type: 'welcome',
        severity: 'success',
        title: `مرحباً بك${company ? ` في ${company}` : ''}`,
        body: 'من هنا تتابع حضورك وطلباتك وراتبك، وتصلك رسائل الإدارة وتنبيهاتك',
        details: [employeeDetail(employee)],
        link: '/dashboard/profile',
        to: Audience.users(e.userId),
        dedupeKey: `welcome:${e.userId}`,
      });
    }
  }

  /** تغيّر مدير موظف في الهيكل: يعرف هو ومديره الجديد */
  @OnEvent('employee.manager_changed', EVENT)
  async onManagerChanged(
    e: DomainEventMap['employee.manager_changed'],
  ): Promise<void> {
    const [employee, boss] = await Promise.all([
      this.lookup.employee(e.tenantId, e.employeeId),
      e.managerId ? this.lookup.employee(e.tenantId, e.managerId) : null,
    ]);
    if (!employee) return;
    const details: NotificationDetail[] = [
      employeeDetail(employee),
      { label: 'المدير المباشر', value: boss?.fullName ?? 'بلا مدير مباشر' },
    ];
    const base = {
      tenantId: e.tenantId,
      type: 'org_change' as const,
      details,
      entity: { type: 'employee', id: employee.id },
      link: NotificationLink.orgChart(employee.id),
      exclude: [e.actorUserId],
    };
    await this.notifier.notifySafe({
      ...base,
      title: boss
        ? `مديرك المباشر الآن ${boss.fullName}`
        : 'تغيّر موقعك في الهيكل التنظيمي',
      body: 'طلباتك القادمة تصل إليه أولاً',
      to: Audience.employee(employee.id),
    });
    if (boss) {
      await this.notifier.notifySafe({
        ...base,
        title: `${employee.fullName} انضم لفريقك`,
        body: 'طلباته تصلك للموافقة، وتنبيهات حضوره',
        to: Audience.employee(boss.id),
      });
    }
  }

  @OnEvent('contract.renewed', EVENT)
  async onContractRenewed(
    e: DomainEventMap['contract.renewed'],
  ): Promise<void> {
    const employee = await this.lookup.employee(e.tenantId, e.employeeId);
    if (!employee) return;
    const details: NotificationDetail[] = [
      employeeDetail(employee),
      { label: 'ينتهي العقد في', value: dayKey(e.endDate), format: 'date' },
    ];
    if (e.previousEndDate) {
      details.push({
        label: 'كان ينتهي في',
        value: dayKey(e.previousEndDate),
        format: 'date',
      });
    }

    await this.notifier.notifySafe({
      tenantId: e.tenantId,
      type: 'contract_renewed',
      severity: 'success',
      title: 'جُدّد عقدك',
      body: `عقدك ممتد الآن حتى ${dayText(e.endDate)}`,
      details,
      entity: { type: 'contract', id: e.contractId },
      link: NotificationLink.profile('contract'),
      to: Audience.employee(e.employeeId),
      exclude: [e.actorUserId],
      dedupeKey: `contract_renewed:${e.contractId}:${dayKey(e.endDate)}`,
    });
  }

  @OnEvent('attendance.punch_changed', EVENT)
  async onPunchChanged(
    e: DomainEventMap['attendance.punch_changed'],
  ): Promise<void> {
    const { zone } = await this.lookup.locale(e.tenantId);
    const label = PUNCH_TYPE_LABELS_AR[e.punchType as PunchType] ?? e.punchType;
    const isLeave = e.punchType === (PunchType.LEAVE as string);
    const when = isLeave
      ? formatDate(e.punchTime, zone)
      : formatDateTime(e.punchTime, zone);

    const details: NotificationDetail[] = [{ label: 'النوع', value: label }];
    if (e.previousPunchTime) {
      details.push({
        label: 'الوقت السابق',
        value: new Date(e.previousPunchTime).toISOString(),
        format: 'datetime',
      });
    }
    details.push({
      label: e.previousPunchTime ? 'الوقت الجديد' : 'الوقت',
      value: new Date(e.punchTime).toISOString(),
      format: 'datetime',
    });
    if (e.leaveReason) details.push({ label: 'السبب', value: e.leaveReason });
    if (e.byName) details.push({ label: 'بواسطة', value: e.byName });

    await this.notifier.notifySafe({
      tenantId: e.tenantId,
      type: 'attendance_change',
      severity: e.change === 'edited' ? 'warning' : 'info',
      title:
        e.change === 'edited'
          ? 'عُدّلت بصمة حضور لك'
          : isLeave
            ? 'سُجّلت لك إجازة'
            : 'سُجّلت لك بصمة يدوية',
      body:
        e.change === 'edited'
          ? `بصمة «${label}» صارت ${when}${e.byName ? ` — بواسطة ${e.byName}` : ''}`
          : `«${label}» بتاريخ ${when}${e.leaveReason ? ` — السبب: ${e.leaveReason}` : ''}`,
      details,
      entity: { type: 'attendance_log', id: e.logId },
      link: NotificationLink.profile('attendance'),
      to: Audience.employee(e.employeeId),
      exclude: [e.actorUserId],
    });
  }

  @OnEvent('performance_review.submitted', EVENT)
  async onReviewSubmitted(
    e: DomainEventMap['performance_review.submitted'],
  ): Promise<void> {
    await this.notifier.notifySafe({
      tenantId: e.tenantId,
      type: 'performance_review',
      title: 'صدر تقييم أدائك',
      body: 'اطّلع عليه وأقرّ بالاطلاع من ملفك، ولك أن تعلّق عليه',
      entity: { type: 'performance_review', id: e.reviewId },
      link: NotificationLink.profile('reviews'),
      to: Audience.employee(e.employeeId),
      exclude: [e.actorUserId],
      dedupeKey: `performance_review:${e.reviewId}`,
    });
  }

  @OnEvent('training.enrolled', EVENT)
  async onTrainingEnrolled(
    e: DomainEventMap['training.enrolled'],
  ): Promise<void> {
    for (const employeeId of e.employeeIds) {
      await this.notifier.notifySafe({
        tenantId: e.tenantId,
        type: 'training',
        title: 'سُجّلت في دورة تدريبية',
        body: `«${e.title}» — تبدأ ${e.startsOn.replace(/-/g, '/')}`,
        entity: { type: 'training_course', id: e.courseId },
        link: NotificationLink.profile('training'),
        to: Audience.employee(employeeId),
        exclude: [e.actorUserId],
        dedupeKey: `training:${e.courseId}:${employeeId}`,
      });
    }
  }

  @OnEvent('hr_letter.issued', EVENT)
  async onLetterIssued(e: DomainEventMap['hr_letter.issued']): Promise<void> {
    const warning = e.type === 'warning';
    await this.notifier.notifySafe({
      tenantId: e.tenantId,
      type: 'hr_letter',
      severity: warning ? 'warning' : 'info',
      title: warning ? `صدر لك ${e.title}` : `صدر خطابك: ${e.title}`,
      body: warning
        ? 'اطّلع عليه وأقرّ باستلامه من ملفك'
        : 'تجده في ملفك جاهزاً للطباعة',
      details: [{ label: 'الخطاب', value: e.title }],
      entity: { type: 'hr_letter', id: e.letterId },
      link: NotificationLink.profile('letters'),
      to: Audience.employee(e.employeeId),
      exclude: [e.actorUserId],
      dedupeKey: `hr_letter:${e.letterId}`,
    });
  }

  @OnEvent('custody.issued', EVENT)
  async onCustodyIssued(e: DomainEventMap['custody.issued']): Promise<void> {
    const by = await this.lookup.userName(e.actorUserId);
    await this.notifier.notifySafe({
      tenantId: e.tenantId,
      type: 'custody_issued',
      title: 'سُلّمت لك عهدة',
      body: `«${e.name}» — أقرّ باستلامها من ملفك`,
      details: [
        { label: 'العهدة', value: e.name },
        {
          label: 'الصنف',
          value:
            CUSTODY_CATEGORY_LABELS[e.category as CustodyCategory] ??
            e.category,
        },
        ...(by ? [{ label: 'سلّمها', value: by }] : []),
      ],
      entity: { type: 'custody', id: e.custodyId },
      link: NotificationLink.profile('custody'),
      to: Audience.employee(e.employeeId),
      exclude: [e.actorUserId],
      dedupeKey: `custody_issued:${e.custodyId}`,
    });
  }
}
