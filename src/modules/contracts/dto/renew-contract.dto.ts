import {
  IsInt,
  IsOptional,
  IsString,
  Max,
  MaxLength,
  Min,
  ValidateNested,
} from 'class-validator';
import { Type } from 'class-transformer';
import { RenewalSalaryDto } from '../../salaries/dto/salary-change.dto';

/** تجديد عقد: يمتد من تاريخ انتهائه الحالي بهذه المدة (بلا فجوة) */
export class RenewContractDto {
  /** مدة التجديد بالشهور (1 – 120) */
  @IsInt({ message: 'مدة التجديد بالشهور عدد صحيح' })
  @Min(1, { message: 'مدة التجديد شهر على الأقل' })
  @Max(120, { message: 'مدة التجديد لا تتجاوز 120 شهراً' })
  durationMonths!: number;

  /** ملاحظة تُحفظ مع التجديد (اختيارية) */
  @IsOptional()
  @IsString()
  @MaxLength(500)
  notes?: string;

  /**
   * راتب جديد مع التجديد (اختياري، يحتاج صلاحية إدارة الرواتب): يسري من أول يوم
   * في المدة الجديدة ويُسجَّل في سجل الراتب بسبب «تجديد العقد». إن كان بعد اليوم
   * يُجدول ويُطبَّق في يومه.
   */
  @IsOptional()
  @ValidateNested()
  @Type(() => RenewalSalaryDto)
  salary?: RenewalSalaryDto;

  /**
   * أيام الإجازة السنوية في المدة الجديدة (اختياري): تسري من أول يوم فيها وتُسجَّل
   * في سجل بدل الإجازة بسبب «تجديد العقد»؛ وما قبله يبقى بأيامه.
   */
  @IsOptional()
  @IsInt({ message: 'أيام الإجازة عدد صحيح' })
  @Min(0)
  @Max(365)
  annualLeaveDays?: number;
}
