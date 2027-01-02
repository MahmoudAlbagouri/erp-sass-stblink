// src/modules/sales/dto/sales.dto.ts
import { BUYER_ID_SCHEMES } from '../../../common/constants/zatca';
import { NationalAddressDto } from '../../../common/entities/national-address';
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
  QUOTE_LOST_REASONS,
  REASON_MESSAGE,
  RETURN_CONDITIONS,
  SALES_ORDER_CANCEL_REASONS,
  SALES_ORDER_CLOSE_REASONS,
  SALES_RETURN_REASONS,
  type QuoteLostReason,
  type ReturnCondition,
  type SalesOrderCancelReason,
  type SalesOrderCloseReason,
  type SalesReturnReason,
} from '../../../common/constants/commerce-reasons';
import { PaginationQueryDto } from '../../../common/dto/pagination.dto';
import { PaymentAllocationDto } from '../../../common/dto/payment-settlement.dto';
import { ResolvePricesDto } from '../../catalog/dto/price-list.dto';
import {
  CustomerPaymentStatus,
  PAYMENT_METHOD_MESSAGE,
  PaymentDirection,
  PUBLIC_PAYMENT_METHODS,
  SalesPaymentMethod,
} from '../entities/customer-payment.entity';
import { SalesInvoiceStatus } from '../entities/sales-invoice.entity';
import {
  SALES_QUOTE_FILTERS,
  type SalesQuoteFilter,
} from '../entities/sales-quote.entity';
import { SalesReturnStatus } from '../entities/sales-return.entity';

const MAX_LINES = 500;
/** تاريخ بلا وقت: 2026-10-12 */
const DATE_ONLY = /^\d{4}-\d{2}-\d{2}$/;
const DATE_MESSAGE = 'التاريخ يجب أن يكون بصيغة YYYY-MM-DD';
/** الصيغة الدقيقة حسب دولة الشركة: tax-number.util في الخدمة */
const TAX_NUMBER_INPUT_MAX = 20;
const TAX_NUMBER_MESSAGE = 'الرقم الضريبي أطول من اللازم';

// ══════════════════════════ إعدادات الفوترة ══════════════════════════

export class ScaleBarcodeOptionsDto {
  @IsBoolean()
  enabled!: boolean;

  /** بادئات الباركود الموزون (خانتان لكل بادئة) */
  @IsArray()
  @ArrayMaxSize(20)
  @Matches(/^\d{2}$/, { each: true, message: 'بادئة الميزان خانتان رقميتان' })
  prefixes!: string[];

  /** خانات كود الصنف بعد البادئة (القيمة تأخذ الباقي حتى 12 خانة) */
  @IsInt()
  @Min(4)
  @Max(6)
  itemDigits!: number;

  @IsIn(['weight', 'price'])
  valueType!: 'weight' | 'price';

  @IsInt()
  @Min(0)
  @Max(3)
  valueDecimals!: number;
}

export class PosApprovalsDto {
  /** حذف سطر أو إفراغ السلة أو حذف فاتورة معلّقة */
  @IsBoolean()
  void!: boolean;

  @IsBoolean()
  cashOut!: boolean;

  @IsBoolean()
  manualDrawer!: boolean;

  /** تغيير سعر صنف في الفاتورة (غائب = لا يحتاج موافقة، للشاشات القديمة) */
  @IsOptional()
  @IsBoolean()
  priceChange?: boolean;
}

export class PosOptionsDto {
  @ValidateNested()
  @Type(() => ScaleBarcodeOptionsDto)
  scale!: ScaleBarcodeOptionsDto;

  @ValidateNested()
  @Type(() => PosApprovalsDto)
  approvals!: PosApprovalsDto;
}

export class UpdateSalesSettingsDto {
  @IsOptional()
  @IsString()
  @MaxLength(200)
  sellerName?: string | null;

  @IsOptional()
  @IsString()
  @MaxLength(TAX_NUMBER_INPUT_MAX, { message: TAX_NUMBER_MESSAGE })
  taxNumber?: string | null;

