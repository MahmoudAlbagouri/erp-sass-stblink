// src/modules/leaves/dto/create-leave.dto.ts
import { Type } from 'class-transformer';
import {
  ArrayMaxSize,
  IsArray,
  IsDateString,
  IsIn,
  IsISO8601,
  IsOptional,
  IsString,
  IsUUID,
  MaxLength,
  ValidateNested,
} from 'class-validator';
import { SubstituteDto } from '../../approvals/dto/approvals.dto';
import type { LeaveHalf } from '../entities/leave-request.entity';

export class CreateLeaveDto {
  @IsDateString(
    {},
    { message: 'تاريخ البداية غير صالح (الصيغة المطلوبة: YYYY-MM-DD)' },
  )
  startDate!: string;

  @IsDateString(
    {},
    { message: 'تاريخ النهاية غير صالح (الصيغة المطلوبة: YYYY-MM-DD)' },
  )
  endDate!: string;

  /** نوع الإجازة من أنواع الشركة (GET /leaves/types) */
  @IsOptional()
  @IsUUID('4', { message: 'نوع الإجازة غير صالح' })
  leaveTypeId?: string;

  /**
   * مفتاح النوع: annual أو unpaid أو other (نسخ التطبيق القديمة)، أو مفتاح نوع
   * من أنواع الشركة. يكفي هو أو `leaveTypeId`.
   */
  @IsOptional()
  @IsString({ message: 'نوع الإجازة غير صالح' })
  @MaxLength(30)
  type?: string;

  /** نصف يوم (البداية = النهاية): الأول من الوردية أو الثاني */
  @IsOptional()
  @IsIn(['first', 'second'], { message: 'نصف اليوم: first أو second' })
  halfDay?: LeaveHalf;

  /** إجازة بالساعات: بدايتها (ISO) في يوم الإجازة */
  @IsOptional()
  @IsISO8601({}, { message: 'بداية الساعات غير صالحة' })
  fromTime?: string;

  /** نهاية الساعات (ISO) */
  @IsOptional()
  @IsISO8601({}, { message: 'نهاية الساعات غير صالحة' })
  toTime?: string;

  @IsOptional()
  @IsString()
  @MaxLength(1000, { message: 'السبب طويل جداً (الحد الأقصى 1000 حرف)' })
  reason?: string;

  /** معرّفات مرفقات الطلب (صور أو PDF من POST /files/request) */
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(5, { message: 'أقصى عدد للمرفقات 5' })
  @IsUUID('4', { each: true, message: 'ملف مرفق غير صالح' })
  attachmentFileIds?: string[];

  /** الموظف البديل وصلاحياته — للتسجيل من الإدارة (طلب الموظف لنفسه يختاره من يعتمده) */
  @IsOptional()
  @ValidateNested()
  @Type(() => SubstituteDto)
  substitute?: SubstituteDto | null;
}
