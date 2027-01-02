import { IsDateString, IsOptional } from 'class-validator';

export class StatementQueryDto {
  /** بداية الفترة (غيابها = من أول حركة)؛ ما قبلها رصيد سابق */
  @IsOptional()
  @IsDateString({}, { message: 'بداية الفترة غير صالحة' })
  from?: string;

  /** نهاية الفترة (غيابها = اليوم) */
  @IsOptional()
  @IsDateString({}, { message: 'نهاية الفترة غير صالحة' })
  to?: string;
}
