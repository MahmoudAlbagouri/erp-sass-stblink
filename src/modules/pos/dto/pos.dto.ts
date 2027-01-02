// src/modules/pos/dto/pos.dto.ts
import { DeviceSignedDocumentDto } from '../../zatca/dto/zatca.dto';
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
  IsObject,
  IsOptional,
  IsString,
  IsUUID,
  Matches,
  Max,
  MaxLength,
  Min,
  ValidateNested,
} from 'class-validator';
import { PaginationQueryDto } from '../../../common/dto/pagination.dto';
import {
  PAYMENT_METHOD_MESSAGE,
  PUBLIC_PAYMENT_METHODS,
  SalesPaymentMethod,
} from '../../sales/entities/customer-payment.entity';
import { PosShiftStatus } from '../entities/pos.entity';
import {
  CashMovementType,
  POS_AUDIT_ACTIONS,
  POS_SERVER_AUDIT_ACTIONS,
  PromotionType,
} from '../entities/pos-extras.entity';
import type { PosAuditAction } from '../entities/pos-extras.entity';

/** أقصى عدد عمليات في طلب مزامنة واحد (الجهاز يقسّم ما زاد) */
export const MAX_SYNC_OPERATIONS = 100;

// ══════════════════════════ الأجهزة ══════════════════════════

export class CreatePosDeviceDto {
  @IsString()
  @IsNotEmpty({ message: 'اسم الجهاز مطلوب' })
  @MaxLength(120)
  name!: string;

  /** بادئة أرقام فواتير الجهاز */
  @Matches(/^[A-Z0-9]{2,10}$/, {
    message: 'كود الجهاز: من 2 إلى 10 حروف إنجليزية كبيرة أو أرقام',
  })
  code!: string;

  @IsUUID(undefined, { message: 'المخزن مطلوب' })
  warehouseId!: string;

  @IsOptional()
  @IsBoolean()
  isActive?: boolean;
}

/** الكود لا يُعدَّل: فواتير الجهاز السابقة تحمله */
export class UpdatePosDeviceDto extends PartialType(CreatePosDeviceDto) {}

// ══════════════════════════ الكاشيرات ══════════════════════════

const PIN_RULE = /^\d{4,6}$/;
const PIN_MESSAGE = 'الرقم السري: من 4 إلى 6 أرقام';

export class CreatePosCashierDto {
  @IsString()
  @IsNotEmpty({ message: 'اسم الكاشير مطلوب' })
  @MaxLength(150)
  name!: string;

  /** لا يُخزَّن نصاً ولا يُعاد في أي رد */
  @Matches(PIN_RULE, { message: PIN_MESSAGE })
  pin!: string;

  @IsOptional()
  @IsBoolean()
  canReturn?: boolean;

  /** مشرف: يوافق برقمه على ما يتجاوز صلاحية الكاشير */
  @IsOptional()
  @IsBoolean()
  isSupervisor?: boolean;

  /** يغيّر سعر صنف في الفاتورة بلا مشرف (الافتراضي: نعم، في حدود خصمه) */
  @IsOptional()
  @IsBoolean()
  canChangePrice?: boolean;

  /** أقصى خصم يدوي % على الفاتورة. null = بلا حد */
  @IsOptional()
  @IsNumber({ maxDecimalPlaces: 2 })
  @Min(0)
  @Max(100)
  maxDiscountPercent?: number | null;

  @IsOptional()
  @IsBoolean()
  isActive?: boolean;
}

export class UpdatePosCashierDto {
  @IsOptional()
  @IsString()
  @IsNotEmpty({ message: 'اسم الكاشير مطلوب' })
  @MaxLength(150)
  name?: string;

  /** يُرسل فقط لتغيير الرقم */
  @IsOptional()
  @Matches(PIN_RULE, { message: PIN_MESSAGE })
  pin?: string;

  @IsOptional()
  @IsBoolean()
  canReturn?: boolean;

  @IsOptional()
  @IsBoolean()
  isSupervisor?: boolean;

  @IsOptional()
  @IsBoolean()
  canChangePrice?: boolean;

  @IsOptional()
  @IsNumber({ maxDecimalPlaces: 2 })
  @Min(0)
  @Max(100)
  maxDiscountPercent?: number | null;

