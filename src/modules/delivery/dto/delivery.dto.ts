// src/modules/delivery/dto/delivery.dto.ts
import { PartialType } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import {
  ArrayMaxSize,
  ArrayMinSize,
  IsArray,
  IsBoolean,
  IsDateString,
  IsEnum,
  IsIn,
  IsInt,
  IsNotEmpty,
  IsNumber,
  IsOptional,
  IsString,
  IsUUID,
  Max,
  MaxLength,
  Min,
  ValidateIf,
  ValidateNested,
} from 'class-validator';
import {
  DELIVERY_CANCEL_REASONS,
  DELIVERY_FAIL_REASONS,
  REASON_MESSAGE,
  RETURN_CONDITIONS,
  SETTLEMENT_CANCEL_REASONS,
  type DeliveryCancelReason,
  type DeliveryFailReason,
  type ReturnCondition,
  type SettlementCancelReason,
} from '../../../common/constants/commerce-reasons';
import { PaginationQueryDto } from '../../../common/dto/pagination.dto';
import { SalesLineDto } from '../../sales/dto/sales.dto';
import {
  PAYMENT_METHOD_MESSAGE,
  PUBLIC_PAYMENT_METHODS,
  SalesPaymentMethod,
} from '../../sales/entities/customer-payment.entity';
import {
  DeliveryAgentType,
  DeliveryOrderStatus,
  DeliveryPaymentMode,
  SHORTAGE_ACTIONS,
  type ShortageAction,
} from '../entities/delivery.entity';

const MONEY = { maxDecimalPlaces: 3 };

// ══════════════════════════ جهات التوصيل ══════════════════════════

export class CreateDeliveryAgentDto {
  @IsEnum(DeliveryAgentType, { message: 'النوع: طيار أو شركة شحن' })
  type!: DeliveryAgentType;

  @IsString()
  @IsNotEmpty({ message: 'الاسم مطلوب' })
  @MaxLength(150)
  name!: string;

  @IsOptional()
  @IsString()
  @MaxLength(30)
  phone?: string | null;

  /** أجرة الطيار أو رسوم الشركة لكل أوردر (تُقترح عند الإسناد) */
  @IsOptional()
  @IsNumber(MONEY)
  @Min(0)
  defaultFee?: number;

  /** رسوم التحصيل % من المبلغ المحصّل */
  @IsOptional()
  @IsNumber({ maxDecimalPlaces: 2 })
  @Min(0)
  @Max(100)
  codFeePercent?: number;

  @IsOptional()
  @IsBoolean()
  isActive?: boolean;

  @IsOptional()
  @IsString()
  @MaxLength(300)
  note?: string | null;
}

export class UpdateDeliveryAgentDto extends PartialType(
  CreateDeliveryAgentDto,
) {}

export class DeliveryAgentQueryDto {
  @IsOptional()
  @IsEnum(DeliveryAgentType)
  type?: DeliveryAgentType;

  /** "true" = النشطة فقط */
  @IsOptional()
  @IsIn(['true', 'false'])
  active?: 'true' | 'false';
}

// ══════════════════════════ المناطق ══════════════════════════

export class CreateDeliveryZoneDto {
  @IsString()
  @IsNotEmpty({ message: 'اسم المنطقة مطلوب' })
  @MaxLength(120)
  name!: string;

  /** رسوم التوصيل على العميل */
  @IsNumber(MONEY)
  @Min(0)
  fee!: number;

  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(10080)
  estimatedMinutes?: number | null;

  @IsOptional()
  @IsBoolean()
  isActive?: boolean;
}

export class UpdateDeliveryZoneDto extends PartialType(CreateDeliveryZoneDto) {}

// ══════════════════════════ الأوردرات ══════════════════════════

export class CreateDeliveryOrderDto {
  /** المخزن الذي تخرج منه البضاعة */
  @IsUUID(undefined, { message: 'المخزن مطلوب' })
  warehouseId!: string;

  /** عميل مسجّل (اختياري) */
  @IsOptional()
  @IsUUID()
  customerId?: string | null;

  @IsString()
  @IsNotEmpty({ message: 'اسم المستلم مطلوب' })
  @MaxLength(150)
  recipientName!: string;

