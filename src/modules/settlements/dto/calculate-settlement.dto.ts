import { IsDateString, IsOptional } from 'class-validator';

/** حساب تسوية بدل الإجازة حتى تاريخ معيّن (اليوم، أو نهاية العقد، أو تاريخ سابق) */
export class CalculateSettlementDto {
  /** الرصيد يُحسب حتى هذا اليوم (YYYY-MM-DD). غيابه = اليوم بتقويم الشركة. لا يكون في المستقبل */
  @IsOptional()
  @IsDateString({}, { message: 'تاريخ التسوية غير صالح' })
  settlementDate?: string;
}
