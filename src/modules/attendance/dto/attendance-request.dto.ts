// src/modules/attendance/dto/attendance-request.dto.ts
import {
  IsDateString,
  IsIn,
  IsInt,
  IsOptional,
  IsString,
  IsUUID,
  Max,
  MaxLength,
  Min,
} from 'class-validator';
import { Type } from 'class-transformer';
import { PaginationQueryDto } from '../../../common/dto/pagination.dto';
import { DecideRequestDto } from '../../approvals/dto/approvals.dto';
import {
  ATTENDANCE_REQUEST_STATUSES,
  ATTENDANCE_REQUEST_TYPES,
  type AttendanceRequestStatus,
  type AttendanceRequestType,
} from '../entities/attendance-request.entity';

export class CreateAttendanceRequestDto {
  /** correction تصحيح بصمة · permission إذن · mission مأمورية · overtime إضافي */
  @IsIn(ATTENDANCE_REQUEST_TYPES)
  type!: AttendanceRequestType;

  /**
   * السبب من قائمة ثابتة لكل نوع (انظر ATTENDANCE_REQUEST_REASONS)، مثل forgot
   * للتصحيح وmedical للإذن وclient_visit للمأمورية وworkload للإضافي.
   */
  @IsString()
  @MaxLength(20)
  reasonCode!: string;

  /** تصحيح: وقت البصمة المنسية (ISO). يُطلب خلال 24 ساعة منها */
  @IsOptional()
  @IsDateString()
  punchTime?: string;

  /** تصحيح: حضور أو انصراف (للعرض) */
  @IsOptional()
  @IsIn(['check_in', 'check_out'])
  punchType?: 'check_in' | 'check_out';

  /** إذن أو مأمورية بالساعات: البداية (ISO) */
  @IsOptional()
  @IsDateString()
  fromTime?: string;

  /** إذن أو مأمورية بالساعات: النهاية (ISO) */
  @IsOptional()
  @IsDateString()
  toTime?: string;

  /** مأمورية أيام كاملة أو إضافي: اليوم (YYYY-MM-DD) */
  @IsOptional()
  @IsDateString({ strict: true })
  date?: string;

  /** مأمورية أيام كاملة: آخر يوم (شاملاً، حتى 31 يوماً) */
  @IsOptional()
  @IsDateString({ strict: true })
  endDate?: string;

  /** إضافي: الدقائق المطلوبة */
  @IsOptional()
  @IsInt()
  @Min(15)
  @Max(720)
  minutes?: number;

  /** ملاحظة الموظف */
  @IsOptional()
  @IsString()
  @MaxLength(500)
  note?: string;
}

export class AttendanceRequestsQueryDto extends PaginationQueryDto {
  @IsOptional()
  @IsIn(ATTENDANCE_REQUEST_TYPES)
  type?: AttendanceRequestType;

  @IsOptional()
  @IsIn(ATTENDANCE_REQUEST_STATUSES)
  status?: AttendanceRequestStatus;

  /** موظف بعينه */
  @IsOptional()
  @IsUUID()
  employeeId?: string;

  /** من يوم (YYYY-MM-DD) */
  @IsOptional()
  @IsDateString({ strict: true })
  from?: string;

  /** إلى يوم (YYYY-MM-DD) */
  @IsOptional()
  @IsDateString({ strict: true })
  to?: string;
}

export class DecideAttendanceRequestDto extends DecideRequestDto {
  /** إضافي: الدقائق المعتمدة (أقل من المطلوب أو مثله؛ غيابه = المطلوب) */
  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(720)
  approvedMinutes?: number;
}

export class AttendanceSheetQueryDto {
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(12)
  month!: number;

  @Type(() => Number)
  @IsInt()
  @Min(2000)
  @Max(2100)
  year!: number;

  /** فرع بعينه (من فروعك) */
  @IsOptional()
  @IsUUID()
  branchId?: string;

  /** قسم بعينه */
  @IsOptional()
  @IsUUID()
  departmentId?: string;
}

export class AttendanceExceptionsQueryDto {
  /** من يوم (YYYY-MM-DD) */
  @IsDateString({ strict: true })
  from!: string;

  /** إلى يوم (حتى 62 يوماً من البداية) */
  @IsDateString({ strict: true })
  to!: string;

  @IsOptional()
  @IsUUID()
  branchId?: string;
}
