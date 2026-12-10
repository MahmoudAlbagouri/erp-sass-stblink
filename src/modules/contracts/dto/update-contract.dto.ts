import { OmitType, PartialType } from '@nestjs/swagger';
import { CreateContractDto } from './create-contract.dto';

/** تعديل عقد: كل حقوله عدا الموظف — العقد لا ينتقل لموظف آخر */
export class UpdateContractDto extends PartialType(
  OmitType(CreateContractDto, ['employeeId'] as const),
) {}
