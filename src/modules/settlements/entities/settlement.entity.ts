import {
  Entity,
  PrimaryGeneratedColumn,
  Column,
  ManyToOne,
  JoinColumn,
  CreateDateColumn,
} from 'typeorm';
import type { PaidPayrollRef } from '../../../common/utils/payroll-payout.util';
import { PayoutMethod } from '../../../common/enums/payout.enums';
import type { SettlementPayoutStatus } from '../settlement-payout-status';
import type { SettlementStatementData } from '../settlement-statement';
import { Employee } from '../../employees/entities/employee.entity';
import { User } from '../../users/entities/user.entity';
import { decimalTransformer } from '../../../common/utils/decimal.transformer';

export enum SettlementType {
  FULL = 'FULL',
  PARTIAL = 'PARTIAL',
}

/** أيام فترة راتب واحدة في تسوية، بمبلغها */
export interface SettlementPayPeriod {
  /** أول يوم اكتُسبت فيه أيام هذه الفترة، وآخر يوم */
  from: string;
  to: string;
  monthlySalary: number;
  days: number;
  amount: number;
}

@Entity('settlements')
export class Settlement {
  @PrimaryGeneratedColumn('uuid')
  id!: string;

  @Column({ name: 'employee_id' })
  employeeId!: string;

  @ManyToOne(() => Employee, { onDelete: 'CASCADE' })
  @JoinColumn({ name: 'employee_id' })
  employee!: Employee;

  /** كاملة: كل ما استُحق حتى يومها، ويبدأ بعدها عدّ جديد · جزئية: أيام من المتاح */
  @Column({ name: 'settlement_type', type: 'varchar', length: 10 })
  settlementType!: SettlementType;

  /** بداية المدة التي حُسبت أيامها (فارغ = تسوية أقدم من هذا الحقل) */
  @Column({ name: 'paid_from', type: 'date', nullable: true })
  paidFrom?: string | null;

  /** آخر يوم حُسبت أيامه. التسوية الكاملة التالية تبدأ منه */
  @Column({ name: 'paid_until', type: 'date', nullable: true })
  paidUntil?: string | null;

  /** إجازات معتمدة تبدأ بعدها خُصمت من مبلغها: محجوزة لها فلا تُخصم مرتين */
  @Column({ name: 'reserved_leave_days', type: 'int', default: 0 })
  reservedLeaveDays!: number;

  /** الأيام المدفوعة بكسورها (قبل 14 ديسمبر 2026 كانت تُقرَّب لأعلى) */
  @Column({
    name: 'unused_leave_days',
    type: 'decimal',
    precision: 10,
    scale: 3,
    transformer: decimalTransformer,
  })
  unusedLeaveDays!: number;

  /** متوسط أجر اليوم المدفوع (المبلغ ÷ الأيام): أيام بأكثر من راتب تختلف أجورها */
  @Column({ name: 'daily_rate', type: 'decimal', precision: 13, scale: 3 })
  dailyRate!: number;

  /** المبلغ: كل يوم براتب الفترة التي اكتُسب فيها (سجل الراتب) */
  @Column({ name: 'total_amount', type: 'decimal', precision: 13, scale: 3 })
  totalAmount!: number;

  /**
   * كيف سُعِّر وقتها: أيام كل فترة راتب ومبلغها، منسوخة على التسوية فلا يغيّرها
   * تعديل السجل بعدها. فارغ في التسويات قبل 16 ديسمبر 2026 (بآخر راتب).
   */
  @Column({ name: 'pay_periods', type: 'jsonb', nullable: true })
  payPeriods?: SettlementPayPeriod[] | null;

  /**
   * كشفها وقت تأكيدها: سنواتها، والراتب وبدل الإجازة بتواريخ تغيّرهما. فارغ في
   * التسويات قبل 28 ديسمبر 2026.
   */
  @Column({ type: 'jsonb', nullable: true, select: false })
  statement?: SettlementStatementData | null;

  /** تاريخ إتمام التسوية */
  @Column({ name: 'settlement_date', type: 'date' })
  settlementDate!: Date;

  @Column({ type: 'text', nullable: true })
  notes?: string;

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

  /** تاريخ الصرف المباشر (فارغ = تاريخ التسوية) */
  @Column({ name: 'payout_date', type: 'date', nullable: true })
  payoutDate?: string | null;

  // ✅ حقول الصرف الجديدة
  /** المسير الذي صُرف معه (فارغ = لم يُصرف مع مسير) */
  @Column({ name: 'paid_payroll_id', type: 'uuid', nullable: true })
  paidPayrollId?: string | null;

  /** فاته مسير شهره: يدخل مسير هذا التاريخ أو ما بعده */
  @Column({ name: 'carried_to', type: 'date', nullable: true })
  carriedTo?: string | null;

  /** شهر المسير الذي صُرف معه، للعرض (ليس عموداً) */
  paidPayroll?: PaidPayrollRef | null;

  /** حالة الصرف، للعرض (ليست عموداً) */
  payoutStatus?: SettlementPayoutStatus;

  /** شهر المسير الذي ستُصرف معه، للعرض (ليس عموداً) */
  duePayroll?: { month: number; year: number } | null;

  @Column({ name: 'is_disbursed', default: false })
  isDisbursed!: boolean;

  @Column({ name: 'disbursed_by_id', nullable: true })
  disbursedById?: string;

  @ManyToOne(() => User, { nullable: true, onDelete: 'SET NULL' })
  @JoinColumn({ name: 'disbursed_by_id' })
  disbursedBy?: User;

  @Column({ name: 'disbursed_at', type: 'timestamptz', nullable: true })
  disbursedAt?: Date;

  @Column({ name: 'tenant_id' })
  tenantId!: string;

  @CreateDateColumn({ name: 'created_at' })
  createdAt!: Date;
}
