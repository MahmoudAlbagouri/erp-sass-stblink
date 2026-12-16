// src/modules/salaries/dto/salary-change.dto.ts
import { PartialType } from '@nestjs/swagger';
import {
  IsIn,
  IsNumber,
  IsOptional,
  IsString,
  Matches,
  MaxLength,
  Min,
} from 'class-validator';
import { SalaryChangeReason } from '../entities/salary-change.entity';

const DATE_ONLY = /^\d{4}-\d{2}-\d{2}$/;
const DATE_MESSAGE = 'تاريخ السريان بصيغة YYYY-MM-DD';
const MONEY = { maxDecimalPlaces: 3 };

/** أسباب يختارها المستخدم (الافتتاحي يسجّله النظام وحده) */
export const SALARY_CHANGE_REASONS = Object.values(SalaryChangeReason).filter(
  (reason) => reason !== SalaryChangeReason.OPENING,
);
const REASON_MESSAGE = 'سبب التغيير غير معروف';

/** راتب يسري من يوم: فترة سابقة تُضاف للسجل، أو تغيير قادم يُجدول */
export class CreateSalaryChangeDto {
  /** أول يوم يسري فيه (YYYY-MM-DD). بعد اليوم = مجدول يُطبَّق في يومه */
  @Matches(DATE_ONLY, { message: DATE_MESSAGE })
  effectiveFrom!: string;

  @IsNumber(MONEY)
  @Min(0)
  basicSalary!: number;

  @IsOptional() @IsNumber(MONEY) @Min(0) housingAllowance?: number;
  @IsOptional() @IsNumber(MONEY) @Min(0) transportAllowance?: number;
  @IsOptional() @IsNumber(MONEY) @Min(0) otherAllowances?: number;

  /** السبب: initial · raise · promotion · renewal · allowances · decrease · correction · other */
  @IsIn(SALARY_CHANGE_REASONS, { message: REASON_MESSAGE })
  reason!: SalaryChangeReason;

  /** ملاحظة (اختيارية) */
  @IsOptional()
  @IsString()
  @MaxLength(500)
  note?: string;
}

/** تعديل فترة في السجل: تاريخها أو مبالغها أو سببها */
export class UpdateSalaryChangeDto extends PartialType(CreateSalaryChangeDto) {}

/** حقول التغيير مع تعديل الراتب (كلها اختيارية: الأجهزة القديمة لا ترسلها) */
export class SalaryChangeMetaDto {
  /** من متى يسري الراتب الجديد (الافتراضي اليوم). بعد اليوم = يُجدول */
  @IsOptional()
  @Matches(DATE_ONLY, { message: DATE_MESSAGE })
  effectiveDate?: string;

  /** سبب التغيير (الافتراضي other) */
  @IsOptional()
  @IsIn(SALARY_CHANGE_REASONS, { message: REASON_MESSAGE })
  changeReason?: SalaryChangeReason;

  /** ملاحظة على التغيير */
  @IsOptional()
  @IsString()
  @MaxLength(500)
  changeNote?: string;
}

/** راتب جديد مع تجديد العقد: يسري من أول يوم في المدة الجديدة */
export class RenewalSalaryDto {
  @IsNumber(MONEY)
  @Min(0)
  basicSalary!: number;

  @IsOptional() @IsNumber(MONEY) @Min(0) housingAllowance?: number;
  @IsOptional() @IsNumber(MONEY) @Min(0) transportAllowance?: number;
  @IsOptional() @IsNumber(MONEY) @Min(0) otherAllowances?: number;
}
