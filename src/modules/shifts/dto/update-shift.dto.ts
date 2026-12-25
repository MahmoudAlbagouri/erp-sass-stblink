import { PartialType } from '@nestjs/swagger';
import { IsDateString, IsOptional } from 'class-validator';
import { CreateShiftDto } from './create-shift.dto';

export class UpdateShiftDto extends PartialType(CreateShiftDto) {
  /**
   * من أي يوم تسري المواعيد الجديدة (YYYY-MM-DD). الافتراضي اليوم: الأيام
   * الماضية تبقى بمواعيدها. يوم سابق يصحح ما مضى ما لم يكن مقفلاً.
   */
  @IsOptional()
  @IsDateString({ strict: true })
  applyFrom?: string;
}
