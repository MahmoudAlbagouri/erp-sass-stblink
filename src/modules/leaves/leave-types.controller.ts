// src/modules/leaves/leave-types.controller.ts
import {
  Body,
  Controller,
  Delete,
  Get,
  NotFoundException,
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
import {
  ApplyLeaveTemplatesDto,
  CreateLeaveTypeDto,
  UpdateLeaveTypeDto,
} from './dto/leave-type.dto';
import { LeaveTypesService } from './leave-types.service';
import { LeaveBalancesService } from './leave-balances.service';
import { CompanyWide } from '../../common/decorators/data-scope.decorator';

@ApiTags(apiTag('LEAVES'))
@Controller('leaves')
@UseGuards(JwtAuthGuard, SubscriptionGuard, PermissionsGuard)
@RequiresFeature(FEATURES.LEAVES_MODULE)
export class LeaveTypesController {
  constructor(
    private readonly types: LeaveTypesService,
    private readonly balances: LeaveBalancesService,
  ) {}

  /**
   * أنواع إجازات الشركة (لكل مستخدم: يختار منها عند الطلب). `scope=self`: ما
   * يطلبه الموظف لنفسه من الفعّال فقط، و`scope=active`: الفعّال كله.
   */
  @Get('types')
  list(@CurrentTenantId() tenantId: string, @Query('scope') scope?: string) {
    return this.types.list(tenantId, {
      activeOnly: scope === 'self' || scope === 'active',
      selfOnly: scope === 'self',
    });
  }

  /** قوالب أنواع الإجازة بقانون دولة الشركة، وأيها أُضيف */
  @Get('types/templates')
  @Permissions(PERMS.LEAVE_TYPES_MANAGE)
  templates(@CurrentTenantId() tenantId: string) {
    return this.types.templates(tenantId);
  }

  /** إضافة أنواع من قوالب الدولة (الموجود لا يُمس) */
  @CompanyWide()
  @Post('types/templates')
  @Permissions(PERMS.LEAVE_TYPES_MANAGE)
  applyTemplates(
    @CurrentTenantId() tenantId: string,
    @Body() dto: ApplyLeaveTemplatesDto,
  ) {
    return this.types.applyTemplates(tenantId, dto.codes);
  }

  /** إضافة نوع إجازة */
  @CompanyWide()
  @Post('types')
  @Permissions(PERMS.LEAVE_TYPES_MANAGE)
  create(@CurrentTenantId() tenantId: string, @Body() dto: CreateLeaveTypeDto) {
    return this.types.create(tenantId, dto);
  }

  /** تعديل نوع إجازة: يسري على الطلبات الجديدة، لا على ما قُدّم */
  @CompanyWide()
  @Patch('types/:id')
  @Permissions(PERMS.LEAVE_TYPES_MANAGE)
  update(
    @CurrentTenantId() tenantId: string,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: UpdateLeaveTypeDto,
  ) {
    return this.types.update(tenantId, id, dto);
  }

  /** حذف نوع لم يُطلب قط (المستعمل يُوقف بـ active: false) */
  @CompanyWide()
  @Delete('types/:id')
  @Permissions(PERMS.LEAVE_TYPES_MANAGE)
  remove(
    @CurrentTenantId() tenantId: string,
    @Param('id', ParseUUIDPipe) id: string,
  ) {
    return this.types.remove(tenantId, id);
  }

  /** أرصدتي: ما بقي لي من كل نوع أطلبه بنفسي في سنة خدمتي */
  @Get('my-balances')
  @Permissions(PERMS.LEAVE_REQUEST_SELF)
  myBalances(
    @CurrentUser() user: CurrentUserData,
    @CurrentTenantId() tenantId: string,
  ) {
    if (!user.employeeId) {
      throw new NotFoundException('حسابك غير مرتبط بملف موظف');
    }
    return this.balances.of(user.employeeId, tenantId, { selfOnly: true });
  }

  /** أرصدة موظف لكل أنواع الشركة الفعّالة في سنة خدمته */
  @Get('balances/:employeeId')
  @Permissions(PERMS.LEAVE_VIEW)
  employeeBalances(
    @CurrentTenantId() tenantId: string,
    @Param('employeeId', ParseUUIDPipe) employeeId: string,
  ) {
    return this.balances.of(employeeId, tenantId);
  }
}