  @IsOptional()
  @IsString()
  @MaxLength(20)
  commercialRegister?: string | null;

  @IsOptional()
  @IsString()
  @MaxLength(300)
  address?: string | null;

  /** العنوان الوطني مفصّلاً (يلزم للربط مع هيئة الزكاة والضريبة) */
  @IsOptional()
  @ValidateNested()
  @Type(() => NationalAddressDto)
  nationalAddress?: NationalAddressDto | null;

  /** نشاط المنشأة (تجزئة، مطاعم…) كما سيظهر في شهادتها لدى الهيئة */
  @IsOptional()
  @IsString()
  @MaxLength(100)
  industry?: string | null;

  @IsOptional()
  @IsString()
  @MaxLength(30)
  phone?: string | null;

  @IsOptional()
  @IsString()
  @MaxLength(300)
  invoiceFooter?: string | null;

  /** مسجّلة في ضريبة القيمة المضافة (تفعيلها يحتاج الرقم الضريبي) */
  @IsOptional()
  @IsBoolean()
  vatRegistered?: boolean;

  /** أسعار البيع شاملة الضريبة (false = تُضاف الضريبة فوق السعر) */
  @IsOptional()
  @IsBoolean()
  pricesIncludeTax?: boolean;

  /** إعدادات شاشة الكاشير: باركود الميزان وما يحتاج موافقة مشرف */
  @IsOptional()
  @ValidateNested()
  @Type(() => PosOptionsDto)
  posOptions?: PosOptionsDto;
}

// ══════════════════════════ العملاء ══════════════════════════

/** الحقول النصية الاختيارية: null يمسح القيمة السابقة عند التعديل */
export class CreateCustomerDto {
  @IsString()
  @IsNotEmpty({ message: 'اسم العميل مطلوب' })
  @MaxLength(200)
  name!: string;

  @IsOptional()
  @IsString()
  @MaxLength(30)
  phone?: string | null;

  @IsOptional()
  @IsEmail({}, { message: 'البريد الإلكتروني غير صحيح' })
  @MaxLength(150)
  email?: string | null;

  @IsOptional()
  @IsString()
  @MaxLength(TAX_NUMBER_INPUT_MAX, { message: TAX_NUMBER_MESSAGE })
  taxNumber?: string | null;

  @IsOptional()
  @IsString()
  @MaxLength(20)
  commercialRegister?: string | null;

  @IsOptional()
  @IsString()
  @MaxLength(300)
  address?: string | null;

  /** العنوان الوطني مفصّلاً (يلزم للربط مع هيئة الزكاة والضريبة) */
  @IsOptional()
  @ValidateNested()
  @Type(() => NationalAddressDto)
  nationalAddress?: NationalAddressDto | null;

  /**
   * نوع هوية منشأة أو فرد بلا رقم ضريبي: CRN سجل تجاري، 700، NAT هوية وطنية،
   * IQA إقامة… هوية منشأة تجعل فاتورته ضريبية
   */
  @IsOptional()
  @IsIn(BUYER_ID_SCHEMES, { message: 'نوع هوية العميل غير معروف' })
  idScheme?: string | null;

  @IsOptional()
  @Matches(/^[A-Za-z0-9]{0,30}$/, { message: 'رقم الهوية أرقام وحروف فقط' })
  idNumber?: string | null;

  @IsOptional()
  @IsInt()
  @Min(0)
  @Max(365)
  paymentTermsDays?: number;

  /** null = بلا حد ائتماني */
  @IsOptional()
  @IsNumber({ maxDecimalPlaces: 3 })
  @Min(0)
  creditLimit?: number | null;

  @IsOptional()
  @IsNumber({ maxDecimalPlaces: 3 })
  openingBalance?: number;

  /**
   * قائمة أسعاره (جملة، موزع): تملأ أسعار مستندات المكتب له. null = سعر
   * الصنف. لا تؤثر على الكاشير
   */
  @IsOptional()
  @ValidateIf((_, value) => value !== null)
  @IsUUID()
  priceListId?: string | null;

