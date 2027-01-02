import { OmitType } from '@nestjs/swagger';
import { IsUUID } from 'class-validator';
import {
  BULK_ROWS_RULES,
  BulkRowDto,
} from '../../hr-settings/dto/bulk-pay.dto';
import { CreateBonusDto } from './create-bonus.dto';

/** مكافأة لعدة موظفين: بيانات واحدة، ومبلغ لكل موظف كما ظهر في المعاينة */
export class BulkBonusDto extends OmitType(CreateBonusDto, [
  'employeeId',
  'amount',
] as const) {
  /** معرّف يولّده العميل: إعادة الإرسال به لا تكرر من سُجّل */
  @IsUUID('all', { message: 'معرّف التسجيل غير صالح' })
  batchId!: string;

  @BULK_ROWS_RULES()
  rows!: BulkRowDto[];
}
