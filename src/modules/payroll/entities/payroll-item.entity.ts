// src/modules/payroll/entities/payroll-item.entity.ts
import type { PayPiece } from '../utils/month-pay.util';
import type { OvertimeLine } from '../../attendance/utils/overtime';

/** سطر خصم إجازة في البند: نوعها ومدتها بلا أجر ومبلغها */
export interface LeaveDeductionLine {
  kind: string;
  name: string;
  /** أيام بلا أجر بأيام كاملة (يوم بنصف الأجر = نصف يوم) */
  days: number;
  amount: number;
}

/** يوم حضور كما دخل المسير */
export interface AttendanceDaySnapshot {
  date: string;
  status: string;
  /** من أول بصمة لآخرها */
  minutes: number;
  late: number;
  early: number;
  overtime: number;
  /** خروج أثناء الدوام (وضع الأزواج) */
  gap?: number;
  /** ما أعفاه إذن أو مأمورية معتمدة */
  excused?: number;
  /** الوردية يومها: بدايتها ونهايتها HH:mm (وفترتها الثانية إن وُجدت) */
  shift: string | null;
}
import {
  Entity,
  PrimaryGeneratedColumn,
  Column,
  ManyToOne,
  JoinColumn,
} from 'typeorm';
import { Employee } from '../../employees/entities/employee.entity';
import type {
  LevyLine,
  TaxCalculation,
} from '../../hr-settings/income-tax.util';
import type { InsuranceLine } from '../../hr-settings/insurance.util';
import { Payroll } from './payroll.entity';

/** سطر سداد في قسيمة: قرض أو سلفة، وما خُصم منه هذا الشهر */
export interface PayrollDebtLine {
  kind: 'loan' | 'advance';
  id: string;
  amount: number;
  /** ما بقي من المستحق هذا الشهر ورُحّل (حد الخصم) */
  deferred: number;
  /** رقم القسط وعدد الأقساط (القرض) */
  installment?: number;
  installments?: number;
  /** ما بقي عليه بعد هذا الخصم */
  remaining?: number;
}

/** سطر في القسيمة بعينه: مكافأة أو بدل إجازة أو نهاية خدمة أو خصم */
export interface PayrollPayLine {
  kind: 'bonus' | 'settlement' | 'eos' | 'deduction';
  id: string;
  label: string;
  amount: number;
  /** تاريخ استحقاقه */
  date: string;
  /** ما لم يتسع له الراتب من الخصم ورُحّل لشهر قادم */
  deferred?: number;
  /** نوع المكافأة أو الخصم من القائمة الثابتة (غيابه = غير مصنّف) */
  type?: string;
  /** صُرف مباشرة: يظهر في المستحق وفي «صُرف مسبقاً»، فلا يدخل الصافي */
  direct?: boolean;
  /** رقم القسط وعدد الأقساط (خصم مقسّط) */
  installment?: number;
  installments?: number;
}

@Entity('payroll_items')
export class PayrollItem {
  @PrimaryGeneratedColumn('uuid')
  id!: string;

  @Column({ name: 'payroll_id' })
  payrollId!: string;

  @ManyToOne(() => Payroll, { onDelete: 'CASCADE' })
  @JoinColumn({ name: 'payroll_id' })
  payroll!: Payroll;

  @Column({ name: 'employee_id' })
  employeeId!: string;

  @ManyToOne(() => Employee)
  @JoinColumn({ name: 'employee_id' })
  employee!: Employee;

  // ===================== المستحقات (Earnings) =====================
  @Column({ type: 'decimal', precision: 13, scale: 3, default: 0 })
  basicSalary!: number;

  @Column({
    name: 'housing_allowance',
    type: 'decimal',
    precision: 13,
    scale: 3,
    default: 0,
  })
  housingAllowance!: number;

  @Column({
    name: 'transport_allowance',
    type: 'decimal',
    precision: 13,
    scale: 3,
    default: 0,
  })
  transportAllowance!: number;

  @Column({
    name: 'other_allowances',
    type: 'decimal',
    precision: 13,
    scale: 3,
    default: 0,
  })
  otherAllowances!: number;

  @Column({ type: 'decimal', precision: 13, scale: 3, default: 0 })
  overtimeAmount!: number;

  // ✅ إجمالي المكافآت المستحقة هذا الشهر (مصروفة سلفاً + غير مصروفة)
  @Column({
    name: 'bonuses_amount',
    type: 'decimal',
    precision: 13,
    scale: 3,
    default: 0,
  })
  bonusesAmount!: number;

