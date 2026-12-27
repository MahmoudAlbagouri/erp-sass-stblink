// src/modules/purchasing/landed-costs.controller.ts
import {
  Body,
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  Query,
  UseGuards,
} from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { apiTag } from '../../config/swagger.config';
import { FEATURES } from '../../common/constants/features';
import { PERMS } from '../../common/constants/permissions';
import { CurrentTenantId } from '../../common/decorators/current-tenant-id.decorator';
import { CurrentUser } from '../../common/decorators/current-user.decorator';
import { Permissions } from '../../common/decorators/permissions.decorator';
import { RequiresFeature } from '../../common/decorators/requires-feature.decorator';
import { PermissionsGuard } from '../../common/guards/permissions.guard';
import { SubscriptionGuard } from '../../common/guards/subscription.guard';
import { TenantScopeGuard } from '../../common/guards/tenant-scope.guard';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import {
  CancelLandedCostDto,
  CreateLandedCostDto,
  LandedCostQueryDto,
  UpdateLandedCostDto,
} from './dto/landed-cost.dto';
import { LandedCostsService } from './landed-costs.service';

@ApiTags(apiTag('LANDED_COSTS'))
@Controller('purchasing/landed-costs')
@UseGuards(JwtAuthGuard, TenantScopeGuard, SubscriptionGuard, PermissionsGuard)
@RequiresFeature(FEATURES.PURCHASING_MODULE)
export class LandedCostsController {
  constructor(private readonly landed: LandedCostsService) {}

  /** التكاليف الإضافية على المشتريات (شحن، جمارك…) */
  @Get()
  @Permissions(PERMS.PURCHASE_VIEW)
  findAll(
    @Query() query: LandedCostQueryDto,
    @CurrentTenantId() tenantId: string,
  ) {
    return this.landed.findAll(tenantId, query);
  }

  /** مستند واحد ببنوده وفواتيره وتوزيعه على الأسطر */
  @Get(':id')
  @Permissions(PERMS.PURCHASE_VIEW)
  findOne(
    @Param('id', ParseUUIDPipe) id: string,
    @CurrentTenantId() tenantId: string,
  ) {
    return this.landed.findOne(id, tenantId);
  }

  /** مسودة: تُحسب حصص الأسطر للمراجعة ولا أثر لها حتى الاعتماد */
  @Post()
  @Permissions(PERMS.PURCHASE_MANAGE)
  create(
    @Body() dto: CreateLandedCostDto,
    @CurrentTenantId() tenantId: string,
    @CurrentUser('id') userId: string,
  ) {
    return this.landed.create(dto, tenantId, userId);
  }

  @Patch(':id')
  @Permissions(PERMS.PURCHASE_MANAGE)
  update(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: UpdateLandedCostDto,
    @CurrentTenantId() tenantId: string,
  ) {
    return this.landed.update(id, dto, tenantId);
  }

  /** اعتماد: يرتفع متوسط تكلفة الأصناف ويُستحق المبلغ لمورد الخدمة */
  @Post(':id/post')
  @HttpCode(HttpStatus.OK)
  @Permissions(PERMS.PURCHASE_POST)
  post(
    @Param('id', ParseUUIDPipe) id: string,
    @CurrentTenantId() tenantId: string,
    @CurrentUser('id') userId: string,
  ) {
    return this.landed.post(id, tenantId, userId);
  }

  /** إلغاء بسببه (المعتمدة يُعكس أثرها على التكلفة) */
  @Post(':id/cancel')
  @HttpCode(HttpStatus.OK)
  @Permissions(PERMS.PURCHASE_POST)
  cancel(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: CancelLandedCostDto,
    @CurrentTenantId() tenantId: string,
    @CurrentUser('id') userId: string,
  ) {
    return this.landed.cancel(id, dto, tenantId, userId);
  }
}
