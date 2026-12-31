import {
  Column,
  CreateDateColumn,
  Entity,
  Index,
  JoinColumn,
  ManyToOne,
  PrimaryGeneratedColumn,
} from 'typeorm';
import { Tenant } from '../../tenants/entities/tenant.entity';

export type DebtKind = 'loan' | 'advance';

/** لماذا أُلغي تحصيل (قائمة ثابتة) */
export const DEBT_PAYMENT_CANCEL_REASONS = [
  'wrong_amount',
  'not_received',
  'duplicate',
  'other',
] as const;
export type DebtPaymentCancelReason =
  (typeof DEBT_PAYMENT_CANCEL_REASONS)[number];

/**
 * سداد قرض أو سلفة حُصّل من الموظف مباشرة خارج المسير، بقيده المحاسبي. الخطأ
 * يُلغى بسببه وقيد عكسي، ولا يُحذف.
 */
@Entity('employee_debt_payments')
@Index(['tenantId', 'debtId'])
@Index(['tenantId', 'employeeId', 'paidOn'])
export class EmployeeDebtPayment {
  @PrimaryGeneratedColumn('uuid')
  id!: string;

  @Column({ name: 'tenant_id', type: 'uuid' })
  tenantId!: string;

  @ManyToOne(() => Tenant, { onDelete: 'CASCADE' })
  @JoinColumn({ name: 'tenant_id' })
  tenant?: Tenant;

  @Column({ name: 'employee_id', type: 'uuid' })
  employeeId!: string;

  @Column({ type: 'varchar', length: 10 })
  kind!: DebtKind;

  /** القرض أو السلفة */
  @Column({ name: 'debt_id', type: 'uuid' })
  debtId!: string;

  @Column({ type: 'decimal', precision: 13, scale: 3 })
  amount!: number;

  /** cash أو bank_transfer */
  @Column({ name: 'payment_method', type: 'varchar', length: 20 })
  paymentMethod!: string;

  /** يوم دفعه الموظف (به القيد) */
  @Column({ name: 'paid_on', type: 'date' })
  paidOn!: string;

  @Column({ type: 'text', nullable: true })
  note?: string | null;

  @Column({ name: 'recorded_by_id', type: 'uuid', nullable: true })
  recordedById?: string | null;

  @Column({
    name: 'recorded_by_name',
    type: 'varchar',
    length: 150,
    nullable: true,
  })
  recordedByName?: string | null;

  @Column({ name: 'cancelled_at', type: 'timestamptz', nullable: true })
  cancelledAt?: Date | null;

  @Column({ name: 'cancelled_by_id', type: 'uuid', nullable: true })
  cancelledById?: string | null;

  @Column({
    name: 'cancel_reason',
    type: 'varchar',
    length: 20,
    nullable: true,
  })
  cancelReason?: DebtPaymentCancelReason | null;

  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' })
  createdAt!: Date;
}
