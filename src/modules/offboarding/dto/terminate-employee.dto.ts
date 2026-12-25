import {
  IsBoolean,
  IsDateString,
  IsIn,
  IsOptional,
  IsString,
  MaxLength,
} from 'class-validator';
import {
  TERMINATION_REASONS,
  type TerminationReason,
} from '../../employees/termination-reasons';

export class TerminateEmployeeDto {
  /**
   * آخر يوم عمل (YYYY-MM-DD): يُصرف له حتى هذا اليوم. اليوم أو قبله = يُنفَّذ الآن
   * (الحالة، إيقاف الحساب، الحذف من أجهزة البصمة)؛ بعده = في يومه تلقائياً.
   */
  @IsDateString({}, { message: 'آخر يوم عمل تاريخ بصيغة YYYY-MM-DD' })
  lastWorkingDay!: string;

  /**
   * السبب من قائمة ثابتة: resignation استقالة، termination فسخ العقد، contract_end
   * انتهاء العقد، probation خلال التجربة، retirement تقاعد، absence انقطاع، death
   * وفاة، other
   */
  @IsIn(TERMINATION_REASONS, { message: 'سبب الإنهاء غير معروف' })
  reason!: TerminationReason;

  /** ملاحظة حرة */
  @IsOptional()
  @IsString()
  @MaxLength(1000)
  note?: string;

  /** يبقى حساب دخوله نشطاً بعد الإنهاء (ليرى قسائمه). الافتراضي: يُوقف */
  @IsOptional()
  @IsBoolean()
  keepAccount?: boolean;
}
