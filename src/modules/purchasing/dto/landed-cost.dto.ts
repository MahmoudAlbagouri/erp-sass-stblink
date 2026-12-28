// src/modules/purchasing/dto/landed-cost.dto.ts
import { PartialType } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import {
  ArrayMaxSize,
  ArrayMinSize,
  IsArray,
  IsDateString,
  IsIn,
  IsNumber,
  IsOptional,
  IsString,
  IsUUID,
  Max,
  MaxLength,
  Min,
  ValidateNested,
} from 'class-validator';
import {
  LANDED_CHARGE_TYPES,
  LANDED_COST_CANCEL_REASONS,
  REASON_MESSAGE,
  type LandedChargeType,
  type LandedCostCancelReason,
} from '../../../common/constants/commerce-reasons';
import { PaginationQueryDto } from '../../../common/dto/pagination.dto';
import {
  LandedCostMethod,
  LandedCostStatus,
} from '../entities/landed-cost.entity';

export const LANDED_PAYMENT_METHODS = [
  'cash',
  'bank_transfer',
  'card',
  'cheque',
] as const;

/** بند تكلفة: إما على الحساب لمورد الخدمة (supplierId) أو مدفوع فوراً (paymentMethod) */
export class LandedChargeDto {
  /**
   * freight (شحن دولي)، customs (رسوم جمركية)، clearance (تخليص)، insurance،
   * port_fees (موانئ وأرضيات)، inland_transport (نقل داخلي)، other
   */
  @IsIn(LANDED_CHARGE_TYPES, { message: REASON_MESSAGE })
  type!: LandedChargeType;

  @IsOptional()
  @IsString()
  @MaxLength(200)
  description?: string;

  /** المبلغ قبل الضريبة */
  @IsNumber({ maxDecimalPlaces: 3 })
  @Min(0.001, { message: 'مبلغ التكلفة يجب أن يكون أكبر من صفر' })
  amount!: number;

  /** نسبة ضريبة القيمة المضافة على الخدمة % (الرسوم الجمركية غالباً 0) */
  @IsOptional()
  @IsNumber({ maxDecimalPlaces: 2 })
  @Min(0)
  @Max(100)
  taxRate?: number;

  /**
   * مبلغ ضريبة صريح يتقدّم على النسبة — مثل ضريبة الاستيراد المحصّلة في
   * الجمارك على قيمة البضاعة لا على الرسوم
   */
  @IsOptional()
  @IsNumber({ maxDecimalPlaces: 3 })
  @Min(0)
  taxAmount?: number;

  /** على الحساب: مورد الخدمة (شركة الشحن، المخلّص) — يزيد المستحق له */
  @IsOptional()
  @IsUUID()
  supplierId?: string;

  /** مدفوعة فوراً: cash / bank_transfer / card / cheque */
  @IsOptional()
  @IsIn(LANDED_PAYMENT_METHODS)
  paymentMethod?: (typeof LANDED_PAYMENT_METHODS)[number];

  /** رقم فاتورة شركة الشحن أو البيان الجمركي */
  @IsOptional()
  @IsString()
  @MaxLength(80)
  reference?: string;
}

/** نصيب سطر فاتورة في التوزيع اليدوي */
export class ManualAllocationDto {
  @IsUUID()
  invoiceLineId!: string;

  @IsNumber({ maxDecimalPlaces: 3 })
  @Min(0)
  amount!: number;
}

export class CreateLandedCostDto {
  /** تاريخ المستند (يوم القيد) */
  @IsDateString()
  date!: string;

  /** value (بالقيمة، الافتراضي) / quantity (بالكمية) / manual (يدوي) */
  @IsOptional()
  @IsIn(Object.values(LandedCostMethod))
  method?: LandedCostMethod;

  /** فواتير شراء معتمدة تُحمَّل عليها التكاليف */
  @IsArray()
  @ArrayMinSize(1, { message: 'اختر فاتورة شراء واحدة على الأقل' })
  @ArrayMaxSize(50)
  @IsUUID('all', { each: true })
  invoiceIds!: string[];

  @IsArray()
  @ArrayMinSize(1, { message: 'أضف تكلفة واحدة على الأقل' })
  @ArrayMaxSize(30)
  @ValidateNested({ each: true })
  @Type(() => LandedChargeDto)
  charges!: LandedChargeDto[];

  /** للتوزيع اليدوي فقط: مبلغ لكل سطر (مجموعها = ما يُوزَّع) */
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(2000)
  @ValidateNested({ each: true })
  @Type(() => ManualAllocationDto)
  allocations?: ManualAllocationDto[];

  @IsOptional()
  @IsString()
  @MaxLength(500)
  note?: string | null;
}

export class UpdateLandedCostDto extends PartialType(CreateLandedCostDto) {}

export class CancelLandedCostDto {
  /**
   * amount_error (مبلغ خاطئ)، wrong_invoices، charge_refunded (استُرد)،
   * duplicate، entry_error، other (يحتاج ملاحظة)
   */
  @IsIn(LANDED_COST_CANCEL_REASONS, { message: REASON_MESSAGE })
  reason!: LandedCostCancelReason;

  @IsOptional()
  @IsString()
  @MaxLength(300)
  note?: string;
}

export class LandedCostQueryDto extends PaginationQueryDto {
  @IsOptional()
  @IsIn(Object.values(LandedCostStatus))
  status?: LandedCostStatus;

  /** تكاليف فاتورة شراء بعينها */
  @IsOptional()
  @IsUUID()
  invoiceId?: string;

  /** رقم المستند أو رقم فاتورة الشراء */
  @IsOptional()
  @IsString()
  @MaxLength(100)
  search?: string;
}
