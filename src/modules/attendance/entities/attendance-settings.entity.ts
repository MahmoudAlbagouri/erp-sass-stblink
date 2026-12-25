// src/modules/attendance/entities/attendance-settings.entity.ts
import {
  Entity,
  PrimaryColumn,
  Column,
  OneToOne,
  JoinColumn,
  UpdateDateColumn,
} from 'typeorm';
import { Tenant } from '../../tenants/entities/tenant.entity';

/** سعر الإضافي: بقانون دولة الشركة، أو بنسب تضعها الشركة */
export const OVERTIME_MODES = ['law', 'custom'] as const;
export type OvertimeMode = (typeof OVERTIME_MODES)[number];
export const OVERTIME_BASES = ['basic', 'total'] as const;
export type OvertimeBasis = (typeof OVERTIME_BASES)[number];

/** full: التأخير بعد السماح يُحسب كله من الموعد · after_grace: ما زاد على السماح فقط */
export const GRACE_MODES = ['full', 'after_grace'] as const;
export type GraceMode = (typeof GRACE_MODES)[number];

/**
 * ما يُحسب إضافياً في يوم العمل: span = ما زاد على مدة الوردية (الحضور المبكر
 * داخل) · after_shift = بعد نهاية الوردية فقط · approved = المعتمد بطلب فقط.
 */
export const OVERTIME_COUNTS = ['span', 'after_shift', 'approved'] as const;
export type OvertimeCount = (typeof OVERTIME_COUNTS)[number];

/**
 * first_last: اليوم من أول بصمة لآخرها · pairs: أزواج دخول/خروج (الخروج أثناء
 * الدوام لا يُحسب عملاً، وما نقص من الدوام بينها يُخصم كتأخير).
 */
export const PUNCH_PAIRINGS = ['first_last', 'pairs'] as const;
export type PunchPairing = (typeof PUNCH_PAIRINGS)[number];

/** يوم ببصمة واحدة في المسير: لا يُخصم · غياب · نصف يوم */
export const INCOMPLETE_POLICIES = ['ignore', 'absent', 'half_day'] as const;
export type IncompletePolicy = (typeof INCOMPLETE_POLICIES)[number];

/** صورة البصمة من الجوال */
export const MOBILE_SELFIE_MODES = ['off', 'optional', 'required'] as const;
export type MobileSelfieMode = (typeof MOBILE_SELFIE_MODES)[number];

/** تقريب الدقائق لأقرب كتلة (0 = بلا تقريب) */
export const ROUNDING_BLOCKS = [0, 5, 10, 15, 30] as const;

/** شريحة تأخير: من تأخر هذه الدقائق فأكثر في اليوم يُخصم منه هذا الجزء من يومه */
export interface LateTier {
  minutes: number;
  dayFraction: number;
}

/**
 * سياسة الحضور للشركة: صف واحد لكل شركة، يُنشأ عند أول حفظ (قبله تسري القيم
 * الافتراضية — انظر AttendanceSettingsService.defaults).
 */
@Entity('attendance_settings')
export class AttendanceSettings {
  @PrimaryColumn({ name: 'tenant_id', type: 'uuid' })
  tenantId!: string;

  @OneToOne(() => Tenant, { onDelete: 'CASCADE' })
  @JoinColumn({ name: 'tenant_id' })
  tenant?: Tenant;

  /** أيام الراحة الأسبوعية (0 = الأحد … 6 = السبت)، ما لم تحدد الوردية غيرها */
  @Column({ name: 'weekly_off_days', type: 'smallint', array: true })
  weeklyOffDays!: number[];

  /** يخصم المسير أيام الغياب (بأجر اليوم) */
  @Column({ name: 'deduct_absence', default: false })
  deductAbsence!: boolean;

  /** يخصم المسير دقائق التأخير والانصراف المبكر (بأجر الدقيقة) */
  @Column({ name: 'deduct_lateness', default: false })
  deductLateness!: boolean;

  /** يضيف المسير أجر الساعات الإضافية */
  @Column({ name: 'pay_overtime', default: false })
  payOvertime!: boolean;

  /** أجر الساعة الإضافية نسبةً من أجر الساعة العادية (150 = مرة ونصف) */
  @Column({ name: 'overtime_rate_percent', type: 'smallint', default: 150 })
  overtimeRatePercent!: number;

  /**
   * law: نسب قانون الدولة وأساسها (السعودية: الساعة بالبدلات + نصف الأساسي،
   * الإمارات 125%/ليلاً 150%، مصر 135%/ليلاً 170%/الراحة 200%).
   * custom: النسب أدناه من أجر `overtimeBasis`.
   */
  @Column({ name: 'overtime_mode', type: 'varchar', length: 8, default: 'law' })
  overtimeMode!: OvertimeMode;

