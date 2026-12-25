// src/modules/attendance/attendance-requests.controller.ts
// طلبات الحضور: الموظف يقدّمها لنفسه، والإدارة تستعرضها وتبتّ فيها (والبتّ متاح
// أيضاً من مركز الطلبات).
import {
  Body,
  Controller,
  Get,
  Param,
  ParseUUIDPipe,
  Post,
  Query,
  UseGuards,
} from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { apiTag } from '../../config/swagger.config';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import { PermissionsGuard } from '../../common/guards/permissions.guard';
import { SubscriptionGuard } from '../../common/guards/subscription.guard';
import { Permissions } from '../../common/decorators/permissions.decorator';
import { RequiresFeature } from '../../common/decorators/requires-feature.decorator';
import { CurrentTenantId } from '../../common/decorators/current-tenant-id.decorator';
import {
  CurrentUser,
  type CurrentUserData,
} from '../../common/decorators/current-user.decorator';
import { PERMS } from '../../common/constants/permissions';
import { FEATURES } from '../../common/constants/features';
import { AttendanceRequestsService } from './attendance-requests.service';
import {
  AttendanceRequestsQueryDto,
  CreateAttendanceRequestDto,
  DecideAttendanceRequestDto,
} from './dto/attendance-request.dto';
import { ATTENDANCE_REQUEST_REASONS } from './entities/attendance-request.entity';

@ApiTags(apiTag('ATTENDANCE'))
@Controller('attendance')
@UseGuards(JwtAuthGuard, SubscriptionGuard)
@RequiresFeature(FEATURES.ATTENDANCE_MODULE)
export class AttendanceRequestsController {
  constructor(private readonly requests: AttendanceRequestsService) {}

  /** أسباب كل نوع من طلبات الحضور (قائمة ثابتة) */
  @Get('requests/reasons')
  reasons() {
    return ATTENDANCE_REQUEST_REASONS;
  }

  /**
   * طلب حضور لنفسي: تصحيح بصمة منسية (خلال 24 ساعة منها)، إذن أو مأمورية
   * بالساعات، مأمورية أيام، أو إضافي. يمر بمسار الاعتماد.
   */
  @Post('me/requests')
  create(
    @Body() dto: CreateAttendanceRequestDto,
    @CurrentUser() user: CurrentUserData,
  ) {
    return this.requests.create(dto, user);
  }

  /** طلبات حضوري */
  @Get('me/requests')
  mine(
    @Query() query: AttendanceRequestsQueryDto,
    @CurrentUser() user: CurrentUserData,
  ) {
    return this.requests.mine(user, query);
  }

  /** سحب طلب معلّق */
  @Post('me/requests/:id/cancel')
  cancel(
    @Param('id', ParseUUIDPipe) id: string,
    @CurrentUser() user: CurrentUserData,
  ) {
    return this.requests.cancel(id, user);
  }

  /** طلبات الحضور في فروعك، بالفلاتر */
  @Get('requests')
  @Permissions(PERMS.ATTENDANCE_REQUEST_VIEW)
  @UseGuards(PermissionsGuard)
  findAll(
    @Query() query: AttendanceRequestsQueryDto,
    @CurrentUser() user: CurrentUserData,
  ) {
    return this.requests.findAll(user, query);
  }

  @Get('requests/:id')
  @Permissions(PERMS.ATTENDANCE_REQUEST_VIEW)
  @UseGuards(PermissionsGuard)
  findOne(
    @Param('id', ParseUUIDPipe) id: string,
    @CurrentTenantId() tenantId: string,
  ) {
    return this.requests.findOne(id, tenantId);
  }

  /**
   * البتّ في طلب: لمديره في الهيكل أو من ينوب عنه أو صاحب صلاحية الاعتماد (يُحسم
   * لكل طلب، فلا صلاحية على المسار). للإضافي: الدقائق المعتمدة.
   */
  @Post('requests/:id/decision')
  decide(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: DecideAttendanceRequestDto,
    @CurrentUser() user: CurrentUserData,
  ) {
    return this.requests.decide(id, dto, user);
  }
}
