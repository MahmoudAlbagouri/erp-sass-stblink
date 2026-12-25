// src/modules/salaries/dto/create-salary.dto.ts
import {
  IsBoolean,
  IsIn,
  Matches,
  IsInt,
  IsNotEmpty,
  IsNumber,
  IsUUID,
  IsOptional,
  Max,
  MaxLength,
  Min,
  IsEnum,
  IsString,
  ValidateIf,
  ValidateNested,
} from 'class-validator';
import { Transform, Type } from 'class-transformer';
import { PaymentMethodEnum } from '../../../common/enums/salary.enums';
import {
  TAX_CATEGORIES,
  type TaxCategory,
} from '../../hr-settings/income-tax.util';

/** رصيد ضريبي أول المدة لموظف بدأت شركته النظام في منتصف السنة */
export class TaxOpeningDto {
  /** السنة الضريبية */
  @IsInt()
  @Min(2000)
  @Max(2100)
  year!: number;

  /** أيام خدمته فيها قبل النظام (الشهر 30) */
  @IsInt()
  @Min(0)
  @Max(360)
  days!: number;

  /** وعاؤه فيها بعد حصة التأمينات */
  @IsNumber({ maxDecimalPlaces: 3 })
  @Min(0)
  base!: number;

  /** ما خُصم منه من ضريبة */
  @IsNumber({ maxDecimalPlaces: 3 })
  @Min(0)
  tax!: number;
}

export class CreateSalaryDto {
  @IsUUID()
  @IsNotEmpty()
  employeeId!: string;

  @IsNumber() @Min(0) @IsNotEmpty() basicSalary!: number;
  // بلا قيمة ابتدائية: التعديل الجزئي يرث الـ DTO، فكان يصفّر بدلاً لم يُرسل
  @IsNumber() @Min(0) @IsOptional() housingAllowance?: number;
  @IsNumber() @Min(0) @IsOptional() transportAllowance?: number;
  @IsNumber() @Min(0) @IsOptional() otherAllowances?: number;

  /** من متى يسري أول راتب (الافتراضي بداية عقده، أو اليوم) */
  @IsOptional()
  @Matches(/^\d{4}-\d{2}-\d{2}$/, { message: 'تاريخ السريان بصيغة YYYY-MM-DD' })
  effectiveDate?: string;

  /** خاضع للتأمينات الاجتماعية (غيابه = كما هو؛ الافتراضي نعم) */
  @IsOptional()
  @IsBoolean()
  insuranceEnrolled?: boolean;

  /** نسبة خاصة بالموظف % بدل نسبة جنسيته (null = نسبة جنسيته) */
  @IsOptional()
  @IsNumber({ maxDecimalPlaces: 3 })
  @Min(0)
  @Max(50)
  insuranceEmployeeRate?: number | null;

  /** حصة المنشأة الخاصة به % (null = نسبة جنسيته) */
  @IsOptional()
  @IsNumber({ maxDecimalPlaces: 3 })
  @Min(0)
  @Max(50)
  insuranceEmployerRate?: number | null;

  /** نظامه في تأمينات دولته، مثل new_2024 (null = الافتراضي) */
  @IsOptional()
  @IsString()
  @MaxLength(20)
  insuranceCohort?: string | null;

  /** أجر الاشتراك المسجّل إن اختلف عن راتبه (null = من الراتب) */
  @IsOptional()
  @IsNumber({ maxDecimalPlaces: 3 })
  @Min(0)
  insuranceWage?: number | null;

  /** معاملته الضريبية: main · disabled · secondary · exempt (غيابه = كما هو) */
  @IsOptional()
  @IsIn(TAX_CATEGORIES, { message: 'المعاملة الضريبية غير معروفة' })
  taxCategory?: TaxCategory;

  /** ما يدفعه شهرياً في تأمين خاص، يُطرح من وعاء الضريبة (null = لا شيء) */
  @IsOptional()
  @ValidateIf((_, value) => value !== null)
  @IsNumber({ maxDecimalPlaces: 3 })
  @Min(0)
  taxPrivateInsurance?: number | null;

  /** ما مضى من سنته الضريبية قبل النظام (null = لا شيء) */
  @IsOptional()
  @ValidateIf((_, value) => value !== null)
  @ValidateNested()
  @Type(() => TaxOpeningDto)
  taxOpening?: TaxOpeningDto | null;

  @IsEnum(PaymentMethodEnum, { message: 'طريقة الدفع غير صالحة' })
  @IsNotEmpty({ message: 'طريقة الدفع مطلوبة' })
  paymentMethod!: PaymentMethodEnum;

  // آيبان، أو رقم حساب محلي حسب دولة الشركة (iban.util.ts: assertBankAccount)
  // ✅ إجباري فقط عند الدفع البنكي (ValidateIf يتجاهل كل الفحوص إذا لم يكن BANK)
  @ValidateIf(
    (o: CreateSalaryDto) => o.paymentMethod === PaymentMethodEnum.BANK,
  )
  @Transform(({ value }: { value: unknown }) =>
    typeof value === 'string' ? value.replace(/\s+/g, '').toUpperCase() : value,
  )
  @IsString({ message: 'رقم الحساب البنكي غير صالح' })
  @IsNotEmpty({ message: 'رقم الحساب البنكي مطلوب عند الدفع البنكي' })
  @MaxLength(34, { message: 'رقم الحساب البنكي غير صالح' })
  iban?: string;

  /** رمز توجيه بنك الموظف أو وكيله (الإمارات، 9 أرقام) لملف حماية الأجور */
  @IsOptional()
  @Matches(/^\d{9}$/, { message: 'رمز توجيه البنك 9 أرقام' })
  bankRoutingCode?: string | null;
}
