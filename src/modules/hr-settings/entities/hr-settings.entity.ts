import {
  Column,
  Entity,
  JoinColumn,
  OneToOne,
  PrimaryColumn,
  UpdateDateColumn,
} from 'typeorm';
import type { WageBase } from '../../../common/constants/labor';
import { Tenant } from '../../tenants/entities/tenant.entity';
import type { DebtExcess } from '../debt-cap.util';

/**
 * دورة الاعتماد: single = قرار واحد يكفي (المدير في الهيكل أو صاحب الصلاحية)،
 * sequential = المدير أولاً ثم صاحب الصلاحية.
 */
export const APPROVAL_MODES = ['single', 'sequential'] as const;
export type ApprovalMode = (typeof APPROVAL_MODES)[number];

export const INSURANCE_MODES = ['law', 'custom'] as const;

/** أجر اليوم (للغياب والإجازة بلا راتب وجزء الشهر): من الأساسي أو الإجمالي */
export const DAY_RATE_WAGES = ['basic', 'total'] as const;
export type DayRateWage = (typeof DAY_RATE_WAGES)[number];

/** يقسم الأجر الشهري على 30 دائماً، أو على أيام الشهر الفعلية */
export const DAY_RATE_DIVISORS = ['thirty', 'calendar'] as const;
export type DayRateDivisor = (typeof DAY_RATE_DIVISORS)[number];
export type InsuranceMode = (typeof INSURANCE_MODES)[number];

const rate = { type: 'decimal', precision: 6, scale: 3 } as const;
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
  /** فارغ = حسب الدولة (مفعّلة حيث أرقام الدولة مؤكدة) */
  @Column({ type: 'boolean', nullable: true })
  insuranceEnabled!: boolean | null;

  /** law = نسب قانون الدولة بتواريخها · custom = نسب الشركة أدناه */
  @Column({ type: 'varchar', length: 8, default: 'law' })
  insuranceMode!: InsuranceMode;

  /** أجر الاشتراك في النسب المخصصة (فارغ = أجر الدولة) */
  @Column({ type: 'varchar', length: 16, nullable: true })
  insuranceBase!: WageBase | null;

  /** النسب المخصصة: حصة المواطن % */
  @Column({ ...rate, default: () => '9.75' })
  citizenEmployeeRate!: number;

  @Column({ ...rate, default: () => '11.75' })
  citizenEmployerRate!: number;

  /** حصة الوافد */
  @Column({ ...rate, default: 0 })
  expatEmployeeRate!: number;

  @Column({ ...rate, default: 2 })
  expatEmployerRate!: number;

  /** أقل وعاء تُحسب عليه التأمينات (فارغ = بلا حد) */
  @Column({ ...money })
  insuranceMinBase!: number | null;

  /** أقصى وعاء (فارغ = بلا حد) */
  @Column({ ...money })
  insuranceMaxBase!: number | null;

  // ─── ضريبة الدخل على الرواتب ───
  /** فارغ = حسب الدولة (مفعّلة حيث قانونها مكتوب ومؤكد) */
  @Column({ type: 'boolean', nullable: true })
  incomeTaxEnabled!: boolean | null;

  // ─── السلف والقروض ───
  /** أقل قيمة لقرض (فارغ = أقل قرض في دولة الشركة، أو بلا حد) */
  @Column({ ...money })
  minLoanAmount!: number | null;

  /**
   * أقصى ما يُخصم شهرياً للسلف والقروض معاً % من إجمالي الراتب (فارغ = حد قانون
   * دولة الشركة، أو 25% حيث لا حد)
   */
  @Column({ type: 'decimal', precision: 5, scale: 2, nullable: true })
  debtDeductionPercent!: number | null;

  /** ما زاد من الأقساط على هذا الحد: يُرحَّل للشهر التالي، أو يُخصم كاملاً */
  @Column({
    name: 'debt_excess',
    type: 'varchar',
    length: 10,
    default: 'defer',
  })
  debtExcess!: DebtExcess;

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

  /**
   * مدير القسم (departments.manager_id) يعرض طلبات موظفي قسمه ويقرر فيها، وتصله
   * طلب من لا مدير له في الهيكل. قسمه فقط — لا يمتد لغيره.
   */
  @Column({ default: false })
  departmentHeadApproves!: boolean;

  // ─── أجر اليوم ───
  /** أساس أجر اليوم في الغياب والإجازة بلا راتب: basic أو total */
  @Column({ type: 'varchar', length: 8, default: 'basic' })
  dayRateWage!: DayRateWage;

  /**
   * القسمة على 30 (thirty) أو أيام الشهر (calendar): لأجر اليوم ولجزء الشهر
   * لمن التحق أو انتهت خدمته خلاله
   */
  @Column({ type: 'varchar', length: 10, default: 'thirty' })
  dayRateDivisor!: DayRateDivisor;

  // ─── الحضور والتدقيق ───
  /** إشعار المدير المباشر وشؤون الموظفين بمن تأخر أو لم يحضر */
  @Column({ default: true })
  notifyLate!: boolean;

  /** كم شهراً يبقى سجل التدقيق */
  @Column({ type: 'int', default: 24 })
  auditRetentionMonths!: number;

  /** رقم المنشأة في وزارة الموارد البشرية (الإمارات، 13 رقماً): لملف حماية الأجور */
  @Column({
    name: 'wps_employer_id',
    type: 'varchar',
    length: 20,
    nullable: true,
  })
  wpsEmployerId!: string | null;

  /** رمز توجيه بنك المنشأة (9 أرقام) */
  @Column({
    name: 'wps_routing_code',
    type: 'varchar',
    length: 9,
    nullable: true,
  })
  wpsRoutingCode!: string | null;

  /** مرجع المنشأة في ملف الرواتب (اختياري؛ بعض البنوك تطلب NONE) */
  @Column({
    name: 'wps_reference',
    type: 'varchar',
    length: 35,
    nullable: true,
  })
  wpsReference!: string | null;

  @UpdateDateColumn({ type: 'timestamptz' })
  updatedAt!: Date;
}
