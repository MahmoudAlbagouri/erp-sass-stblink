// src/modules/loans/dto/create-loan.dto.ts
import {
  IsNotEmpty,
  IsNumber,
  IsOptional,
  IsPositive,
  IsString,
  IsDateString,
  Min,
  IsEnum,
} from 'class-validator';
import { PayoutMethod } from '../../../common/enums/payout.enums';

/** أقل عدد لأقساط القرض (تعيده GET /loans/my-limits مع أقل قيمة) */
export const MIN_LOAN_INSTALLMENTS = 2;

export class CreateLoanDto {
  @IsNumber()
  // أقل قيمة من إعدادات الشركة (LoansService)
  @IsPositive({ message: 'قيمة القرض يجب أن تكون أكبر من صفر' })
  @IsNotEmpty()
  totalAmount!: number;

  @IsNumber()
  @Min(MIN_LOAN_INSTALLMENTS, {
    message: `عدد الأقساط يجب أن يكون ${MIN_LOAN_INSTALLMENTS} على الأقل`,
  })
  @IsNotEmpty()
  installmentsCount!: number;

  @IsString()
  @IsOptional()
  reason?: string;

  @IsDateString()
  @IsNotEmpty()
  startDate!: string;

  /**
   * كيف يُسدَّد: payroll خصم من المسير (الافتراضي)، direct يُحصَّل من الموظف خارجه.
   * تحدده الإدارة: طلب الموظف لنفسه من المسير دائماً.
   */
  @IsOptional()
  @IsEnum(PayoutMethod, { message: 'طريقة السداد غير صالحة' })
  repaymentMethod?: PayoutMethod;
}
