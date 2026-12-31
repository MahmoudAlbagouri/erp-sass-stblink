import {
  IsDateString,
  IsEnum,
  IsIn,
  IsNumber,
  IsOptional,
  IsPositive,
  IsString,
  MaxLength,
} from 'class-validator';
import {
  PAYOUT_PAYMENT_METHODS,
  PayoutMethod,
} from '../../../common/enums/payout.enums';
import {
  REJECT_REASONS,
  type RejectReason,
} from '../../approvals/reject-reasons';
import {
  DEBT_PAYMENT_CANCEL_REASONS,
  type DebtPaymentCancelReason,
} from '../entities/employee-debt-payment.entity';

/** تحصيل سداد من الموظف مباشرة */
export class CollectDebtDto {
  /** غيابه = القسط الشهري للقرض (أو باقيه إن قل عنه)، وكل المتبقي للسلفة */
  @IsOptional()
  @IsNumber({}, { message: 'المبلغ غير صالح' })
  @IsPositive({ message: 'المبلغ يجب أن يكون أكبر من صفر' })
  amount?: number;

  /** cash (الافتراضي) أو bank_transfer */
  @IsOptional()
  @IsIn(PAYOUT_PAYMENT_METHODS, { message: 'طريقة الدفع غير صالحة' })
  paymentMethod?: string;

  /** يوم الدفع: اليوم إن غاب، ولا يكون في المستقبل */
  @IsOptional()
  @IsDateString({}, { message: 'تاريخ التحصيل غير صالح' })
  paidOn?: string;

  @IsOptional()
  @IsString()
  @MaxLength(500)
  note?: string;
}

export class CancelDebtPaymentDto {
  /** wrong_amount / not_received / duplicate / other */
  @IsIn(DEBT_PAYMENT_CANCEL_REASONS, { message: 'سبب الإلغاء غير صالح' })
  reason!: DebtPaymentCancelReason;
}

/** إلغاء قرض أو سلفة معتمدة لم يُسدَّد منها شيء */
export class CancelDebtDto {
  /** سبب الإلغاء من قائمة أسباب الرفض (mistake / withdrawn / …) */
  @IsIn(REJECT_REASONS, { message: 'اختر سبب الإلغاء' })
  reasonCode!: RejectReason;

  @IsOptional()
  @IsString()
  @MaxLength(1000)
  notes?: string;

  /** إن كان المبلغ سُلّم: كيف أعاده الموظف (غيابه = كما سُلّم) */
  @IsOptional()
  @IsIn(PAYOUT_PAYMENT_METHODS, { message: 'طريقة الدفع غير صالحة' })
  refundMethod?: string;
}

/** كيف يُسدَّد القرض أو السلفة من الآن */
export class RepaymentMethodDto {
  /** payroll: خصم من المسير · direct: يُحصَّل من الموظف خارجه */
  @IsEnum(PayoutMethod, { message: 'طريقة السداد غير صالحة' })
  repaymentMethod!: PayoutMethod;
}
