import {
  Column,
  Entity,
  JoinColumn,
  OneToOne,
  PrimaryColumn,
  UpdateDateColumn,
} from 'typeorm';
import { Tenant } from '../../tenants/entities/tenant.entity';

/**
 * دورة الاعتماد: single = قرار واحد يكفي (المدير في الهيكل أو صاحب الصلاحية)،
 * sequential = المدير أولاً ثم صاحب الصلاحية.
 */
export const APPROVAL_MODES = ['single', 'sequential'] as const;
export type ApprovalMode = (typeof APPROVAL_MODES)[number];

const rate = { type: 'decimal', precision: 5, scale: 2 } as const;
const money = {
  type: 'decimal',
  precision: 13,
  scale: 3,
  nullable: true,
} as const;

/** إعدادات الموارد البشرية لشركة (سطر واحد؛ غيابه = الافتراضيات) */
@Entity('hr_settings')
export class HrSettings {
  @PrimaryColumn({ type: 'uuid' })
  tenantId!: string;

  @OneToOne(() => Tenant, { onDelete: 'CASCADE' })
  @JoinColumn({ name: 'tenantId' })
  tenant?: Tenant;

  // ─── التأمينات الاجتماعية ───
  /** فارغ = حسب الدولة (مفعّلة للشركات المسجّلة في السعودية) */
  @Column({ type: 'boolean', nullable: true })
  insuranceEnabled!: boolean | null;

  /** حصة الموظف السعودي % من (الأساسي + السكن) */
  @Column({ ...rate, default: () => '9.75' })
  saudiEmployeeRate!: number;

  @Column({ ...rate, default: () => '11.75' })
  saudiEmployerRate!: number;

  /** حصة غير السعودي: على المنشأة وحدها (أخطار مهنية) */
  @Column({ ...rate, default: 0 })
  nonSaudiEmployeeRate!: number;

  @Column({ ...rate, default: 2 })
  nonSaudiEmployerRate!: number;

  /** أقل وعاء تُحسب عليه التأمينات (فارغ = بلا حد) */
  @Column({ ...money })
  insuranceMinBase!: number | null;

  /** أقصى وعاء (فارغ = بلا حد) */
  @Column({ ...money })
  insuranceMaxBase!: number | null;

  // ─── السلف والقروض ───
  /** أقصى ما يُخصم شهرياً للسلف والقروض معاً % من إجمالي الراتب */
  @Column({ type: 'decimal', precision: 5, scale: 2, default: 25 })
  debtDeductionPercent!: number;

  /** القرض لا يتجاوز مكافأة نهاية الخدمة المستحقة (إلا بصلاحية التجاوز) */
  @Column({ default: true })
  loanEosLimit!: boolean;

  // ─── الطلبات ───
  /** بعد كم يوم من الالتحاق يقدّم الموظف طلباته */
  @Column({ type: 'int', default: 5 })
  requestEligibilityDays!: number;

  @Column({ type: 'varchar', length: 12, default: 'single' })
  approvalMode!: ApprovalMode;

  /** كم مستوى من المديرين يسبق صاحب الصلاحية (في sequential) */
  @Column({ type: 'int', default: 1 })
  approvalLevels!: number;

  // ─── الحضور والتدقيق ───
  /** إشعار المدير المباشر وشؤون الموظفين بمن تأخر أو لم يحضر */
  @Column({ default: true })
  notifyLate!: boolean;

  /** كم شهراً يبقى سجل التدقيق */
  @Column({ type: 'int', default: 24 })
  auditRetentionMonths!: number;

  @UpdateDateColumn({ type: 'timestamptz' })
  updatedAt!: Date;
}