  @IsString()
  @IsNotEmpty({ message: 'رقم الجوال مطلوب' })
  @MaxLength(30)
  phone!: string;

  @IsString()
  @IsNotEmpty({ message: 'العنوان مطلوب' })
  @MaxLength(500)
  address!: string;

  /** موقع المستلم: خط العرض (اختياري، مع خط الطول معاً) */
  @IsOptional()
  @ValidateIf((_, value) => value !== null)
  @IsNumber({}, { message: 'خط العرض غير صالح' })
  @Min(-90)
  @Max(90)
  latitude?: number | null;

  /** موقع المستلم: خط الطول */
  @IsOptional()
  @ValidateIf((_, value) => value !== null)
  @IsNumber({}, { message: 'خط الطول غير صالح' })
  @Min(-180)
  @Max(180)
  longitude?: number | null;

  @IsOptional()
  @IsUUID()
  zoneId?: string | null;

  /** رسوم التوصيل على العميل. الافتراضي رسوم المنطقة (أو 0) */
  @IsOptional()
  @IsNumber(MONEY)
  @Min(0)
  deliveryFee?: number;

  @IsEnum(DeliveryPaymentMode, {
    message: 'طريقة الدفع: تحصيل عند الاستلام أو مدفوع مقدماً',
  })
  paymentMode!: DeliveryPaymentMode;

  /** للمدفوع مقدماً: كيف دُفع (تحويل، بطاقة…) */
  @IsOptional()
  @IsIn(PUBLIC_PAYMENT_METHODS, { message: PAYMENT_METHOD_MESSAGE })
  prepaidMethod?: SalesPaymentMethod;

  /** إسناد فوري لطيار أو شركة شحن (اختياري) */
  @IsOptional()
  @IsUUID()
  agentId?: string | null;

  /** تكلفة التوصيل علينا. الافتراضي من بيانات الجهة */
  @IsOptional()
  @IsNumber(MONEY)
  @Min(0)
  agentFee?: number;

  @IsOptional()
  @IsString()
  @MaxLength(80)
  trackingNumber?: string | null;

  /**
   * موعد التسليم المتفق عليه مع العميل (اختياري) — به يُقاس التسليم في الموعد
   */
  @IsOptional()
  @ValidateIf((_, value) => value !== null)
  @IsDateString({}, { message: 'موعد التسليم غير صالح' })
  promisedAt?: string | null;

  @IsOptional()
  @IsString()
  @MaxLength(500)
  note?: string | null;

  @IsArray()
  @ArrayMinSize(1, { message: 'أضف صنفاً واحداً على الأقل' })
  @ArrayMaxSize(200)
  @ValidateNested({ each: true })
  @Type(() => SalesLineDto)
  lines!: SalesLineDto[];
}

export class AssignDeliveryOrderDto {
  @IsUUID(undefined, { message: 'اختر الطيار أو شركة الشحن' })
  agentId!: string;

  /** تكلفة التوصيل علينا. الافتراضي من بيانات الجهة */
  @IsOptional()
  @IsNumber(MONEY)
  @Min(0)
  agentFee?: number;

  @IsOptional()
  @IsString()
  @MaxLength(80)
  trackingNumber?: string | null;
}

export class FailDeliveryOrderDto {
  /** سبب عدم التسليم من القائمة الثابتة (رفض، لا يرد، عنوان خطأ…) */
  @IsOptional()
  @IsIn(DELIVERY_FAIL_REASONS, { message: REASON_MESSAGE })
  reasonCode?: DeliveryFailReason;

  /** نص السبب: إجباري بلا reasonCode أو مع "other"، واختياري غير ذلك */
  @ValidateIf(
    (dto: FailDeliveryOrderDto) =>
      !dto.reasonCode || dto.reasonCode === 'other' || dto.reason != null,
  )
  @IsString()
  @IsNotEmpty({ message: 'سبب عدم التسليم مطلوب' })
  @MaxLength(300)
  reason?: string;
}

/** إلغاء أوردر قبل خروجه */
export class CancelDeliveryOrderDto {
  /** سبب الإلغاء من القائمة الثابتة */
  @IsOptional()
  @IsIn(DELIVERY_CANCEL_REASONS, { message: REASON_MESSAGE })
  reason?: DeliveryCancelReason;

