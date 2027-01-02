import {
  IsIn,
  IsOptional,
  IsString,
  Matches,
  MaxLength,
} from 'class-validator';
import {
  DEFERRAL_REASONS,
  type DeferralReason,
} from '../entities/installment-deferral.entity';

/** تأجيل قسط شهر من قرض أو سلفة أو خصم */
export class DeferInstallmentDto {
  /** شهر المسير المؤجَّل قسطه (YYYY-MM)؛ غيابه = الشهر الحالي */
  @IsOptional()
  @Matches(/^\d{4}-(0[1-9]|1[0-2])$/, { message: 'الشهر غير صالح' })
  month?: string;

  /** hardship / medical / unpaid_leave / low_salary / employee_request / other */
  @IsIn(DEFERRAL_REASONS, { message: 'اختر سبب التأجيل' })
  reason!: DeferralReason;

  @IsOptional()
  @IsString()
  @MaxLength(500)
  note?: string;
}
