import { OmitType } from '@nestjs/swagger';
import { IsUUID } from 'class-validator';
import {
  BULK_ROWS_RULES,
  BulkRowDto,
} from '../../hr-settings/dto/bulk-pay.dto';
import { CreateDeductionDto } from './create-deduction.dto';

/** خصم على عدة موظفين: بيانات واحدة، وإجمالي لكل موظف كما ظهر في المعاينة */
export class BulkDeductionDto extends OmitType(CreateDeductionDto, [
  'employeeId',
  'totalAmount',
] as const) {
  /** معرّف يولّده العميل: إعادة الإرسال به لا تكرر من سُجّل */
  @IsUUID('all', { message: 'معرّف التسجيل غير صالح' })
  batchId!: string;

  @BULK_ROWS_RULES()
  rows!: BulkRowDto[];
}
