// src/modules/catalog/product-variants.controller.ts
// الخصائص (مقاس، لون...) على مستوى الشركة، وعائلات الأصناف: كل متغير صنف كامل
// (رصيد وباركود وسعر) مربوط بعائلته — فالمخزون والبيع والكاشير لا يتغيرون.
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
import { RequiresFeature } from '../../common/decorators/requires-feature.decorator';
import { PermissionsGuard } from '../../common/guards/permissions.guard';
import { SubscriptionGuard } from '../../common/guards/subscription.guard';
import { TenantScopeGuard } from '../../common/guards/tenant-scope.guard';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import {
  AddVariantsDto,
  CreateAttributeDto,
  CreateFamilyDto,
  FamilyQueryDto,
  UpdateAttributeDto,
  UpdateFamilyDto,
} from './dto/variants.dto';
import { ProductVariantsService } from './product-variants.service';

@ApiTags(apiTag('PRODUCT_VARIANTS'))
@Controller('catalog')
@UseGuards(JwtAuthGuard, TenantScopeGuard, SubscriptionGuard, PermissionsGuard)
@RequiresFeature(FEATURES.PRODUCTS_MODULE)
export class ProductVariantsController {
  constructor(private readonly variants: ProductVariantsService) {}

  // ─── الخصائص ────────────────────────────────────────────────
  /** الخصائص بقيمها مرتبة */
  @Get('attributes')
  @AnyPermission(...LOOKUP_ACCESS.CATALOG_SETTINGS)
  findAttributes(@CurrentTenantId() tenantId: string) {
    return this.variants.findAttributes(tenantId);
  }

  @Get('attributes/:id')
  @Permissions(PERMS.PRODUCT_VIEW)
  findAttribute(
    @Param('id', ParseUUIDPipe) id: string,
    @CurrentTenantId() tenantId: string,
  ) {
    return this.variants.findAttribute(id, tenantId);
  }

  /** خاصية جديدة بقيمها (ترتيب القيم = ترتيب العرض: S ثم M ثم L) */
  @Post('attributes')
  @Permissions(PERMS.CATALOG_SETTINGS_MANAGE)
  createAttribute(
    @Body() dto: CreateAttributeDto,
    @CurrentTenantId() tenantId: string,
  ) {
    return this.variants.createAttribute(dto, tenantId);
  }

  /**
   * تعديل خاصية. `values` تستبدل القائمة: القيمة بـ id تُعدَّل، وبلا id تُضاف،
   * والغائبة تُحذف (إلا المستخدمة في متغيرات ← 400). إعادة تسمية قيمة تعيد
   * تسمية المتغيرات التي تحملها.
   */
  @Patch('attributes/:id')
  @Permissions(PERMS.CATALOG_SETTINGS_MANAGE)
  updateAttribute(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: UpdateAttributeDto,
    @CurrentTenantId() tenantId: string,
  ) {
    return this.variants.updateAttribute(id, dto, tenantId);
  }

  /** حذف خاصية لا تستخدمها أي عائلة */
  @Delete('attributes/:id')
  @HttpCode(HttpStatus.NO_CONTENT)
  @Permissions(PERMS.CATALOG_SETTINGS_MANAGE)
  removeAttribute(
    @Param('id', ParseUUIDPipe) id: string,
    @CurrentTenantId() tenantId: string,
  ) {
    return this.variants.removeAttribute(id, tenantId);
  }

  // ─── العائلات ───────────────────────────────────────────────
  /** عائلات الأصناف مع عدد متغيرات كل منها */
  @Get('families')
  @Permissions(PERMS.PRODUCT_VIEW)
  findFamilies(
    @Query() query: FamilyQueryDto,
    @CurrentTenantId() tenantId: string,
  ) {
    return this.variants.findFamilies(tenantId, query);
  }

  /** العائلة كمصفوفة: خصائصها بقيمها، وكل متغير بقيمه وسعره وباركوده ورصيده */
  @Get('families/:id')
  @Permissions(PERMS.PRODUCT_VIEW)
  findFamily(
    @Param('id', ParseUUIDPipe) id: string,
    @CurrentTenantId() tenantId: string,
  ) {
    return this.variants.findFamily(id, tenantId);
  }

  /**
   * عائلة جديدة: كل تركيبات القيم المختارة تصبح أصنافاً (حتى 200 في المرة)،
   * بحد الخطة للعدد كله — تدخل كلها أو لا يدخل شيء.
   */
  @Post('families')
  @Permissions(PERMS.PRODUCT_CREATE)
  createFamily(
    @Body() dto: CreateFamilyDto,
    @CurrentTenantId() tenantId: string,
  ) {
    return this.variants.createFamily(dto, tenantId);
  }

  /** إضافة التركيبات الناقصة (مقاس أو لون جديد) بقالب أول متغير */
  @Post('families/:id/variants')
  @Permissions(PERMS.PRODUCT_CREATE)
  addVariants(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: AddVariantsDto,
    @CurrentTenantId() tenantId: string,
  ) {
    return this.variants.addVariants(id, dto, tenantId);
  }

  /** إعادة تسمية العائلة (ومتغيراتها)، وسعر موحد، وإيقاف/تفعيل الكل */
  @Patch('families/:id')
  @Permissions(PERMS.PRODUCT_UPDATE)
  updateFamily(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: UpdateFamilyDto,
    @CurrentTenantId() tenantId: string,
  ) {
    return this.variants.updateFamily(id, dto, tenantId);
  }

  /** حذف العائلة ومتغيراتها (حذف منطقي — المستندات القديمة تبقى سليمة) */
  @Delete('families/:id')
  @HttpCode(HttpStatus.NO_CONTENT)
  @Permissions(PERMS.PRODUCT_DELETE)
  removeFamily(
    @Param('id', ParseUUIDPipe) id: string,
    @CurrentTenantId() tenantId: string,
  ) {
    return this.variants.removeFamily(id, tenantId);
  }
}