  @IsOptional()
  @IsBoolean()
  isActive?: boolean;
}

// ══════════════════════════ عمليات المزامنة ══════════════════════════

export class OpenShiftOp {
  @IsUUID()
  id!: string;

  @IsDateString()
  openedAt!: string;

  @IsNumber({ maxDecimalPlaces: 3 })
  @Min(0)
  openingCash!: number;

  @IsOptional()
  @IsString()
  @MaxLength(150)
  cashierName?: string;

  /** الكاشير الذي فتحها برقمه السري (غائب = وردية بلا كاشير محدد) */
  @IsOptional()
  @IsUUID()
  cashierId?: string;
}

export class CloseShiftOp {
  @IsUUID()
  id!: string;

  @IsDateString()
  closedAt!: string;

  @IsNumber({ maxDecimalPlaces: 3 })
  @Min(0)
  closingCash!: number;

  @IsOptional()
  @IsString()
  @MaxLength(500)
  note?: string;

  /** مرات فتح الدرج يدوياً بلا بيع خلال الوردية */
  @IsOptional()
  @IsInt()
  @Min(0)
  drawerOpens?: number;
}

/**
 * إضافة مختارة على سطر (المطاعم). قيود خفيفة: بيع طُبع لا يُرفض بسببها —
 * السيرفر يقرأ أثرها من الخيار نفسه ويهمل ما لا يعرفه
 */
export class PosLineModifierOp {
  @IsOptional()
  @IsString()
  optionId?: string | null;

  @IsString()
  name!: string;

  /** يُضاف لسعر الوحدة (داخل unitPrice) */
  @IsNumber()
  priceDelta!: number;

  /** كم مرة اختير لكل وحدة (الافتراضي 1) */
  @IsOptional()
  @IsNumber()
  quantity?: number;
}

/** سياق طلب المطعم على فاتورة الكاشير: لدوران الطاولات وإيراد الضيف */
export class PosOrderContextOp {
  /** dine_in | takeaway | delivery */
  @IsOptional()
  @IsString()
  orderType?: string | null;

  @IsOptional()
  @IsString()
  tableId?: string | null;

  @IsOptional()
  @IsString()
  tableName?: string | null;

  /** عدد الضيوف */
  @IsOptional()
  @IsNumber()
  guestCount?: number | null;

  /** متى فُتح الطلب على الطاولة (ISO) */
  @IsOptional()
  @IsString()
  openedAt?: string | null;

  @IsOptional()
  @IsString()
  waiterName?: string | null;
}

export class PosSaleLineOp {
  @IsUUID()
  productId!: string;

  @IsOptional()
  @IsUUID()
  unitId?: string;

  @IsNumber({ maxDecimalPlaces: 4 })
  @Min(0.0001)
  quantity!: number;

  @IsNumber({ maxDecimalPlaces: 4 })
  @Min(0)
  unitPrice!: number;

  @IsNumber({ maxDecimalPlaces: 3 })
  @Min(0)
  discount!: number;

  @IsNumber({ maxDecimalPlaces: 2 })
  @Min(0)
  taxRate!: number;

  @IsNumber({ maxDecimalPlaces: 3 })
  @Min(0)
  subtotal!: number;

  @IsNumber({ maxDecimalPlaces: 3 })
  @Min(0)
  taxAmount!: number;

  @IsNumber({ maxDecimalPlaces: 3 })
  @Min(0)
  total!: number;

  /**
   * سعر الوحدة الأصلي حين غيّر الكاشير السعر في هذه الفاتورة (غائب = لم يُغيَّر).
   * unitPrice هو ما بيع به فعلاً.
   */
  @IsOptional()
  @IsNumber({ maxDecimalPlaces: 4 })
  @Min(0)
  listPrice?: number;

  /** العرض الذي طبّقته الشاشة على السطر (من عروض الجهاز) */
  @IsOptional()
  @IsUUID()
  promotionId?: string;

  /**
   * ما وفّره العرض على السطر: خصمه، أو فرق السعر الخاص عن سعر القائمة ×
   * الكمية. يُحفظ لقياس أثر العروض، ولا يدخل في حساب المبالغ. بلا قيود دقة
   * ولا حد أدنى: السيرفر يقرّبه ويحصره، فلا يُرفض بيع طُبع بسببه
   */
  @IsOptional()
  @IsNumber()
  promotionSaving?: number;

