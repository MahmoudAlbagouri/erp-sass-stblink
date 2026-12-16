import { IntersectionType, PartialType } from '@nestjs/swagger';
import { CreateSalaryDto } from './create-salary.dto';
import { SalaryChangeMetaDto } from './salary-change.dto';

/** تعديل جزئي؛ تغيّر المبالغ يُسجَّل في سجل الراتب بتاريخ سريانه وسببه */
export class UpdateSalaryDto extends IntersectionType(
  PartialType(CreateSalaryDto),
  SalaryChangeMetaDto,
) {}
