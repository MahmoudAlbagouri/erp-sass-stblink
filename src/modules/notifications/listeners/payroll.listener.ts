// src/modules/notifications/listeners/payroll.listener.ts
// مستحقات الموظف: ما يُضاف لراتبه أو يُخصم منه أو يُصرف له — يصله هو.
import { Injectable } from '@nestjs/common';
import { OnEvent } from '@nestjs/event-emitter';
import type { DomainEventMap } from '../../../common/events/domain-events';
import { Audience } from '../notification-audience.service';
import {
  dayKey,
  dayText,
  NotificationLookupService,
} from '../notification-lookup.service';
import { NotificationLink } from '../notification-links';
import { NotifierService } from '../notifier.service';

const MONTHS_AR = [
  'يناير',
  'فبراير',
  'مارس',
  'أبريل',
  'مايو',
  'يونيو',
  'يوليو',
  'أغسطس',
  'سبتمبر',
  'أكتوبر',
  'نوفمبر',
  'ديسمبر',
];

const EVENT = { async: true } as const;

@Injectable()
export class PayrollListener {
  constructor(
    private readonly notifier: NotifierService,
    private readonly lookup: NotificationLookupService,
  ) {}

  @OnEvent('payroll.disbursed', EVENT)
  async onPayrollDisbursed(
    e: DomainEventMap['payroll.disbursed'],
  ): Promise<void> {
    const period = `${MONTHS_AR[e.month - 1] ?? e.month} ${e.year}`;
    // راتب كل موظف إشعار له وحده (المبلغ يخصه)
    for (const item of e.items) {
      await this.notifier.notifySafe({
        tenantId: e.tenantId,
        type: 'payroll_paid',
        severity: 'success',
        title: `صُرف راتب ${period}`,
        body: `صافي راتبك: ${await this.lookup.money(e.tenantId, item.netSalary)}`,
        details: [
          { label: 'الشهر', value: period },
          { label: 'صافي الراتب', value: item.netSalary, format: 'money' },
        ],
        entity: { type: 'payroll', id: e.payrollId },
        link: NotificationLink.profile('salary'),
        to: Audience.employee(item.employeeId),
        dedupeKey: `payroll_paid:${e.payrollId}:${item.employeeId}`,
      });
    }
  }

  @OnEvent('bonus.approved', EVENT)
  async onBonusApproved(e: DomainEventMap['bonus.approved']): Promise<void> {
    await this.notifier.notifySafe({
      tenantId: e.tenantId,
      type: 'bonus',
      severity: 'success',
      title: 'أُضيفت لك مكافأة',
      body: `مكافأة بمبلغ ${await this.lookup.money(e.tenantId, e.amount)} — تاريخ صرفها ${dayText(e.payoutDate)}`,
      details: [
        { label: 'المبلغ', value: e.amount, format: 'money' },
        { label: 'تاريخ الصرف', value: dayKey(e.payoutDate), format: 'date' },
        ...(e.reason ? [{ label: 'السبب', value: e.reason }] : []),
      ],
      entity: { type: 'bonus', id: e.bonusId },
      link: NotificationLink.request('bonus', e.bonusId),
      to: Audience.employee(e.employeeId),
      exclude: [e.actorUserId],
      dedupeKey: `bonus_approved:${e.bonusId}`,
    });
  }

  @OnEvent('bonus.disbursed', EVENT)
  async onBonusDisbursed(e: DomainEventMap['bonus.disbursed']): Promise<void> {
    await this.notifier.notifySafe({
      tenantId: e.tenantId,
      type: 'bonus',
      severity: 'success',
      title: 'صُرفت مكافأتك',
      body: `صُرفت لك مكافأة بمبلغ ${await this.lookup.money(e.tenantId, e.amount)}`,
      details: [{ label: 'المبلغ', value: e.amount, format: 'money' }],
      entity: { type: 'bonus', id: e.bonusId },
      link: NotificationLink.request('bonus', e.bonusId),
      to: Audience.employee(e.employeeId),
      exclude: [e.actorUserId],
      dedupeKey: `bonus_disbursed:${e.bonusId}`,
    });
  }

