// src/modules/purchasing/dto/purchasing.dto.ts
import { PartialType } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import {
  ArrayMaxSize,
  ArrayMinSize,
  IsArray,
  IsBoolean,
  IsDateString,
  IsEmail,
  IsEnum,
  IsIn,
  IsInt,
  IsNotEmpty,
  IsNumber,
  IsOptional,
  IsString,
  IsUUID,
  Matches,
  Max,
  MaxLength,
  Min,
  ValidateIf,
  ValidateNested,
} from 'class-validator';
import {
  PAYMENT_CANCEL_REASON_MESSAGE,
  PAYMENT_CANCEL_REASONS,
  type PaymentCancelReason,
} from '../../../common/constants/payment-cancel-reasons';
import {
  PURCHASE_ORDER_CANCEL_REASONS,
  PURCHASE_ORDER_CLOSE_REASONS,
  PURCHASE_RETURN_REASONS,
  REASON_MESSAGE,
  type PurchaseOrderCancelReason,
  type PurchaseOrderCloseReason,
  type PurchaseReturnReason,
} from '../../../common/constants/commerce-reasons';
import { PaginationQueryDto } from '../../../common/dto/pagination.dto';
import { PaymentAllocationDto } from '../../../common/dto/payment-settlement.dto';
import { PurchaseInvoiceStatus } from '../entities/purchase-invoice.entity';
import { PurchaseReturnStatus } from '../entities/purchase-return.entity';
import {
  PaymentMethod,
  SupplierPaymentStatus,
} from '../entities/supplier-payment.entity';

const MAX_LINES = 500;
/** أقصى مرفقات لفاتورة شراء (صفحات فاتورة المورد) */
const MAX_ATTACHMENTS = 10;
/** تاريخ بلا وقت: 2026-10-12 */
const DATE_ONLY = /^\d{4}-\d{2}-\d{2}$/;
const DATE_MESSAGE = 'التاريخ يجب أن يكون بصيغة YYYY-MM-DD';

// ══════════════════════════ الموردون ══════════════════════════

export class CreateSupplierDto {
  @IsString()
  @IsNotEmpty({ message: 'اسم المورد مطلوب' })
  @MaxLength(200)
  name!: string;

  @IsOptional()
  @IsString()
  @MaxLength(120)
  contactPerson?: string;

  @IsOptional()
  @IsString()
  @MaxLength(30)
  phone?: string;

  @IsOptional()
  @IsEmail({}, { message: 'البريد الإلكتروني غير صحيح' })
  @MaxLength(150)
  email?: string;

  @IsOptional()
  @Matches(/^\d{15}$/, { message: 'الرقم الضريبي يتكون من 15 رقماً' })
  taxNumber?: string;

  @IsOptional()
  @IsString()
  @MaxLength(20)
  commercialRegister?: string;

  @IsOptional()
  @IsString()
  @MaxLength(300)
  address?: string;

  @IsOptional()
  @IsInt()
  @Min(0)
  @Max(365)
  paymentTermsDays?: number;

  /** مدة التوريد المعتادة بالأيام (من الطلب حتى الوصول). null = غير معروفة */
  @IsOptional()
  @ValidateIf((_, value) => value !== null)
  @IsInt({ message: 'مدة التوريد عدد أيام صحيح' })
  @Min(0)
  @Max(365)
  leadTimeDays?: number | null;

  @IsOptional()
  @IsNumber({ maxDecimalPlaces: 3 })
  openingBalance?: number;

  @IsOptional()
  @IsString()
  @MaxLength(500)
  notes?: string;

  @IsOptional()
  @IsBoolean()
  isActive?: boolean;
}

export class UpdateSupplierDto extends PartialType(CreateSupplierDto) {}

export class SupplierQueryDto extends PaginationQueryDto {
  /** بحث بالاسم أو الكود أو الهاتف أو الرقم الضريبي */
  @IsOptional()
  @IsString()
  search?: string;

  @IsOptional()
  @IsIn(['true', 'false'])
  isActive?: string;

  /** true = من لهم مستحقات فقط */
  @IsOptional()
  @IsIn(['true'])
  withBalance?: string;
}

export class StatementQueryDto {
  @IsOptional()
  @Matches(DATE_ONLY, { message: DATE_MESSAGE })
  from?: string;

  @IsOptional()
  @Matches(DATE_ONLY, { message: DATE_MESSAGE })
  to?: string;
}

// ══════════════════════════ فواتير الشراء ══════════════════════════

export class PurchaseLineDto {
  @IsUUID()
  productId!: string;

