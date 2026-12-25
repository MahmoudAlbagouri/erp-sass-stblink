// src/modules/talent/dto/recruitment.dto.ts
import { PartialType } from '@nestjs/swagger';
import { Transform, Type } from 'class-transformer';
import {
  IsDateString,
  IsEmail,
  IsIn,
  IsInt,
  IsNumber,
  IsOptional,
  IsString,
  IsUUID,
  Max,
  MaxLength,
  Min,
  MinLength,
  ValidateIf,
} from 'class-validator';
import {
  CANDIDATE_SOURCES,
  CANDIDATE_STAGES,
  EMPLOYMENT_TYPES,
  OPENING_CLOSE_REASONS,
  OPENING_STATUSES,
  REJECT_REASONS,
  type CandidateSource,
  type CandidateStage,
  type EmploymentType,
  type OpeningCloseReason,
  type OpeningStatus,
  type RejectReason,
} from '../talent.constants';

const trim = ({ value }: { value: unknown }) =>
  typeof value === 'string' ? value.trim() : value;

export class CreateOpeningDto {
  @Transform(trim)
  @IsString()
  @MinLength(2)
  @MaxLength(150)
  title!: string;

  @IsOptional()
  @IsUUID('4')
  departmentId?: string | null;

  @IsOptional()
  @IsUUID('4')
  branchId?: string | null;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(500)
  headcount?: number;

  /** full_time, part_time, contract, internship */
  @IsOptional()
  @IsIn(EMPLOYMENT_TYPES)
  employmentType?: EmploymentType;

  @IsOptional()
  @Transform(trim)
  @IsString()
  @MaxLength(5000)
  description?: string | null;

  /** موعد شغلها المخطط */
  @IsOptional()
  @IsDateString({}, { message: 'التاريخ بصيغة YYYY-MM-DD' })
  targetDate?: string | null;
}

export class UpdateOpeningDto extends PartialType(CreateOpeningDto) {}

export class OpeningStatusDto {
  /** draft, open, on_hold, closed */
  @IsIn(OPENING_STATUSES, { message: 'الحالة غير صالحة' })
  status!: OpeningStatus;

  /** سبب الإغلاق (مطلوب مع closed): filled, cancelled, budget, other */
  @ValidateIf((dto: OpeningStatusDto) => dto.status === 'closed')
  @IsIn(OPENING_CLOSE_REASONS, { message: 'سبب الإغلاق غير صالح' })
  closeReason?: OpeningCloseReason;
}

export class CreateCandidateDto {
  @Transform(trim)
  @IsString()
  @MinLength(2)
  @MaxLength(150)
  fullName!: string;

  @IsOptional()
  @Transform(trim)
  @IsString()
  @MaxLength(30)
  phone?: string | null;

  @IsOptional()
  @Transform(trim)
  @IsEmail({}, { message: 'البريد غير صالح' })
  @MaxLength(150)
  email?: string | null;

  /** referral, website, linkedin, job_board, agency, walk_in, other */
  @IsOptional()
  @IsIn(CANDIDATE_SOURCES)
  source?: CandidateSource;

  @IsOptional()
  @Type(() => Number)
  @IsNumber({ maxDecimalPlaces: 3 })
  @Min(0)
  expectedSalary?: number | null;

  /** تقدير المقابلات (1–5) */
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(5)
  rating?: number | null;

  @IsOptional()
  @Transform(trim)
  @IsString()
  @MaxLength(5000)
  notes?: string | null;
}

export class UpdateCandidateDto extends PartialType(CreateCandidateDto) {}

export class MoveCandidateDto {
  /** applied, screening, interview, offer, hired, rejected, withdrawn */
  @IsIn(CANDIDATE_STAGES, { message: 'المرحلة غير صالحة' })
  stage!: CandidateStage;

  /** سبب الرفض (مطلوب مع rejected) */
  @ValidateIf((dto: MoveCandidateDto) => dto.stage === 'rejected')
  @IsIn(REJECT_REASONS, { message: 'سبب الرفض غير صالح' })
  reason?: RejectReason;

  @IsOptional()
  @Transform(trim)
  @IsString()
  @MaxLength(1000)
  note?: string | null;

  /** عند التعيين: ملف الموظف إن أُنشئ */
  @IsOptional()
  @IsUUID('4')
  employeeId?: string;
}
