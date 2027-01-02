import {
  IsUUID,
  IsNumber,
  IsDateString,
  IsOptional,
  IsString,
  Min,
  IsInt,
  IsEnum,
  IsIn,
} from 'class-validator';
import {
  DEDUCTION_TYPES,
  type DeductionType,
} from '../../../common/constants/pay-types';
import {
  PAYOUT_PAYMENT_METHODS,
  PayoutMethod,
} from '../../../common/enums/payout.enums';
import { DeductionStatus } from '../entities/deduction.entity';

export class CreateDeductionDto {
  @IsUUID()
  employeeId!: string;

  @IsString()
  name!: string;

  /**
   * penalty جزاء / damage تلفيات / custody عجز عهدة / overpayment استرداد زائد /
   * services سكن أو خدمات / other؛ غيابه = غير مصنّف
   */
  @IsOptional()
  @IsIn(DEDUCTION_TYPES, { message: 'النوع غير صالح' })
  type?: DeductionType | null;

  @IsNumber()
  @Min(0.01)
  totalAmount!: number;

  @IsDateString()
  startDate!: string;

  @IsInt()
  @Min(1)
  installmentsCount!: number;

  @IsString()
  @IsOptional()
  notes?: string;

  /**
   * pending (الافتراضي) أو active لمن يملك صلاحية الاعتماد. في التعديل لا
   * تتغير: للاعتماد والإلغاء مسارهما
   */
  @IsEnum(DeductionStatus)
  @IsOptional()
  status?: DeductionStatus;

  /** payroll: مع المسير · direct: يُصرف مباشرة في تاريخ الصرف بقيده */
  @IsOptional()
  @IsEnum(PayoutMethod, { message: 'طريقة الصرف غير صالحة' })
  payoutMethod?: PayoutMethod;

  /** من أين يُدفع الصرف المباشر: cash أو bank_transfer */
  @IsOptional()
  @IsIn(PAYOUT_PAYMENT_METHODS, { message: 'طريقة الدفع غير صالحة' })
  payoutPaymentMethod?: string;
}
