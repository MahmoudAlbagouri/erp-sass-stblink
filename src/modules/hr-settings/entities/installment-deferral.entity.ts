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

export type InstallmentKind = 'loan' | 'advance' | 'deduction';

/** لماذا أُجّل القسط (قائمة ثابتة) */
export const DEFERRAL_REASONS = [
  'hardship',
  'medical',
  'unpaid_leave',
  'low_salary',
  'employee_request',
  'other',
] as const;
export type DeferralReason = (typeof DEFERRAL_REASONS)[number];

export const DEFERRAL_REASON_LABEL: Record<DeferralReason, string> = {
  hardship: 'ظرف مالي',
  medical: 'ظرف صحي',
  unpaid_leave: 'إجازة بلا راتب',
  low_salary: 'صافي الشهر منخفض',
  employee_request: 'طلب الموظف',
  other: 'سبب آخر',
};

/**
 * تأجيل قسط شهر بعينه: لا يُخصم في مسير ذلك الشهر، ويبقى المتبقي كما هو فيمتد
 * السداد. التراجع يُسجَّل ولا يُحذف.
 */
@Entity('installment_deferrals')
@Index('IDX_DEFERRAL_SOURCE_MONTH', ['sourceId', 'month'], {
  unique: true,
  where: '"cancelled_at" IS NULL',
})
@Index('IDX_DEFERRAL_EMPLOYEE', ['tenantId', 'employeeId', 'month'])
export class InstallmentDeferral {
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
  kind!: InstallmentKind;

  /** القرض أو السلفة أو الخصم */
  @Column({ name: 'source_id', type: 'uuid' })
  sourceId!: string;

  /** شهر المسير المؤجَّل قسطه (YYYY-MM) */
  @Column({ type: 'varchar', length: 7 })
  month!: string;

  /** القسط الذي كان مستحقاً يوم التأجيل */
  @Column({ type: 'decimal', precision: 13, scale: 3 })
  amount!: number;

  @Column({ type: 'varchar', length: 20 })
  reason!: DeferralReason;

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

  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' })
  createdAt!: Date;
}
