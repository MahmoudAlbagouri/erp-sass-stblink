// src/modules/sales/sales-orders.controller.ts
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
  CancelSalesOrderDto,
  CloseSalesOrderDto,
  ConfirmSalesOrderDto,
  CreateSalesOrderDto,
  InvoiceSalesOrderDto,
  SalesOrderQueryDto,
  UpdateSalesOrderDto,
} from './dto/sales.dto';
import { SalesOrdersService } from './sales-orders.service';

@ApiTags(apiTag('SALES_ORDERS'))
@Controller('sales/orders')
@UseGuards(JwtAuthGuard, TenantScopeGuard, SubscriptionGuard, PermissionsGuard)
@RequiresFeature(FEATURES.SALES_MODULE)
export class SalesOrdersController {
  constructor(private readonly orders: SalesOrdersService) {}

  /** قائمة أوامر البيع بنسبة تسليم كل أمر (overdue = تجاوز موعد تسليمه) */
  @Get()
  @Permissions(PERMS.SALES_VIEW)
  findAll(
    @Query() query: SalesOrderQueryDto,
    @CurrentTenantId() tenantId: string,
  ) {
    return this.orders.findAll(tenantId, query);
  }

  /** أمر بيع واحد: أسطره (المطلوب، المفوتر، في مسودات، المتبقي) وفواتيره */
  @Get(':id')
  @Permissions(PERMS.SALES_VIEW)
  findOne(
    @Param('id', ParseUUIDPipe) id: string,
    @CurrentTenantId() tenantId: string,
  ) {
    return this.orders.findOne(id, tenantId);
  }

  /** إنشاء أمر بيع (مسودة) */
  @Post()
  @Permissions(PERMS.SALES_MANAGE)
  create(
    @Body() dto: CreateSalesOrderDto,
    @CurrentTenantId() tenantId: string,
    @CurrentUser('id') userId: string,
  ) {
    return this.orders.create(dto, tenantId, userId);
  }

  /** تعديل مسودة أمر بيع */
  @Patch(':id')
  @Permissions(PERMS.SALES_MANAGE)
  update(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: UpdateSalesOrderDto,
    @CurrentTenantId() tenantId: string,
  ) {
    return this.orders.update(id, dto, tenantId);
  }

  /** تأكيد الأمر: رقمه وحجز كمياته من المتاح (نقص المتاح ← 400 إلا مع allowShortage) */
  @Post(':id/confirm')
  @HttpCode(HttpStatus.OK)
  @Permissions(PERMS.SALES_MANAGE)
  confirm(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: ConfirmSalesOrderDto,
    @CurrentTenantId() tenantId: string,
    @CurrentUser('id') userId: string,
  ) {
    return this.orders.confirm(id, dto, tenantId, userId);
  }

  /** فاتورة على الأمر: مسودة بما يُسلَّم الآن (أو كل المتبقي) بأسعار الأمر */
  @Post(':id/invoice')
  @Permissions(PERMS.SALES_MANAGE)
  invoice(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: InvoiceSalesOrderDto,
    @CurrentTenantId() tenantId: string,
    @CurrentUser('id') userId: string,
  ) {
    return this.orders.invoice(id, dto, tenantId, userId);
  }

  /** إغلاق باقي أمر فُوتر جزء منه، بسبب (نفد الصنف، اكتفى العميل...) */
  @Post(':id/close')
  @HttpCode(HttpStatus.OK)
  @Permissions(PERMS.SALES_MANAGE)
  close(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: CloseSalesOrderDto,
    @CurrentTenantId() tenantId: string,
    @CurrentUser('id') userId: string,
  ) {
    return this.orders.close(id, dto, tenantId, userId);
  }

  /** إلغاء أمر لم تصدر عليه فاتورة، بسبب: يفك حجزه */
  @Post(':id/cancel')
  @HttpCode(HttpStatus.OK)
  @Permissions(PERMS.SALES_MANAGE)
  cancel(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: CancelSalesOrderDto,
    @CurrentTenantId() tenantId: string,
    @CurrentUser('id') userId: string,
  ) {
    return this.orders.cancel(id, dto, tenantId, userId);
  }
}
