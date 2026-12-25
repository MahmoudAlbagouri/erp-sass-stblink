import {
  Body,
  Controller,
  Delete,
  Get,
  Param,
  ParseUUIDPipe,
  Post,
  UseGuards,
} from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { apiTag } from '../../config/swagger.config';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import { PermissionsGuard } from '../../common/guards/permissions.guard';
import { SubscriptionGuard } from '../../common/guards/subscription.guard';
import { Permissions } from '../../common/decorators/permissions.decorator';
import { RequiresFeature } from '../../common/decorators/requires-feature.decorator';
import { CurrentUser } from '../../common/decorators/current-user.decorator';
import type { CurrentUserData } from '../../common/types/auth.types';
import { PERMS } from '../../common/constants/permissions';
import { FEATURES } from '../../common/constants/features';
import { TerminateEmployeeDto } from './dto/terminate-employee.dto';
import { OffboardingService } from './offboarding.service';

@ApiTags(apiTag('OFFBOARDING'))
@Controller('employees')
@UseGuards(JwtAuthGuard, SubscriptionGuard, PermissionsGuard)
export class OffboardingController {
  constructor(private readonly offboarding: OffboardingService) {}

  /**
   * إنهاء خدمة موظف: آخر يوم عمل وسببه. اليوم أو قبله يُنفَّذ الآن (الحالة، إيقاف
   * الحساب، الحذف من أجهزة البصمة)، وبعده يُنفَّذ في يومه. المسير يصرف له حتى آخر
   * يوم عمل.
   */
  @Post(':id/terminate')
  @Permissions(PERMS.EMPLOYEE_TERMINATE)
  @RequiresFeature(FEATURES.EMPLOYEES_MODULE)
  terminate(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: TerminateEmployeeDto,
    @CurrentUser() user: CurrentUserData,
  ) {
    return this.offboarding.terminate(id, dto, user);
  }

  /** إلغاء إنهاء مجدول لم يأتِ يومه */
  @Delete(':id/terminate')
  @Permissions(PERMS.EMPLOYEE_TERMINATE)
  @RequiresFeature(FEATURES.EMPLOYEES_MODULE)
  cancel(
    @Param('id', ParseUUIDPipe) id: string,
    @CurrentUser() user: CurrentUserData,
  ) {
    return this.offboarding.cancel(id, user);
  }

  /**
   * إخلاء الطرف: الإنهاء وما تم وما بقي (المسير الأخير، نهاية الخدمة، بدل الإجازة،
   * الديون، الطلبات المعلّقة، الحساب، أجهزة البصمة)
   */
  @Get(':id/offboarding')
  @Permissions(PERMS.EMPLOYEE_VIEW)
  @RequiresFeature(FEATURES.EMPLOYEES_MODULE)
  checklist(
    @Param('id', ParseUUIDPipe) id: string,
    @CurrentUser() user: CurrentUserData,
  ) {
    return this.offboarding.checklist(id, user);
  }
}