  /** وحدة الشراء. إذا تُركت = وحدة الأساس */
  @IsOptional()
  @IsUUID()
  unitId?: string;

  @IsNumber({ maxDecimalPlaces: 4 })
  @Min(0.0001, { message: 'الكمية يجب أن تكون أكبر من صفر' })
  quantity!: number;

  @IsNumber({ maxDecimalPlaces: 4 })
  @Min(0, { message: 'السعر لا يقل عن صفر' })
  unitPrice!: number;

  @IsOptional()
  @IsNumber({ maxDecimalPlaces: 3 })
  @Min(0)
  discount?: number;

  /** إذا تُركت = ضريبة الصنف */
  @IsOptional()
  @IsUUID()
  taxRateId?: string;

  // ─── الدفعة (لصنف يتتبع دفعاته؛ تُهمل لغيره) ───
  /** رقم الدفعة كما على العبوة. فارغ = رقم الفاتورة */
  @IsOptional()
  @IsString()
  @MaxLength(60)
  lotNumber?: string;

  /** تاريخ الانتهاء. فارغ = يُقترح من مدة صلاحية الصنف */
  @IsOptional()
  @Matches(DATE_ONLY, { message: DATE_MESSAGE })
  expiryDate?: string;

  @IsOptional()
  @Matches(DATE_ONLY, { message: DATE_MESSAGE })
  manufactureDate?: string;

  /**
   * سطر أمر الشراء الذي يستلمه هذا السطر. يملؤه «استلام على أمر شراء»، ويعيده
   * الويب كما هو عند تعديل المسودة (بلا هذا الحقل يصير السطر خارج الأمر).
   */
  @IsOptional()
  @IsUUID()
  purchaseOrderLineId?: string;

  /** الأرقام التسلسلية للوحدات (لصنف يتتبعها: عددها = الكمية بوحدة الأساس عند الاعتماد) */
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(1000)
  @IsString({ each: true })
  @MaxLength(100, { each: true })
  serials?: string[];
}

export class CreatePurchaseInvoiceDto {
  @IsUUID(undefined, { message: 'المورد مطلوب' })
  supplierId!: string;

  @IsUUID(undefined, { message: 'المخزن مطلوب' })
  warehouseId!: string;

  /** رقم فاتورة المورد كما هو مطبوع عليها. null عند التعديل = يُمسح */
  @IsOptional()
  @IsString()
  @MaxLength(60)
  supplierReference?: string | null;

  @Matches(DATE_ONLY, { message: DATE_MESSAGE })
  invoiceDate!: string;

  /** إذا تُرك يُحسب من مهلة سداد المورد. null عند التعديل = بلا استحقاق */
  @IsOptional()
  @Matches(DATE_ONLY, { message: DATE_MESSAGE })
  dueDate?: string | null;

  /**
   * تاريخ طلب البضاعة من المورد (لا يسبق تاريخ الفاتورة). منه ومن تاريخ
   * الفاتورة تُقاس مدة التوريد الفعلية لكل طلب. null = غير معروف
   */
  @IsOptional()
  @ValidateIf((_, value) => value !== null)
  @Matches(DATE_ONLY, { message: DATE_MESSAGE })
  orderDate?: string | null;

  @IsOptional()
  @IsBoolean()
  pricesIncludeTax?: boolean;

  /** null عند التعديل = تُمسح */
  @IsOptional()
  @IsString()
  @MaxLength(500)
  note?: string | null;

  /**
   * الإجمالي المطبوع على فاتورة المورد، للمطابقة. الفرق لا يمنع الحفظ ولا
   * الاعتماد. null = لم يُكتب
   */
  @IsOptional()
  @IsNumber({ maxDecimalPlaces: 3 })
  @Min(0, { message: 'إجمالي فاتورة المورد لا يقل عن صفر' })
  supplierTotal?: number | null;

  /** صور فاتورة المورد: معرّفات من POST /files/purchase (القائمة كاملة) */
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(MAX_ATTACHMENTS)
  @IsUUID(undefined, { each: true })
  attachmentFileIds?: string[];

  @IsArray()
  @ArrayMinSize(1, { message: 'أضف صنفاً واحداً على الأقل' })
  @ArrayMaxSize(MAX_LINES)
  @ValidateNested({ each: true })
  @Type(() => PurchaseLineDto)
  lines!: PurchaseLineDto[];
}

export class UpdatePurchaseInvoiceDto extends PartialType(
  CreatePurchaseInvoiceDto,
) {}

