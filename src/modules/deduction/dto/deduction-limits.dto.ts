import { IsDateString, IsOptional, IsUUID } from 'class-validator';

export class DeductionLimitsQueryDto {
  /** تاريخ بدء الخصم: يُراجَع شهره (غيابه = هذا الشهر) */
  @IsOptional()
  @IsDateString({}, { message: 'التاريخ غير صالح' })
  date?: string;

  /** الخصم الذي يُعدَّل: لا يُحسب مع ما عليه */
  @IsOptional()
  @IsUUID('all', { message: 'الخصم غير صالح' })
  excludeId?: string;
}
