// src/modules/purchasing/purchase-entry.controller.ts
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
import { Permissions } from '../../common/decorators/permissions.decorator';
import { RequiresFeature } from '../../common/decorators/requires-feature.decorator';
import { PermissionsGuard } from '../../common/guards/permissions.guard';
import { SubscriptionGuard } from '../../common/guards/subscription.guard';
import { TenantScopeGuard } from '../../common/guards/tenant-scope.guard';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import { ResolveProductsDto } from '../inventory/dto/inventory.dto';
import { ProductEntryService } from '../inventory/product-entry.service';
import {
  SupplierItemsQueryDto,
  SupplierReferenceQueryDto,
} from './dto/purchasing.dto';
import { PurchaseEntryService } from './purchase-entry.service';

/** ما تحتاجه شاشة إدخال فاتورة الشراء (قراءة فقط) */
@ApiTags(apiTag('PURCHASE_INVOICES'))
@Controller('purchasing')
@UseGuards(JwtAuthGuard, TenantScopeGuard, SubscriptionGuard, PermissionsGuard)
@RequiresFeature(FEATURES.PURCHASING_MODULE)
export class PurchaseEntryController {
  constructor(
    private readonly entry: PurchaseEntryService,
    private readonly products: ProductEntryService,
  ) {}

  /** ما اشتُري من المورد من قبل: آخر سعر ووحدة وضريبة لكل صنف */
  @Get('suppliers/:id/items')
  @Permissions(PERMS.PURCHASE_VIEW)
  supplierItems(
    @Param('id', ParseUUIDPipe) id: string,
    @Query() query: SupplierItemsQueryDto,
    @CurrentTenantId() tenantId: string,
  ) {
    return this.entry.supplierItems(id, tenantId, query.productId);
  }

  /** هل رقم فاتورة المورد مسجّل من قبل؟ (فحص أثناء الكتابة) */
  @Get('suppliers/:id/reference-check')
  @Permissions(PERMS.PURCHASE_VIEW)
  checkReference(
    @Param('id', ParseUUIDPipe) id: string,
    @Query() query: SupplierReferenceQueryDto,
    @CurrentTenantId() tenantId: string,
  ) {
    return this.entry.checkReference(id, query, tenantId);
  }

  /** أصناف بباركودها أو كودها أو اسمها، بوحداتها وضريبتها، لإضافتها دفعة واحدة */
  @Post('products/resolve')
  @HttpCode(HttpStatus.OK)
  @Permissions(PERMS.PURCHASE_MANAGE)
  resolveProducts(
    @Body() dto: ResolveProductsDto,
    @CurrentTenantId() tenantId: string,
  ) {
    return this.products.resolve(dto, tenantId);
  }

  /** أصناف الفاتورة المعتمدة التي زادت تكلفتها أو تُباع بخسارة، والسعر المقترح */
  @Get('invoices/:id/price-review')
  @Permissions(PERMS.PURCHASE_VIEW)
  priceReview(
    @Param('id', ParseUUIDPipe) id: string,
    @CurrentTenantId() tenantId: string,
  ) {
    return this.entry.priceReview(id, tenantId);
  }
}
