// src/modules/attendance/dto/attendance-settings.dto.ts
import {
  ArrayMaxSize,
  ArrayUnique,
  IsArray,
  IsBoolean,
  IsDateString,
  IsIn,
  IsInt,
  IsNumber,
  IsOptional,
  Matches,
  Max,
  Min,
  ValidateIf,
  ValidateNested,
} from 'class-validator';
import { Type } from 'class-transformer';
import {
  GRACE_MODES,
  type GraceMode,
  INCOMPLETE_POLICIES,
  type IncompletePolicy,
  MOBILE_SELFIE_MODES,
  type MobileSelfieMode,
  OVERTIME_BASES,
  OVERTIME_COUNTS,
  OVERTIME_MODES,
  type OvertimeBasis,
  type OvertimeCount,
  type OvertimeMode,
  PUNCH_PAIRINGS,
  type PunchPairing,
  ROUNDING_BLOCKS,
} from '../entities/attendance-settings.entity';

/** شريحة تأخير: من تأخر هذه الدقائق فأكثر يُخصم منه هذا الجزء من يومه */
export class LateTierDto {
  /** دقائق التأخير (بعد السماح) التي تبدأ عندها الشريحة */
  @IsInt()
  @Min(1)
  @Max(600)
  minutes!: number;

  /** الجزء المخصوم من أجر اليوم: 0.25 ربع يوم … 1 يوم كامل */
  @IsNumber({ maxDecimalPlaces: 2 })
  @Min(0.05)
  @Max(1)
  dayFraction!: number;
}

const HH_MM = /^([01]\d|2[0-3]):[0-5]\d$/;

export class SetAttendanceLockDto {
  /**
   * آخر يوم مقفل (YYYY-MM-DD، حتى أمس على الأكثر): ما قبله وهو لا تُضاف فيه بصمة
   * يدوية ولا تُعدَّل ولا تُستورد ولا تتغير عطلاته. null يرفع القفل.
   */
  @ValidateIf((_, value) => value !== null)
  @IsDateString({ strict: true }, { message: 'التاريخ بصيغة YYYY-MM-DD' })
  lockedThrough!: string | null;
}

export class UpdateAttendanceSettingsDto {
  /** أيام الراحة الأسبوعية (0 = الأحد … 6 = السبت)، مثال [5, 6] */
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(6, { message: 'لا بد من يوم عمل واحد على الأقل في الأسبوع' })
  @ArrayUnique()
  @IsInt({ each: true })
  @Min(0, { each: true })
  @Max(6, { each: true })
  weeklyOffDays?: number[];

  /** خصم أيام الغياب في المسير */
  @IsOptional()
  @IsBoolean()
  deductAbsence?: boolean;

  /** خصم التأخير والانصراف المبكر في المسير */
  @IsOptional()
  @IsBoolean()
  deductLateness?: boolean;

  /** صرف أجر الساعات الإضافية في المسير */
  @IsOptional()
  @IsBoolean()
  payOvertime?: boolean;

  /** أجر الساعة الإضافية نسبةً من أجر الساعة (150 = مرة ونصف) */
  @IsOptional()
  @IsInt()
  @Min(100)
  @Max(300)
  overtimeRatePercent?: number;

  /**
   * سعر الإضافي: `law` بقانون دولة الشركة (نسبه وأساسه وأنواعه)، أو `custom`
   * بالنسب أدناه.
   */
  @IsOptional()
  @IsIn(OVERTIME_MODES)
  overtimeMode?: OvertimeMode;

  /** الوضع المخصص: أجر الساعة من الأساسي `basic` أو الإجمالي `total` */
  @IsOptional()
  @IsIn(OVERTIME_BASES)
  overtimeBasis?: OvertimeBasis;

  /** الوضع المخصص: ساعة الليل % من الساعة (null = كيوم العمل) */
  @IsOptional()
  @ValidateIf((_, value) => value !== null)
  @IsInt()
  @Min(100)
  @Max(400)
  overtimeNightPercent?: number | null;

  /** الوضع المخصص: ساعة يوم الراحة % (null = كيوم العمل) */
  @IsOptional()
  @ValidateIf((_, value) => value !== null)
  @IsInt()
  @Min(100)
  @Max(400)
  overtimeRestDayPercent?: number | null;

  /** الوضع المخصص: ساعة العطلة الرسمية % (null = كيوم العمل) */
  @IsOptional()
  @ValidateIf((_, value) => value !== null)
  @IsInt()
  @Min(100)
  @Max(400)
  overtimeHolidayPercent?: number | null;

  /** بداية نافذة الليل HH:mm بتوقيت الشركة (null = نافذة القانون) */
  @IsOptional()
  @ValidateIf((_, value) => value !== null)
  @Matches(HH_MM, { message: 'وقت بداية الليل بصيغة HH:mm' })
  nightFrom?: string | null;

  /** نهاية نافذة الليل HH:mm (مع بدايتها أو بدونهما معاً) */
  @IsOptional()
  @ValidateIf((_, value) => value !== null)
  @Matches(HH_MM, { message: 'وقت نهاية الليل بصيغة HH:mm' })
  nightTo?: string | null;

  /** أقل إضافي يُحتسب في اليوم (دقائق) */
  @IsOptional()
  @IsInt()
  @Min(0)
  @Max(240)
  overtimeMinMinutes?: number;

  /** نسخ بصمات الموظفين بين أجهزة ZKTeco (تُحفظ مشفّرة) */
  @IsOptional()
  @IsBoolean()
  syncBiometrics?: boolean;

  // ─── محرك السياسات ─────────────────────────────────────────────

  /** full التأخير بعد السماح كله · after_grace ما زاد على السماح فقط */
  @IsOptional()
  @IsIn(GRACE_MODES)
  graceMode?: GraceMode;

  /** تقريب التأخير والانصراف المبكر لأعلى بالدقائق: 0 أو 5 أو 10 أو 15 أو 30 */
  @IsOptional()
  @IsIn(ROUNDING_BLOCKS)
  lateRounding?: number;

  /** تقريب الإضافي لأسفل بالدقائق: 0 أو 5 أو 10 أو 15 أو 30 */
  @IsOptional()
  @IsIn(ROUNDING_BLOCKS)
  overtimeRounding?: number;

  /**
   * span ما زاد على مدة الوردية · after_shift بعد نهايتها فقط · approved
   * المعتمد بطلب إضافي فقط
   */
  @IsOptional()
  @IsIn(OVERTIME_COUNTS)
  overtimeCount?: OvertimeCount;

  /** first_last أول بصمة وآخرها · pairs أزواج دخول وخروج */
  @IsOptional()
  @IsIn(PUNCH_PAIRINGS)
  punchPairing?: PunchPairing;

  /** يوم البصمة الواحدة في المسير: ignore لا يُخصم · absent غياب · half_day نصف يوم */
  @IsOptional()
  @IsIn(INCOMPLETE_POLICIES)
  incompletePolicy?: IncompletePolicy;

  /** شرائح خصم التأخير باليوم (حتى 6)؛ null أو [] = الخصم بالدقيقة */
  @IsOptional()
  @ValidateIf((_, value) => value !== null)
  @IsArray()
  @ArrayMaxSize(6)
  @ValidateNested({ each: true })
  @Type(() => LateTierDto)
  lateTiers?: LateTierDto[] | null;

  /** صورة الموظف مع بصمة الجوال: off بلا · optional اختيارية · required إلزامية */
  @IsOptional()
  @IsIn(MOBILE_SELFIE_MODES)
  mobileSelfie?: MobileSelfieMode;
}
