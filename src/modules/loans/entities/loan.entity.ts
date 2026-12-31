// src/modules/loans/entities/loan.entity.ts
import {
  Entity,
  PrimaryGeneratedColumn,
  Column,
  ManyToOne,
  JoinColumn,
  CreateDateColumn,
} from 'typeorm';
import { PayoutMethod } from '../../../common/enums/payout.enums';
import { Employee } from '../../employees/entities/employee.entity';
import { User } from '../../users/entities/user.entity';

export enum LoanStatus {
  PENDING = 'pending',
  APPROVED = 'approved',
  REJECTED = 'rejected',
  COMPLETED = 'completed',
}

@Entity('loans')
export class Loan {
  @PrimaryGeneratedColumn('uuid')
  id!: string;

  @Column({ type: 'decimal', precision: 13, scale: 3 })
  totalAmount!: number;

  @Column()
  installmentsCount!: number; // عدد الأقساط الكلي

  @Column({ default: 0 }) // ✅ جديد: عدد الأقساط المسددة
  paidInstallments!: number;

  @Column({ type: 'decimal', precision: 13, scale: 3 })
  monthlyInstallment!: number; // قيمة القسط الشهري

  /** ما خُصم فعلاً من الرواتب (قسط لم يتسع له حد الخصم يُخصم جزء منه) */
  @Column({
    name: 'paid_amount',
    type: 'decimal',
    precision: 13,
    scale: 3,
    default: 0,
  })
  paidAmount!: number;

  /** مكافأة نهاية الخدمة المستحقة يوم الطلب (سقف القرض) — للمراجعة لاحقاً */
  @Column({
    name: 'eos_at_request',
    type: 'decimal',
    precision: 13,
    scale: 3,
    nullable: true,
  })
  eosAtRequest?: number | null;

  /** تجاوز السقف بإذن من يملك صلاحية التجاوز */
  @Column({ name: 'exceeds_eos', default: false })
  exceedsEos!: boolean;

  @Column({ type: 'text', nullable: true })
  reason?: string;

  @Column({ type: 'enum', enum: LoanStatus, default: LoanStatus.PENDING })
  status!: LoanStatus;

  @Column({ type: 'date' })
  startDate!: Date;

  /** متى اعتُمد. null = قبل حفظه */
  @Column({ type: 'timestamptz', nullable: true })
  approvedAt?: Date | null;

  /** كيف يُسدَّد: خصم من المسير، أو يُحصَّل من الموظف مباشرة خارجه */
  @Column({
    name: 'repayment_method',
    type: 'varchar',
    length: 10,
    default: PayoutMethod.PAYROLL,
  })
  repaymentMethod!: PayoutMethod;

  /** سُلّم مبلغه للموظف: لا يُخصم منه قسط قبله */
  @Column({ name: 'is_disbursed', default: false })
  isDisbursed!: boolean;

  @Column({ name: 'disbursed_by_id', type: 'uuid', nullable: true })
  disbursedById?: string | null;

  @ManyToOne(() => User, { nullable: true, onDelete: 'SET NULL' })
  @JoinColumn({ name: 'disbursed_by_id' })
  disbursedBy?: User | null;

  /** متى سُلّم (به يُقيَّد في المحاسبة) */
  @Column({ name: 'disbursed_at', type: 'timestamptz', nullable: true })
  disbursedAt?: Date | null;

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

  @Column({ name: 'employee_id' })
  employeeId!: string;

  @ManyToOne(() => Employee)
  @JoinColumn({ name: 'employee_id' })
  employee!: Employee;

  @Column({ name: 'tenant_id' })
  tenantId!: string;

  @CreateDateColumn()
  createdAt!: Date;
}