  /** الإضافات المختارة على السطر (سعرها داخل unitPrice) */
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(50)
  @ValidateNested({ each: true })
  @Type(() => PosLineModifierOp)
  modifiers?: PosLineModifierOp[];

  /** سبب تغيير السعر (إلزامي في الشاشة عند التخفيض) */
  @IsOptional()
  @IsString()
  @MaxLength(200)
  priceReason?: string;

  /**
   * الأرقام التسلسلية المبيعة (لصنف يتتبعها؛ تُهمل لغيره). بلا قيود طول: رقم
   * لم يُستلم أو بيع قبل ذلك يُسجَّل للمراجعة ولا يُرفض به مستند وقع
   */
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(1000)
  @IsString({ each: true })
  serials?: string[];
}

/**
 * دفعة على فاتورة الكاشير. تقبل "courier" (تحصيل عبر التوصيل) — لفاتورة
 * توصيل فقط، يتحقق منه PosService.
 */
export class PosTenderDto {
  @IsEnum(SalesPaymentMethod, { message: 'طريقة الدفع غير صحيحة' })
  method!: SalesPaymentMethod;

  @IsNumber({ maxDecimalPlaces: 3 })
  @Min(0.01, { message: 'المبلغ يجب أن يكون أكبر من صفر' })
  amount!: number;

  @IsOptional()
  @IsString()
  @MaxLength(80)
  reference?: string;
}

/** بيانات التوصيل لفاتورة باعها الكاشير "توصيل" */
export class PosDeliveryOp {
  @IsString()
  @IsNotEmpty({ message: 'اسم المستلم مطلوب' })
  @MaxLength(150)
  recipientName!: string;

  @IsString()
  @IsNotEmpty({ message: 'جوال المستلم مطلوب' })
  @MaxLength(30)
  phone!: string;

  @IsString()
  @IsNotEmpty({ message: 'عنوان التوصيل مطلوب' })
  @MaxLength(500)
  address!: string;

  /**
   * موقع المستلم (اختياري). موقع ناقص أو خارج النطاق يُهمل ولا يُرفض به البيع:
   * الفاتورة طُبعت فعلاً
   */
  @IsOptional()
  latitude?: number | null;

  @IsOptional()
  longitude?: number | null;

  @IsOptional()
  @IsUUID()
  zoneId?: string | null;

  /** رسوم التوصيل (سطرها في الفاتورة بصنف رسوم التوصيل) */
  @IsOptional()
  @IsNumber({ maxDecimalPlaces: 3 })
  @Min(0)
  deliveryFee?: number;

  @IsOptional()
  @IsUUID()
  agentId?: string | null;

  @IsOptional()
  @IsNumber({ maxDecimalPlaces: 3 })
  @Min(0)
  agentFee?: number;

  /** خرج مع الطيار فور البيع */
  @IsOptional()
  @IsBoolean()
  dispatchNow?: boolean;

  @IsOptional()
  @IsString()
  @MaxLength(80)
  trackingNumber?: string | null;

  @IsOptional()
  @IsString()
  @MaxLength(500)
  note?: string | null;
}

export class PosSaleOp {
  /** معرّف الفاتورة على الجهاز — يمنع تكرارها عند إعادة الرفع */
  @IsUUID()
  uuid!: string;

  /** رقم الفاتورة كما طُبع: كود الجهاز-العدّاد */
  @Matches(/^[A-Z0-9]{2,10}-\d{1,9}$/, {
    message: 'رقم الفاتورة يجب أن يكون بصيغة: كود الجهاز-رقم',
  })
  number!: string;

  @IsDateString()
  issuedAt!: string;

  @IsUUID()
  shiftId!: string;

  @IsOptional()
  @IsUUID()
  customerId?: string | null;

  @IsBoolean()
  pricesIncludeTax!: boolean;

  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(500)
  @ValidateNested({ each: true })
  @Type(() => PosSaleLineOp)
  lines!: PosSaleLineOp[];

