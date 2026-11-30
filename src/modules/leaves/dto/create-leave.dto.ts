// src/modules/leaves/dto/create-leave.dto.ts
import { Type } from 'class-transformer';
import {
  ArrayMaxSize,
  IsArray,
  IsDateString,
  IsEnum,
  IsOptional,
  IsString,
  IsUUID,
  MaxLength,
  ValidateNested,
} from 'class-validator';
import { SubstituteDto } from '../../approvals/dto/approvals.dto';
import { LeaveType } from '../entities/leave-request.entity';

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

  @IsEnum(LeaveType, { message: 'نوع الإجازة غير صالح' })
  type!: LeaveType;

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