  @IsOptional()
  @IsString()
  @MaxLength(500)
  notes?: string | null;

  @IsOptional()
  @IsBoolean()
  isActive?: boolean;
}

export class UpdateCustomerDto extends PartialType(CreateCustomerDto) {}

export class CustomerQueryDto extends PaginationQueryDto {
  /** بحث بالاسم أو الكود أو الهاتف أو الرقم الضريبي */
  @IsOptional()
  @IsString()
  search?: string;

  @IsOptional()
  @IsIn(['true', 'false'])
  isActive?: string;

  /** true = من عليهم (أو لهم) رصيد فقط */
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

// ══════════════════════════ فواتير البيع ══════════════════════════

export class SalesLineDto {
  @IsUUID()
  productId!: string;

  /** وحدة البيع. إذا تُركت = وحدة الأساس */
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

  /**
   * سطر أمر البيع الذي يسلّمه هذا السطر. يملؤه «فاتورة من أمر بيع»، ويعيده
   * الويب كما هو عند تعديل المسودة (بلا هذا الحقل يصير السطر خارج الأمر).
   */
  @IsOptional()
  @IsUUID()
  salesOrderLineId?: string;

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

export class CreateSalesInvoiceDto {
  /**
   * معرّف يولّده العميل (الكاشير). إرسال نفس المعرّف مرتين يعيد الفاتورة
   * نفسها ولا ينشئ ثانية — أساس الرفع الآمن بعد انقطاع الشبكة.
   */
  @IsOptional()
  @IsUUID()
  uuid?: string;

  /** إذا تُرك = بيع نقدي لعميل عابر */
  @IsOptional()
  @IsUUID()
  customerId?: string | null;

  @IsUUID(undefined, { message: 'المخزن مطلوب' })
  warehouseId!: string;

  @Matches(DATE_ONLY, { message: DATE_MESSAGE })
  invoiceDate!: string;

  /** إذا تُرك (أو null) يُحسب من مهلة سداد العميل */
  @IsOptional()
  @Matches(DATE_ONLY, { message: DATE_MESSAGE })
  dueDate?: string | null;

  @IsOptional()
  @IsBoolean()
  pricesIncludeTax?: boolean;

  /**
   * قائمة الأسعار التي مُلئت منها الأسعار (تاريخ للتحليل؛ الأسعار نفسها في
   * الأسطر). null = سعر الصنف
   */
  @IsOptional()
  @ValidateIf((_, value) => value !== null)
  @IsUUID()
  priceListId?: string | null;

  /** null يمسح الملاحظة عند تعديل المسودة */
  @IsOptional()
  @IsString()
  @MaxLength(500)
  note?: string | null;

  @IsArray()
  @ArrayMinSize(1, { message: 'أضف صنفاً واحداً على الأقل' })
  @ArrayMaxSize(MAX_LINES)
  @ValidateNested({ each: true })
  @Type(() => SalesLineDto)
  lines!: SalesLineDto[];
}

export class UpdateSalesInvoiceDto extends PartialType(CreateSalesInvoiceDto) {}

export class TenderDto {
  @IsIn(PUBLIC_PAYMENT_METHODS, { message: PAYMENT_METHOD_MESSAGE })
  method!: SalesPaymentMethod;

  @IsNumber({ maxDecimalPlaces: 3 })
  @Min(0.01, { message: 'المبلغ يجب أن يكون أكبر من صفر' })
  amount!: number;

  @IsOptional()
  @IsString()
  @MaxLength(80)
  reference?: string;
}

export class IssueSalesInvoiceDto {
  /** ما قُبض عند الإصدار (يمكن تقسيمه: نقدي + شبكة) */
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(5)
  @ValidateNested({ each: true })
  @Type(() => TenderDto)
  payments?: TenderDto[];
}

export class SalesInvoiceQueryDto extends PaginationQueryDto {
  /** بحث برقم الفاتورة أو اسم العميل */
  @IsOptional()
  @IsString()
  search?: string;