  /** ما قُبض عند البيع. أقل من الإجمالي (أو فارغ) = الباقي على حساب العميل */
  @IsArray()
  @ArrayMaxSize(5)
  @ValidateNested({ each: true })
  @Type(() => PosTenderDto)
  payments!: PosTenderDto[];

  /** فاتورة "توصيل": يُنشأ لها أوردر توصيل عند رفعها */
  @IsOptional()
  @ValidateNested()
  @Type(() => PosDeliveryOp)
  delivery?: PosDeliveryOp;

  /**
   * المشرف الذي وافق برقمه السري على تجاوز في الفاتورة (سعر تحت الحد، خصم فوق
   * حد الكاشير). بدونه يُبلَّغ عن السعر تحت الحد كمخالفة.
   */
  @IsOptional()
  @IsString()
  @MaxLength(150)
  approvedBy?: string;

  /** عرض السعر الذي تحوّل لهذه الفاتورة (معرّفه على الجهاز الذي أصدره) */
  @IsOptional()
  @IsUUID()
  quoteUuid?: string;

  /** سياق طلب المطعم: نوعه، طاولته، ضيوفه، ومتى فُتح */
  @IsOptional()
  @ValidateNested()
  @Type(() => PosOrderContextOp)
  order?: PosOrderContextOp;

  /**
   * ما وقّعه الجهاز لهيئة الزكاة وطبعه رمزه (جهاز مربوط، ومستند مبسط).
   * بدونه يوقّعه السيرفر
   */
  @IsOptional()
  @ValidateNested()
  @Type(() => DeviceSignedDocumentDto)
  zatca?: DeviceSignedDocumentDto;
}

/** عرض سعر أصدره الكاشير: ورقة للعميل، لا بيع ولا مخزون ولا درج */
export class PosQuoteOp {
  /** معرّف العرض على الجهاز — يمنع تكراره عند إعادة الرفع */
  @IsUUID()
  uuid!: string;

  /** رقم العرض كما طُبع: QT-كود الجهاز-العدّاد */
  @Matches(/^QT-[A-Z0-9]{2,10}-\d{1,9}$/, {
    message: 'رقم عرض السعر يجب أن يكون بصيغة: QT-كود الجهاز-رقم',
  })
  number!: string;

  @IsDateString()
  issuedAt!: string;

  /** آخر يوم صلاحية بتوقيت الشركة */
  @Matches(/^\d{4}-\d{2}-\d{2}$/, {
    message: 'تاريخ الصلاحية يجب أن يكون بصيغة YYYY-MM-DD',
  })
  validUntil!: string;

  /** الوردية التي صدر فيها: للنسبة فقط، لا يدخل أرقامها */
  @IsUUID()
  shiftId!: string;

  @IsOptional()
  @IsUUID()
  customerId?: string | null;

  @IsOptional()
  @IsString()
  @MaxLength(200)
  customerName?: string | null;

  @IsOptional()
  @IsString()
  @MaxLength(30)
  customerPhone?: string | null;

  @IsOptional()
  @IsString()
  @MaxLength(20)
  customerTaxNumber?: string | null;

  @IsBoolean()
  pricesIncludeTax!: boolean;

  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(500)
  @ValidateNested({ each: true })
  @Type(() => PosSaleLineOp)
  lines!: PosSaleLineOp[];

  @IsOptional()
  @IsString()
  @MaxLength(500)
  note?: string;

  @IsOptional()
  @IsString()
  @MaxLength(150)
  cashierName?: string;

  /** المشرف الذي وافق على ما يتجاوز صلاحية الكاشير في العرض */
  @IsOptional()
  @IsString()
  @MaxLength(150)
  approvedBy?: string;
}

export class PosReturnLineOp {
  /** ترتيب السطر في الفاتورة (0 = الأول) */
  @IsInt()
  @Min(0)
  lineIndex!: number;

  @IsNumber({ maxDecimalPlaces: 4 })
  @Min(0.0001)
  quantity!: number;

  /**
   * حالة البضاعة المرتجعة: sellable (تعود للبيع، الافتراضي) أو damaged (تُشطب
   * تالفاً بعد دخولها). نص حر عمداً: قيمة لا يعرفها السيرفر تُهمل (سليمة)
   * ولا تُرفض عملية وقعت.
   */
  @IsOptional()
  @IsString()
  @MaxLength(20)
  condition?: string;