  // ✅ إجمالي التسويات/بدل الإجازات المستحقة هذا الشهر (مصروفة سلفاً + غير مصروفة)
  @Column({
    name: 'settlements_amount',
    type: 'decimal',
    precision: 13,
    scale: 3,
    default: 0,
  })
  settlementsAmount!: number;

  // ✅ إجمالي مكافآت نهاية الخدمة المستحقة هذا الشهر
  @Column({
    name: 'eos_amount',
    type: 'decimal',
    precision: 13,
    scale: 3,
    default: 0,
  })
  eosAmount!: number;

  // ===================== المدفوعات المسبقة (Prepaid — تُخصم لمنع الازدواجية) =====================
  @Column({
    name: 'prepaid_bonuses',
    type: 'decimal',
    precision: 13,
    scale: 3,
    default: 0,
  })
  prepaidBonuses!: number;

  @Column({
    name: 'prepaid_settlements',
    type: 'decimal',
    precision: 13,
    scale: 3,
    default: 0,
  })
  prepaidSettlements!: number;

  // محجوز لأنواع مستقبلية من البدلات/الصرف الاستثنائي المباشر (غير مُفعّل حالياً)
  @Column({
    name: 'prepaid_allowances',
    type: 'decimal',
    precision: 13,
    scale: 3,
    default: 0,
  })
  prepaidAllowances!: number;

  /** نهاية خدمة صُرفت مباشرة (تظهر وتُخصم من الصافي) */
  @Column({
    name: 'prepaid_eos',
    type: 'decimal',
    precision: 13,
    scale: 3,
    default: 0,
  })
  prepaidEos!: number;

  // ===================== الخصومات (Deductions) =====================
  /** وعاء التأمينات: أجر الاشتراك بقانون الدولة (ضمن حدّيه) */
  @Column({
    name: 'insurance_base',
    type: 'decimal',
    precision: 13,
    scale: 3,
    default: 0,
  })
  insuranceBase!: number;

  /** حصة الموظف في التأمينات (تُخصم من الصافي) */
  @Column({
    name: 'insurance_deduction',
    type: 'decimal',
    precision: 13,
    scale: 3,
    default: 0,
  })
  insuranceDeduction!: number;

  /** حصة المنشأة (مصروف عليها، لا تمسّ الصافي) */
  @Column({
    name: 'insurance_employer',
    type: 'decimal',
    precision: 13,
    scale: 3,
    default: 0,
  })
  insuranceEmployer!: number;

  /**
   * فروع التأمين وقت المسير (وعاؤها ونسبتها وحصتاها): النسب تتغير بالقانون،
   * والقسيمة تُقرأ كما كانت يومها
   */
  @Column({ name: 'insurance_lines', type: 'jsonb', nullable: true })
  insuranceLines?: InsuranceLine[] | null;

  /** ضريبة الدخل المخصومة (سالبة في ديسمبر: رد ما زاد خصمه في السنة) */
  @Column({
    name: 'income_tax',
    type: 'decimal',
    precision: 13,
    scale: 3,
    default: 0,
  })
  incomeTax!: number;

  /** كيف حُسبت: منها وعاء الشهور التالية، والقسيمة تُقرأ كما كانت يومها */
  @Column({ name: 'income_tax_calc', type: 'jsonb', nullable: true })
  incomeTaxCalc?: TaxCalculation | null;

  /** استقطاعات قانونية صغيرة (صندوق الشهداء)، ومجموعها */
  @Column({ name: 'levy_lines', type: 'jsonb', nullable: true })
  levyLines?: LevyLine[] | null;

  @Column({
    name: 'levies_deduction',
    type: 'decimal',
    precision: 13,
    scale: 3,
    default: 0,
  })
  leviesDeduction!: number;

  /** أقساط وسلف لم يتسع لها حد الخصم فرُحّلت لمسير قادم */
  @Column({
    name: 'deferred_debt',
    type: 'decimal',
    precision: 13,
    scale: 3,
    default: 0,
  })
  deferredDebt!: number;

  /** ما خُصم من الأقساط فوق الحد الشهري (الشركة اختارت خصمه كاملاً) */
  @Column({
    name: 'debt_over_limit',
    type: 'decimal',
    precision: 13,
    scale: 3,
    default: 0,
  })
  debtOverLimit!: number;

  @Column({
    name: 'loan_deduction',
    type: 'decimal',
    precision: 13,
    scale: 3,
    default: 0,
  })
  loanDeduction!: number;

  @Column({
    name: 'advance_deduction',
    type: 'decimal',
    precision: 13,
    scale: 3,
    default: 0,
  })
  advanceDeduction!: number;

