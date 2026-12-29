// src/modules/inventory/serials.controller.ts
// الأرقام التسلسلية والضمان: البحث، تاريخ الرقم، التسجيل اليدوي، والفحص قبل البيع.
import {
  Body,
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  ParseUUIDPipe,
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
import {
  AnyPermission,
  Permissions,
} from '../../common/decorators/permissions.decorator';
import { LOOKUP_ACCESS } from '../../common/constants/lookup-access';
import { RequiresFeature } from '../../common/decorators/requires-feature.decorator';
import { PermissionsGuard } from '../../common/guards/permissions.guard';
import { SubscriptionGuard } from '../../common/guards/subscription.guard';
import { TenantScopeGuard } from '../../common/guards/tenant-scope.guard';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import {
  CheckSerialsDto,
  RegisterSerialsDto,
  SerialQueryDto,
} from './dto/serials.dto';
import { SerialsService } from './serials.service';

@ApiTags(apiTag('SERIALS'))
@Controller('inventory/serials')
@UseGuards(JwtAuthGuard, TenantScopeGuard, SubscriptionGuard, PermissionsGuard)
@RequiresFeature(FEATURES.INVENTORY_MODULE)
export class SerialsController {
  constructor(private readonly serials: SerialsService) {}

  /** بحث بالرقم أو الصنف، وتصفية بالحالة والمخزن */
  @Get()
  @Permissions(PERMS.INVENTORY_VIEW)
  findAll(@Query() query: SerialQueryDto, @CurrentTenantId() tenantId: string) {
    return this.serials.findAll(tenantId, query);
  }

  /** حالة أرقام قبل البيع أو المرتجع (تنبيه للشاشة، لا يمنع شيئاً) */
  @Post('check')
  @HttpCode(HttpStatus.OK)
  @AnyPermission(...LOOKUP_ACCESS.STOCK_LOOKUP)
  check(@Body() dto: CheckSerialsDto, @CurrentTenantId() tenantId: string) {
    return this.serials.check(dto, tenantId);
  }

  /** تسجيل أرقام بضاعة موجودة فعلاً (لا يغيّر الكميات) */
  @Post()
  @Permissions(PERMS.STOCK_ADJUST)
  register(
    @Body() dto: RegisterSerialsDto,
    @CurrentTenantId() tenantId: string,
    @CurrentUser('id') userId: string,
  ) {
    return this.serials.register(dto, tenantId, userId);
  }

  /** رقم واحد: مورده وعميله وضمانه وكل ما حدث له */
  @Get(':id')
  @Permissions(PERMS.INVENTORY_VIEW)
  findOne(
    @Param('id', ParseUUIDPipe) id: string,
    @CurrentTenantId() tenantId: string,
  ) {
    return this.serials.findOne(id, tenantId);
  }
}