  @OnEvent('deduction.activated', EVENT)
  async onDeductionActivated(
    e: DomainEventMap['deduction.activated'],
  ): Promise<void> {
    const total = await this.lookup.money(e.tenantId, e.totalAmount);
    const monthly = await this.lookup.money(e.tenantId, e.monthlyAmount);
    await this.notifier.notifySafe({
      tenantId: e.tenantId,
      type: 'deduction',
      severity: 'warning',
      title: 'سُجّل خصم على راتبك',
      body:
        e.installments > 1
          ? `خصم ${total} على ${e.installments} أشهر (${monthly} شهرياً)`
          : `خصم ${total} من راتبك`,
      details: [
        { label: 'الإجمالي', value: e.totalAmount, format: 'money' },
        { label: 'الخصم الشهري', value: e.monthlyAmount, format: 'money' },
        { label: 'عدد الأشهر', value: e.installments },
        ...(e.reason ? [{ label: 'السبب', value: e.reason }] : []),
      ],
      entity: { type: 'deduction', id: e.deductionId },
      link: NotificationLink.request('deduction', e.deductionId),
      to: Audience.employee(e.employeeId),
      exclude: [e.actorUserId],
      dedupeKey: `deduction_active:${e.deductionId}`,
    });
  }

  @OnEvent('installment.deferred', EVENT)
  async onInstallmentDeferred(
    e: DomainEventMap['installment.deferred'],
  ): Promise<void> {
    const name = { loan: 'القرض', advance: 'السلفة', deduction: 'الخصم' }[
      e.kind
    ];
    const [year, month] = e.month.split('-').map(Number);
    await this.notifier.notifySafe({
      tenantId: e.tenantId,
      type: e.kind === 'deduction' ? 'deduction' : `${e.kind}_decision`,
      severity: 'info',
      title: `أُجّل قسط ${name}`,
      body: `لن يُخصم قسط ${name} (${await this.lookup.money(e.tenantId, e.amount)}) من راتب ${month}/${year}، ويُخصم في الشهور التالية`,
      details: [
        { label: 'القسط', value: e.amount, format: 'money' },
        { label: 'الشهر', value: `${month}/${year}` },
      ],
      entity: { type: e.kind, id: e.sourceId },
      link: NotificationLink.request(e.kind, e.sourceId),
      to: Audience.employee(e.employeeId),
      exclude: [e.actorUserId],
      dedupeKey: `installment_deferred:${e.deferralId}`,
    });
  }

  @OnEvent('advance.disbursed', EVENT)
  async onAdvanceDisbursed(
    e: DomainEventMap['advance.disbursed'],
  ): Promise<void> {
    await this.notifier.notifySafe({
      tenantId: e.tenantId,
      type: 'advance_paid',
      severity: 'success',
      title: 'سُلّمت لك السلفة',
      body: `سُجّل تسليم سلفتك بمبلغ ${await this.lookup.money(e.tenantId, e.amount)}`,
      details: [{ label: 'المبلغ', value: e.amount, format: 'money' }],
      entity: { type: 'advance', id: e.advanceId },
      link: NotificationLink.request('advance', e.advanceId),
      to: Audience.employee(e.employeeId),
      exclude: [e.actorUserId],
      dedupeKey: `advance_disbursed:${e.advanceId}`,
    });
  }

  @OnEvent('loan.disbursed', EVENT)
  async onLoanDisbursed(e: DomainEventMap['loan.disbursed']): Promise<void> {
    await this.notifier.notifySafe({
      tenantId: e.tenantId,
      type: 'loan_paid',
      severity: 'success',
      title: 'سُلّم لك مبلغ القرض',
      body: `سُجّل تسليم قرضك بمبلغ ${await this.lookup.money(e.tenantId, e.amount)}`,
      details: [{ label: 'المبلغ', value: e.amount, format: 'money' }],
      entity: { type: 'loan', id: e.loanId },
      link: NotificationLink.request('loan', e.loanId),
      to: Audience.employee(e.employeeId),
      exclude: [e.actorUserId],
      dedupeKey: `loan_disbursed:${e.loanId}`,
    });
  }