  @Column({
    name: 'unpaid_leave_deduction',
    type: 'decimal',
    precision: 13,
    scale: 3,
    default: 0,
  })
  unpaidLeaveDeduction!: number;

  @Column({
    name: 'other_deductions',
    type: 'decimal',
    precision: 13,
    scale: 3,
    default: 0,
  })
  otherDeductions!: number;

  // ===================== من الحضور (حسب سياسة الحضور للشركة) =====================
  /** أيام الغياب في الشهر (أيام عمل بلا بصمة ولا إجازة) */
  @Column({ name: 'absence_days', type: 'int', default: 0 })
  absenceDays!: number;

  @Column({
    name: 'absence_deduction',
    type: 'decimal',
    precision: 13,
    scale: 3,
    default: 0,
  })
  absenceDeduction!: number;

  /**
   * أيام بصمة واحدة احتُسبت في الغياب (سياسة الشركة: غياب أو نصف يوم)؛ خصمها
   * داخل absenceDeduction.
   */
  @Column({ name: 'incomplete_days', type: 'int', default: 0 })
  incompleteDays!: number;

  /** دقائق التأخير والانصراف المبكر والخروج أثناء الدوام (بعد فترة السماح) */
  @Column({ name: 'late_minutes', type: 'int', default: 0 })
  lateMinutes!: number;

  @Column({
    name: 'late_deduction',
    type: 'decimal',
    precision: 13,
    scale: 3,
    default: 0,
  })
  lateDeduction!: number;

  /** دقائق العمل الإضافي (أجرها في overtimeAmount) */
  @Column({ name: 'overtime_minutes', type: 'int', default: 0 })
  overtimeMinutes!: number;

  /**
   * الإضافي بنوعه كما سُعِّر وقت المسير: الدقائق والنسبة والمبلغ لكل نوع
   * (يوم عمل، ليل، راحة، عطلة) — يبقى ولو تغيّر القانون أو الإعداد بعده.
   */
  @Column({ name: 'overtime_lines', type: 'jsonb', nullable: true })
  overtimeLines?: OvertimeLine[] | null;

  /**
   * خصم الإجازات بنوعها كما حُسب وقت المسير (بدون راتب، المرضية بشرائحها…):
   * أيام بلا أجر بأيام كاملة ومبلغها — مجموعها `unpaidLeaveDeduction`.
   */
  @Column({ name: 'leave_lines', type: 'jsonb', nullable: true })
  leaveLines?: LeaveDeductionLine[] | null;

  /**
   * حضور كل يوم كما حُسب به المسير (الحالة والدقائق والوردية يومها): يبقى ولو
   * تغيّرت الوردية أو العطلات بعده. لا يُقرأ مع البنود (select: false).
   */
  @Column({
    name: 'attendance_days',
    type: 'jsonb',
    nullable: true,
    select: false,
  })
  attendanceDays?: AttendanceDaySnapshot[] | null;

  /** ما خُصم من كل قرض وسلفة بالتفصيل: به يُرقَّم السداد عند تأكيد الصرف */
  @Column({ type: 'jsonb', nullable: true })
  breakdown?: PayrollDebtLine[] | null;

  /**
   * كل مكافأة وبدل إجازة ونهاية خدمة وخصم في القسيمة بعينه: للعرض مفصّلاً، وبه
   * يُعلَّم كل منها مصروفاً مع هذا المسير. فارغ = مسير أقدم من هذا الحقل.
   */
  @Column({ name: 'pay_lines', type: 'jsonb', nullable: true })
  payLines?: PayrollPayLine[] | null;

  // ===================== الصافي =====================
  /** أول يوم وآخر يوم صُرف عنهما في الشهر (التحاق أو نهاية خدمة خلاله) */
  @Column({ name: 'paid_from', type: 'date', nullable: true })
  paidFrom?: string | null;

  @Column({ name: 'paid_to', type: 'date', nullable: true })
  paidTo?: string | null;

  /** عدد الأيام المصروف عنها */
  @Column({ name: 'paid_days', type: 'int', nullable: true })
  paidDays?: number | null;

  /**
   * أجزاء الشهر براتب كل فترة من سجل الراتب (حين لا يكون شهراً كاملاً براتب
   * واحد): من، إلى، الأيام، الراتب الشهري، وما يخصها
   */
  @Column({ name: 'salary_pieces', type: 'jsonb', nullable: true })
  salaryPieces?: PayPiece[] | null;

  @Column({ type: 'decimal', precision: 13, scale: 3 })
  netSalary!: number;

  @Column({ type: 'text', nullable: true })
  notes?: string;
}
