import { IsEnum, IsIn, IsOptional, IsString } from 'class-validator';
import {
  REJECT_REASONS,
  type RejectReason,
} from '../../approvals/reject-reasons';
import { ResignationStatus } from '../entities/resignation.entity';

export class DecisionResignationDto {
  @IsEnum([ResignationStatus.APPROVED, ResignationStatus.REJECTED])
  newStatus!: ResignationStatus.APPROVED | ResignationStatus.REJECTED;

  @IsString()
  @IsOptional()
  managerNotes?: string;

  /** سبب الرفض من القائمة (اختياري) */
  @IsOptional()
  @IsIn(REJECT_REASONS, { message: 'سبب الرفض غير معروف' })
  reasonCode?: RejectReason;
}