  @IsOptional()
  @IsEnum(SalesInvoiceStatus)
  status?: SalesInvoiceStatus;

  @IsOptional()
  @IsUUID()
  customerId?: string;

  @IsOptional()
  @IsUUID()
  warehouseId?: string;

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

// ══════════════════════════ عروض الأسعار ══════════════════════════

export class SalesQuoteQueryDto extends PaginationQueryDto {
  /** بحث برقم العرض أو اسم العميل أو جواله */
  @IsOptional()
  @IsString()
  search?: string;

  @IsOptional()
  @IsIn(SALES_QUOTE_FILTERS)
  status?: SalesQuoteFilter;
}

/** سطر عرض أو أمر بيع: الصنف والكمية والسعر */
export class SalesDocumentLineDto {
  @IsUUID()
  productId!: string;

  /** وحدة البيع. إذا تُركت = وحدة الأساس */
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
}

/** عرض سعر من لوحة التحكم (رقمه QT-000001) */
export class CreateSalesQuoteDto {
  /** عميل مسجّل: اسمه وجواله ورقمه الضريبي منه. أو اكتب بيانات عميل عابر */
  @IsOptional()
  @IsUUID()
  customerId?: string;

  @IsOptional()
  @IsString()
  @MaxLength(200)
  customerName?: string;

  @IsOptional()
  @IsString()
  @MaxLength(30)
  customerPhone?: string;

  @IsOptional()
  @IsString()
  @MaxLength(TAX_NUMBER_INPUT_MAX, { message: TAX_NUMBER_MESSAGE })
  customerTaxNumber?: string;

  /** المخزن (الفرع) الذي يصدر منه العرض */
  @IsUUID(undefined, { message: 'المخزن مطلوب' })
  warehouseId!: string;

  /** آخر يوم صلاحية. إذا تُرك = اليوم + مدة الصلاحية في إعدادات الكاشير */
  @IsOptional()
  @Matches(DATE_ONLY, { message: DATE_MESSAGE })
  validUntil?: string;

  @IsOptional()
  @IsBoolean()
  pricesIncludeTax?: boolean;

  /**
   * قائمة الأسعار التي مُلئت منها الأسعار (تاريخ للتحليل؛ الأسعار نفسها في
   * الأسطر). null = سعر الصنف
   */
  @IsOptional()
  @ValidateIf((_, value) => value !== null)
  @IsUUID()
  priceListId?: string | null;

  @IsOptional()
  @IsString()
  @MaxLength(500)
  note?: string;

  @IsArray()
  @ArrayMinSize(1, { message: 'أضف صنفاً واحداً على الأقل' })
  @ArrayMaxSize(MAX_LINES)
  @ValidateNested({ each: true })
  @Type(() => SalesDocumentLineDto)
  lines!: SalesDocumentLineDto[];
}

/** تحويل عرض قائم لمسودة فاتورة أو مسودة أمر بيع بأسعاره */
export class ConvertSalesQuoteDto {
  @IsIn(['invoice', 'order'], { message: 'اختر فاتورة أو أمر بيع' })
  target!: 'invoice' | 'order';

  /** تاريخ الفاتورة أو الأمر. إذا تُرك = اليوم بتوقيت الشركة */
  @IsOptional()
  @Matches(DATE_ONLY, { message: DATE_MESSAGE })
  date?: string;

  /** للعرض المكتوب لعميل عابر: العميل المسجّل الذي يُنسب له (يلزم لأمر البيع) */
  @IsOptional()
  @IsUUID()
  customerId?: string;
}

export class CancelSalesQuoteDto {
  /**
   * لماذا خسرنا العرض: price (السعر مرتفع)، competitor (اشترى من منافس)،
   * no_response (لم يرد)، out_of_stock، delivery_time (مدة التوريد)، duplicate
   * (عرض مكرر)، other. اختياري للتوافق، ولوحة التحكم تطلبه.
   */
  @IsOptional()
  @IsIn(QUOTE_LOST_REASONS, { message: REASON_MESSAGE })
  reason?: QuoteLostReason;

