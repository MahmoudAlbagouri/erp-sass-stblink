import {
  Entity,
  PrimaryGeneratedColumn,
  Column,
  ManyToOne,
  JoinColumn,
  CreateDateColumn,
  UpdateDateColumn,
} from 'typeorm';
import type { MonthFraction, WageBase } from '../../../common/constants/labor';
import type { ServiceSpan } from '../utils/eos-calculator';
import type { PaidPayrollRef } from '../../../common/utils/payroll-payout.util';
import { PayoutMethod } from '../../../common/enums/payout.enums';
import { User } from '../../users/entities/user.entity';
import { Employee } from '../../employees/entities/employee.entity';
import { Tenant } from '../../tenants/entities/tenant.entity';

export enum EOSReason {
  RESIGNATION = 'استقالة',
  TERMINATION = 'فسخ عقد',
  CONTRACT_END = 'انتهاء عقد',
  RETIREMENT = 'تقاعد',
  OTHER = 'أخرى',
}

export interface EosCalculation {
  country: string;
  basis: WageBase | null;
  wage: number;
  /** المدة المصروف عنها: كل الخدمة، أو ما بعد آخر نهاية خدمة صُرفت */
  serviceYears: number;
  /** أول يوم فيها: بداية العقد، أو آخر يوم صُرف عنه قبلها */
  serviceFrom?: string;
  /** صُرفت له نهاية خدمة قبلها: خدمته كاملة (بها تُختار الشريحة) */
  totalServiceYears?: number;
  /** آخر يوم حُسبت له الخدمة: تاريخ الانتهاء، أو نهاية العقد إن سبقته */
  serviceUntil?: string;
  countedYears: number;
  /** المدة المصروف عنها تقويمياً (غائبة في السجلات الأقدم) */
  period?: ServiceSpan;
  /** شرائحها: السنوات في كل شريحة × ما تعطيه عن السنة = أشهر أجر ومبلغها */
  lines?: {
    fromYear: number;
    toYear: number | null;
    /** جزء من أجر الشهر عن كل سنة: [1, 2] نصف شهر */
    perYear: MonthFraction;
    years: number;
    months: number;
    amount: number;
  }[];
  /** المستحق قبل أثر السبب (بعد السقف) */
  gross?: number;
  /** أشهر الأجر المستحقة قبل أثر السبب */
  months: number;
  factor: number;
  note: string | null;
}

@Entity('end_of_service')
export class EndOfService {
  @PrimaryGeneratedColumn('uuid')
  id!: string;

  @ManyToOne(() => Employee, { onDelete: 'CASCADE' })
  @JoinColumn({ name: 'employee_id' })
  employee!: Employee;

  @Column({ name: 'employee_id' })
  employeeId!: string;

  // تاريخ انتهاء العلاقة العمالية الفعلي
  @Column({ type: 'date' })
  terminationDate!: Date;

  // سبب إنهاء الخدمة (يحدد نسبة الاستحقاق قانونياً)
  @Column({ type: 'enum', enum: EOSReason })
  reason!: EOSReason;

  // عدد سنوات الخدمة المحسوبة فعلياً
  @Column({ type: 'decimal', precision: 10, scale: 3 })
  serviceYears!: number;

  // ✅ مكافأة نهاية الخدمة فقط (بدون بدل إجازات)
  @Column({ type: 'decimal', precision: 13, scale: 3 })
  eosAmount!: number;

  /** ما حسبه قانون الدولة؛ يختلف عن المصروف إن عدّلته الإدارة (null = سجل قديم) */
  @Column({
    name: 'calculated_amount',
    type: 'decimal',
    precision: 13,
    scale: 3,
    nullable: true,
  })
  calculatedAmount!: number | null;

  /** كيف حُسبت وقتها: الدولة وأساس الأجر والمدة والأشهر وأثر السبب */
  @Column({ type: 'jsonb', nullable: true })
  calculation?: EosCalculation | null;

  // الأجر الذي حُسبت به المكافأة
  @Column({ type: 'decimal', precision: 13, scale: 3 })
  lastBasicSalary!: number;

  // ✅ تاريخ صرف المكافأة فعلياً (لربطه بمسير الرواتب)
  @Column({ type: 'date' })
  payoutDate!: Date;

  /** يُصرف مع مسير الرواتب، أو مباشرة في تاريخه (بقيده المحاسبي) */
  @Column({
    name: 'payout_method',
    type: 'varchar',
    length: 10,
    default: PayoutMethod.PAYROLL,
  })
  payoutMethod!: PayoutMethod;

  /** من أين دُفع الصرف المباشر: cash أو bank_transfer */
  @Column({
    name: 'payout_payment_method',
    type: 'varchar',
    length: 20,
    nullable: true,
  })
  payoutPaymentMethod?: string | null;

  /** المسير الذي صُرف معه (فارغ = لم يُصرف مع مسير) */
  @Column({ name: 'paid_payroll_id', type: 'uuid', nullable: true })
  paidPayrollId?: string | null;

  /** فاته مسير شهره: يدخل مسير هذا التاريخ أو ما بعده */
  @Column({ name: 'carried_to', type: 'date', nullable: true })
  carriedTo?: string | null;

  /** شهر المسير الذي صُرف معه، للعرض (ليس عموداً) */
  paidPayroll?: PaidPayrollRef | null;

  @Column({ name: 'is_disbursed', default: false })
  isDisbursed!: boolean;

  @Column({ name: 'disbursed_by_id', type: 'uuid', nullable: true })
  disbursedById?: string | null;

  @ManyToOne(() => User, { nullable: true, onDelete: 'SET NULL' })
  @JoinColumn({ name: 'disbursed_by_id' })
  disbursedBy?: User | null;

  @Column({ name: 'disbursed_at', type: 'timestamptz', nullable: true })
  disbursedAt?: Date | null;

  @Column({ type: 'text', nullable: true })
  notes?: string;

  @ManyToOne(() => Tenant, { onDelete: 'CASCADE' })
  @JoinColumn({ name: 'tenant_id' })
  tenant!: Tenant;

  @Column({ name: 'tenant_id' })
  tenantId!: string;

  @CreateDateColumn()
  createdAt!: Date;

  @UpdateDateColumn()
  updatedAt!: Date;
}
