// src/modules/custody/dto/custody.dto.ts
import { PartialType, PickType } from '@nestjs/swagger';
import { Transform, Type } from 'class-transformer';
import {
  IsDateString,
  IsIn,
  IsInt,
  IsNumber,
  IsOptional,
  IsString,
  IsUUID,
  Max,
  MaxLength,
  Min,
  MinLength,
} from 'class-validator';
import {
  CUSTODY_CATEGORIES,
  CUSTODY_LOSS_REASONS,
  CUSTODY_STATUSES,
  ISSUE_CONDITIONS,
  RETURN_CONDITIONS,
  type CustodyCategory,
  type CustodyLossReason,
  type CustodyStatus,
  type IssueCondition,
  type ReturnCondition,
} from '../custody.constants';

const DAY = { message: 'التاريخ بصيغة YYYY-MM-DD' };
const trim = ({ value }: { value: unknown }) =>
  typeof value === 'string' ? value.trim() : value;

/** تسليم عهدة لموظف */
export class IssueCustodyDto {
  @IsUUID('4', { message: 'الموظف غير صالح' })
  employeeId!: string;

  /** الصنف: laptop, phone, sim, vehicle, keys, access_card, tools, equipment, uniform, documents, other */
  @IsIn(CUSTODY_CATEGORIES, { message: 'صنف العهدة غير صالح' })
  category!: CustodyCategory;

  /** وصفها كما يعرفها الطرفان (مثال: حاسب Dell Latitude 5440) */
  @Transform(trim)
  @IsString()
  @MinLength(2, { message: 'اكتب اسم العهدة' })
  @MaxLength(150)
  name!: string;

  /** الرقم التسلسلي أو رقم الأصل أو لوحة السيارة */
  @IsOptional()
  @Transform(trim)
  @IsString()
  @MaxLength(100)
  serialNumber?: string | null;

  /** العدد (الافتراضي 1) */
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(10000)
  quantity?: number;

  /** القيمة الإجمالية يوم التسليم (اختياري) */
  @IsOptional()
  @Type(() => Number)
  @IsNumber({ maxDecimalPlaces: 3 })
  @Min(0)
  value?: number | null;

  /** يوم التسليم (الافتراضي اليوم بتقويم الشركة، ولا يكون في المستقبل) */
  @IsOptional()
  @IsDateString({}, DAY)
  issuedOn?: string;

  /** حالتها يوم التسليم: new, good, fair, poor (الافتراضي good) */
  @IsOptional()
  @IsIn(ISSUE_CONDITIONS, { message: 'حالة العهدة غير صالحة' })
  issueCondition?: IssueCondition;

  @IsOptional()
  @Transform(trim)
  @IsString()
  @MaxLength(1000)
  issueNote?: string | null;

  /** موعد الإرجاع المخطط (فارغ = حتى نهاية الخدمة) */
  @IsOptional()
  @IsDateString({}, DAY)
  expectedReturnOn?: string | null;
}

/** تعديل بيانات عهدة ما زالت في عهدته (لا الموظف ولا يوم التسليم بعد إقراره) */
export class UpdateCustodyDto extends PartialType(
  PickType(IssueCustodyDto, [
    'category',
    'name',
    'serialNumber',
    'quantity',
    'value',
    'issuedOn',
    'issueCondition',
    'issueNote',
    'expectedReturnOn',
  ] as const),
) {}

/** تحميل الموظف قيمة التلف أو الفقد: يُنشأ خصم ينتظر اعتماد الخصومات */
class CustodyChargeDto {
  /** المبلغ المحمّل على الموظف (فارغ = لا تحميل) */
  @IsOptional()
  @Type(() => Number)
  @IsNumber({ maxDecimalPlaces: 3 })
  @Min(0.01, { message: 'مبلغ التحميل أكبر من صفر' })
  chargeAmount?: number;

  /** على كم شهراً يُقسَّط (الافتراضي 1) */
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(24)
  chargeInstallments?: number;

  @IsOptional()
  @Transform(trim)
  @IsString()
  @MaxLength(1000)
  note?: string | null;

  /** يوم الاسترجاع أو الفقد (الافتراضي اليوم، ولا يسبق يوم التسليم) */
  @IsOptional()
  @IsDateString({}, DAY)
  closedOn?: string;
}

/** استرجاع العهدة */
export class ReturnCustodyDto extends CustodyChargeDto {
  /** حالتها يوم الاسترجاع: good, fair, damaged */
  @IsIn(RETURN_CONDITIONS, { message: 'حالة الاسترجاع غير صالحة' })
  condition!: ReturnCondition;
}

/** تسجيل فقد العهدة */
export class LoseCustodyDto extends CustodyChargeDto {
  /** السبب: lost, stolen, destroyed, not_returned, other */
  @IsIn(CUSTODY_LOSS_REASONS, { message: 'سبب الفقد غير صالح' })
  reason!: CustodyLossReason;
}

export class CustodyQueryDto {
  @IsOptional()
  @IsUUID('4')
  employeeId?: string;

  /** issued, returned, lost */
  @IsOptional()
  @IsIn(CUSTODY_STATUSES)
  status?: CustodyStatus;

  @IsOptional()
  @IsIn(CUSTODY_CATEGORIES)
  category?: CustodyCategory;

  /** بحث في اسم العهدة ورقمها واسم الموظف */
  @IsOptional()
  @Transform(trim)
  @IsString()
  @MaxLength(100)
  search?: string;

  /** تجاوزت موعد إرجاعها المخطط ولم تُعَد */
  @IsOptional()
  @Transform(({ value }) => value === true || value === 'true')
  overdue?: boolean;
}
