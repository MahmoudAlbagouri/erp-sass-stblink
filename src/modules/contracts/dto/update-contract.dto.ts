import { IntersectionType, OmitType, PartialType } from '@nestjs/swagger';
import { LeaveAllowanceMetaDto } from '../../leaves/dto/leave-allowance.dto';
import { CreateContractDto } from './create-contract.dto';

/**
 * تعديل عقد: كل حقوله عدا الموظف — العقد لا ينتقل لموظف آخر. وأيام الإجازة
 * الجديدة تسري من `annualLeaveFrom` (الافتراضي اليوم) وما قبله يبقى كما كان.
 */
export class UpdateContractDto extends IntersectionType(
  PartialType(OmitType(CreateContractDto, ['employeeId'] as const)),
  LeaveAllowanceMetaDto,
) {}
