// src/common/events/domain-events.ts
// أحداث النظام: الموديول يعلن «ما حدث» بعد نجاحه، ومن يهمه الأمر يستمع
// (الإشعارات اليوم، وغيرها لاحقاً) — فلا يعرف الموديول من يستمع له.
//
// حدث جديد = سطر في DomainEventMap ثم `events.emit(...)` بعد الحفظ
// (وبعد الـ commit إن كانت هناك معاملة: الحدث لا يُلغى مع rollback).
import { Global, Injectable, Module } from '@nestjs/common';
import { EventEmitter2 } from '@nestjs/event-emitter';

/** تاريخ يوم: نص YYYY-MM-DD (عمود date) أو Date */
export type DayValue = string | Date;

/** كل حدث داخل شركة، ومعه من فعله (لا يُشعَر أحد بما فعله بنفسه) */
interface TenantEvent {
  tenantId: string;
  actorUserId?: string | null;
}

/** طلب يقدّمه الموظف لنفسه، أو تسجّله الإدارة باسمه (actorUserId غيره) */
interface EmployeeRequestEvent extends TenantEvent {
  employeeId: string;
}

export interface DomainEventMap {
  // ─── طلبات الموظفين ───────────────────────────────
  'leave.requested': EmployeeRequestEvent & {
    leaveId: string;
    leaveType: string;
    /** اسم نوع الشركة (مرضية، زواج…) */
    leaveTypeName?: string;
    startDate: DayValue;
    endDate: DayValue;
  };
  'leave.decided': TenantEvent & {
    leaveId: string;
    employeeId: string;
    status: string;
    leaveType: string;
    leaveTypeName?: string;
    startDate: DayValue;
    endDate: DayValue;
  };
  'advance.requested': EmployeeRequestEvent & {
    advanceId: string;
    amount: number;
    repaymentDate: DayValue;
  };
  'advance.decided': TenantEvent & {
    advanceId: string;
    employeeId: string;
    status: string;
    amount: number;
  };
  'loan.disbursed': TenantEvent & {
    loanId: string;
    employeeId: string;
    amount: number;
  };
  'loan.cancelled': TenantEvent & {
    loanId: string;
    employeeId: string;
    amount: number;
  };
  'advance.cancelled': TenantEvent & {
    advanceId: string;
    employeeId: string;
    amount: number;
  };
  'advance.disbursed': TenantEvent & {
    advanceId: string;
    employeeId: string;
    amount: number;
  };
  'loan.requested': EmployeeRequestEvent & {
    loanId: string;
    amount: number;
    installments: number;
  };
  'loan.decided': TenantEvent & {
    loanId: string;
    employeeId: string;
    status: string;
    amount: number;
    monthlyInstallment: number;
  };
  'resignation.submitted': TenantEvent & {
    requestId: string;
    employeeId: string;
    lastWorkingDay: DayValue;
    reason?: string | null;
  };
  'resignation.decided': TenantEvent & {
    requestId: string;
    employeeId: string;
    status: string;
    notes?: string | null;
  };
  'resignation.cancelled': TenantEvent & {
    requestId: string;
    employeeId: string;
  };

  /** اعتمد المدير خطوته في الدورة المتتابعة: الطلب صار عند من بعده */
  'request.step_approved': TenantEvent & {
    type: 'leave' | 'advance' | 'loan' | 'resignation' | 'attendance';
    requestId: string;
    employeeId: string;
  };
  /** اختير بديل لموظف في إجازته */
  'leave.substitute_assigned': TenantEvent & {
    leaveId: string;
    employeeId: string;
    substituteEmployeeId: string;
    mode: 'none' | 'same' | 'custom';
    startDate: DayValue;
    endDate: DayValue;
  };

  // ─── المستحقات والرواتب ───────────────────────────
  'bonus.approved': TenantEvent & {
    bonusId: string;
    employeeId: string;
    amount: number;
    payoutDate: DayValue;
    reason?: string | null;
  };
  'bonus.disbursed': TenantEvent & {
    bonusId: string;
    employeeId: string;
    amount: number;
  };
  'eos.disbursed': TenantEvent & {
    eosId: string;
    employeeId: string;
    amount: number;
  };
  'deduction.activated': TenantEvent & {
    deductionId: string;
    employeeId: string;
    totalAmount: number;
    monthlyAmount: number;
    installments: number;
    reason?: string | null;
  };
  'installment.deferred': TenantEvent & {
    deferralId: string;
    kind: 'loan' | 'advance' | 'deduction';
    sourceId: string;
    employeeId: string;
    /** شهر المسير المؤجَّل قسطه (YYYY-MM) */
    month: string;
    amount: number;
  };
  'payroll.disbursed': TenantEvent & {
    payrollId: string;
    month: number;
    year: number;
    items: { employeeId: string; netSalary: number }[];
  };
  'settlement.confirmed': TenantEvent & {
    settlementId: string;
    employeeId: string;
    days: number;
    amount: number;
  };
  'settlement.disbursed': TenantEvent & {
    settlementId: string;
    employeeId: string;
    amount: number;
  };

