// src/modules/catalog/dto/variants.dto.ts — الخصائص وعائلات المتغيرات
import { OmitType } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import {
  ArrayMaxSize,
  ArrayMinSize,
  IsArray,
  IsBoolean,
  IsInt,
  IsNotEmpty,
  IsNumber,
  IsOptional,
  IsString,
  IsUUID,
  Matches,
  MaxLength,
  Min,
  ValidateNested,
} from 'class-validator';
import { PaginationQueryDto } from '../../../common/dto/pagination.dto';
import { CreateProductDto } from './product.dto';

/** أقصى عدد خصائص للعائلة (المقاس × اللون × الخامة) */
export const MAX_FAMILY_ATTRIBUTES = 3;
/** أقصى عدد متغيرات يُولَّد في طلب واحد */
export const MAX_VARIANTS_PER_REQUEST = 200;

const CODE_PATTERN = /^[A-Za-z0-9]{1,12}$/;

export class AttributeValueDto {
  /** معرّف قيمة موجودة (لإعادة تسميتها) — فارغ = قيمة جديدة */
  @IsOptional()
  @IsUUID()
  id?: string;

  @IsString()
  @IsNotEmpty({ message: 'اكتب القيمة' })
  @MaxLength(60)
  value!: string;

  /** رمز قصير يُلحق بكود المتغير (XL، RED). فارغ = ترتيب القيمة */
  @IsOptional()
  @Matches(CODE_PATTERN, {
    message: 'رمز القيمة حروف إنجليزية وأرقام فقط (حتى 12)',
  })
  code?: string | null;
}

export class CreateAttributeDto {
  @IsString()
  @IsNotEmpty({ message: 'اسم الخاصية مطلوب' })
  @MaxLength(60)
  name!: string;

  @IsOptional()
  @IsInt()
  @Min(0)
  sortOrder?: number;

  /** القيم بترتيب عرضها */
  @IsArray()
  @ArrayMinSize(1, { message: 'أضف قيمة واحدة على الأقل' })
  @ArrayMaxSize(100)
  @ValidateNested({ each: true })
  @Type(() => AttributeValueDto)
  values!: AttributeValueDto[];
}

export class UpdateAttributeDto {
  @IsOptional()
  @IsString()
  @IsNotEmpty()
  @MaxLength(60)
  name?: string;

  @IsOptional()
  @IsInt()
  @Min(0)
  sortOrder?: number;

  /**
   * القيم كاملة بعد التعديل: الموجودة بمعرّفها (تُعاد تسميتها)، والجديدة بلا
   * معرّف، والغائبة تُحذف — إلا المستخدمة في متغير (← 400).
   */
  @IsOptional()
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(100)
  @ValidateNested({ each: true })
  @Type(() => AttributeValueDto)
  values?: AttributeValueDto[];
}

export class FamilyAttributeDto {
  @IsUUID()
  attributeId!: string;

  /** القيم المختارة من هذه الخاصية */
  @IsArray()
  @ArrayMinSize(1, { message: 'اختر قيمة واحدة على الأقل لكل خاصية' })
  @ArrayMaxSize(100)
  @IsUUID('all', { each: true })
  valueIds!: string[];
}

/** بيانات المتغيرات المشتركة: كحقول الصنف بلا اسم ولا كود ولا باركود */
export class VariantTemplateDto extends OmitType(CreateProductDto, [
  'name',
  'nameEn',
  'sku',
  'barcodes',
] as const) {}

export class CreateFamilyDto {
  /** اسم العائلة: اسم كل متغير = الاسم — القيم ("قميص — M / أحمر") */
  @IsString()
  @IsNotEmpty({ message: 'اسم الصنف مطلوب' })
  @MaxLength(150)
  name!: string;

  /** أساس أكواد المتغيرات (فارغ = كود تلقائي P-000123) */
  @IsOptional()
  @Matches(/^[A-Za-z0-9._-]{1,20}$/, {
    message: 'أساس الكود: حروف إنجليزية وأرقام وشرطات فقط (حتى 20)',
  })
  skuBase?: string;

  @ValidateNested()
  @Type(() => VariantTemplateDto)
  template!: VariantTemplateDto;

  /** الخصائص بترتيب ظهورها في اسم المتغير، وقيم كل منها */
  @IsArray()
  @ArrayMinSize(1, { message: 'اختر خاصية واحدة على الأقل' })
  @ArrayMaxSize(MAX_FAMILY_ATTRIBUTES)
  @ValidateNested({ each: true })
  @Type(() => FamilyAttributeDto)
  attributes!: FamilyAttributeDto[];
}

export class AddVariantsDto {
  /** نفس خصائص العائلة، بقيم جديدة أو موجودة: الناقص من التركيبات يُنشأ */
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(MAX_FAMILY_ATTRIBUTES)
  @ValidateNested({ each: true })
  @Type(() => FamilyAttributeDto)
  attributes!: FamilyAttributeDto[];

  /** سعر المتغيرات الجديدة (فارغ = سعر أول متغير موجود) */
  @IsOptional()
  @IsNumber({ maxDecimalPlaces: 3 })
  @Min(0)
  salePrice?: number;
}

export class UpdateFamilyDto {
  /** إعادة التسمية تغيّر اسم كل متغير (الفواتير السابقة تحتفظ بالاسم القديم) */
  @IsOptional()
  @IsString()
  @IsNotEmpty()
  @MaxLength(150)
  name?: string;

  /** سعر موحّد لكل المتغيرات */
  @IsOptional()
  @IsNumber({ maxDecimalPlaces: 3 })
  @Min(0)
  salePrice?: number;

  /** إيقاف/تشغيل كل المتغيرات */
  @IsOptional()
  @IsBoolean()
  isActive?: boolean;
}

export class FamilyQueryDto extends PaginationQueryDto {
  @IsOptional()
  @IsString()
  search?: string;
}