/** مرفقات فاتورة في أي حالة: صورة الورقة قد تصل بعد الاعتماد */
export class PurchaseInvoiceAttachmentsDto {
  /** القائمة كاملة: ما ليس فيها يُزال */
  @IsArray()
  @ArrayMaxSize(MAX_ATTACHMENTS)
  @IsUUID(undefined, { each: true })
  attachmentFileIds!: string[];
}

export class SupplierItemsQueryDto {
  /** صنف واحد. بدونه: كل ما اشتُري من المورد، الأكثر تكراراً أولاً */
  @IsOptional()
  @IsUUID()
  productId?: string;
}

export class SupplierReferenceQueryDto {
  /** رقم فاتورة المورد المراد فحصه */
  @IsString()
  @IsNotEmpty()
  @MaxLength(60)
  reference!: string;

  /** المسودة المفتوحة نفسها (لا تُحسب تكراراً) */
  @IsOptional()
  @IsUUID()
  excludeId?: string;
}

/** أصناف تُضاف دفعة واحدة: لصق من Excel، أو أصناف المورد، أو نسخ فاتورة */
export class ResolvePurchaseProductsDto {
  /** باركود أو كود صنف أو اسمه كاملاً */
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(MAX_LINES)
  @IsString({ each: true })
  @MaxLength(200, { each: true })
  codes?: string[];

  @IsOptional()
  @IsArray()
  @ArrayMaxSize(MAX_LINES)
  @IsUUID(undefined, { each: true })
  productIds?: string[];
}

export class PurchaseInvoiceQueryDto extends PaginationQueryDto {
  /** بحث برقم الفاتورة أو رقم فاتورة المورد */
  @IsOptional()
  @IsString()
  search?: string;

  @IsOptional()
  @IsEnum(PurchaseInvoiceStatus)
  status?: PurchaseInvoiceStatus;

  @IsOptional()
  @IsUUID()
  supplierId?: string;

  /** due = عليها متبقٍ، overdue = تجاوزت تاريخ الاستحقاق */
  @IsOptional()
  @IsIn(['due', 'overdue'])
  payment?: 'due' | 'overdue';

  @IsOptional()
  @IsDateString()
  from?: string;

  @IsOptional()
  @IsDateString()
  to?: string;
}

// ══════════════════════════ أوامر الشراء ══════════════════════════

export const PURCHASE_ORDER_FILTERS = [
  'draft',
  'approved',
  'overdue',
  'closed',
  'cancelled',
] as const;
export type PurchaseOrderFilter = (typeof PURCHASE_ORDER_FILTERS)[number];

/** سطر أمر شراء: الصنف والكمية والسعر المتفق عليه (بلا دفعة: تُكتب عند الاستلام) */
export class PurchaseOrderLineDto {
  @IsUUID()
  productId!: string;

  /** وحدة الشراء. إذا تُركت = وحدة الأساس */
  @IsOptional()
  @IsUUID()
  unitId?: string;

  @IsNumber({ maxDecimalPlaces: 4 })
  @Min(0.0001, { message: 'الكمية يجب أن تكون أكبر من صفر' })
  quantity!: number;

  /** السعر المتفق عليه مع المورد */
  @IsNumber({ maxDecimalPlaces: 4 })
  @Min(0, { message: 'السعر لا يقل عن صفر' })
  unitPrice!: number;

  @IsOptional()
  @IsNumber({ maxDecimalPlaces: 3 })
  @Min(0)
  discount?: number;

  /** إذا تُركت = ضريبة الصنف */
  @IsOptional()
  @IsUUID()
  taxRateId?: string;
}

export class CreatePurchaseOrderDto {
  @IsUUID(undefined, { message: 'المورد مطلوب' })
  supplierId!: string;

  /** المخزن الذي تُستلم فيه البضاعة */
  @IsUUID(undefined, { message: 'المخزن مطلوب' })
  warehouseId!: string;

  /** تاريخ الطلب من المورد (يُنسخ على فواتير الاستلام) */
  @Matches(DATE_ONLY, { message: DATE_MESSAGE })
  orderDate!: string;

  /**
   * موعد الوصول المتوقع. إذا تُرك = تاريخ الطلب + مدة توريد المورد المعتادة
   * (إن كانت معروفة). لا يسبق تاريخ الطلب.
   */
  @IsOptional()
  @ValidateIf((_, value) => value !== null)
  @Matches(DATE_ONLY, { message: DATE_MESSAGE })
  expectedDate?: string | null;

  @IsOptional()
  @IsBoolean()
  pricesIncludeTax?: boolean;

  @IsOptional()
  @IsString()
  @MaxLength(500)
  note?: string;