  /** تفاصيل نصية (اسم المنافس، السعر الذي طلبه العميل…) */
  @IsOptional()
  @IsString()
  @MaxLength(300)
  note?: string;
}

// ══════════════════════════ أوامر البيع ══════════════════════════

export const SALES_ORDER_FILTERS = [
  'draft',
  'confirmed',
  'overdue',
  'completed',
  'cancelled',
] as const;
export type SalesOrderFilter = (typeof SALES_ORDER_FILTERS)[number];

export class CreateSalesOrderDto {
  /** أمر البيع لعميل مسجّل دائماً */
  @IsUUID(undefined, { message: 'العميل مطلوب' })
  customerId!: string;

  /** المخزن الذي تُحجز منه البضاعة */
  @IsUUID(undefined, { message: 'المخزن مطلوب' })
  warehouseId!: string;

  @Matches(DATE_ONLY, { message: DATE_MESSAGE })
  orderDate!: string;

  /** موعد التسليم الموعود (لا يسبق تاريخ الأمر) */
  @IsOptional()
  @ValidateIf((_, value) => value !== null)
  @Matches(DATE_ONLY, { message: DATE_MESSAGE })
  expectedDate?: string | null;

  /** رقم أمر الشراء عند العميل (null يمسحه) */
  @IsOptional()
  @IsString()
  @MaxLength(60)
  customerReference?: string | null;

  @IsOptional()
  @IsBoolean()
  pricesIncludeTax?: boolean;

  /**
   * قائمة الأسعار التي مُلئت منها الأسعار (تاريخ للتحليل؛ الأسعار نفسها في
   * الأسطر). null = سعر الصنف
   */
  @IsOptional()
  @ValidateIf((_, value) => value !== null)
  @IsUUID()
  priceListId?: string | null;

  /** null يمسح الملاحظة عند تعديل المسودة */
  @IsOptional()
  @IsString()
  @MaxLength(500)
  note?: string | null;

  @IsArray()
  @ArrayMinSize(1, { message: 'أضف صنفاً واحداً على الأقل' })
  @ArrayMaxSize(MAX_LINES)
  @ValidateNested({ each: true })
  @Type(() => SalesDocumentLineDto)
  lines!: SalesDocumentLineDto[];
}

export class UpdateSalesOrderDto extends PartialType(CreateSalesOrderDto) {}

/** حساب أسعار أسطر مستند بيع: القائمة المرسلة، وإلا قائمة العميل */
export class ResolveSalesPricesDto extends ResolvePricesDto {
  /** العميل: قائمته تُستخدم إن لم تُرسل priceListId (لا undefined ولا null) */
  @IsOptional()
  @IsUUID()
  customerId?: string;
}

export class SalesOrderQueryDto extends PaginationQueryDto {
  /** بحث برقم الأمر أو اسم العميل أو رقم أمر العميل */
  @IsOptional()
  @IsString()
  search?: string;

  /** confirmed = مفتوح، overdue = مفتوح تجاوز موعد تسليمه */
  @IsOptional()
  @IsIn(SALES_ORDER_FILTERS)
  status?: SalesOrderFilter;

  @IsOptional()
  @IsUUID()
  customerId?: string;

  @IsOptional()
  @IsDateString()
  from?: string;

  @IsOptional()
  @IsDateString()
  to?: string;
}

export class ConfirmSalesOrderDto {
  /**
   * تأكيد رغم نقص المتاح (طلب مسبق): يُحجز المطلوب كله والمتاح يصير سالباً
   * حتى تصل البضاعة. بدونه يُرفض التأكيد بقائمة النقص.
   */
  @IsOptional()
  @IsBoolean()
  allowShortage?: boolean;
}

export class CancelSalesOrderDto {
  /**
   * customer_cancelled، out_of_stock، price، credit_hold، delivery_time،
   * duplicate، entry_error، other (يحتاج ملاحظة)
   */
  @IsIn(SALES_ORDER_CANCEL_REASONS, { message: REASON_MESSAGE })
  reason!: SalesOrderCancelReason;

