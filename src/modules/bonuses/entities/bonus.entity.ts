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
import type { PaidPayrollRef } from '../../../common/utils/payroll-payout.util';
import type { BonusType } from '../../../common/constants/pay-types';
import { PayoutMethod } from '../../../common/enums/payout.enums';
import { Employee } from '../../employees/entities/employee.entity';
import { Tenant } from '../../tenants/entities/tenant.entity';
import { User } from '../../users/entities/user.entity';

// ✅ تعريف حالات المكافأة
export enum BonusStatus {
  PENDING = 'pending', // معلقة
  APPROVED = 'approved', // موافق عليها
  REJECTED = 'rejected', // مرفوضة
  PAID = 'paid', // تم الصرف (اختياري للمستقبل)
}

@Entity('bonuses')
@Index('IDX_BONUS_BATCH', ['batchId', 'employeeId'], {
  unique: true,
  where: '"batch_id" IS NOT NULL',
})
export class Bonus {
  @PrimaryGeneratedColumn('uuid')
  id!: string;

  @ManyToOne(() => Employee, { onDelete: 'CASCADE' })
  @JoinColumn({ name: 'employee_id' })
  employee!: Employee;

  @Column({ name: 'employee_id' })
  employeeId!: string;

  @Column({ type: 'decimal', precision: 13, scale: 3 })
  amount!: number;

  // ✅ هذا التاريخ هو الذي يحدد انتماء المكافأة لمسير رواتب معين
  @Column({ type: 'date' })
  payoutDate!: Date;

  @Column({ type: 'text', nullable: true })
  notes?: string;

  /** نوعها: أداء، مبيعات، عيد… (فارغ = غير مصنّف) */
  @Column({ type: 'varchar', length: 20, nullable: true })
  type?: BonusType | null;

  /** التسجيل الجماعي الذي أنشأه (فارغ = سُجّل وحده) */
  @Column({ name: 'batch_id', type: 'uuid', nullable: true })
  batchId?: string | null;

  // ✅ حقل الحالة مع قيمة افتراضية "معلقة"
  @Column({
    type: 'enum',
    enum: BonusStatus,
    default: BonusStatus.PENDING,
  })
  status!: BonusStatus;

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

  // ===== حقول الصرف الاستثنائي المباشر (Off-Cycle Disbursement) =====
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

  @Column({ name: 'disbursed_by_id', nullable: true })
  disbursedById?: string;

  @ManyToOne(() => User, { nullable: true, onDelete: 'SET NULL' })
  @JoinColumn({ name: 'disbursed_by_id' })
  disbursedBy?: User;

  @Column({ name: 'disbursed_at', type: 'timestamptz', nullable: true })
  disbursedAt?: Date;
  // ====================================================================

  /** أُلغي بعد اعتماده (الرفض قبل الاعتماد لا يضعه) */
  @Column({ name: 'cancelled_at', type: 'timestamptz', nullable: true })
  cancelledAt?: Date | null;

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
