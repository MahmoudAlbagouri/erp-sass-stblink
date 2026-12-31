// src/modules/advances/dto/create-advance.dto.ts
import {
  IsNotEmpty,
  IsNumber,
  IsString,
  IsOptional,
  Min,
  IsDateString,
  IsEnum,
} from 'class-validator';
import { PayoutMethod } from '../../../common/enums/payout.enums';

export class CreateAdvanceDto {
  @IsNumber()
  @Min(1)
  @IsNotEmpty()
  amount!: number;

  @IsString()
  @IsOptional()
  reason?: string;

  // تاريخ السداد (مثلاً: 2026-07-30 لخصمها من راتب يوليو)
  @IsDateString()
  @IsNotEmpty()
  repaymentDate!: string;

  /**
   * كيف يُسدَّد: payroll خصم من المسير (الافتراضي)، direct يُحصَّل من الموظف خارجه.
   * تحدده الإدارة: طلب الموظف لنفسه من المسير دائماً.
   */
  @IsOptional()
  @IsEnum(PayoutMethod, { message: 'طريقة السداد غير صالحة' })
  repaymentMethod?: PayoutMethod;
}
