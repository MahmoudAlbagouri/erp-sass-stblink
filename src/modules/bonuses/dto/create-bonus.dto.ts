import {
  IsUUID,
  IsNumber,
  IsDateString,
  IsOptional,
  IsString,
  Min,
  IsEnum,
  IsIn,
} from 'class-validator';
import {
  BONUS_TYPES,
  type BonusType,
} from '../../../common/constants/pay-types';
import {
  PAYOUT_PAYMENT_METHODS,
  PayoutMethod,
} from '../../../common/enums/payout.enums';
import { BonusStatus } from '../entities/bonus.entity';

export class CreateBonusDto {
  @IsUUID()
  employeeId!: string;

  /** performance / sales / holiday / annual / attendance / other؛ غيابه = غير مصنّف */
  @IsOptional()
  @IsIn(BONUS_TYPES, { message: 'النوع غير صالح' })
  type?: BonusType | null;

  @IsNumber()
  @Min(0.01)
  amount!: number;

  @IsDateString()
  payoutDate!: string; // YYYY-MM-DD

  @IsString()
  @IsOptional()
  notes?: string;

  /**
   * pending (الافتراضي) أو approved لمن يملك صلاحية الاعتماد. في التعديل لا
   * تتغير: للاعتماد والرفض مسارهما
   */
  @IsEnum(BonusStatus)
  @IsOptional()
  status?: BonusStatus;

  /** payroll: مع المسير · direct: يُصرف مباشرة في تاريخ الصرف بقيده */
  @IsOptional()
  @IsEnum(PayoutMethod, { message: 'طريقة الصرف غير صالحة' })
  payoutMethod?: PayoutMethod;

  /** من أين يُدفع الصرف المباشر: cash أو bank_transfer */
  @IsOptional()
  @IsIn(PAYOUT_PAYMENT_METHODS, { message: 'طريقة الدفع غير صالحة' })
  payoutPaymentMethod?: string;
}