  /**
   * الأرقام التسلسلية المرتجعة (لصنف يتتبعها؛ تُهمل لغيره) — يختارها الكاشير
   * من returnableSerials في بحث الفاتورة. بلا قيود طول: رقم غير معروف أو ليس
   * من هذه الفاتورة يُسجَّل للمراجعة ولا يُرفض به مستند وقع. غيابها والكمية
   * كل ما بقي عند العميل من السطر = أرقامه كلها تعود تلقائياً
   */
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(1000)
  @IsString({ each: true })
  serials?: string[];
}

export class PosReturnOp {
  /** معرّف المرتجع على الجهاز — يمنع تكراره عند إعادة الرفع */
  @IsUUID()
  uuid!: string;

  /** رقم الفاتورة المُرجَع منها كما طُبع على الإيصال */
  @IsString()
  @IsNotEmpty()
  @MaxLength(30)
  invoiceNumber!: string;

  @IsDateString()
  issuedAt!: string;

  /** الوردية التي رُدّ المبلغ من درجها */
  @IsUUID()
  shiftId!: string;

  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(500)
  @ValidateNested({ each: true })
  @Type(() => PosReturnLineOp)
  lines!: PosReturnLineOp[];

  @IsIn(PUBLIC_PAYMENT_METHODS, { message: PAYMENT_METHOD_MESSAGE })
  refundMethod!: SalesPaymentMethod;

  /**
   * ما وقّعه الجهاز لهيئة الزكاة وطبعه رمزه (جهاز مربوط، ومستند مبسط).
   * بدونه يوقّعه السيرفر
   */
  @IsOptional()
  @ValidateNested()
  @Type(() => DeviceSignedDocumentDto)
  zatca?: DeviceSignedDocumentDto;

  /** ما سلّمه الكاشير للعميل */
  @IsNumber({ maxDecimalPlaces: 3 })
  @Min(0)
  refundAmount!: number;

  @IsOptional()
  @IsString()
  @MaxLength(500)
  reason?: string;

  /**
   * سبب المرتجع من قائمة SalesReturnReason (عيب، صنف خطأ، غيّر رأيه…). نص حر
   * عمداً: قيمة لا يعرفها السيرفر تُهمل ولا تُرفض عملية وقعت.
   */
  @IsOptional()
  @IsString()
  @MaxLength(30)
  reasonCode?: string;
}

/** إيداع نقد في الدرج أو سحبه خلال الوردية */
export class PosCashMoveOp {
  @IsUUID()
  id!: string;

  @IsUUID()
  shiftId!: string;

  @IsEnum(CashMovementType)
  type!: CashMovementType;

  @IsNumber({ maxDecimalPlaces: 3 })
  @Min(0.001)
  amount!: number;

  @IsString()
  @IsNotEmpty({ message: 'سبب الحركة مطلوب' })
  @MaxLength(300)
  reason!: string;

  @IsDateString()
  occurredAt!: string;

  @IsOptional()
  @IsString()
  @MaxLength(150)
  cashierName?: string;

  /** المشرف الذي وافق برقمه السري */
  @IsOptional()
  @IsString()
  @MaxLength(150)
  approvedBy?: string;
}

/** حدث في سجل التدقيق */
export class PosAuditOp {
  @IsUUID()
  id!: string;

  /** ما يسجّله السيرفر بنفسه (POS_SERVER_AUDIT_ACTIONS) لا يُقبل من الجهاز */
  @IsIn(POS_AUDIT_ACTIONS)
  action!: (typeof POS_AUDIT_ACTIONS)[number];

  @IsDateString()
  occurredAt!: string;

  @IsOptional()
  @IsUUID()
  shiftId?: string;

  @IsOptional()
  @IsString()
  @MaxLength(150)
  cashierName?: string;

  @IsOptional()
  @IsString()
  @MaxLength(150)
  approvedBy?: string;

  @IsOptional()
  @IsNumber({ maxDecimalPlaces: 3 })
  amount?: number;

  @IsOptional()
  @IsString()
  @MaxLength(500)
  details?: string;
}

/** عميل أضافه الكاشير على شاشته */
export class PosCustomerOp {
  /** معرّف ولّده الجهاز: به تشير فواتيره التالية للعميل */
  @IsUUID()
  id!: string;

