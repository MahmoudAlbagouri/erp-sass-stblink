import {
  IsDateString,
  IsIn,
  IsOptional,
  IsString,
  IsUUID,
  MaxLength,
} from 'class-validator';
import { PaginationQueryDto } from '../../../common/dto/pagination.dto';
import type { AuditAction } from '../entities/audit-log.entity';

export const AUDIT_ACTIONS: AuditAction[] = [
  'create',
  'update',
  'delete',
  'approve',
  'reject',
  'export',
  'login',
  'other',
];

export class AuditQueryDto extends PaginationQueryDto {
  /** منفّذ الأكشن */
  @IsOptional()
  @IsUUID('all')
  userId?: string;

  /** أول جزء من المسار: leaves، employees، sales… */
  @IsOptional()
  @IsString()
  @MaxLength(40)
  module?: string;

  /** نوع الأكشن */
  @IsOptional()
  @IsIn(AUDIT_ACTIONS)
  action?: AuditAction;

  /** من يوم (YYYY-MM-DD بتوقيت الشركة) */
  @IsOptional()
  @IsDateString()
  from?: string;

  /** إلى يوم (شامل) */
  @IsOptional()
  @IsDateString()
  to?: string;

  /** بحث في وصف الأكشن واسم منفّذه واسم السجل */
  @IsOptional()
  @IsString()
  @MaxLength(100)
  search?: string;
}

export class EntityAuditQueryDto extends PaginationQueryDto {}
