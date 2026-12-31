import {
  Entity,
  PrimaryGeneratedColumn,
  Column,
  CreateDateColumn,
  ManyToOne,
  JoinColumn,
} from 'typeorm';
import { PayoutMethod } from '../../../common/enums/payout.enums';
import { Employee } from '../../employees/entities/employee.entity';
import { User } from '../../users/entities/user.entity';

export enum AdvanceStatus {
  PENDING = 'pending',
  APPROVED = 'approved',
  REJECTED = 'rejected',
  PAID = 'paid',
}

@Entity('advances')
export class Advance {
  @PrimaryGeneratedColumn('uuid')
  id!: string;

  @Column({ type: 'decimal', precision: 13, scale: 3 })
  amount!: number;

  @Column({ type: 'text', nullable: true })
  reason!: string;

  @Column({ type: 'enum', enum: AdvanceStatus, default: AdvanceStatus.PENDING })
  status!: AdvanceStatus;

  // تاريخ السداد المتوقع (يحدد شهر الخصم)
  @Column({ type: 'date' })
  repaymentDate!: Date;

  /** ما خُصم من رواتبه حتى الآن: حد الخصم الشهري قد يقسّمها على أكثر من مسير */
  @Column({
    name: 'repaid_amount',
    type: 'decimal',
    precision: 13,
    scale: 3,
    default: 0,
  })
  repaidAmount!: number;

  /** باقيها رُحّل لمسير شهر هذا التاريخ أو ما بعده (بعد مسير لم يتسع لها) */
  @Column({ name: 'carried_to', type: 'date', nullable: true })
  carriedTo?: string | null;

  /** كيف يُسدَّد: خصم من المسير، أو يُحصَّل من الموظف مباشرة خارجه */
  @Column({
    name: 'repayment_method',
    type: 'varchar',
    length: 10,
    default: PayoutMethod.PAYROLL,
  })
  repaymentMethod!: PayoutMethod;

  @Column({ name: 'employee_id' })
  employeeId!: string;

  @ManyToOne(() => Employee)
  @JoinColumn({ name: 'employee_id' })
  employee!: Employee;

  // ===== حقول الصرف الاستثنائي المباشر (Off-Cycle Disbursement) =====
  // ✅ تسجل أن مبلغ السلفة تم تسليمه للموظف فعلياً خارج دورة المسير
  // (مثلاً نقداً أو تحويل مباشر). هذا لا يغيّر خصم السداد الشهري في
  // المسير — السلفة تُخصم دائماً من الراتب حسب repaymentDate بغض
  // النظر عن طريقة صرفها، فهي بطبيعتها مبلغ مُقرَض يُسدَّد لاحقاً.
  @Column({ name: 'is_disbursed', default: false })
  isDisbursed!: boolean;

  @Column({ name: 'disbursed_by_id', nullable: true })
  disbursedById?: string;

  @ManyToOne(() => User, { nullable: true, onDelete: 'SET NULL' })
  @JoinColumn({ name: 'disbursed_by_id' })
  disbursedBy?: User;

  @Column({ name: 'disbursed_at', type: 'timestamptz', nullable: true })
  disbursedAt?: Date;
  /** من أين سُلّم مبلغه: cash أو bank_transfer */
  @Column({
    name: 'payout_payment_method',
    type: 'varchar',
    length: 20,
    nullable: true,
  })
  payoutPaymentMethod?: string | null;

  /** أُلغي بعد اعتماده (الرفض قبل الاعتماد لا يضعه) */
  @Column({ name: 'cancelled_at', type: 'timestamptz', nullable: true })
  cancelledAt?: Date | null;

  /** كيف أعاد الموظف المبلغ حين أُلغي بعد تسليمه: cash أو bank_transfer */
  @Column({
    name: 'refund_method',
    type: 'varchar',
    length: 20,
    nullable: true,
  })
  refundMethod?: string | null;

  /**
   * متى اعتُمدت. فارغ = قبل حفظه: تُخصم في موعدها ولو لم يُسجَّل تسليمها، كما
   * كانت (انظر isHandedOver)
   */
  @Column({ name: 'approved_at', type: 'timestamptz', nullable: true })
  approvedAt?: Date | null;

  @Column({ name: 'tenant_id' })
  tenantId!: string;

  @CreateDateColumn()
  createdAt!: Date;
}