  @IsString()
  @IsNotEmpty({ message: 'اسم العميل مطلوب' })
  @MaxLength(200)
  name!: string;

  @IsOptional()
  @IsString()
  @MaxLength(30)
  phone?: string;

  @IsOptional()
  @IsString()
  @MaxLength(20)
  taxNumber?: string;
}

/**
 * قبض من عميل على حسابه من شاشة الكاشير: المبلغ دخل الدرج (أو الشبكة) وطُبع
 * إيصاله. لا يُرفض — ما لا يُفهم من حقوله يُهمل.
 */
export class PosCustomerPaymentOp {
  /** معرّف ولّده الجهاز: يصير معرّف السند (إعادة الرفع لا تكرّره) */
  @IsUUID()
  id!: string;

  @IsUUID()
  shiftId!: string;

  @IsUUID()
  customerId!: string;

  /** بلا قيد دقة: السيرفر يقرّب لخانات العملة */
  @IsNumber()
  @Min(0.001, { message: 'مبلغ القبض يجب أن يكون أكبر من صفر' })
  amount!: number;

  /** cash أو card — غيرهما يُعامل نقدياً */
  @IsOptional()
  @IsString()
  @MaxLength(20)
  method?: string;

  /** رقم الإيصال كما طبعه الجهاز (`POS1-R000001`) */
  @IsOptional()
  @IsString()
  @MaxLength(20)
  number?: string;

  /** رقم عملية الشبكة */
  @IsOptional()
  @IsString()
  @MaxLength(80)
  reference?: string;

  @IsOptional()
  @IsString()
  @MaxLength(500)
  note?: string;

  @IsDateString()
  receivedAt!: string;

  @IsOptional()
  @IsString()
  @MaxLength(150)
  cashierName?: string;
}

/**
 * سداد لمورد من درج الكاشير (مندوب المورد أخذ فلوسه من المحل): نقد خرج من
 * الدرج وطُبع إيصاله. لا يُرفض.
 */
export class PosSupplierPaymentOp {
  /** معرّف ولّده الجهاز: يصير معرّف السداد (إعادة الرفع لا تكرّره) */
  @IsUUID()
  id!: string;

  @IsUUID()
  shiftId!: string;

  @IsUUID()
  supplierId!: string;

  /** بلا قيد دقة: السيرفر يقرّب لخانات العملة */
  @IsNumber()
  @Min(0.001, { message: 'مبلغ السداد يجب أن يكون أكبر من صفر' })
  amount!: number;

  /** رقم الإيصال كما طبعه الجهاز (`POS1-P000001`) */
  @IsOptional()
  @IsString()
  @MaxLength(20)
  number?: string;

  /** رقم فاتورة المورد الورقية أو اسم المندوب */
  @IsOptional()
  @IsString()
  @MaxLength(80)
  reference?: string;

  @IsOptional()
  @IsString()
  @MaxLength(500)
  note?: string;

  @IsDateString()
  paidAt!: string;

  @IsOptional()
  @IsString()
  @MaxLength(150)
  cashierName?: string;

  /** المشرف الذي وافق برقمه السري */
  @IsOptional()
  @IsString()
  @MaxLength(150)
  approvedBy?: string;
}

export const POS_OPERATION_TYPES = [
  'shift.open',
  'customer.create',
  'sale',
  'quote.create',
  'return',
  'cash.move',
  'customer.payment',
  'supplier.payment',
  'audit',
  'shift.close',
  'kitchen.send',
  'kitchen.close',
] as const;
export type PosOperationType = (typeof POS_OPERATION_TYPES)[number];

export class PosOperationDto {
  /** معرّف العملية في طابور الجهاز — يعود معه في النتيجة */
  @IsString()
  @IsNotEmpty()
  @MaxLength(80)
  id!: string;

  @IsIn(POS_OPERATION_TYPES)
  type!: PosOperationType;

  /** يُتحقَّق منه لكل عملية على حدة: عملية فاسدة لا تُسقط الدفعة كلها */
  @IsObject()
  payload!: Record<string, unknown>;
}

