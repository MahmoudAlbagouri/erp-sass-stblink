// src/modules/catalog/dto/price-list.dto.ts — قوائم الأسعار وحساب سعر السطر
import { PartialType } from '@nestjs/swagger';
import { Transform, Type } from 'class-transformer';
import {
  ArrayMaxSize,
  IsArray,
  IsBoolean,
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
import { PaginationQueryDto } from '../../../common/dto/pagination.dto';

const DATE_ONLY = /^\d{4}-\d{2}-\d{2}$/;
const DATE_MESSAGE = 'التاريخ يجب أن يكون بصيغة YYYY-MM-DD';

/** أقصى عدد أسطر في القائمة الواحدة (قائمة جملة لكل الأصناف) */
export const MAX_PRICE_LIST_ITEMS = 5000;
/** أقصى عدد أسطر يُحسب سعرها في طلب واحد */
export const MAX_RESOLVE_LINES = 300;

export class PriceListItemDto {
  @IsUUID()
  productId!: string;

  /** وحدة السعر. إذا تُركت = وحدة الأساس */
  @IsOptional()
  @IsUUID()
  unitId?: string;

  /** من هذه الكمية فأكثر (بوحدة السطر). إذا تُركت = 1 */
  @IsOptional()
  @IsNumber({ maxDecimalPlaces: 4 })
  @Min(0.0001, { message: 'الكمية الدنيا أكبر من صفر' })
  minQuantity?: number;

  /** السعر بنفس أساس سعر الصنف (شامل الضريبة إن كان سعر الصنف شاملاً) */
  @IsNumber({ maxDecimalPlaces: 3 })
  @Min(0, { message: 'السعر لا يقل عن صفر' })
  price!: number;
}

export class CreatePriceListDto {
  @IsString()
  @IsNotEmpty({ message: 'اسم القائمة مطلوب' })
  @MaxLength(100)
  name!: string;

  /**
   * لما لا تذكره القائمة: سعر الصنف معدّلاً بهذه النسبة (−10 = خصم 10%،
   * 5 = زيادة 5%). null = سعر الصنف كما هو.
   */
  @IsOptional()
  @ValidateIf((_, value) => value !== null)
  @IsNumber({ maxDecimalPlaces: 3 })
  @Min(-100)
  @Max(1000)
  adjustmentPercent?: number | null;

  /** أول يوم سريان (بتوقيت الشركة). فارغ = من الآن */
  @IsOptional()
  @ValidateIf((_, value) => value !== null)
  @Matches(DATE_ONLY, { message: DATE_MESSAGE })
  validFrom?: string | null;

  /** آخر يوم سريان. فارغ = مفتوحة */
  @IsOptional()
  @ValidateIf((_, value) => value !== null)
  @Matches(DATE_ONLY, { message: DATE_MESSAGE })
  validTo?: string | null;

  @IsOptional()
  @IsBoolean()
  isActive?: boolean;

  @IsOptional()
  @ValidateIf((_, value) => value !== null)
  @IsString()
  @MaxLength(500)
  note?: string | null;

  /** أسعار الأصناف. في التعديل: إرسالها يستبدل الأسطر كلها */
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(MAX_PRICE_LIST_ITEMS)
  @ValidateNested({ each: true })
  @Type(() => PriceListItemDto)
  items?: PriceListItemDto[];
}

export class UpdatePriceListDto extends PartialType(CreatePriceListDto) {}

export class PriceListQueryDto extends PaginationQueryDto {
  /** بحث بالاسم */
  @IsOptional()
  @IsString()
  @MaxLength(100)
  search?: string;

  /** true = النشطة فقط (لقوائم الاختيار في العميل والمستندات) */
  @IsOptional()
  @Transform(({ value }) => value === true || value === 'true')
  @IsBoolean()
  activeOnly?: boolean;
}

export class ResolvePriceLineDto {
  @IsUUID()
  productId!: string;

  /** وحدة السطر. إذا تُركت = وحدة الأساس */
  @IsOptional()
  @IsUUID()
  unitId?: string;

  /** الكمية بوحدة السطر (لشرائح الكمية). إذا تُركت = 1 */
  @IsOptional()
  @IsNumber({ maxDecimalPlaces: 4 })
  @Min(0.0001)
  quantity?: number;
}

export class ResolvePricesDto {
  /** القائمة. null أو فارغ = سعر الصنف */
  @IsOptional()
  @ValidateIf((_, value) => value !== null)
  @IsUUID()
  priceListId?: string | null;

  /** تاريخ المستند (لفترة السريان). إذا تُرك = اليوم بتوقيت الشركة */
  @IsOptional()
  @Matches(DATE_ONLY, { message: DATE_MESSAGE })
  date?: string;

  /** الأسطر. فارغة = معرفة القائمة وحدها (قائمة العميل عند اختياره) */
  @IsArray()
  @ArrayMaxSize(MAX_RESOLVE_LINES)
  @ValidateNested({ each: true })
  @Type(() => ResolvePriceLineDto)
  lines!: ResolvePriceLineDto[];
}
