// src/modules/inventory/stock.controller.ts
// الأرصدة، دفتر الحركات، والتسويات اليدوية.
import {
  Body,
  Controller,
  Get,
  HttpCode,
  HttpStatus,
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
  CurrentUser,
  type CurrentUserData,
} from '../../common/decorators/current-user.decorator';
import { hasAnyPermission } from '../../common/utils/access.util';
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
  CreateAdjustmentDto,
  MovementQueryDto,
  ResolveStockProductsDto,
  SetMinQuantityDto,
  StockQueryDto,
} from './dto/inventory.dto';
import { ImportProductsWithStockDto } from './dto/import-stock.dto';
import { ProductEntryService } from './product-entry.service';
import { StockImportService } from './stock-import.service';
import { StockService } from './stock.service';

@ApiTags(apiTag('STOCK'))
@Controller('inventory')
@UseGuards(JwtAuthGuard, TenantScopeGuard, SubscriptionGuard, PermissionsGuard)
@RequiresFeature(FEATURES.INVENTORY_MODULE)
export class StockController {
  constructor(
    private readonly stock: StockService,
    private readonly stockImport: StockImportService,
    private readonly productEntry: ProductEntryService,
  ) {}

  /**
   * استيراد أصناف مع رصيدها الافتتاحي في طلب واحد (قائمة عميل جديد).
   * يتطلب موديولي الأصناف والمخزون معاً.
   */
  @Post('stock/import-products')
  @HttpCode(HttpStatus.OK)
  @RequiresFeature(FEATURES.INVENTORY_MODULE)
  @Permissions(
    PERMS.PRODUCT_CREATE,
    PERMS.CATALOG_SETTINGS_MANAGE,
    PERMS.STOCK_ADJUST,
  )
  importProducts(
    @Body() dto: ImportProductsWithStockDto,
    @CurrentTenantId() tenantId: string,
    @CurrentUser('id') userId: string,
  ) {
    return this.stockImport.import(dto, tenantId, userId);
  }

  /** أرصدة الأصناف في المخازن (مع تنبيه الناقص والسالب) */
  @Get('stock')
  @Permissions(PERMS.INVENTORY_VIEW)
  findLevels(
    @Query() query: StockQueryDto,
    @CurrentTenantId() tenantId: string,
  ) {
    return this.stock.findLevels(tenantId, query);
  }

  /** ملخص المخزون: عدد الأصناف، قيمته، الناقص، السالب */
  @Get('stock/summary')
  @Permissions(PERMS.INVENTORY_VIEW)
  summary(
    @CurrentTenantId() tenantId: string,
    @Query('warehouseId', new ParseUUIDPipe({ optional: true }))
    warehouseId?: string,
  ) {
    return this.stock.summary(tenantId, warehouseId);
  }

  /**
   * بحث أصناف لإضافتها في مستند، مع رصيدها في المخزن المحدد. متوسط التكلفة لمن
   * يرى المخزون أو المشتريات، ولغيره صفر.
   */
  @Get('stock/lookup')
  @AnyPermission(...LOOKUP_ACCESS.STOCK_LOOKUP)
  async lookup(
    @CurrentTenantId() tenantId: string,
    @CurrentUser() user: CurrentUserData,
    @Query('warehouseId', ParseUUIDPipe) warehouseId: string,
    @Query('search') search?: string,
  ) {
    const rows = await this.stock.lookup(tenantId, warehouseId, search);
    return hasAnyPermission(user, LOOKUP_ACCESS.STOCK_COST)
      ? rows
      : rows.map((row) => ({ ...row, avgCost: 0 }));
  }

  /**
   * أصناف كثيرة بباركودها أو كودها أو اسمها أو معرّفها دفعة واحدة، بوحداتها
   * وأسعارها ورصيدها في المخزن: لصق من Excel، ونسخ مستند، وتعديل مسودة.
   */
  @Post('stock/resolve')
  @HttpCode(HttpStatus.OK)
  @AnyPermission(...LOOKUP_ACCESS.STOCK_LOOKUP)
  async resolve(
    @Body() dto: ResolveStockProductsDto,
    @CurrentTenantId() tenantId: string,
    @CurrentUser() user: CurrentUserData,
  ) {
    const result = await this.productEntry.resolve(dto, tenantId);
    if (!hasAnyPermission(user, LOOKUP_ACCESS.STOCK_COST)) {
      for (const product of result.products) product.avgCost = 0;
    }
    return result;
  }

  /** تحديد حد إعادة الطلب لصنف في مخزن */
  @Patch('stock/min-quantity')
  @Permissions(PERMS.STOCK_ADJUST)
  setMinQuantity(
    @Body() dto: SetMinQuantityDto,
    @CurrentTenantId() tenantId: string,
  ) {
    return this.stock.setMinQuantity(dto, tenantId);
  }

  /** دفتر حركات المخزون */
  @Get('movements')
  @Permissions(PERMS.INVENTORY_VIEW)
  findMovements(
    @Query() query: MovementQueryDto,
    @CurrentTenantId() tenantId: string,
  ) {
    return this.stock.findMovements(tenantId, query);
  }

  /** تسوية مخزون أو رصيد افتتاحي */
  @Post('adjustments')
  @Permissions(PERMS.STOCK_ADJUST)
  adjust(
    @Body() dto: CreateAdjustmentDto,
    @CurrentTenantId() tenantId: string,
    @CurrentUser('id') userId: string,
  ) {
    return this.stock.adjust(dto, tenantId, userId);
  }
}