export class BindDeviceDto {
  /** معرّف يولّده المتصفح مرة واحدة ويحتفظ به */
  @IsUUID()
  installationId!: string;
}

export class PosSyncDto {
  @IsUUID()
  deviceId!: string;

  /** المتصفح المرسِل: يجب أن يكون هو المربوط بالجهاز */
  @IsUUID()
  installationId!: string;

  @IsArray()
  @ArrayMaxSize(MAX_SYNC_OPERATIONS)
  @ValidateNested({ each: true })
  @Type(() => PosOperationDto)
  operations!: PosOperationDto[];
}

/** رفع طابور الشاشة بهوية جهازها (الجهاز والشاشة في الترويسات) */
export class PosDeviceSyncDto {
  @IsArray()
  @ArrayMaxSize(MAX_SYNC_OPERATIONS)
  @ValidateNested({ each: true })
  @Type(() => PosOperationDto)
  operations!: PosOperationDto[];
}

export class PosDeviceBootstrapQueryDto {
  /** آخر مزامنة ناجحة: يُرسل ما تغيّر بعدها فقط. بدونه يُرسل كل شيء */
  @IsOptional()
  @IsDateString()
  since?: string;
}

export class PosBootstrapQueryDto {
  @IsUUID()
  deviceId!: string;

  @IsUUID()
  installationId!: string;

  /** آخر مزامنة ناجحة: يُرسل ما تغيّر بعدها فقط. بدونه يُرسل كل شيء */
  @IsOptional()
  @IsDateString()
  since?: string;
}

export class PosShiftQueryDto extends PaginationQueryDto {
  @IsOptional()
  @IsUUID()
  deviceId?: string;

  @IsOptional()
  @IsEnum(PosShiftStatus)
  status?: PosShiftStatus;
}

// ══════════════════════════ العروض ══════════════════════════

export class CreatePromotionDto {
  @IsString()
  @IsNotEmpty({ message: 'اسم العرض مطلوب' })
  @MaxLength(150)
  name!: string;

  @IsEnum(PromotionType)
  type!: PromotionType;

  /** إلزامي للسعر الخاص و"اشترِ واحصل"؛ اختياري لخصم النسبة */
  @IsOptional()
  @IsUUID()
  productId?: string | null;

  /** لخصم النسبة على تصنيف كامل */
  @IsOptional()
  @IsUUID()
  categoryId?: string | null;

  /** لعميل بعينه (سعر عميل) */
  @IsOptional()
  @IsUUID()
  customerId?: string | null;

  /** السعر الخاص لوحدة الأساس، بنفس أساس سعر الصنف */
  @IsOptional()
  @IsNumber({ maxDecimalPlaces: 3 })
  @Min(0)
  price?: number | null;

  @IsOptional()
  @IsNumber({ maxDecimalPlaces: 2 })
  @Min(0.01)
  @Max(100)
  percent?: number | null;

  @IsOptional()
  @IsInt()
  @Min(1)
  buyQuantity?: number | null;

  @IsOptional()
  @IsInt()
  @Min(1)
  getQuantity?: number | null;

  @IsOptional()
  @IsDateString()
  startsAt?: string | null;

  @IsOptional()
  @IsDateString()
  endsAt?: string | null;

  @IsOptional()
  @IsBoolean()
  isActive?: boolean;
}

export class UpdatePromotionDto extends PartialType(CreatePromotionDto) {}

// ══════════════════════════ التدقيق وحركات الدرج (للوحة التحكم) ══════════════════════════

export class PosAuditQueryDto extends PaginationQueryDto {
  @IsOptional()
  @IsUUID()
  deviceId?: string;

  @IsOptional()
  @IsUUID()
  shiftId?: string;

  @IsOptional()
  @IsIn([...POS_AUDIT_ACTIONS, ...POS_SERVER_AUDIT_ACTIONS])
  action?: PosAuditAction;

  /** من تاريخ / إلى تاريخ (شاملان) */
  @IsOptional()
  @IsDateString()
  from?: string;

  @IsOptional()
  @IsDateString()
  to?: string;
}

export class PosCashMovementQueryDto extends PaginationQueryDto {
  @IsOptional()
  @IsUUID()
  shiftId?: string;

  @IsOptional()
  @IsUUID()
  deviceId?: string;
}
