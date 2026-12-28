import { PartialType } from '@nestjs/swagger';
import {
  IsIn,
  IsInt,
  IsOptional,
  IsString,
  Matches,
  Max,
  MaxLength,
  Min,
} from 'class-validator';
import { LeaveAllowanceReason } from '../entities/leave-allowance-change.entity';

const DATE_ONLY = /^\d{4}-\d{2}-\d{2}$/;
const DATE_MESSAGE = 'تاريخ السريان بصيغة YYYY-MM-DD';
const REASON_MESSAGE = 'سبب التغيير غير معروف';

/** أسباب يختارها المستخدم (الافتتاحي وزيادة القانون يسجّلهما النظام) */
export const LEAVE_ALLOWANCE_REASONS = Object.values(
  LeaveAllowanceReason,
).filter(
  (reason) =>
    reason !== LeaveAllowanceReason.OPENING &&
    reason !== LeaveAllowanceReason.LAW,
);

/** أيام إجازة سنوية تسري من يوم: تغيير سابق يُضاف للسجل، أو قادم يُجدول */
export class CreateLeaveAllowanceDto {
  /** أول يوم تسري فيه (YYYY-MM-DD)، من بداية العقد فما بعدها. بعد اليوم = مجدول */
  @Matches(DATE_ONLY, { message: DATE_MESSAGE })
  effectiveFrom!: string;

  /** أيام الإجازة في السنة الكاملة (0 – 365) */
  @IsInt({ message: 'أيام الإجازة عدد صحيح' })
  @Min(0)
  @Max(365)
  days!: number;

  /** السبب: raise · renewal · decrease · correction · other */
  @IsIn(LEAVE_ALLOWANCE_REASONS, { message: REASON_MESSAGE })
  reason!: LeaveAllowanceReason;

  /** ملاحظة (اختيارية) */
  @IsOptional()
  @IsString()
  @MaxLength(500)
  note?: string;
}

/** تعديل فترة في السجل: تاريخها أو أيامها أو سببها */
export class UpdateLeaveAllowanceDto extends PartialType(
  CreateLeaveAllowanceDto,
) {}

/** حقول التغيير مع تعديل العقد (كلها اختيارية: الأجهزة القديمة لا ترسلها) */
export class LeaveAllowanceMetaDto {
  /** من متى تسري أيام الإجازة الجديدة (الافتراضي اليوم). تاريخ بداية العقد = تصحيح لكل المدة */
  @IsOptional()
  @Matches(DATE_ONLY, { message: DATE_MESSAGE })
  annualLeaveFrom?: string;

  /** سبب تغيير أيام الإجازة (الافتراضي other) */
  @IsOptional()
  @IsIn(LEAVE_ALLOWANCE_REASONS, { message: REASON_MESSAGE })
  annualLeaveReason?: LeaveAllowanceReason;
}
