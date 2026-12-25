// src/modules/salaries/entities/salary.entity.ts
import { Employee } from '../../employees/entities/employee.entity';
import {
  Entity,
  PrimaryGeneratedColumn,
  Column,
  CreateDateColumn,
  UpdateDateColumn,
  ManyToOne,
  JoinColumn,
} from 'typeorm';
import { PaymentMethodEnum } from '../../../common/enums/salary.enums';
import type { TaxCategory } from '../../hr-settings/income-tax.util';

/** رصيد ضريبي أول المدة: شركة بدأت النظام في منتصف السنة */
export interface TaxOpening {
  year: number;
  /** أيام خدمته في السنة قبل النظام (30 للشهر) */
  days: number;
  /** وعاؤه فيها بعد حصة التأمينات */
  base: number;
  /** ما خُصم منه */
  tax: number;
}

@Entity('salaries')
export class Salary {
  @PrimaryGeneratedColumn('uuid')
  id!: string;

  @Column({ name: 'employee_id' })
  employeeId!: string;

  @Column({ type: 'decimal', precision: 13, scale: 3, default: 0 })
  basicSalary!: number;

  @Column({ type: 'decimal', precision: 13, scale: 3, default: 0 })
  housingAllowance!: number;

  @Column({ type: 'decimal', precision: 13, scale: 3, default: 0 })
  transportAllowance!: number;

  @Column({ type: 'decimal', precision: 13, scale: 3, default: 0 })
  otherAllowances!: number;

  @Column({ type: 'decimal', precision: 13, scale: 3 })
  totalSalary!: number;

  /** خاضع للتأمينات الاجتماعية (تُحسب حصته بقانون دولة الشركة) */
  @Column({ name: 'insurance_enrolled', default: true })
  insuranceEnrolled!: boolean;

  /** نسبة خاصة بهذا الموظف بدل نسبة جنسيته في الإعدادات (%) */
  @Column({
    name: 'insurance_employee_rate',
    type: 'decimal',
    precision: 6,
    scale: 3,
    nullable: true,
  })
  insuranceEmployeeRate?: number | null;

  @Column({
    name: 'insurance_employer_rate',
    type: 'decimal',
    precision: 6,
    scale: 3,
    nullable: true,
  })
  insuranceEmployerRate?: number | null;

  /** نظامه في تأمينات دولته (قديم/جديد)؛ فارغ = نظام الدولة الافتراضي */
  @Column({
    name: 'insurance_cohort',
    type: 'varchar',
    length: 20,
    nullable: true,
  })
  insuranceCohort?: string | null;

  /** أجر الاشتراك المسجّل إن اختلف عن راتبه (فارغ = يُحسب من الراتب) */
  @Column({
    name: 'insurance_wage',
    type: 'decimal',
    precision: 13,
    scale: 3,
    nullable: true,
  })
  insuranceWage?: number | null;

  /** معاملته في ضريبة الدخل: جهته الأصلية، ذو إعاقة، جهة غير أصلية، أو معفى */
  @Column({
    name: 'tax_category',
    type: 'varchar',
    length: 12,
    default: 'main',
  })
  taxCategory!: TaxCategory;

  /** ما يدفعه شهرياً في تأمين خاص (حياة، صحي، صندوق): يُطرح من وعاء الضريبة */
  @Column({
    name: 'tax_private_insurance',
    type: 'decimal',
    precision: 13,
    scale: 3,
    nullable: true,
  })
  taxPrivateInsurance?: number | null;

  /** ما مضى من سنته الضريبية قبل النظام (أيام، وعاء، وضريبة خُصمت) */
  @Column({ name: 'tax_opening', type: 'jsonb', nullable: true })
  taxOpening?: TaxOpening | null;

  // ✅ طريقة الدفع (نقدي / بنكي)
  @Column({
    type: 'enum',
    enum: PaymentMethodEnum,
    default: PaymentMethodEnum.CASH,
  })
  paymentMethod!: PaymentMethodEnum;

  // ✅ الآيبان: مطلوب فقط عند الدفع البنكي (يُصفَّر عند CASH)
  @Column({ type: 'varchar', length: 34, nullable: true })
  iban?: string | null;

  /** رمز توجيه بنك الموظف أو وكيله (الإمارات، 9 أرقام): لملف حماية الأجور */
  @Column({
    name: 'bank_routing_code',
    type: 'varchar',
    length: 9,
    nullable: true,
  })
  bankRoutingCode?: string | null;

  @ManyToOne(() => Employee, (employee) => employee.id) // أو employee.salaries إذا عرفتها في Employee
  @JoinColumn({ name: 'employee_id' })
  employee?: Employee;

  @Column({ name: 'tenant_id' })
  tenantId!: string;

  @CreateDateColumn()
  createdAt!: Date;

  @UpdateDateColumn()
  updatedAt!: Date;
}
