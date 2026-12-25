import { IsIn, IsOptional, IsString, MaxLength } from 'class-validator';
import { PaginationQueryDto } from '../../../common/dto/pagination.dto';
import { DecideLeaveDto } from '../../approvals/dto/approvals.dto';

/** الطلبات التي تمر بمركز الطلبات */
export const CENTER_TYPES = [
  'leave',
  'advance',
  'loan',
  'resignation',
  'attendance',
] as const;
export type CenterType = (typeof CENTER_TYPES)[number];

export const REQUEST_STATUSES = [
  'pending',
  'approved',
  'rejected',
  'done',
] as const;

export class RequestsQueryDto extends PaginationQueryDto {
  /** نوع الطلب */
  @IsOptional()
  @IsIn(CENTER_TYPES)
  type?: CenterType;

  /** pending معلّق · approved معتمد · rejected مرفوض · done مكتمل */
  @IsOptional()
  @IsIn(REQUEST_STATUSES)
  status?: (typeof REQUEST_STATUSES)[number];

  /** بحث باسم الموظف أو كوده */
  @IsOptional()
  @IsString()
  @MaxLength(100)
  search?: string;
}

/** قرار في طلب من المركز (البديل للإجازات وحدها) */
export class DecideCenterDto extends DecideLeaveDto {}
