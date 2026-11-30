import { Type } from 'class-transformer';
import {
  ArrayMaxSize,
  IsArray,
  IsIn,
  IsOptional,
  IsString,
  IsUUID,
  MaxLength,
  ValidateNested,
} from 'class-validator';
import { REJECT_REASONS, type RejectReason } from '../reject-reasons';
import { SUBSTITUTE_MODES, type SubstituteMode } from '../substitute.types';

/** الموظف البديل أثناء الإجازة */
export class SubstituteDto {
  @IsUUID('all', { message: 'اختر الموظف البديل' })
  employeeId!: string;

  /** none: بلا صلاحيات إضافية · same: نفس صلاحيات الغائب · custom: قائمة محددة */
  @IsIn(SUBSTITUTE_MODES, { message: 'صلاحيات البديل غير صالحة' })
  mode!: SubstituteMode;

  /** أسماء الصلاحيات (حين custom) */
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(300)
  @IsString({ each: true })
  permissions?: string[];
}

export class DecideRequestDto {
  @IsIn(['approved', 'rejected'], { message: 'القرار إما اعتماد أو رفض' })
  status!: 'approved' | 'rejected';

  /** ملاحظة القرار (تظهر لصاحب الطلب وفي مسار الاعتماد) */
  @IsOptional()
  @IsString()
  @MaxLength(1000)
  notes?: string;

  /** سبب الرفض من القائمة (اختياري، ويُهمل مع الاعتماد) */
  @IsOptional()
  @IsIn(REJECT_REASONS, { message: 'سبب الرفض غير معروف' })
  reasonCode?: RejectReason;
}

/** قرار في إجازة: ومعه البديل (عند الاعتماد) */
export class DecideLeaveDto extends DecideRequestDto {
  /** الموظف البديل وصلاحياته؛ null = بلا بديل، وغيابه = كما في الطلب */
  @IsOptional()
  @ValidateNested()
  @Type(() => SubstituteDto)
  substitute?: SubstituteDto | null;
}
