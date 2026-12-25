// src/modules/attendance/dto/shift-planning.dto.ts
import {
  ArrayMaxSize,
  ArrayMinSize,
  IsArray,
  IsDateString,
  IsIn,
  IsInt,
  IsNotEmpty,
  IsOptional,
  IsString,
  IsUUID,
  Max,
  MaxLength,
  Min,
  ValidateIf,
} from 'class-validator';
import { Type } from 'class-transformer';
import { SPECIAL_PERIOD_KINDS } from '../../shifts/entities/special-period.entity';
import type { SpecialPeriodKind } from '../../shifts/entities/special-period.entity';

/** أطول دورة تناوب (أيام) */
export const MAX_ROTATION_DAYS = 62;

export class AssignShiftDto {
  /** الموظفون (حتى 500 في المرة) */
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(500)
  @IsUUID('4', { each: true })
  employeeIds!: string[];

  /** وردية ثابتة (أو null) */
  @IsOptional()
  @ValidateIf((_, value) => value !== null)
  @IsUUID()
  shiftId?: string | null;

  /** تناوب (أو null). لا وردية ولا تناوب = بلا دوام يُقاس عليه */
  @IsOptional()
  @ValidateIf((_, value) => value !== null)
  @IsUUID()
  rotationId?: string | null;

  /**
   * أول يوم يسري فيه (YYYY-MM-DD). يوم مضى يصحح ما قبله ما لم يكن مقفلاً،
   * ويوم قادم يُخطَّط له (حتى سنة).
   */
  @IsDateString({ strict: true })
  effectiveFrom!: string;

  /** ملاحظة (سبب النقل) */
  @IsOptional()
  @IsString()
  @MaxLength(300)
  note?: string;
}

export class AssignmentsQueryDto {
  /** موظف بعينه */
  @IsUUID()
  employeeId!: string;
}

export class CreateRotationDto {
  @IsString()
  @IsNotEmpty()
  @MaxLength(100)
  name!: string;

  /** أيام الدورة بالترتيب: معرّف وردية أو null للراحة (حتى 62 يوماً) */
  @IsArray()
  @ArrayMinSize(2)
  @ArrayMaxSize(MAX_ROTATION_DAYS)
  cycle!: (string | null)[];

  /** يوم الدورة الأول (YYYY-MM-DD) */
  @IsDateString({ strict: true })
  anchorDate!: string;
}

export class UpdateRotationDto {
  @IsOptional()
  @IsString()
  @IsNotEmpty()
  @MaxLength(100)
  name?: string;

  /** تغيير الدورة مسموح ما لم تحكم أياماً مضت (أنشئ تناوباً جديداً وعيّنه) */
  @IsOptional()
  @IsArray()
  @ArrayMinSize(2)
  @ArrayMaxSize(MAX_ROTATION_DAYS)
  cycle?: (string | null)[];

  @IsOptional()
  @IsDateString({ strict: true })
  anchorDate?: string;
}

export class CreateSpecialPeriodDto {
  /** ramadan: تُطبَّق مواعيد رمضان للورديات التي لها موعده */
  @IsOptional()
  @IsIn(SPECIAL_PERIOD_KINDS)
  kind?: SpecialPeriodKind;

  @IsString()
  @IsNotEmpty()
  @MaxLength(100)
  name!: string;

  /** YYYY-MM-DD */
  @IsDateString({ strict: true })
  startDate!: string;

  /** آخر يوم (شاملاً) */
  @IsDateString({ strict: true })
  endDate!: string;
}

export class UpdateSpecialPeriodDto {
  @IsOptional()
  @IsString()
  @IsNotEmpty()
  @MaxLength(100)
  name?: string;

  @IsOptional()
  @IsDateString({ strict: true })
  startDate?: string;

  @IsOptional()
  @IsDateString({ strict: true })
  endDate?: string;
}

export class SpecialPeriodQueryDto {
  /** سنة بعينها */
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(2000)
  @Max(2100)
  year?: number;
}
