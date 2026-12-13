// src/modules/eos/dto/create-eos.dto.ts
import {
  IsUUID,
  IsDateString,
  IsOptional,
  IsString,
  IsIn,
  IsEnum,
  IsNumber,
  Min,
} from 'class-validator';
import {
  PAYOUT_PAYMENT_METHODS,
  PayoutMethod,
} from '../../../common/enums/payout.enums';
import { EOSReason } from '../entities/eos.entity';

// استخراج القيم العربية المسموحة من الـ Enum
const ALLOWED_REASONS = Object.values(EOSReason);

export class CreateEOSDto {
  @IsUUID()
  employeeId!: string;

  @IsDateString()
  terminationDate!: string;

  // ✅ التغيير الجوهري: استخدام IsIn بدلاً من IsEnum للتحقق من القيم العربية
  @IsIn(ALLOWED_REASONS, {
    message: `السبب يجب أن يكون أحد القيم التالية: ${ALLOWED_REASONS.join(', ')}`,
  })
  reason!: EOSReason;

  @IsDateString()
  payoutDate!: string;

  @IsString()
  @IsOptional()
  notes?: string;

  /** payroll: مع المسير · direct: يُصرف مباشرة في تاريخ الصرف بقيده */
  @IsOptional()
  @IsEnum(PayoutMethod, { message: 'طريقة الصرف غير صالحة' })
  payoutMethod?: PayoutMethod;

  /** من أين يُدفع الصرف المباشر: cash أو bank_transfer */
  @IsOptional()
  @IsIn(PAYOUT_PAYMENT_METHODS, { message: 'طريقة الدفع غير صالحة' })
  payoutPaymentMethod?: string;

  /** مبلغ تحدده الإدارة بدل المحسوب (دولة بلا صيغة، أو اتفاق) — يُحفظ المحسوب معه */
  @IsOptional()
  @IsNumber({ maxDecimalPlaces: 3 }, { message: 'المبلغ غير صالح' })
  @Min(0, { message: 'المبلغ غير صالح' })
  amount?: number;
}

/** حساب نهاية الخدمة قبل تسجيلها (لا يُحفظ شيء) */
export class PreviewEOSDto {
  /** سجل يُعدَّل الآن: لا يُعدّ نهاية خدمة سابقة لنفسه */
  @IsOptional()
  @IsUUID()
  eosId?: string;

  @IsUUID()
  employeeId!: string;

  @IsDateString()
  terminationDate!: string;

  @IsIn(ALLOWED_REASONS, {
    message: `السبب يجب أن يكون أحد القيم التالية: ${ALLOWED_REASONS.join(', ')}`,
  })
  reason!: EOSReason;
}
