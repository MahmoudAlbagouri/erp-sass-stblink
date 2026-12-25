// src/modules/talent/dto/training.dto.ts
import { PartialType } from '@nestjs/swagger';
import { Transform, Type } from 'class-transformer';
import {
  ArrayMinSize,
  IsArray,
  IsDateString,
  IsIn,
  IsNumber,
  IsOptional,
  IsString,
  IsUUID,
  Max,
  MaxLength,
  Min,
  MinLength,
} from 'class-validator';
import {
  COURSE_CANCEL_REASONS,
  COURSE_MODES,
  ENROLLMENT_OUTCOMES,
  type CourseCancelReason,
  type CourseMode,
  type EnrollmentOutcome,
} from '../talent.constants';

const trim = ({ value }: { value: unknown }) =>
  typeof value === 'string' ? value.trim() : value;
const DAY = { message: 'التاريخ بصيغة YYYY-MM-DD' };

export class CreateCourseDto {
  @Transform(trim)
  @IsString()
  @MinLength(2)
  @MaxLength(150)
  title!: string;

  @IsOptional()
  @Transform(trim)
  @IsString()
  @MaxLength(150)
  provider?: string | null;

  /** internal, external, online */
  @IsOptional()
  @IsIn(COURSE_MODES)
  mode?: CourseMode;

  @IsDateString({}, DAY)
  startsOn!: string;

  @IsDateString({}, DAY)
  endsOn!: string;

  @IsOptional()
  @Type(() => Number)
  @IsNumber({ maxDecimalPlaces: 1 })
  @Min(0)
  @Max(10000)
  hours?: number | null;

  /** التكلفة الإجمالية على الشركة */
  @IsOptional()
  @Type(() => Number)
  @IsNumber({ maxDecimalPlaces: 3 })
  @Min(0)
  cost?: number | null;

  @IsOptional()
  @Transform(trim)
  @IsString()
  @MaxLength(150)
  location?: string | null;

  @IsOptional()
  @Transform(trim)
  @IsString()
  @MaxLength(2000)
  notes?: string | null;
}

export class UpdateCourseDto extends PartialType(CreateCourseDto) {}

export class EnrollDto {
  @IsArray()
  @ArrayMinSize(1)
  @IsUUID('4', { each: true })
  employeeIds!: string[];
}

export class CancelCourseDto {
  /** low_enrollment, provider, budget, rescheduled, other */
  @IsIn(COURSE_CANCEL_REASONS, { message: 'سبب الإلغاء غير صالح' })
  reason!: CourseCancelReason;
}

/** نتيجة موظف في الدورة */
export class EnrollmentResultDto {
  /** enrolled, completed, failed, no_show, withdrawn */
  @IsIn(ENROLLMENT_OUTCOMES, { message: 'النتيجة غير صالحة' })
  outcome!: EnrollmentOutcome;

  @IsOptional()
  @Type(() => Number)
  @IsNumber({ maxDecimalPlaces: 1 })
  @Min(0)
  attendedHours?: number | null;

  /** درجة الاختبار (0–100) */
  @IsOptional()
  @Type(() => Number)
  @IsNumber({ maxDecimalPlaces: 2 })
  @Min(0)
  @Max(100)
  score?: number | null;

  @IsOptional()
  @Transform(trim)
  @IsString()
  @MaxLength(1000)
  note?: string | null;
}
