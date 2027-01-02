import {
  Entity,
  PrimaryGeneratedColumn,
  Column,
  Index,
  ManyToOne,
  JoinColumn,
  CreateDateColumn,
  UpdateDateColumn,
} from 'typeorm';
import type { DeductionType } from '../../../common/constants/pay-types';
import { PayoutMethod } from '../../../common/enums/payout.enums';
import { User } from '../../users/entities/user.entity';
import { Employee } from '../../employees/entities/employee.entity';
import { Tenant } from '../../tenants/entities/tenant.entity';

// ✅ تعريف حالات الخصم
export enum DeductionStatus {
  PENDING = 'pending', // معلق (لم يبدأ بعد)
  ACTIVE = 'active', // نشط (يتم خصمه حالياً)
  COMPLETED = 'completed', // مكتمل (تم سداد كل الأقساط)
  CANCELLED = 'cancelled', // ملغي
}

@Entity('deductions')
@Index('IDX_DEDUCTION_BATCH', ['batchId', 'employeeId'], {
  unique: true,
  where: '"batch_id" IS NOT NULL',
})
export class Deduction {
  @PrimaryGeneratedColumn('uuid')
  id!: string;

  @ManyToOne(() => Employee, { onDelete: 'CASCADE' })
  @JoinColumn({ name: 'employee_id' })
  employee!: Employee;

  @Column({ name: 'employee_id' })
  employeeId!: string;

  // اسم أو نوع الخصم (مثال: خصم تأخير، غرامة، استقطاع تأمين)
  @Column({ length: 255 })
  name!: string;

  /** نوعه: جزاء، تلفيات، عجز عهدة… (فارغ = غير مصنّف) */
  @Column({ type: 'varchar', length: 20, nullable: true })
  type?: DeductionType | null;

  /** التسجيل الجماعي الذي أنشأه (فارغ = سُجّل وحده) */
  @Column({ name: 'batch_id', type: 'uuid', nullable: true })
  batchId?: string | null;

  // إجمالي مبلغ الخصم
  @Column({ type: 'decimal', precision: 13, scale: 3 })
  totalAmount!: number;

  // ✅ تاريخ بدء تطبيق الخصم في المسير
  @Column({ type: 'date' })
  startDate!: Date;

  // ✅ عدد الدفعات (1 = دفعة واحدة، >1 = تقسيط شهري)
  @Column({ default: 1 })
  installmentsCount!: number;

  // المبلغ المستقطع شهرياً (محسوب تلقائياً عند الإنشاء)
  @Column({ type: 'decimal', precision: 13, scale: 3 })
  monthlyAmount!: number;

  // عدد الدفعات التي تم صرفها فعلياً حتى الآن
  @Column({ default: 0 })
  paidInstallments!: number;

  /** ما خُصم فعلاً: منه المتبقي. راتب لم يتسع لدفعة كاملة يُخصم منه ما اتسع */
  @Column({
    name: 'paid_amount',
    type: 'decimal',
    precision: 13,
    scale: 3,
    default: 0,
  })
  paidAmount!: number;

  // ✅ حقل الحالة
  @Column({
    type: 'enum',
    enum: DeductionStatus,
    default: DeductionStatus.PENDING,
  })
  status!: DeductionStatus;

  /** يُخصم من مسير الرواتب، أو يُحصَّل من الموظف مباشرة في تاريخه (بقيده) */
  @Column({
    name: 'payout_method',
    type: 'varchar',
    length: 10,
    default: PayoutMethod.PAYROLL,
  })
  payoutMethod!: PayoutMethod;

  /** كيف حُصّل مباشرة: cash أو bank_transfer */
  @Column({
    name: 'payout_payment_method',
    type: 'varchar',
    length: 20,
    nullable: true,
  })
  payoutPaymentMethod?: string | null;

  @Column({ name: 'is_disbursed', default: false })
  isDisbursed!: boolean;

  @Column({ name: 'disbursed_by_id', type: 'uuid', nullable: true })
  disbursedById?: string | null;

  @ManyToOne(() => User, { nullable: true, onDelete: 'SET NULL' })
  @JoinColumn({ name: 'disbursed_by_id' })
  disbursedBy?: User | null;

  @Column({ name: 'disbursed_at', type: 'timestamptz', nullable: true })
  disbursedAt?: Date | null;

  /** أُلغي بعد اعتماده (الرفض قبل الاعتماد لا يضعه) */
  @Column({ name: 'cancelled_at', type: 'timestamptz', nullable: true })
  cancelledAt?: Date | null;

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
