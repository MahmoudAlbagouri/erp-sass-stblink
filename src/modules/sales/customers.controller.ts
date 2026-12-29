// src/modules/sales/customers.controller.ts
// العملاء وكشوف حساباتهم + إعدادات الفوترة (بيانات البائع على الفاتورة).
import {
  Body,
  Controller,
  Delete,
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
import {
  AnyPermission,
  Permissions,
} from '../../common/decorators/permissions.decorator';
import { LOOKUP_ACCESS } from '../../common/constants/lookup-access';
import {
  CurrentUser,
  type CurrentUserData,
} from '../../common/decorators/current-user.decorator';
import { hasAnyPermission } from '../../common/utils/access.util';
import { RequiresFeature } from '../../common/decorators/requires-feature.decorator';
import { PermissionsGuard } from '../../common/guards/permissions.guard';
import { SubscriptionGuard } from '../../common/guards/subscription.guard';
import { TenantScopeGuard } from '../../common/guards/tenant-scope.guard';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import { CustomersService } from './customers.service';
import {
  CreateCustomerDto,
  CustomerQueryDto,
  ResolveSalesPricesDto,
  StatementQueryDto,
  UpdateCustomerDto,
  UpdateSalesSettingsDto,
} from './dto/sales.dto';
import { SalesEntryService } from './sales-entry.service';
import { SalesSettingsService } from './sales-settings.service';

@ApiTags(apiTag('CUSTOMERS'))
@Controller('sales')
@UseGuards(JwtAuthGuard, TenantScopeGuard, SubscriptionGuard, PermissionsGuard)
@RequiresFeature(FEATURES.SALES_MODULE)
export class CustomersController {
  constructor(
    private readonly customers: CustomersService,
    private readonly settings: SalesSettingsService,
    private readonly entry: SalesEntryService,
  ) {}

  // ─── إعدادات الفوترة ────────────────────────────────────────
  // القراءة لكل من يرى الفواتير (تُطبع عليها)، والتعديل بصلاحية خاصة
  /** إعدادات الفوترة: بيانات البائع والضريبة وتذييل الفاتورة */
  @Get('settings')
  @AnyPermission(...LOOKUP_ACCESS.SALES_SETTINGS)
  getSettings(@CurrentTenantId() tenantId: string) {
    return this.settings.get(tenantId);
  }

  /** تعديل إعدادات الفوترة */
  @Patch('settings')
  @Permissions(PERMS.SALES_SETTINGS_MANAGE)
  updateSettings(
    @Body() dto: UpdateSalesSettingsDto,
    @CurrentTenantId() tenantId: string,
  ) {
    return this.settings.update(tenantId, dto);
  }

  // ─── العملاء ────────────────────────────────────────────────
  /**
   * قائمة العملاء وأرصدتهم. من يختار عميلاً في مستنده بلا «عرض العملاء» يصله
   * ما يحتاجه المستند فقط (بلا رصيد ولا حد ائتمان).
   */
  @Get('customers')
  @AnyPermission(...LOOKUP_ACCESS.CUSTOMERS)
  findAll(
    @Query() query: CustomerQueryDto,
    @CurrentTenantId() tenantId: string,
    @CurrentUser() user: CurrentUserData,
  ) {
    return hasAnyPermission(user, [PERMS.CUSTOMER_VIEW])
      ? this.customers.findAll(tenantId, query)
      : this.customers.findOptions(
          tenantId,
          query,
          hasAnyPermission(user, LOOKUP_ACCESS.CUSTOMER_BALANCE),
        );
  }

  /** عميل واحد */
  @Get('customers/:id')
  @Permissions(PERMS.CUSTOMER_VIEW)
  findOne(
    @Param('id', ParseUUIDPipe) id: string,
    @CurrentTenantId() tenantId: string,
  ) {
    return this.customers.findOne(id, tenantId);
  }

  /** ما بيع للعميل من قبل: آخر سعر ووحدة وكمية لكل صنف (لشاشات الإدخال) */
  @Get('customers/:id/items')
  @Permissions(PERMS.SALES_VIEW)
  customerItems(
    @Param('id', ParseUUIDPipe) id: string,
    @CurrentTenantId() tenantId: string,
  ) {
    return this.entry.customerItems(id, tenantId);
  }

  /** كشف حساب عميل */
  @Get('customers/:id/statement')
  @Permissions(PERMS.CUSTOMER_VIEW)
  statement(
    @Param('id', ParseUUIDPipe) id: string,
    @Query() query: StatementQueryDto,
    @CurrentTenantId() tenantId: string,
  ) {
    return this.customers.statement(id, tenantId, query);
  }

  /**
   * أسعار أسطر مستند بيع في المكتب (فاتورة، أمر، عرض): بقائمة أسعار العميل
   * أو القائمة المختارة، مع مصدر كل سعر. السعر بأساس سعر الصنف.
   */
  @Post('prices/resolve')
  @HttpCode(HttpStatus.OK)
  @Permissions(PERMS.SALES_MANAGE)
  resolvePrices(
    @Body() dto: ResolveSalesPricesDto,
    @CurrentTenantId() tenantId: string,
  ) {
    return this.customers.resolvePrices(dto, tenantId);
  }

  /** إضافة عميل */
  @Post('customers')
  @Permissions(PERMS.CUSTOMER_MANAGE)
  create(@Body() dto: CreateCustomerDto, @CurrentTenantId() tenantId: string) {
    return this.customers.create(dto, tenantId);
  }

  /** تعديل عميل */
  @Patch('customers/:id')
  @Permissions(PERMS.CUSTOMER_MANAGE)
  update(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: UpdateCustomerDto,
    @CurrentTenantId() tenantId: string,
  ) {
    return this.customers.update(id, dto, tenantId);
  }

  /** حذف عميل */
  @Delete('customers/:id')
  @Permissions(PERMS.CUSTOMER_MANAGE)
  remove(
    @Param('id', ParseUUIDPipe) id: string,
    @CurrentTenantId() tenantId: string,
  ) {
    return this.customers.remove(id, tenantId);
  }
}