  /** ملاحظة (إجبارية مع "other") */
  @ValidateIf(
    (dto: CancelDeliveryOrderDto) => dto.reason === 'other' || dto.note != null,
  )
  @IsString()
  @IsNotEmpty({ message: 'اكتب سبب الإلغاء' })
  @MaxLength(300)
  note?: string;
}

/** استلام بضاعة أوردر لم يُسلَّم في المخزن */
export class ReceiveDeliveryReturnDto {
  /**
   * حالة البضاعة الراجعة: sellable تعود للرصيد (الافتراضي)، damaged تعود ثم
   * تخرج تسويةً تالفة
   */
  @IsOptional()
  @IsIn(RETURN_CONDITIONS, { message: 'حالة البضاعة: سليمة أو تالفة' })
  condition?: ReturnCondition;
}

// ══════════════════════════ شاشة الطيار: الرفع ══════════════════════════

export const DRIVER_OPERATION_TYPES = ['pickup', 'deliver', 'fail'] as const;
export type DriverOperationType = (typeof DRIVER_OPERATION_TYPES)[number];

/** عملية سجّلها الطيار على جواله (ربما بلا إنترنت) وتُرفع لاحقاً */
export class DriverOperationDto {
  /** معرّف العملية على الجوال: نتيجتها تعود به */
  @IsUUID()
  id!: string;

  /** pickup استلم وخرج، deliver سلّم، fail لم يُسلَّم */
  @IsIn(DRIVER_OPERATION_TYPES, { message: 'نوع العملية غير معروف' })
  type!: DriverOperationType;

  @IsUUID()
  orderId!: string;

  /** متى وقعت فعلاً على الجوال (قد يسبق وقت الرفع بساعات) */
  @IsDateString()
  occurredAt!: string;

  /**
   * سبب عدم التسليم من القائمة الثابتة. نص حر عمداً: العملية وقعت على الجوال
   * (ربما بلا إنترنت)، فالقيمة غير المعروفة تُهمل ولا تُرفض بها العملية
   */
  @IsOptional()
  @IsString()
  @MaxLength(30)
  reasonCode?: string;

  /** نص سبب عدم التسليم — إجباري لـ fail إن لم يُرسل reasonCode */
  @ValidateIf(
    (op: DriverOperationDto) =>
      (op.type === 'fail' && !op.reasonCode) || op.reason != null,
  )
  @IsString()
  @IsNotEmpty({ message: 'سبب عدم التسليم مطلوب' })
  @MaxLength(300)
  reason?: string;

  /**
   * كود التسليم الذي أدخله الطيار (لـ deliver). نص حر عمداً: الكود الخطأ من
   * جوال بلا إنترنت لا يرفض التسليم — يُعلَّم "كود غير مطابق" للمراجعة
   */
  @IsOptional()
  @IsString()
  @MaxLength(10)
  code?: string;
}

export class DriverSyncDto {
  /** بترتيب وقوعها على الجوال */
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(100)
  @ValidateNested({ each: true })
  @Type(() => DriverOperationDto)
  operations!: DriverOperationDto[];
}

export class DeliveryOrderQueryDto extends PaginationQueryDto {
  /** حالة أو أكثر مفصولة بفاصلة: "new,assigned" */
  @IsOptional()
  @IsString()
  status?: string;

  @IsOptional()
  @IsUUID()
  agentId?: string;

  /** "true" = المنتهية غير المسوّاة فقط (للتسوية) */
  @IsOptional()
  @IsIn(['true', 'false'])
  unsettled?: 'true' | 'false';

  /** "true" = الراجعة التي لم تُستلم بضاعتها في المخزن بعد */
  @IsOptional()
  @IsIn(['true', 'false'])
  pendingReturn?: 'true' | 'false';

  /** رقم الأوردر أو الفاتورة أو اسم/جوال المستلم أو رقم البوليصة */
  @IsOptional()
  @IsString()
  @MaxLength(100)
  search?: string;

  @IsOptional()
  @IsDateString()
  from?: string;