  // ─── شؤون الموظفين ────────────────────────────────
  'employee.onboarded': TenantEvent & {
    employeeId: string;
    /** حساب الدخول الذي أُنشئ له (إن وُجد) */
    userId?: string | null;
  };
  'contract.renewed': TenantEvent & {
    contractId: string;
    employeeId: string;
    previousEndDate: DayValue | null;
    endDate: DayValue;
  };
  'attendance.punch_changed': TenantEvent & {
    logId: string;
    employeeId: string;
    change: 'edited' | 'manual';
    punchType: string;
    punchTime: Date;
    previousPunchTime?: Date | null;
    byName?: string | null;
    leaveReason?: string | null;
  };
  /** طلب حضور جديد (تصحيح، إذن، مأمورية، إضافي) */
  'attendance_request.submitted': TenantEvent & {
    requestId: string;
    employeeId: string;
    type: string;
    date: DayValue;
    reasonCode: string;
  };
  'attendance_request.decided': TenantEvent & {
    requestId: string;
    employeeId: string;
    type: string;
    date: DayValue;
    status: string;
    notes?: string | null;
  };
  /** جهاز بصمة اتصل من عنوان IP غير الذي اعتاده */
  'attendance.device_ip_changed': TenantEvent & {
    deviceId: string;
    deviceName: string;
    branchId?: string | null;
    previousIp: string;
    ip: string;
  };
  /** اتصال برقم جهاز مقفول على عناوين أخرى: رُفض */
  'attendance.device_blocked': TenantEvent & {
    deviceId: string;
    deviceName: string;
    branchId?: string | null;
    ip: string | null;
    /** list = خارج العناوين المسموحة؛ pinned = تغيّر عن عنوانه الموثوق */
    reason?: 'list' | 'pinned';
    previousIp?: string | null;
  };

  /** سُجّل إنهاء خدمة موظف (يُنفَّذ الآن أو في يومه) */
  'employee.termination_scheduled': TenantEvent & {
    employeeId: string;
    lastWorkingDay: DayValue;
    reason: string;
  };
  /** نُفّذ الإنهاء: الحالة، والحساب، والحذف من أجهزة البصمة */
  'employee.terminated': TenantEvent & {
    employeeId: string;
    lastWorkingDay: DayValue;
    reason: string;
    userId?: string | null;
    devices: number;
  };

  /** سُلّم تقييم أداء موظف: يُبلَّغ ليطّلع ويقرّ */
  'performance_review.submitted': TenantEvent & {
    reviewId: string;
    employeeId: string;
  };
  /** سُجّل موظف في دورة تدريبية */
  'training.enrolled': TenantEvent & {
    courseId: string;
    employeeIds: string[];
    title: string;
    startsOn: string;
  };

  /** صدر خطاب لموظف (تعريف، شهادة خبرة، إنذار) */
  'hr_letter.issued': TenantEvent & {
    letterId: string;
    employeeId: string;
    type: string;
    title: string;
  };

  /** سُلّمت عهدة لموظف: يُبلَّغ ليقرّ باستلامها */
  'custody.issued': TenantEvent & {
    custodyId: string;
    employeeId: string;
    name: string;
    category: string;
  };

  /**
   * تغيّر في الهيكل يمس الفرق (مدير مباشر أو قسم أو رئيس قسم أو إعداد رئيس
   * القسم): authz يعيد حساب نطاق «فريقه فقط»
   */
  'org.structure_changed': TenantEvent;

  /** تغيّر المدير المباشر لموظف في الهيكل */
  'employee.manager_changed': TenantEvent & {
    employeeId: string;
    managerId: string | null;
  };

  // ─── المخزون ونقاط البيع ──────────────────────────
  /** أوردر توصيل خرج أو سُلّم أو لم يُسلَّم (رسالة العميل تُقرَّر من هنا) */
  'delivery.status_changed': TenantEvent & {
    orderId: string;
    status: 'out_for_delivery' | 'delivered' | 'failed';
  };
  'stock.transfer_sent': TenantEvent & {
    transferId: string;
    number: string;
    fromWarehouseId: string;
    toWarehouseId: string;
  };
  'stock.transfer_received': TenantEvent & {
    transferId: string;
    number: string;
    fromWarehouseId: string;
    toWarehouseId: string;
    /** أسطر استُلم منها أقل من المرسَل */
    shortLines: number;
  };
  'pos.shift_closed': TenantEvent & {
    shiftId: string;
    deviceId: string;
    cashierName: string | null;
    expectedCash: number;
    closingCash: number;
    cashDifference: number;
  };
  /**
   * سند قبض أو سداد على وردية كاشير أُلغي أو صُحّح من لوحة التحكم: موديول
   * الكاشير يعيد حساب درجها إن كانت مقفّلة (لا عجزاً وهمياً على الكاشير).
   */
  'pos.shift_payments_changed': TenantEvent & {
    shiftId: string;
    details: string;
  };

  // ─── المنصة والاشتراك ─────────────────────────────
  'tenant.registered': {
    tenantId: string;
    companyName: string;
    adminEmail: string;
    country?: string | null;
  };
  /** تغيّرت نسبة الضريبة في الدولة، فحُدّثت ضريبة أصناف الشركة إليها */
  'tenant.vat_changed': {
    tenantId: string;
    fromRate: number;
    toRate: number;
  };
  /** صُفّر حساب شركة (مالك المنصة): بقي صفها واشتراكها ومالكها فقط */
  'tenant.reset': {
    tenantId: string;
    companyName: string;
    actorName: string;
    ownerEmail: string;
    totalRows: number;
    archive: string;
  };
  'subscription.updated': TenantEvent & {
    action: 'renewed' | 'plan_changed' | 'status_changed' | 'cancelled';
    status: string;
    planName?: string | null;
    endDate?: Date | null;
  };
}

export type DomainEventName = keyof DomainEventMap;

@Injectable()
export class DomainEvents {
  constructor(private readonly emitter: EventEmitter2) {}

  /** يعلن الحدث ويعود فوراً: المستمعون يعملون بعده، وفشلهم لا يمسّ العملية */
  emit<K extends DomainEventName>(name: K, payload: DomainEventMap[K]): void {
    this.emitter.emit(name, payload);
  }
}

@Global()
@Module({
  providers: [DomainEvents],
  exports: [DomainEvents],
})
export class DomainEventsModule {}