  @IsArray()
  @ArrayMinSize(1, { message: 'أضف صنفاً واحداً على الأقل' })
  @ArrayMaxSize(MAX_LINES)
  @ValidateNested({ each: true })
  @Type(() => PurchaseOrderLineDto)
  lines!: PurchaseOrderLineDto[];
}

export class UpdatePurchaseOrderDto extends PartialType(
  CreatePurchaseOrderDto,
) {}

export class PurchaseOrderQueryDto extends PaginationQueryDto {
  /** بحث برقم الأمر أو اسم المورد */
  @IsOptional()
  @IsString()
  search?: string;

  /** approved = مفتوح ينتظر الاستلام، overdue = مفتوح تجاوز موعد وصوله */
  @IsOptional()
  @IsIn(PURCHASE_ORDER_FILTERS)
  status?: PurchaseOrderFilter;

  @IsOptional()
  @IsUUID()
  supplierId?: string;

  @IsOptional()
  @IsDateString()
  from?: string;

  @IsOptional()
  @IsDateString()
  to?: string;
}

export class CancelPurchaseOrderDto {
  /**
   * لماذا أُلغي: supplier_unavailable، price، better_offer (عرض أفضل)،
   * not_needed، duplicate، entry_error، other (يحتاج ملاحظة)
   */
  @IsIn(PURCHASE_ORDER_CANCEL_REASONS, { message: REASON_MESSAGE })
  reason!: PurchaseOrderCancelReason;

  @IsOptional()
  @IsString()
  @MaxLength(300)
  note?: string;
}

export class ClosePurchaseOrderDto {
  /**
   * لماذا لن يصل الباقي: supplier_short (المورد لا يملكه)، late_delivery،
   * quality (رفضناه)، not_needed، other (يحتاج ملاحظة) — أساس نسبة تلبية المورد
   */
  @IsIn(PURCHASE_ORDER_CLOSE_REASONS, { message: REASON_MESSAGE })
  reason!: PurchaseOrderCloseReason;

  @IsOptional()
  @IsString()
  @MaxLength(300)
  note?: string;
}

export class ReceiveOrderLineDto {
  @IsUUID()
  orderLineId!: string;

  /** الكمية المستلمة بوحدة سطر الأمر */
  @IsNumber({ maxDecimalPlaces: 4 })
  @Min(0.0001, { message: 'الكمية يجب أن تكون أكبر من صفر' })
  quantity!: number;
}

export class ReceivePurchaseOrderDto {
  /** تاريخ فاتورة المورد (الاستلام). إذا تُرك = اليوم بتوقيت الشركة */
  @IsOptional()
  @Matches(DATE_ONLY, { message: DATE_MESSAGE })
  invoiceDate?: string;

  @IsOptional()
  @IsString()
  @MaxLength(60)
  supplierReference?: string;

  /**
   * ما وصل من كل سطر. إذا تُرك = كل المتبقي (بعد ما في مسودات استلام أخرى).
   * يُنشئ مسودة فاتورة شراء تُراجع أسعارها ثم تُعتمد فتدخل البضاعة.
   */
  @IsOptional()
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(MAX_LINES)
  @ValidateNested({ each: true })
  @Type(() => ReceiveOrderLineDto)
  lines?: ReceiveOrderLineDto[];
}

// ══════════════════════════ المرتجعات ══════════════════════════

export class ReturnLineDto {
  @IsUUID()
  invoiceLineId!: string;

  /** بوحدة الشراء في الفاتورة */
  @IsNumber({ maxDecimalPlaces: 4 })
  @Min(0.0001, { message: 'الكمية يجب أن تكون أكبر من صفر' })
  quantity!: number;

  /** الأرقام التسلسلية المرتجعة للمورد (يجب أن تكون في المخزن) */
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(1000)
  @IsString({ each: true })
  @MaxLength(100, { each: true })
  serials?: string[];
}

export class CreatePurchaseReturnDto {
  @IsUUID()
  invoiceId!: string;

  @Matches(DATE_ONLY, { message: DATE_MESSAGE })
  returnDate!: string;

  /**
   * سبب الإرجاع من قائمة ثابتة: defective (عيب)، wrong_item (صنف غير
   * المطلوب)، expired (منتهي)، excess_quantity (كمية زائدة)، price_difference
   * (فرق سعر)، late_delivery (تأخر)، damaged_in_transit (تلف في النقل)، other.
   * اختياري للتوافق، والشاشة تطلبه.
   */
  @IsOptional()
  @IsIn(PURCHASE_RETURN_REASONS, { message: REASON_MESSAGE })
  reasonCode?: PurchaseReturnReason;

