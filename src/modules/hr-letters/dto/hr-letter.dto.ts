// src/modules/hr-letters/dto/hr-letter.dto.ts
import { Transform } from 'class-transformer';
import {
  IsDateString,
  IsIn,
  IsOptional,
  IsString,
  IsUUID,
  MaxLength,
  ValidateIf,
} from 'class-validator';
import {
  LETTER_CANCEL_REASONS,
  LETTER_TYPES,
  WARNING_LEVELS,
  WARNING_REASONS,
  type LetterCancelReason,
  type LetterType,
  type WarningLevel,
  type WarningReason,
} from '../letter-content';

const trim = ({ value }: { value: unknown }) =>
  typeof value === 'string' ? value.trim() : value;

/** إصدار خطاب (أو معاينته قبل الإصدار) */
export class IssueLetterDto {
  @IsUUID('4', { message: 'الموظف غير صالح' })
  employeeId!: string;

  /** salary_certificate, employment_certificate, experience_certificate, warning */
  @IsIn(LETTER_TYPES, { message: 'نوع الخطاب غير صالح' })
  type!: LetterType;

  /** الجهة الموجّه إليها (فارغ = إلى من يهمه الأمر؛ الإنذار للموظف دائماً) */
  @IsOptional()
  @Transform(trim)
  @IsString()
  @MaxLength(150)
  addressee?: string | null;

  /** الإنذار: lateness, absence, misconduct, performance, policy_violation, safety, other */
  @ValidateIf((dto: IssueLetterDto) => dto.type === 'warning')
  @IsIn(WARNING_REASONS, { message: 'سبب الإنذار غير صالح' })
  warningReason?: WarningReason;

  /** الإنذار: first, second, final */
  @ValidateIf((dto: IssueLetterDto) => dto.type === 'warning')
  @IsIn(WARNING_LEVELS, { message: 'درجة الإنذار غير صالحة' })
  warningLevel?: WarningLevel;

  /** الإنذار: يوم المخالفة (لا يكون في المستقبل) */
  @ValidateIf((dto: IssueLetterDto) => dto.type === 'warning')
  @IsDateString({}, { message: 'يوم المخالفة بصيغة YYYY-MM-DD' })
  incidentOn?: string;

  /** الإنذار: تفاصيل المخالفة كما تُطبع (مطلوبة للسبب «أخرى») */
  @IsOptional()
  @Transform(trim)
  @IsString()
  @MaxLength(2000)
  details?: string | null;

  /** ملاحظة داخلية لا تُطبع */
  @IsOptional()
  @Transform(trim)
  @IsString()
  @MaxLength(1000)
  note?: string | null;
}

export class CancelLetterDto {
  /** wrong_data, duplicate, withdrawn, other */
  @IsIn(LETTER_CANCEL_REASONS, { message: 'سبب الإلغاء غير صالح' })
  reason!: LetterCancelReason;

  @IsOptional()
  @Transform(trim)
  @IsString()
  @MaxLength(1000)
  note?: string | null;
}

export class LetterQueryDto {
  @IsOptional()
  @IsUUID('4')
  employeeId?: string;

  @IsOptional()
  @IsIn(LETTER_TYPES)
  type?: LetterType;
}
