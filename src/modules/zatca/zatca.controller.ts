// src/modules/zatca/zatca.controller.ts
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
import { CompanyWide } from '../../common/decorators/data-scope.decorator';
import { Permissions } from '../../common/decorators/permissions.decorator';
import { RequiresFeature } from '../../common/decorators/requires-feature.decorator';
import { PermissionsGuard } from '../../common/guards/permissions.guard';
import { SubscriptionGuard } from '../../common/guards/subscription.guard';
import { TenantScopeGuard } from '../../common/guards/tenant-scope.guard';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import { ConnectZatcaDto, ZatcaDocumentQueryDto } from './dto/zatca.dto';
import { ZatcaDocumentsService } from './zatca-documents.service';
import { ZatcaOnboardingService } from './zatca-onboarding.service';
import { ZatcaService } from './zatca.service';

@ApiTags(apiTag('ZATCA'))
@Controller('zatca')
@UseGuards(JwtAuthGuard, TenantScopeGuard, SubscriptionGuard, PermissionsGuard)
@RequiresFeature(FEATURES.SALES_MODULE)
export class ZatcaController {
  constructor(
    private readonly onboarding: ZatcaOnboardingService,
    private readonly documents: ZatcaDocumentsService,
    private readonly zatca: ZatcaService,
  ) {}

  /** جاهزية الشركة ووحداتها وحال مستنداتها لدى الهيئة */
  @Get()
  @Permissions(PERMS.SALES_SETTINGS_MANAGE)
  overview(@CurrentTenantId() tenantId: string) {
    return this.onboarding.overview(tenantId);
  }

  /** ربط الشركة (أو تجديد شهادتها) برمز التفعيل من بوابة فاتورة */
  @Post('connect')
  @HttpCode(HttpStatus.OK)
  @Permissions(PERMS.SALES_SETTINGS_MANAGE)
  @CompanyWide()
  async connect(
    @Body() dto: ConnectZatcaDto,
    @CurrentTenantId() tenantId: string,
  ) {
    await this.onboarding.connect(tenantId, dto.environment, dto.otp);
    return this.onboarding.overview(tenantId);
  }

  /** المستندات المرسلة للهيئة وحالتها وسبب رفضها */
  @Get('documents')
  @Permissions(PERMS.SALES_VIEW)
  findAll(
    @Query() query: ZatcaDocumentQueryDto,
    @CurrentTenantId() tenantId: string,
  ) {
    return this.documents.findAll(tenantId, query);
  }

  /** ملف XML للمستند (نسخة الهيئة المعتمدة إن وُجدت) */
  @Get('documents/:id/xml')
  @Permissions(PERMS.SALES_VIEW)
  async xml(
    @Param('id', ParseUUIDPipe) id: string,
    @CurrentTenantId() tenantId: string,
  ) {
    await this.documents.assertVisible(id, tenantId);
    return this.zatca.xml(id, tenantId);
  }

  /** إعادة المحاولة الآن، أو إعادة إصدار مرفوض بعد تصحيح بياناته */
  @Post('documents/:id/retry')
  @HttpCode(HttpStatus.OK)
  @Permissions(PERMS.SALES_ISSUE)
  async retry(
    @Param('id', ParseUUIDPipe) id: string,
    @CurrentTenantId() tenantId: string,
  ) {
    await this.documents.assertVisible(id, tenantId);
    return this.zatca.retry(id, tenantId);
  }
}
