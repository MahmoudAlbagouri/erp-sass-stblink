// src/modules/leaves/dto/leave-type.dto.ts
import { Type } from 'class-transformer';
import {
  ArrayMaxSize,
  IsArray,
  IsBoolean,
  IsIn,
  IsInt,
  IsNotEmpty,
  IsNumber,
  IsOptional,
  IsString,
  Matches,
  Max,
  MaxLength,
  Min,
  ValidateNested,
} from 'class-validator';
import { LEAVE_KINDS } from '../../../common/constants/labor';
import type {
  LeaveCountMode,
  LeaveKind,
  LeaveTierScope,
} from '../../../common/constants/labor';

export class LeavePayTierDto {
  /** أيام الشريحة؛ null = ما بقي بلا حد (آخر شريحة فقط) */
  @IsOptional()
  @IsInt({ message: 'أيام الشريحة عدد صحيح' })
  @Min(1)
  @Max(366)
  days!: number | null;

  /** نسبة الأجر في الشريحة (0 = بلا أجر) */
  @IsNumber()
  @Min(0)
  @Max(100)
  percent!: number;
}

export class CreateLeaveTypeDto {
  /** مفتاح ثابت بالإنجليزية (sick، marriage…)، فريد في الشركة */
  @IsString()
  @Matches(/^[a-z][a-z0-9_]{1,29}$/, {
    message: 'المفتاح حروف إنجليزية صغيرة وأرقام و _ (2–30)',
  })
  code!: string;

  @IsString()
  @IsNotEmpty({ message: 'اسم النوع مطلوب' })
  @MaxLength(60)
  name!: string;

  /** النوع الثابت: يحدد سلوكه (السنوية والعارضة من رصيد السنوية، بدون راتب تُسقط من الخدمة) */
  @IsIn(LEAVE_KINDS, { message: 'نوع الإجازة غير معروف' })
  kind!: LeaveKind;

  /** شرائح الأجر بالترتيب؛ فارغة = بأجر كامل بلا حد */
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(6)
  @ValidateNested({ each: true })
  @Type(() => LeavePayTierDto)
  payTiers?: LeavePayTierDto[];

  /** year: الشرائح تُعدّ في سنة الخدمة · request: من أولها مع كل طلب */
  @IsOptional()
  @IsIn(['year', 'request'])
  tierScope?: LeaveTierScope;

  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(366)
  maxDaysPerYear?: number | null;

  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(366)
  maxDaysPerRequest?: number | null;

  /** مرات في مدة الخدمة كلها (الحج مرة) */
  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(50)
  maxTimesPerService?: number | null;

  /** أقل مدة خدمة بالأشهر قبل أن تُطلب */
  @IsOptional()
  @IsInt()
  @Min(0)
  @Max(600)
  minServiceMonths?: number;

  /** calendar: كل الأيام · working: بلا أيام الراحة والعطلات الرسمية */
  @IsOptional()
  @IsIn(['calendar', 'working'])
  countMode?: LeaveCountMode;

  @IsOptional()
  @IsBoolean()
  allowHalfDay?: boolean;

  @IsOptional()
  @IsBoolean()
  allowHours?: boolean;

  /** طلب الموظف لنفسه يحتاج مرفقاً */
  @IsOptional()
  @IsBoolean()
  requiresAttachment?: boolean;

  /** يطلبها الموظف لنفسه؛ وإلا تسجلها الإدارة فقط */
  @IsOptional()
  @IsBoolean()
  selfService?: boolean;

  @IsOptional()
  @IsBoolean()
  active?: boolean;

  @IsOptional()
  @IsInt()
  @Min(0)
  @Max(999)
  sortOrder?: number;

  @IsOptional()
  @IsString()
  @MaxLength(500)
  lawRef?: string | null;
}

/** التعديل: كل الحقول اختيارية؛ مفتاح النوع ونوعه الثابت لا يتغيران للأنواع الثابتة */
export class UpdateLeaveTypeDto {
  @IsOptional()
  @IsString()
  @IsNotEmpty()
  @MaxLength(60)
  name?: string;

  @IsOptional()
  @IsIn(LEAVE_KINDS, { message: 'نوع الإجازة غير معروف' })
  kind?: LeaveKind;

  @IsOptional()
  @IsArray()
  @ArrayMaxSize(6)
  @ValidateNested({ each: true })
  @Type(() => LeavePayTierDto)
  payTiers?: LeavePayTierDto[];

  @IsOptional()
  @IsIn(['year', 'request'])
  tierScope?: LeaveTierScope;

  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(366)
  maxDaysPerYear?: number | null;

  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(366)
  maxDaysPerRequest?: number | null;

  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(50)
  maxTimesPerService?: number | null;

  @IsOptional()
  @IsInt()
  @Min(0)
  @Max(600)
  minServiceMonths?: number;

  @IsOptional()
  @IsIn(['calendar', 'working'])
  countMode?: LeaveCountMode;

  @IsOptional()
  @IsBoolean()
  allowHalfDay?: boolean;

  @IsOptional()
  @IsBoolean()
  allowHours?: boolean;

  @IsOptional()
  @IsBoolean()
  requiresAttachment?: boolean;

  @IsOptional()
  @IsBoolean()
  selfService?: boolean;

  @IsOptional()
  @IsBoolean()
  active?: boolean;

  @IsOptional()
  @IsInt()
  @Min(0)
  @Max(999)
  sortOrder?: number;

  @IsOptional()
  @IsString()
  @MaxLength(500)
  lawRef?: string | null;
}

export class ApplyLeaveTemplatesDto {
  /** مفاتيح القوالب المطلوبة من قوالب دولة الشركة (GET /leaves/types/templates) */
  @IsArray()
  @ArrayMaxSize(20)
  @IsString({ each: true })
  codes!: string[];
}