  /** أجر الساعة في الوضع المخصص: من الأساسي أو الإجمالي */
  @Column({
    name: 'overtime_basis',
    type: 'varchar',
    length: 8,
    default: 'basic',
  })
  overtimeBasis!: OvertimeBasis;

  /** الوضع المخصص: ساعة الليل % (null = كساعة يوم العمل) */
  @Column({ name: 'overtime_night_percent', type: 'smallint', nullable: true })
  overtimeNightPercent!: number | null;

  /** الوضع المخصص: ساعة يوم الراحة % (null = كساعة يوم العمل) */
  @Column({
    name: 'overtime_rest_day_percent',
    type: 'smallint',
    nullable: true,
  })
  overtimeRestDayPercent!: number | null;

  /** الوضع المخصص: ساعة العطلة الرسمية % (null = كساعة يوم العمل) */
  @Column({
    name: 'overtime_holiday_percent',
    type: 'smallint',
    nullable: true,
  })
  overtimeHolidayPercent!: number | null;

  /** نافذة الليل HH:mm بتوقيت الشركة (null = نافذة القانون إن وُجدت) */
  @Column({ name: 'night_from', type: 'varchar', length: 5, nullable: true })
  nightFrom!: string | null;

  @Column({ name: 'night_to', type: 'varchar', length: 5, nullable: true })
  nightTo!: string | null;

  // ─── محرك السياسات ─────────────────────────────────────────────

  @Column({ name: 'grace_mode', type: 'varchar', length: 12, default: 'full' })
  graceMode!: GraceMode;

  /** يُقرَّب التأخير والانصراف المبكر لأعلى بهذه الكتلة (0 = بلا تقريب) */
  @Column({ name: 'late_rounding', type: 'smallint', default: 0 })
  lateRounding!: number;

  /** يُقرَّب الإضافي لأسفل بهذه الكتلة (0 = بلا تقريب) */
  @Column({ name: 'overtime_rounding', type: 'smallint', default: 0 })
  overtimeRounding!: number;

  @Column({
    name: 'overtime_count',
    type: 'varchar',
    length: 12,
    default: 'span',
  })
  overtimeCount!: OvertimeCount;

  @Column({
    name: 'punch_pairing',
    type: 'varchar',
    length: 12,
    default: 'first_last',
  })
  punchPairing!: PunchPairing;

  @Column({
    name: 'incomplete_policy',
    type: 'varchar',
    length: 12,
    default: 'ignore',
  })
  incompletePolicy!: IncompletePolicy;

  /**
   * شرائح خصم التأخير باليوم (لائحة الجزاءات): إن وُجدت حلّت محل الخصم بالدقيقة
   * لتأخير الحضور، ويبقى الانصراف المبكر بالدقيقة. null = بالدقيقة.
   */
  @Column({ name: 'late_tiers', type: 'jsonb', nullable: true })
  lateTiers!: LateTier[] | null;

  @Column({
    name: 'mobile_selfie',
    type: 'varchar',
    length: 10,
    default: 'off',
  })
  mobileSelfie!: MobileSelfieMode;

  /** إضافي اليوم أقل من هذا لا يُحتسب (دقائق) */
  @Column({ name: 'overtime_min_minutes', type: 'smallint', default: 30 })
  overtimeMinMinutes!: number;

  /**
   * نسخ بصمات الأصابع والوجه بين أجهزة الشركة (ZKTeco): تُحفظ مشفّرة على
   * السيرفر لتُرسل لباقي الأجهزة — فيسجّل الموظف بصمته مرة واحدة.
   */
  @Column({ name: 'sync_biometrics', default: false })
  syncBiometrics!: boolean;

  /**
   * قفل الحضور حتى هذا اليوم (شاملاً): لا بصمة يدوية ولا تعديل ولا استيراد ولا
   * عطلة فيه — انظر AttendanceLockService. بصمات الأجهزة تُقبل دائماً.
   */
  @Column({ name: 'locked_through', type: 'date', nullable: true })
  lockedThrough!: string | null;

  @Column({ name: 'locked_at', type: 'timestamptz', nullable: true })
  lockedAt!: Date | null;

  @Column({ name: 'locked_by_id', type: 'uuid', nullable: true })
  lockedById!: string | null;

  @Column({
    name: 'locked_by_name',
    type: 'varchar',
    length: 150,
    nullable: true,
  })
  lockedByName!: string | null;

  @UpdateDateColumn({ name: 'updated_at', type: 'timestamptz' })
  updatedAt!: Date;
}
