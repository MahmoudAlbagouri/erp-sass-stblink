import { BadRequestException } from '@nestjs/common';
import { getLabor } from '../../common/constants/labor';
import { NationalityType } from './entities/employee.entity';

/** دول الكفالة: الوافد على كفالة المنشأة له إقامة يُتابَع تاريخ انتهائها */
export function assertResidency(
  country: string,
  nationalityType: NationalityType,
  expiry?: string | Date | null,
): void {
  const labor = getLabor(country);
  if (
    labor.sponsorship &&
    nationalityType === NationalityType.NON_SAUDI &&
    !expiry
  ) {
    throw new BadRequestException(
      `تاريخ انتهاء ${labor.residencyLabel} مطلوب لغير ال${labor.citizen}`,
    );
  }
}