  @IsOptional()
  @IsDateString()
  to?: string;
}

export const DELIVERY_STATUSES = Object.values(DeliveryOrderStatus);

// ══════════════════════════ التسويات ══════════════════════════

export class CreateDeliverySettlementDto {
  @IsUUID(undefined, { message: 'اختر الطيار أو شركة الشحن' })
  agentId!: string;

  /**
   * الأوردرات المنتهية (مسلّمة أو راجعة استُلمت بضاعتها) التي تشملها التسوية.
   * قد تكون فارغة إن كان على الجهة عجز مرحّل تسدده وحده
   */
  @IsArray()
  @ArrayMaxSize(1000)
  @IsUUID(undefined, { each: true })
  orderIds!: string[];

  /** رسوم الجهة الفعلية (كشف شركة الشحن). الافتراضي مجموع تكلفة الأوردرات */
  @IsOptional()
  @IsNumber(MONEY)
  @Min(0)
  feesTotal?: number;

  /** ما استُلم فعلاً من الجهة */
  @IsNumber(MONEY)
  receivedAmount!: number;

  @IsIn(PUBLIC_PAYMENT_METHODS, { message: PAYMENT_METHOD_MESSAGE })
  method!: SalesPaymentMethod;

  /**
   * العجز (إن وُجد): carry يُرحَّل على الجهة ويُضاف لمتوقع تسويتها القادمة،
   * write_off يُشطب إلى فروقات التسويات. الافتراضي write_off
   */
  @IsOptional()
  @IsIn(SHORTAGE_ACTIONS, { message: 'العجز: ترحيل أو شطب' })
  shortageAction?: ShortageAction;

  @IsOptional()
  @IsString()
  @MaxLength(500)
  note?: string | null;
}

/** إلغاء تسوية (آخر تسوية للجهة فقط): أوردراتها تعود غير مسوّاة */
export class CancelDeliverySettlementDto {
  @IsIn(SETTLEMENT_CANCEL_REASONS, { message: REASON_MESSAGE })
  reason!: SettlementCancelReason;

  /** ملاحظة (إجبارية مع "other") */
  @ValidateIf(
    (dto: CancelDeliverySettlementDto) =>
      dto.reason === 'other' || dto.note != null,
  )
  @IsString()
  @IsNotEmpty({ message: 'اكتب سبب الإلغاء' })
  @MaxLength(300)
  note?: string;
}

export class DeliverySettlementQueryDto extends PaginationQueryDto {
  @IsOptional()
  @IsUUID()
  agentId?: string;
}

// ══════════════════════════ كود التسليم والتتبع ══════════════════════════

/** تأكيد التسليم (من اللوحة أو شاشة الطيار) */
export class DeliverDeliveryOrderDto {
  /**
   * كود التسليم الذي أعطاه العميل (4 أرقام). من اللوحة اختياري؛ من شاشة الطيار
   * متصلاً إلزامي إن فرضته الإعدادات
   */
  @IsOptional()
  @IsString()
  @MaxLength(10)
  code?: string;
}

/** فحص كود التسليم من شاشة الطيار قبل تسجيل التسليم */
export class VerifyDeliveryCodeDto {
  @IsString()
  @IsNotEmpty({ message: 'اكتب كود التسليم' })
  @MaxLength(10)
  code!: string;
}

// ══════════════════════════ إعدادات التوصيل ══════════════════════════

/** قوالب واتساب لكل حدث: اسم القالب كما اعتُمد في Meta (فارغ = لا رسالة) */
export class WhatsAppTemplatesDto {
  /** عند خروج الأوردر: الاسم، الشركة، رقم الأوردر، كود التسليم، رابط التتبع */
  @IsOptional()
  @ValidateIf((_, value) => value !== null)
  @IsString()
  @MaxLength(100)
  dispatched?: string | null;

  /** عند التسليم: الاسم، الشركة، رقم الأوردر */
  @IsOptional()
  @ValidateIf((_, value) => value !== null)
  @IsString()
  @MaxLength(100)
  delivered?: string | null;

  /** عند عدم التسليم: الاسم، الشركة، رقم الأوردر، رابط التتبع */
  @IsOptional()
  @ValidateIf((_, value) => value !== null)
  @IsString()
  @MaxLength(100)
  failed?: string | null;
}

