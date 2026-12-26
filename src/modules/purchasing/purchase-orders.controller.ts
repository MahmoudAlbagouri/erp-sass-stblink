// src/modules/purchasing/purchase-orders.controller.ts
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
  CancelPurchaseOrderDto,
  ClosePurchaseOrderDto,
  CreatePurchaseOrderDto,
  PurchaseOrderQueryDto,
  ReceivePurchaseOrderDto,
  UpdatePurchaseOrderDto,
} from './dto/purchasing.dto';
import { PurchaseOrdersService } from './purchase-orders.service';

@ApiTags(apiTag('PURCHASE_ORDERS'))
@Controller('purchasing/orders')
@UseGuards(JwtAuthGuard, TenantScopeGuard, SubscriptionGuard, PermissionsGuard)
@RequiresFeature(FEATURES.PURCHASING_MODULE)
export class PurchaseOrdersController {
  constructor(private readonly orders: PurchaseOrdersService) {}

  /** قائمة أوامر الشراء بنسبة استلام كل أمر (overdue = تجاوز موعد وصوله) */
  @Get()
  @Permissions(PERMS.PURCHASE_VIEW)
  findAll(
    @Query() query: PurchaseOrderQueryDto,
    @CurrentTenantId() tenantId: string,
  ) {
    return this.orders.findAll(tenantId, query);
  }

  /** أمر شراء واحد: أسطره (المطلوب، المستلَم، في مسودات، المتبقي) وفواتير استلامه */
  @Get(':id')
  @Permissions(PERMS.PURCHASE_VIEW)
  findOne(
    @Param('id', ParseUUIDPipe) id: string,
    @CurrentTenantId() tenantId: string,
  ) {
    return this.orders.findOne(id, tenantId);
  }

  /** إنشاء أمر شراء (مسودة) */
  @Post()
  @Permissions(PERMS.PURCHASE_MANAGE)
  create(
    @Body() dto: CreatePurchaseOrderDto,
    @CurrentTenantId() tenantId: string,
    @CurrentUser('id') userId: string,
  ) {
    return this.orders.create(dto, tenantId, userId);
  }

  /** تعديل مسودة أمر شراء */
  @Patch(':id')
  @Permissions(PERMS.PURCHASE_MANAGE)
  update(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: UpdatePurchaseOrderDto,
    @CurrentTenantId() tenantId: string,
  ) {
    return this.orders.update(id, dto, tenantId);
  }

  /** اعتماد أمر الشراء (إرساله للمورد): يأخذ رقمه ويُستلم عليه */
  @Post(':id/approve')
  @HttpCode(HttpStatus.OK)
  @Permissions(PERMS.PURCHASE_POST)
  approve(
    @Param('id', ParseUUIDPipe) id: string,
    @CurrentTenantId() tenantId: string,
    @CurrentUser('id') userId: string,
  ) {
    return this.orders.approve(id, tenantId, userId);
  }

  /** استلام على الأمر: ينشئ مسودة فاتورة شراء بما وصل (أو كل المتبقي) */
  @Post(':id/receive')
  @Permissions(PERMS.PURCHASE_MANAGE)
  receive(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: ReceivePurchaseOrderDto,
    @CurrentTenantId() tenantId: string,
    @CurrentUser('id') userId: string,
  ) {
    return this.orders.receive(id, dto, tenantId, userId);
  }

  /** إغلاق باقي أمر استُلم جزء منه، بسبب (المورد لا يملكه، تأخر، الجودة...) */
  @Post(':id/close')
  @HttpCode(HttpStatus.OK)
  @Permissions(PERMS.PURCHASE_POST)
  close(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: ClosePurchaseOrderDto,
    @CurrentTenantId() tenantId: string,
    @CurrentUser('id') userId: string,
  ) {
    return this.orders.close(id, dto, tenantId, userId);
  }

  /** إلغاء أمر لم يُستلم عليه شيء، بسبب */
  @Post(':id/cancel')
  @HttpCode(HttpStatus.OK)
  @Permissions(PERMS.PURCHASE_POST)
  cancel(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: CancelPurchaseOrderDto,
    @CurrentTenantId() tenantId: string,
    @CurrentUser('id') userId: string,
  ) {
    return this.orders.cancel(id, dto, tenantId, userId);
  }
}