  /** تفاصيل السبب نصاً */
  @IsOptional()
  @IsString()
  @MaxLength(500)
  reason?: string;

  @IsArray()
  @ArrayMinSize(1, { message: 'أضف صنفاً واحداً على الأقل' })
  @ArrayMaxSize(MAX_LINES)
  @ValidateNested({ each: true })
  @Type(() => ReturnLineDto)
  lines!: ReturnLineDto[];
}

export class PurchaseReturnQueryDto extends PaginationQueryDto {
  @IsOptional()
  @IsEnum(PurchaseReturnStatus)
  status?: PurchaseReturnStatus;

  @IsOptional()
  @IsUUID()
  supplierId?: string;

  @IsOptional()
  @IsUUID()
  invoiceId?: string;
}

// ══════════════════════════ السداد ══════════════════════════

export class CreateSupplierPaymentDto {
  @IsUUID(undefined, { message: 'المورد مطلوب' })
  supplierId!: string;

  /** إذا تُرك = دفعة على الحساب */
  @IsOptional()
  @IsUUID()
  invoiceId?: string;

  @Matches(DATE_ONLY, { message: DATE_MESSAGE })
  paymentDate!: string;

  @IsNumber({ maxDecimalPlaces: 3 })
  @Min(0.01, { message: 'المبلغ يجب أن يكون أكبر من صفر' })
  amount!: number;

  @IsOptional()
  @IsEnum(PaymentMethod)
  method?: PaymentMethod;

  @IsOptional()
  @IsString()
  @MaxLength(80)
  reference?: string;

  @IsOptional()
  @IsString()
  @MaxLength(500)
  note?: string;

  /**
   * توزيع يدوي لسداد على الحساب على فواتير المورد المفتوحة (لا مع `invoiceId`).
   * الباقي — أو الكل إن تُرك — يوزَّع تلقائياً: الرصيد الافتتاحي ثم الأقدم
   * استحقاقاً.
   */
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(200)
  @ValidateNested({ each: true })
  @Type(() => PaymentAllocationDto)
  allocations?: PaymentAllocationDto[];

  /**
   * وردية كاشير مفتوحة خرج المبلغ من درجها (نقدي): يُطرح من درجها عند
   * التقفيل. القائمة من `GET /purchasing/payments/open-shifts`.
   */
  @IsOptional()
  @IsUUID()
  shiftId?: string;
}

/**
 * تصحيح سداد: يُلغى بسببه ويصدر بدله سداد جديد مرتبط به (في معاملة واحدة).
 * ما يُترك يؤخذ من السداد القديم.
 */
export class CorrectSupplierPaymentDto {
  /** سبب التصحيح (`PAYMENT_CANCEL_REASONS`) — مطلوب */
  @IsIn(PAYMENT_CANCEL_REASONS, { message: PAYMENT_CANCEL_REASON_MESSAGE })
  reason!: PaymentCancelReason;

  /** ما حدث بالتفصيل */
  @IsOptional()
  @IsString()
  @MaxLength(300)
  reasonNote?: string;

  /** المبلغ الصحيح */
  @IsNumber({ maxDecimalPlaces: 3 })
  @Min(0.01, { message: 'المبلغ يجب أن يكون أكبر من صفر' })
  amount!: number;

  @IsOptional()
  @Matches(DATE_ONLY, { message: DATE_MESSAGE })
  paymentDate?: string;

  @IsOptional()
  @IsEnum(PaymentMethod)
  method?: PaymentMethod;

  @IsOptional()
  @IsString()
  @MaxLength(80)
  reference?: string;

  @IsOptional()
  @IsString()
  @MaxLength(500)
  note?: string;

  /**
   * المورد الصحيح إن سُجّل على غيره: السداد الجديد على حسابه (لا يبقى على
   * فاتورة المورد الأول).
   */
  @IsOptional()
  @IsUUID()
  supplierId?: string;

  /** توزيع يدوي للسداد الجديد إن كان على الحساب */
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(200)
  @ValidateNested({ each: true })
  @Type(() => PaymentAllocationDto)
  allocations?: PaymentAllocationDto[];
}

export class SupplierPaymentQueryDto extends PaginationQueryDto {
  @IsOptional()
  @IsUUID()
  supplierId?: string;

  @IsOptional()
  @IsUUID()
  invoiceId?: string;

  @IsOptional()
  @IsEnum(SupplierPaymentStatus)
  status?: SupplierPaymentStatus;

  /** سدادات وردية كاشير بعينها (من درجها) */
  @IsOptional()
  @IsUUID()
  shiftId?: string;
}