  @IsOptional()
  @IsString()
  @MaxLength(300)
  note?: string;
}

export class CloseSalesOrderDto {
  /**
   * لماذا لن يُسلَّم الباقي: out_of_stock (مبيعات ضائعة)، customer_declined،
   * price_changed، discontinued، other (يحتاج ملاحظة)
   */
  @IsIn(SALES_ORDER_CLOSE_REASONS, { message: REASON_MESSAGE })
  reason!: SalesOrderCloseReason;

  @IsOptional()
  @IsString()
  @MaxLength(300)
  note?: string;
}

export class InvoiceOrderLineDto {
  @IsUUID()
  orderLineId!: string;

  /** الكمية المسلّمة بوحدة سطر الأمر */
  @IsNumber({ maxDecimalPlaces: 4 })
  @Min(0.0001, { message: 'الكمية يجب أن تكون أكبر من صفر' })
  quantity!: number;
}

export class InvoiceSalesOrderDto {
  /** تاريخ الفاتورة. إذا تُرك = اليوم بتوقيت الشركة */
  @IsOptional()
  @Matches(DATE_ONLY, { message: DATE_MESSAGE })
  invoiceDate?: string;

  /** ما يُسلَّم الآن من كل سطر. إذا تُرك = كل المتبقي */
  @IsOptional()
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(MAX_LINES)
  @ValidateNested({ each: true })
  @Type(() => InvoiceOrderLineDto)
  lines?: InvoiceOrderLineDto[];
}

// ══════════════════════════ المرتجعات ══════════════════════════

export class SalesReturnLineDto {
  @IsUUID()
  invoiceLineId!: string;

  /** بوحدة البيع في الفاتورة */
  @IsNumber({ maxDecimalPlaces: 4 })
  @Min(0.0001, { message: 'الكمية يجب أن تكون أكبر من صفر' })
  quantity!: number;

  /**
   * حالة البضاعة: sellable (تعود للبيع، الافتراضي) أو damaged (تدخل ثم تُشطب
   * بتسوية «تالف» فلا تُباع مرة أخرى)
   */
  @IsOptional()
  @IsIn(RETURN_CONDITIONS, { message: 'حالة البضاعة: سليمة أو تالفة' })
  condition?: ReturnCondition;

  /**
   * الأرقام التسلسلية المرتجعة (لصنف يتتبعها؛ تُهمل لغيره) — من
   * returnableSerials على سطر الفاتورة. بلا قيود طول: رقم غير معروف أو ليس من
   * هذه الفاتورة يُسجَّل للمراجعة ولا يُرفض به مستند وقع. غيابها والكمية كل ما
   * بقي عند العميل من السطر = أرقامه كلها تعود تلقائياً عند الإصدار
   */
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(1000)
  @IsString({ each: true })
  serials?: string[];
}

export class CreateSalesReturnDto {
  @IsUUID()
  invoiceId!: string;

  @Matches(DATE_ONLY, { message: DATE_MESSAGE })
  returnDate!: string;

  /**
   * سبب المرتجع من قائمة ثابتة: defective (عيب)، wrong_item (صنف خطأ)،
   * changed_mind (غيّر رأيه)، damaged_in_delivery، expired، price_issue،
   * delivery_failed، order_cancelled، other. اختياري للتوافق، والشاشة تطلبه.
   */
  @IsOptional()
  @IsIn(SALES_RETURN_REASONS, { message: REASON_MESSAGE })
  reasonCode?: SalesReturnReason;

  /** تفاصيل السبب نصاً */
  @IsOptional()
  @IsString()
  @MaxLength(500)
  reason?: string;

