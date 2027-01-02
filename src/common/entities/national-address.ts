// src/common/entities/national-address.ts
import { IsOptional, IsString, Matches, MaxLength } from 'class-validator';

/**
 * العنوان الوطني مفصّلاً (البائع، الفرع، العميل) — عمود jsonb. كل حقل اختياري
 * عند الحفظ، ويُطلب كاملاً عند الربط مع هيئة الزكاة والضريبة. الحقل النصي
 * `address` يبقى كما هو للطباعة.
 */
export interface NationalAddress {
  street?: string | null;
  buildingNumber?: string | null;
  district?: string | null;
  city?: string | null;
  postalCode?: string | null;
}

export class NationalAddressDto implements NationalAddress {
  /** الشارع */
  @IsOptional()
  @IsString()
  @MaxLength(120)
  street?: string | null;

  /** رقم المبنى: 4 أرقام */
  @IsOptional()
  @Matches(/^(\d{4})?$/, { message: 'رقم المبنى 4 أرقام' })
  buildingNumber?: string | null;

  /** الحي */
  @IsOptional()
  @IsString()
  @MaxLength(120)
  district?: string | null;

  /** المدينة */
  @IsOptional()
  @IsString()
  @MaxLength(120)
  city?: string | null;

  /** الرمز البريدي: 5 أرقام */
  @IsOptional()
  @Matches(/^(\d{5})?$/, { message: 'الرمز البريدي 5 أرقام' })
  postalCode?: string | null;
}
