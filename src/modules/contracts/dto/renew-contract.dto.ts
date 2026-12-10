import {
  IsInt,
  IsOptional,
  IsString,
  Max,
  MaxLength,
  Min,
} from 'class-validator';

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
}
