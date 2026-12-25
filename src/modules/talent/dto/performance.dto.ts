// src/modules/talent/dto/performance.dto.ts
import { PartialType } from '@nestjs/swagger';
import { Transform, Type } from 'class-transformer';
import {
  ArrayMaxSize,
  ArrayMinSize,
  IsArray,
  IsDateString,
  IsIn,
  IsInt,
  IsOptional,
  IsString,
  IsUUID,
  Max,
  MaxLength,
  Min,
  MinLength,
  ValidateNested,
} from 'class-validator';
import {
  REVIEW_STATUSES,
  SCORE_MAX,
  SCORE_MIN,
  type ReviewStatus,
} from '../talent.constants';

const trim = ({ value }: { value: unknown }) =>
  typeof value === 'string' ? value.trim() : value;
const DAY = { message: 'التاريخ بصيغة YYYY-MM-DD' };

export class CriterionDto {
  /** اسم المعيار (مثال: جودة العمل) */
  @Transform(trim)
  @IsString()
  @MinLength(2)
  @MaxLength(80)
  name!: string;

  /** وزنه من 100 (مجموع الأوزان 100) */
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(100)
  weight!: number;
}

/** دورة تقييم جديدة (مسودة) */
export class CreateCycleDto {
  @Transform(trim)
  @IsString()
  @MinLength(2)
  @MaxLength(120)
  name!: string;

  @IsDateString({}, DAY)
  periodStart!: string;

  @IsDateString({}, DAY)
  periodEnd!: string;

  /** آخر موعد مخطط لتسليم التقييمات */
  @IsOptional()
  @IsDateString({}, DAY)
  dueOn?: string | null;

  /** المعايير بأوزانها (1–15 معياراً، مجموعها 100) */
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(15)
  @ValidateNested({ each: true })
  @Type(() => CriterionDto)
  criteria!: CriterionDto[];
}

/** تعديل دورة ما زالت مسودة */
export class UpdateCycleDto extends PartialType(CreateCycleDto) {}

/** فتح الدورة: لموظفين بعينهم، أو قسم، أو (بلا شيء) كل الموظفين النشطين في فروعك */
export class OpenCycleDto {
  @IsOptional()
  @IsArray()
  @IsUUID('4', { each: true })
  employeeIds?: string[];

  @IsOptional()
  @IsUUID('4')
  departmentId?: string;
}

export class ScoreDto {
  @IsString()
  @MaxLength(10)
  key!: string;

  /** من 1 إلى 5 */
  @Type(() => Number)
  @IsInt()
  @Min(SCORE_MIN)
  @Max(SCORE_MAX)
  score!: number;

  @IsOptional()
  @Transform(trim)
  @IsString()
  @MaxLength(500)
  comment?: string | null;
}

/** حفظ التقييم (جزئياً) قبل تسليمه */
export class SaveReviewDto {
  @IsOptional()
  @IsArray()
  @ValidateNested({ each: true })
  @Type(() => ScoreDto)
  scores?: ScoreDto[];

  @IsOptional()
  @Transform(trim)
  @IsString()
  @MaxLength(2000)
  strengths?: string | null;

  @IsOptional()
  @Transform(trim)
  @IsString()
  @MaxLength(2000)
  improvements?: string | null;
}

export class AcknowledgeReviewDto {
  /** تعليق الموظف (اختياري) */
  @IsOptional()
  @Transform(trim)
  @IsString()
  @MaxLength(2000)
  comment?: string | null;
}

export class ReviewQueryDto {
  @IsOptional()
  @IsUUID('4')
  cycleId?: string;

  /** pending, submitted, acknowledged */
  @IsOptional()
  @IsIn(REVIEW_STATUSES)
  status?: ReviewStatus;
}
