// src/modules/payroll/entities/payroll-item.entity.ts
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

  /** دقائق التأخير والانصراف المبكر (بعد فترة السماح) */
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

  /** ما خُصم من كل قرض وسلفة بالتفصيل: به يُرقَّم السداد عند تأكيد الصرف */
  @Column({ type: 'jsonb', nullable: true })
  breakdown?: PayrollDebtLine[] | null;

  // ===================== الصافي =====================
  @Column({ type: 'decimal', precision: 13, scale: 3 })
  netSalary!: number;

  @Column({ type: 'text', nullable: true })
  notes?: string;
}
