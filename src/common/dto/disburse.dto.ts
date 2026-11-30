import { IsIn, IsOptional } from 'class-validator';
import { PAYOUT_PAYMENT_METHODS } from '../enums/payout.enums';

/** تأكيد صرف مباشر: من أين دُفع (غيابه = نقداً) */
export class DisburseDto {
  /** cash أو bank_transfer */
  @IsOptional()
  @IsIn(PAYOUT_PAYMENT_METHODS, { message: 'طريقة الدفع غير صالحة' })
  paymentMethod?: string;
}
