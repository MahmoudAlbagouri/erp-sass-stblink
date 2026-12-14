// src/modules/settlements/dto/confirm-settlement.dto.ts
import {
  PAYOUT_PAYMENT_METHODS,
  PayoutMethod,
} from '../../../common/enums/payout.enums';
import {
  IsUUID,
  IsDateString,
  IsEnum,
  IsIn,
  IsNumber,
  IsOptional,
  IsPositive,
  IsString,
  MaxLength,
  ValidateIf,
} from 'class-validator';
import { SettlementType } from '../entities/settlement.entity';

/**
 * ✅ ملاحظة تصميم مهمة: لا يحتوي هذا الـ DTO على unusedLeaveDays/dailyRate/
 * totalAmount كمدخلات من العميل كما كان سابقاً. هذه القيم تُحسب الآن دائماً
 * من طرف الخادم (بناءً على الرصيد الفعلي والراتب المسجّل)، لمنع أي تلاعب
 * من الواجهة الأمامية بقيمة التسوية المالية.
 */
export class ConfirmSettlementDto {
  @IsUUID('4', { message: 'معرّف الموظف غير صالح' })
  employeeId!: string;

  @IsDateString({}, { message: 'تاريخ التسوية غير صالح' })
  settlementDate!: string;

  @IsEnum(SettlementType, {
    message: 'نوع التسوية يجب أن يكون FULL (كاملة) أو PARTIAL (جزئية)',
  })
  settlementType!: SettlementType;

  /** إلزامي فقط في حالة PARTIAL — عدد الأيام المطلوب صرفها، ويقبل كسر اليوم */
  @ValidateIf(
    (o: ConfirmSettlementDto) => o.settlementType === SettlementType.PARTIAL,
  )
  @IsNumber(
    { maxDecimalPlaces: 3 },
    { message: 'عدد الأيام غير صالح (ثلاث خانات عشرية على الأكثر)' },
  )
  @IsPositive({ message: 'عدد الأيام يجب أن يكون أكبر من صفر' })
  daysToSettle?: number;

  @IsOptional()
  @IsString()
  @MaxLength(1000, { message: 'الملاحظات طويلة جداً (الحد الأقصى 1000 حرف)' })
  notes?: string;

  /** payroll: مع المسير · direct: يُصرف مباشرة في تاريخ الصرف بقيده */
  @IsOptional()
  @IsEnum(PayoutMethod, { message: 'طريقة الصرف غير صالحة' })
  payoutMethod?: PayoutMethod;

  /** من أين يُدفع الصرف المباشر: cash أو bank_transfer */
  @IsOptional()
  @IsIn(PAYOUT_PAYMENT_METHODS, { message: 'طريقة الدفع غير صالحة' })
  payoutPaymentMethod?: string;

  /** تاريخ الصرف المباشر (غيابه = تاريخ التسوية) */
  @IsOptional()
  @IsDateString({}, { message: 'تاريخ الصرف غير صالح' })
  payoutDate?: string;
}