  @IsArray()
  @ArrayMinSize(1, { message: 'أضف صنفاً واحداً على الأقل' })
  @ArrayMaxSize(MAX_LINES)
  @ValidateNested({ each: true })
  @Type(() => SalesReturnLineDto)
  lines!: SalesReturnLineDto[];
}

export class IssueSalesReturnDto {
  /** ما يُردّ للعميل نقداً الآن (من المدفوع الزائد بعد المرتجع) */
  @IsOptional()
  @ValidateNested()
  @Type(() => TenderDto)
  refund?: TenderDto;
}

export class SalesReturnQueryDto extends PaginationQueryDto {
  @IsOptional()
  @IsEnum(SalesReturnStatus)
  status?: SalesReturnStatus;

  @IsOptional()
  @IsUUID()
  customerId?: string;

  @IsOptional()
  @IsUUID()
  invoiceId?: string;
}

// ══════════════════════════ المقبوضات ══════════════════════════

export class CreateCustomerPaymentDto {
  /** مطلوب لدفعة على الحساب. مع فاتورة يؤخذ العميل منها */
  @IsOptional()
  @IsUUID()
  customerId?: string;

  /** إذا تُرك = دفعة على الحساب */
  @IsOptional()
  @IsUUID()
  invoiceId?: string;

  /** الفرع القابض لدفعة على الحساب (مع فاتورة يؤخذ من مخزنها) */
  @IsOptional()
  @IsUUID()
  branchId?: string;

  @Matches(DATE_ONLY, { message: DATE_MESSAGE })
  paymentDate!: string;

  @IsNumber({ maxDecimalPlaces: 3 })
  @Min(0.01, { message: 'المبلغ يجب أن يكون أكبر من صفر' })
  amount!: number;

  @IsOptional()
  @IsIn(PUBLIC_PAYMENT_METHODS, { message: PAYMENT_METHOD_MESSAGE })
  method?: SalesPaymentMethod;

  @IsOptional()
  @IsString()
  @MaxLength(80)
  reference?: string;

  @IsOptional()
  @IsString()
  @MaxLength(500)
  note?: string;

  /**
   * توزيع يدوي لدفعة على الحساب على فواتير العميل المفتوحة (لا مع `invoiceId`).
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
   * وردية كاشير مفتوحة دخل المبلغ درجها (نقدي أو شبكة): يُحسب في درجها عند
   * التقفيل. القائمة من `GET /sales/payments/open-shifts`.
   */
  @IsOptional()
  @IsUUID()
  shiftId?: string;
}

/**
 * تصحيح سند قبض: يُلغى بسببه ويصدر بدله سند جديد مرتبط به (في معاملة واحدة).
 * ما يُترك يؤخذ من السند القديم.
 */
export class CorrectCustomerPaymentDto {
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
  @IsIn(PUBLIC_PAYMENT_METHODS, { message: PAYMENT_METHOD_MESSAGE })
  method?: SalesPaymentMethod;

  @IsOptional()
  @IsString()
  @MaxLength(80)
  reference?: string;

  @IsOptional()
  @IsString()
  @MaxLength(500)
  note?: string;

  /**
   * العميل الصحيح إن سُجّل على غيره: السند الجديد دفعة على حسابه (لا يبقى على
   * فاتورة العميل الأول).
   */
  @IsOptional()
  @IsUUID()
  customerId?: string;

  /** توزيع يدوي للسند الجديد إن كان دفعة على الحساب */
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(200)
  @ValidateNested({ each: true })
  @Type(() => PaymentAllocationDto)
  allocations?: PaymentAllocationDto[];
}

export class CustomerPaymentQueryDto extends PaginationQueryDto {
  @IsOptional()
  @IsUUID()
  customerId?: string;

  @IsOptional()
  @IsUUID()
  invoiceId?: string;

  @IsOptional()
  @IsEnum(CustomerPaymentStatus)
  status?: CustomerPaymentStatus;

  @IsOptional()
  @IsEnum(PaymentDirection)
  direction?: PaymentDirection;

  @IsOptional()
  @IsUUID()
  branchId?: string;

  /** سندات وردية كاشير بعينها */
  @IsOptional()
  @IsUUID()
  shiftId?: string;
}
