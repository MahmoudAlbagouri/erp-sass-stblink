// src/modules/custody/custody.controller.ts
import {
  Body,
  Controller,
  Delete,
  Get,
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
import {
  AnyPermission,
  Permissions,
} from '../../common/decorators/permissions.decorator';
import { LOOKUP_ACCESS } from '../../common/constants/lookup-access';
import { RequiresFeature } from '../../common/decorators/requires-feature.decorator';
import { CurrentTenantId } from '../../common/decorators/current-tenant-id.decorator';
import {
  CurrentUser,
  type CurrentUserData,
} from '../../common/decorators/current-user.decorator';
import { PERMS } from '../../common/constants/permissions';
import { FEATURES } from '../../common/constants/features';
import {
  CustodyQueryDto,
  IssueCustodyDto,
  LoseCustodyDto,
  ReturnCustodyDto,
  UpdateCustodyDto,
} from './dto/custody.dto';
import { CustodyService } from './custody.service';

@ApiTags(apiTag('CUSTODY'))
@Controller('custody')
@UseGuards(JwtAuthGuard, SubscriptionGuard, PermissionsGuard)
@RequiresFeature(FEATURES.EMPLOYEES_MODULE)
export class CustodyController {
  constructor(private readonly custody: CustodyService) {}

  /** عهدي (للموظف نفسه، بلا صلاحية خاصة) */
  @Get('me')
  mine(
    @CurrentTenantId() tenantId: string,
    @CurrentUser() user: CurrentUserData,
  ) {
    return this.custody.mine(tenantId, user.employeeId);
  }

  /** يقرّ الموظف باستلام عهدته (مرة واحدة) */
  @Post('me/:id/acknowledge')
  acknowledge(
    @CurrentTenantId() tenantId: string,
    @CurrentUser() user: CurrentUserData,
    @Param('id', ParseUUIDPipe) id: string,
  ) {
    return this.custody.acknowledge(tenantId, id, user.employeeId);
  }

  /** عهد الموظفين (مقيّدة بفروع المستخدم): بالموظف والحالة والصنف والمتأخر والبحث */
  @Get()
  @AnyPermission(...LOOKUP_ACCESS.CUSTODY)
  list(@CurrentTenantId() tenantId: string, @Query() query: CustodyQueryDto) {
    return this.custody.list(tenantId, query);
  }

  /** تسليم عهدة لموظف (يُبلَّغ ليقرّ باستلامها) */
  @Post()
  @Permissions(PERMS.CUSTODY_MANAGE)
  issue(
    @CurrentTenantId() tenantId: string,
    @CurrentUser() user: CurrentUserData,
    @Body() dto: IssueCustodyDto,
  ) {
    return this.custody.issue(tenantId, dto, user.id);
  }

  /** تعديل بيانات عهدة ما زالت في عهدته */
  @Patch(':id')
  @Permissions(PERMS.CUSTODY_MANAGE)
  update(
    @CurrentTenantId() tenantId: string,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: UpdateCustodyDto,
  ) {
    return this.custody.update(tenantId, id, dto);
  }

  /** حذف عهدة سُجّلت خطأً (قبل إقرار الموظف وقبل إغلاقها) */
  @Delete(':id')
  @Permissions(PERMS.CUSTODY_MANAGE)
  remove(
    @CurrentTenantId() tenantId: string,
    @Param('id', ParseUUIDPipe) id: string,
  ) {
    return this.custody.remove(tenantId, id);
  }

  /**
   * استرجاع العهدة بحالتها. `chargeAmount` يحمّله قيمة التلف: خصم معلّق ينتظر
   * اعتماد الخصومات.
   */
  @Post(':id/return')
  @Permissions(PERMS.CUSTODY_MANAGE)
  returnBack(
    @CurrentTenantId() tenantId: string,
    @CurrentUser() user: CurrentUserData,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: ReturnCustodyDto,
  ) {
    return this.custody.returnBack(tenantId, id, dto, user.id);
  }

  /** تسجيل فقد العهدة وسببه، و`chargeAmount` يحمّله قيمتها (خصم معلّق) */
  @Post(':id/lost')
  @Permissions(PERMS.CUSTODY_MANAGE)
  markLost(
    @CurrentTenantId() tenantId: string,
    @CurrentUser() user: CurrentUserData,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: LoseCustodyDto,
  ) {
    return this.custody.markLost(tenantId, id, dto, user.id);
  }
}