  @OnEvent('loan.cancelled', EVENT)
  async onLoanCancelled(e: DomainEventMap['loan.cancelled']): Promise<void> {
    await this.notifier.notifySafe({
      tenantId: e.tenantId,
      type: 'loan_decision',
      severity: 'info',
      title: 'أُلغي القرض',
      body: `أُلغي قرضك بمبلغ ${await this.lookup.money(e.tenantId, e.amount)}`,
      details: [{ label: 'المبلغ', value: e.amount, format: 'money' }],
      entity: { type: 'loan', id: e.loanId },
      link: NotificationLink.request('loan', e.loanId),
      to: Audience.employee(e.employeeId),
      exclude: [e.actorUserId],
      dedupeKey: `loan_cancelled:${e.loanId}`,
    });
  }

  @OnEvent('advance.cancelled', EVENT)
  async onAdvanceCancelled(
    e: DomainEventMap['advance.cancelled'],
  ): Promise<void> {
    await this.notifier.notifySafe({
      tenantId: e.tenantId,
      type: 'advance_decision',
      severity: 'info',
      title: 'أُلغيت السلفة',
      body: `أُلغيت سلفتك بمبلغ ${await this.lookup.money(e.tenantId, e.amount)}`,
      details: [{ label: 'المبلغ', value: e.amount, format: 'money' }],
      entity: { type: 'advance', id: e.advanceId },
      link: NotificationLink.request('advance', e.advanceId),
      to: Audience.employee(e.employeeId),
      exclude: [e.actorUserId],
      dedupeKey: `advance_cancelled:${e.advanceId}`,
    });
  }

  @OnEvent('eos.disbursed', EVENT)
  async onEosDisbursed(e: DomainEventMap['eos.disbursed']): Promise<void> {
    await this.notifier.notifySafe({
      tenantId: e.tenantId,
      type: 'eos_paid',
      severity: 'success',
      title: 'صُرفت مكافأة نهاية خدمتك',
      body: `صُرف لك مبلغ ${await this.lookup.money(e.tenantId, e.amount)}`,
      details: [{ label: 'المبلغ', value: e.amount, format: 'money' }],
      entity: { type: 'eos', id: e.eosId },
      link: NotificationLink.profile(),
      to: Audience.employee(e.employeeId),
      exclude: [e.actorUserId],
      dedupeKey: `eos_disbursed:${e.eosId}`,
    });
  }

  @OnEvent('settlement.confirmed', EVENT)
  async onSettlementConfirmed(
    e: DomainEventMap['settlement.confirmed'],
  ): Promise<void> {
    await this.notifier.notifySafe({
      tenantId: e.tenantId,
      type: 'settlement',
      title: 'سُجّلت تسوية لرصيد إجازاتك',
      body: `${e.days} يوم بقيمة ${await this.lookup.money(e.tenantId, e.amount)} — خُصمت من رصيدك`,
      details: [
        { label: 'الأيام', value: `${e.days} يوم` },
        { label: 'القيمة', value: e.amount, format: 'money' },
      ],
      entity: { type: 'settlement', id: e.settlementId },
      link: NotificationLink.profile('settlements'),
      to: Audience.employee(e.employeeId),
      exclude: [e.actorUserId],
      dedupeKey: `settlement_confirmed:${e.settlementId}`,
    });
  }

  @OnEvent('settlement.disbursed', EVENT)
  async onSettlementDisbursed(
    e: DomainEventMap['settlement.disbursed'],
  ): Promise<void> {
    await this.notifier.notifySafe({
      tenantId: e.tenantId,
      type: 'settlement',
      severity: 'success',
      title: 'صُرفت تسوية إجازتك',
      body: `صُرف لك مبلغ ${await this.lookup.money(e.tenantId, e.amount)} بدل رصيد إجازة`,
      details: [{ label: 'المبلغ', value: e.amount, format: 'money' }],
      entity: { type: 'settlement', id: e.settlementId },
      link: NotificationLink.profile('settlements'),
      to: Audience.employee(e.employeeId),
      exclude: [e.actorUserId],
      dedupeKey: `settlement_disbursed:${e.settlementId}`,
    });
  }
}
