// src/modules/attendance/shift-planning.controller.ts
// تخطيط الدوام: تعيين الورديات بتاريخ سريان، ودورات التناوب، وفترات رمضان.
import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  Param,
  ParseUUIDPipe,
  Patch,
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
import { ShiftPlanningService } from './shift-planning.service';
import {
  AssignmentsQueryDto,
  AssignShiftDto,
  CreateRotationDto,
  CreateSpecialPeriodDto,
  SpecialPeriodQueryDto,
  UpdateRotationDto,
  UpdateSpecialPeriodDto,
} from './dto/shift-planning.dto';
import { CompanyWide } from '../../common/decorators/data-scope.decorator';

@ApiTags(apiTag('SHIFTS'))
@Controller('attendance')
@UseGuards(JwtAuthGuard, SubscriptionGuard, PermissionsGuard)
@RequiresFeature(FEATURES.ATTENDANCE_MODULE)
export class ShiftPlanningController {
  constructor(private readonly planning: ShiftPlanningService) {}

  /** سجل دوام موظف: كل تعيين بتاريخ سريانه، والساري اليوم والمخطَّط */
  @Get('shift-assignments')
  @Permissions(PERMS.SHIFT_VIEW)
  assignments(
    @Query() query: AssignmentsQueryDto,
    @CurrentTenantId() tenantId: string,
  ) {
    return this.planning.assignmentsOf(tenantId, query.employeeId);
  }

  /**
   * تعيين دوام لموظفين (حتى 500) من يوم: وردية أو تناوب أو لا شيء. يوم مضى
   * يُقبل ما لم يكن مقفلاً، ويوم قادم يُخطَّط له.
   */
  @Post('shift-assignments')
  @Permissions(PERMS.SHIFT_ASSIGN)
  assign(@Body() dto: AssignShiftDto, @CurrentUser() user: CurrentUserData) {
    return this.planning.assign(dto, user);
  }

  /** حذف تعيين لم يبدأ بعد */
  @Delete('shift-assignments/:id')
  @HttpCode(204)
  @Permissions(PERMS.SHIFT_ASSIGN)
  removeAssignment(
    @Param('id', ParseUUIDPipe) id: string,
    @CurrentTenantId() tenantId: string,
  ) {
    return this.planning.removeAssignment(id, tenantId);
  }

  /** دورات التناوب */
  @Get('rotations')
  @Permissions(PERMS.SHIFT_VIEW)
  rotations(@CurrentTenantId() tenantId: string) {
    return this.planning.findRotations(tenantId);
  }

  /** إنشاء تناوب: أيام الدورة (وردية أو راحة) ويوم بدايتها */
  @CompanyWide()
  @Post('rotations')
  @Permissions(PERMS.SHIFT_CREATE)
  createRotation(
    @Body() dto: CreateRotationDto,
    @CurrentTenantId() tenantId: string,
  ) {
    return this.planning.createRotation(tenantId, dto);
  }

  /** تعديل تناوب (الدورة ما لم تحكم أياماً مضت) */
  @CompanyWide()
  @Patch('rotations/:id')
  @Permissions(PERMS.SHIFT_UPDATE)
  updateRotation(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: UpdateRotationDto,
    @CurrentTenantId() tenantId: string,
  ) {
    return this.planning.updateRotation(id, tenantId, dto);
  }

  /** حذف تناوب غير معيَّن لأحد */
  @CompanyWide()
  @Delete('rotations/:id')
  @HttpCode(204)
  @Permissions(PERMS.SHIFT_UPDATE)
  removeRotation(
    @Param('id', ParseUUIDPipe) id: string,
    @CurrentTenantId() tenantId: string,
  ) {
    return this.planning.removeRotation(id, tenantId);
  }

  /** الفترات الخاصة (رمضان) لسنة إن حُددت */
  @Get('special-periods')
  @Permissions(PERMS.ATTENDANCE_SUMMARY_VIEW)
  specialPeriods(
    @Query() query: SpecialPeriodQueryDto,
    @CurrentTenantId() tenantId: string,
  ) {
    return this.planning.findSpecialPeriods(tenantId, query);
  }

  /** إضافة فترة رمضان: تُطبَّق فيها مواعيد رمضان للورديات التي لها موعده */
  @CompanyWide()
  @Post('special-periods')
  @Permissions(PERMS.ATTENDANCE_SETTINGS_MANAGE)
  createSpecialPeriod(
    @Body() dto: CreateSpecialPeriodDto,
    @CurrentTenantId() tenantId: string,
  ) {
    return this.planning.createSpecialPeriod(tenantId, dto);
  }

  @CompanyWide()
  @Patch('special-periods/:id')
  @Permissions(PERMS.ATTENDANCE_SETTINGS_MANAGE)
  updateSpecialPeriod(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: UpdateSpecialPeriodDto,
    @CurrentTenantId() tenantId: string,
  ) {
    return this.planning.updateSpecialPeriod(id, tenantId, dto);
  }

  @CompanyWide()
  @Delete('special-periods/:id')
  @HttpCode(204)
  @Permissions(PERMS.ATTENDANCE_SETTINGS_MANAGE)
  removeSpecialPeriod(
    @Param('id', ParseUUIDPipe) id: string,
    @CurrentTenantId() tenantId: string,
  ) {
    return this.planning.removeSpecialPeriod(id, tenantId);
  }
}