export class UpdateDeliverySettingsDto {
  /** التسليم بكود العميل إلزامي على شاشة الطيار */
  @IsOptional()
  @IsBoolean()
  requireDeliveryCode?: boolean;

  /** إرسال واتساب تلقائي للعميل عند تغيّر حالة الأوردر */
  @IsOptional()
  @IsBoolean()
  whatsappEnabled?: boolean;

  /** Phone number ID من لوحة Meta (WhatsApp Business Cloud API) */
  @IsOptional()
  @ValidateIf((_, value) => value !== null)
  @IsString()
  @MaxLength(40)
  whatsappPhoneNumberId?: string | null;

  /**
   * مفتاح الوصول الدائم (System User Access Token). يُحفظ مشفّراً ولا يعود في
   * أي رد؛ null يمسحه، وغيابه يبقيه كما هو
   */
  @IsOptional()
  @ValidateIf((_, value) => value !== null)
  @IsString()
  @MaxLength(1000)
  whatsappToken?: string | null;

  /** لغة القوالب في Meta (ar، en، ar_EG…) */
  @IsOptional()
  @IsString()
  @MaxLength(10)
  whatsappLanguage?: string;

  @IsOptional()
  @ValidateNested()
  @Type(() => WhatsAppTemplatesDto)
  whatsappTemplates?: WhatsAppTemplatesDto;
}

/** رسالة واتساب تجريبية بقالب حدث */
export class TestWhatsAppDto {
  @IsString()
  @IsNotEmpty({ message: 'رقم الجوال مطلوب' })
  @MaxLength(30)
  phone!: string;

  /** القالب المجرَّب (الافتراضي قالب الخروج) */
  @IsOptional()
  @IsIn(['dispatched', 'delivered', 'failed'])
  event?: 'dispatched' | 'delivered' | 'failed';
}

// ══════════════════════════ كشف شركة الشحن ══════════════════════════

export const STATEMENT_MAX_ROWS = 5000;

/** سطر من كشف شركة الشحن بعد اختيار أعمدته */
export class StatementRowDto {
  /** رقم البوليصة أو رقم الأوردر أو رقم الفاتورة كما في الكشف */
  @IsString()
  @IsNotEmpty({ message: 'المرجع مطلوب في كل سطر' })
  @MaxLength(80)
  reference!: string;

  /** الحالة كما كتبتها الشركة (تم التسليم، مرتجع، Delivered، RTO…) */
  @IsOptional()
  @IsString()
  @MaxLength(80)
  status?: string;

  /** ما حصّلته الشركة من العميل في هذا الأوردر */
  @IsOptional()
  @ValidateIf((_, value) => value !== null)
  @IsNumber(MONEY)
  collected?: number | null;

  /** رسوم الشركة على هذا الأوردر (شحن + تحصيل) */
  @IsOptional()
  @ValidateIf((_, value) => value !== null)
  @IsNumber(MONEY)
  @Min(0)
  fee?: number | null;
}

export class ReconcileStatementDto {
  /** شركة الشحن صاحبة الكشف */
  @IsUUID(undefined, { message: 'اختر شركة الشحن' })
  agentId!: string;

  @IsOptional()
  @IsString()
  @MaxLength(200)
  fileName?: string;

  @IsArray()
  @ArrayMinSize(1, { message: 'الكشف بلا أسطر' })
  @ArrayMaxSize(STATEMENT_MAX_ROWS)
  @ValidateNested({ each: true })
  @Type(() => StatementRowDto)
  rows!: StatementRowDto[];
}

export class ApplyStatementDto extends ReconcileStatementDto {
  /** تسجيل التسليم / عدم التسليم حسب الكشف لأوردرات في الطريق */
  @IsOptional()
  @IsBoolean()
  applyStatuses?: boolean;

  /** تكلفة الجهة على كل أوردر = رسومه في الكشف */
  @IsOptional()
  @IsBoolean()
  applyFees?: boolean;
}

export class StatementImportQueryDto extends PaginationQueryDto {
  @IsOptional()
  @IsUUID()
  agentId?: string;
}
