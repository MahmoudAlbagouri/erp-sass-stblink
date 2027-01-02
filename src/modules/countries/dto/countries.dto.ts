// src/modules/countries/dto/countries.dto.ts
import { Type } from 'class-transformer';
import {
  ArrayMaxSize,
  ArrayMinSize,
  ArrayUnique,
  IsArray,
  IsBoolean,
  IsInt,
  IsNotEmpty,
  IsNumber,
  IsOptional,
  IsString,
  Matches,
  Max,
  MaxLength,
  Min,
  ValidateNested,
} from 'class-validator';
import { TAX_NUMBER_MAX } from '../../../common/constants/tax';

export class TaxNumberRuleDto {
  /** اسم الرقم كما يظهر في النماذج */
  @IsString()
  @IsNotEmpty({ message: 'اكتب اسم الرقم الضريبي' })
  @MaxLength(60)
  label!: string;

  /** أقل عدد خانات */
  @IsInt()
  @Min(1)
  @Max(TAX_NUMBER_MAX)
  minLength!: number;

  /** أكبر عدد خانات */
  @IsInt()
  @Min(1)
  @Max(TAX_NUMBER_MAX)
  maxLength!: number;

  /** أرقام فقط (false = حروف لاتينية وأرقام) */
  @IsBoolean()
  digitsOnly!: boolean;

  /** شرح قصير يظهر للعميل داخل الحقل */
  @IsString()
  @MaxLength(100)
  hint!: string;
}

export class VatRateDto {
  /** أول يوم تسري فيه النسبة */
  @Matches(/^\d{4}-(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])$/, {
    message: 'تاريخ السريان بصيغة YYYY-MM-DD',
  })
  from!: string;

  @IsNumber({ maxDecimalPlaces: 2 })
  @Min(0)
  @Max(100)
  rate!: number;
}

export class InvoiceTitlesDto {
  /** عنوان فاتورة عميل له رقم ضريبي */
  @IsString()
  @IsNotEmpty({ message: 'اكتب عنوان فاتورة المنشآت' })
  @MaxLength(60)
  standard!: string;

  /** عنوان فاتورة الأفراد */
  @IsString()
  @IsNotEmpty({ message: 'اكتب عنوان فاتورة الأفراد' })
  @MaxLength(60)
  simplified!: string;
}

/** كل حقل اختياري: الغائب لا يتغير، وnull يعيده للقيمة الأصلية */
export class UpdateCountryDto {
  /** تُقبل شركات جديدة بهذه الدولة */
  @IsOptional()
  @IsBoolean()
  isOpen?: boolean;

  /** يُقبل ربط حكومي جديد (المربوط يبقى يعمل) */
  @IsOptional()
  @IsBoolean()
  eInvoicingOpen?: boolean;

  @IsOptional()
  @ValidateNested()
  @Type(() => TaxNumberRuleDto)
  taxNumber?: TaxNumberRuleDto | null;

  /** نسب الضريبة بتواريخ سريانها. فارغة = لا ضريبة في الدولة */
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(30)
  @ArrayUnique((entry: VatRateDto) => entry.from, {
    message: 'لا يمكن تسجيل نسبتين بنفس تاريخ السريان',
  })
  @ValidateNested({ each: true })
  @Type(() => VatRateDto)
  vatRates?: VatRateDto[] | null;

  @IsOptional()
  @ValidateNested()
  @Type(() => InvoiceTitlesDto)
  invoiceTitles?: InvoiceTitlesDto | null;

  /** أيام العطلة الافتراضية للشركات الجديدة: 0 الأحد … 6 السبت */
  @IsOptional()
  @IsArray()
  @ArrayMinSize(1, { message: 'اختر يوم عطلة واحداً على الأقل' })
  @ArrayMaxSize(6)
  @ArrayUnique()
  @IsInt({ each: true })
  @Min(0, { each: true })
  @Max(6, { each: true })
  weeklyOffDays?: number[] | null;
}

export class ApplyVatDto {
  /** النسبة القديمة التي ما زالت الشركات تعمل بها (كما عرضتها المعاينة) */
  @IsNumber({ maxDecimalPlaces: 2 })
  @Min(0)
  @Max(100)
  fromRate!: number;
}
