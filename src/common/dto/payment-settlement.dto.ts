// src/common/dto/payment-settlement.dto.ts
//
// ما يشترك فيه قبض العملاء وسداد الموردين: التوزيع اليدوي على الفواتير،
// وإلغاء السند بسبب من قائمة ثابتة.

import {
  IsIn,
  IsNumber,
  IsOptional,
  IsString,
  IsUUID,
  MaxLength,
  Min,
} from 'class-validator';
import {
  PAYMENT_CANCEL_REASON_MESSAGE,
  PAYMENT_CANCEL_REASONS,
  type PaymentCancelReason,
} from '../constants/payment-cancel-reasons';

/** جزء من دفعة على الحساب يذهب لفاتورة اختارها المستخدم */
export class PaymentAllocationDto {
  @IsUUID()
  invoiceId!: string;

  @IsNumber({ maxDecimalPlaces: 3 })
  @Min(0.001, { message: 'مبلغ التوزيع يجب أن يكون أكبر من صفر' })
  amount!: number;
}

export class CancelPaymentDto {
  /**
   * سبب الإلغاء من قائمة ثابتة: amount_error (خطأ في المبلغ)، wrong_party
   * (سُجّل على غير صاحبه)، wrong_method، wrong_date، duplicate (مسجّل مرتين)،
   * bounced_cheque (شيك مرتد)، other. اختياري للتوافق مع العملاء القدامى —
   * لوحة التحكم تطلبه دائماً.
   */
  @IsOptional()
  @IsIn(PAYMENT_CANCEL_REASONS, { message: PAYMENT_CANCEL_REASON_MESSAGE })
  reason?: PaymentCancelReason;

  /** ملاحظة على الإلغاء (ما حدث بالتفصيل) */
  @IsOptional()
  @IsString()
  @MaxLength(300)
  note?: string;
}
