// src/modules/catalog/price-lists.controller.ts
// قوائم الأسعار (جملة، موزعون، عملاء كبار): أسعار أصناف بشرائح كمية، تُربط
// بالعميل وتملأ أسعار مستندات المكتب. القراءة لمن يرى الأصناف، والتعديل
// بصلاحية تعديل الأصناف (نفس من يغيّر سعر الصنف).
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
  CreatePriceListDto,
  PriceListQueryDto,
  ResolvePricesDto,
  UpdatePriceListDto,
} from './dto/price-list.dto';
import { PriceListsService } from './price-lists.service';

@ApiTags(apiTag('PRICE_LISTS'))
@Controller('catalog/price-lists')
@UseGuards(JwtAuthGuard, TenantScopeGuard, SubscriptionGuard, PermissionsGuard)
@RequiresFeature(FEATURES.PRODUCTS_MODULE)
export class PriceListsController {
  constructor(private readonly priceLists: PriceListsService) {}

  /** القوائم مع عدد أسطرها وعدد العملاء المربوطين بها */
  @Get()
  @AnyPermission(...LOOKUP_ACCESS.PRICE_LISTS)
  findAll(
    @Query() query: PriceListQueryDto,
    @CurrentTenantId() tenantId: string,
  ) {
    return this.priceLists.findAll(tenantId, query);
  }

  /**
   * سعر كل سطر بقائمة (أو بسعر الصنف بلا قائمة)، مع مصدره: list / adjustment /
   * product. السعر بأساس سعر الصنف، ولا ينزل عن أقل سعر بيع. لقائمة العميل:
   * POST /sales/prices/resolve
   */
  @Post('resolve')
  @HttpCode(HttpStatus.OK)
  @Permissions(PERMS.PRODUCT_VIEW)
  resolve(@Body() dto: ResolvePricesDto, @CurrentTenantId() tenantId: string) {
    return this.priceLists.resolve(
      tenantId,
      dto.priceListId,
      dto.lines,
      dto.date,
    );
  }

  /** القائمة بأسطرها، وسعر الصنف لكل سطر للمقارنة */
  @Get(':id')
  @Permissions(PERMS.PRODUCT_VIEW)
  findOne(
    @Param('id', ParseUUIDPipe) id: string,
    @CurrentTenantId() tenantId: string,
  ) {
    return this.priceLists.findOne(id, tenantId);
  }

  @Post()
  @Permissions(PERMS.PRODUCT_UPDATE)
  create(@Body() dto: CreatePriceListDto, @CurrentTenantId() tenantId: string) {
    return this.priceLists.create(dto, tenantId);
  }

  /** تعديل القائمة. `items` إن أُرسلت تستبدل الأسطر كلها */
  @Patch(':id')
  @Permissions(PERMS.PRODUCT_UPDATE)
  update(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: UpdatePriceListDto,
    @CurrentTenantId() tenantId: string,
  ) {
    return this.priceLists.update(id, dto, tenantId);
  }

  /** حذف منطقي؛ عملاؤها يعودون لسعر الصنف */
  @Delete(':id')
  @HttpCode(HttpStatus.NO_CONTENT)
  @Permissions(PERMS.PRODUCT_UPDATE)
  remove(
    @Param('id', ParseUUIDPipe) id: string,
    @CurrentTenantId() tenantId: string,
  ) {
    return this.priceLists.remove(id, tenantId);
  }
}
