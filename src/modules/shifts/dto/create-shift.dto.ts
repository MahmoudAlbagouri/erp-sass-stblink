import {
  ArrayMaxSize,
  ArrayUnique,
  IsArray,
  IsBoolean,
  IsString,
  IsNotEmpty,
  IsInt,
  IsObject,
  Matches,
  IsOptional,
  Max,
  Min,
  ValidateIf,
} from 'class-validator';
import type { WeekdayTimes } from '../entities/shift.entity';

/** ساعة ودقيقة 00:00 – 23:59 (والثواني اختيارية كما يعيدها عمود time) */
export const HH_MM = /^([01]\d|2[0-3]):[0-5]\d(:[0-5]\d)?$/;

const optionalTime = (message: string) => [
  IsOptional(),
  ValidateIf((_: unknown, value: unknown) => value !== null),
  Matches(HH_MM, { message }),
];

function Time(message: string): PropertyDecorator {
  return (target, key) => {
    for (const decorator of optionalTime(message)) decorator(target, key);
  };
}

export class CreateShiftDto {
  @IsString() @IsNotEmpty() name!: string;
  /** بداية الوردية بتوقيت الشركة (HH:mm)؛ في الدوام المرن أول موعد حضور */
  @Matches(HH_MM, { message: 'وقت البداية بصيغة HH:mm (مثل 08:00)' })
  startTime!: string;

  /** نهايتها (HH:mm)؛ قبل البداية = تنتهي بعد منتصف الليل */
  @Matches(HH_MM, { message: 'وقت النهاية بصيغة HH:mm (مثل 16:00)' })
  endTime!: string;

  /** فترة السماح بالدقائق */
  @IsInt()
  @Min(0)
  @Max(240)
  gracePeriod!: number;

  /**
   * أيام راحة هذه الوردية (0 = الأحد … 6 = السبت). null = أيام راحة الشركة؛
   * [] = تعمل كل الأسبوع.
   */
  @IsOptional()
  @ValidateIf((_, value) => value !== null)
  @IsArray()
  @ArrayMaxSize(6, { message: 'لا بد من يوم عمل واحد على الأقل في الأسبوع' })
  @ArrayUnique()
  @IsInt({ each: true })
  @Min(0, { each: true })
  @Max(6, { each: true })
  offDays?: number[] | null;

  /**
   * استراحة غير مدفوعة بالدقائق: تُنقص مدة الوردية، وتُنقص العمل الفعلي إذا
   * زاد على خمس ساعات.
   */
  @IsOptional()
  @IsInt()
  @Min(0)
  @Max(240)
  breakMinutes?: number;

  /** بداية الفترة الثانية لوردية مقسومة (مع نهايتها أو بدونهما معاً) */
  @Time('بداية الفترة الثانية بصيغة HH:mm')
  secondStart?: string | null;

  /** نهاية الفترة الثانية */
  @Time('نهاية الفترة الثانية بصيغة HH:mm')
  secondEnd?: string | null;

  /**
   * مواعيد أيام بعينها تخالف الموعد العام، مثل {"4": {"start": "08:00",
   * "end": "13:00"}} لخميس قصير. المفتاح يوم الأسبوع (0 = الأحد).
   */
  @IsOptional()
  @ValidateIf((_, value) => value !== null)
  @IsObject()
  weekdayTimes?: WeekdayTimes | null;

  /** موعد رمضان: بدايته (في فترات رمضان التي تحددها الشركة) */
  @Time('بداية دوام رمضان بصيغة HH:mm')
  ramadanStart?: string | null;

  /** نهاية دوام رمضان */
  @Time('نهاية دوام رمضان بصيغة HH:mm')
  ramadanEnd?: string | null;

  /** دوام مرن: يحضر بين startTime وlatestStart ويعمل requiredMinutes */
  @IsOptional()
  @IsBoolean()
  flexible?: boolean;

  /** آخر موعد حضور في الدوام المرن */
  @Time('آخر موعد حضور بصيغة HH:mm')
  latestStart?: string | null;

  /** دقائق العمل المطلوبة في الدوام المرن (بلا الاستراحة) */
  @IsOptional()
  @ValidateIf((_, value) => value !== null)
  @IsInt()
  @Min(60)
  @Max(1440)
  requiredMinutes?: number | null;
}
