// src/modules/delivery/delivery-extras.controller.ts
//
// إضافات لوحة التوصيل: رابط التتبع ورسائل العميل لكل أوردر، إعدادات التوصيل
// (كود التسليم وربط واتساب)، واستيراد كشف شركة الشحن.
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
  UploadedFile,
  UseGuards,
  UseInterceptors,
} from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import { ApiConsumes, ApiTags } from '@nestjs/swagger';
import { memoryStorage } from 'multer';
import { FEATURES } from '../../common/constants/features';
import { PERMS } from '../../common/constants/permissions';
import { CurrentTenantId } from '../../common/decorators/current-tenant-id.decorator';
import { CurrentUser } from '../../common/decorators/current-user.decorator';
import { Permissions } from '../../common/decorators/permissions.decorator';
import { RequiresFeature } from '../../common/decorators/requires-feature.decorator';
import { PermissionsGuard } from '../../common/guards/permissions.guard';
import { SubscriptionGuard } from '../../common/guards/subscription.guard';
import { TenantScopeGuard } from '../../common/guards/tenant-scope.guard';
import type { CurrentUserData } from '../../common/types/auth.types';
import { SPREADSHEET_MAX_BYTES } from '../../common/utils/spreadsheet.util';
import { apiTag } from '../../config/swagger.config';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import { DeliveryNotifierService } from './delivery-notifier.service';
import { DeliverySettingsService } from './delivery-settings.service';
import { DeliveryStatementsService } from './delivery-statements.service';
import { DeliveryTrackingService } from './delivery-tracking.service';
import { DeliveryService } from './delivery.service';
import {
  ApplyStatementDto,
  ReconcileStatementDto,
  StatementImportQueryDto,
  TestWhatsAppDto,
  UpdateDeliverySettingsDto,
} from './dto/delivery.dto';

const statementUpload = FileInterceptor('file', {
  storage: memoryStorage(),
  limits: { fileSize: SPREADSHEET_MAX_BYTES, files: 1 },
});

@ApiTags(apiTag('DELIVERY'))
@Controller('delivery')
@UseGuards(JwtAuthGuard, TenantScopeGuard, SubscriptionGuard, PermissionsGuard)
@RequiresFeature(FEATURES.DELIVERY_MODULE)
export class DeliveryExtrasController {
  constructor(
    private readonly delivery: DeliveryService,
    private readonly tracking: DeliveryTrackingService,
    private readonly settings: DeliverySettingsService,
    private readonly notifier: DeliveryNotifierService,
    private readonly statements: DeliveryStatementsService,
  ) {}

  // ─── رابط التتبع ورسائل العميل ─────────────────────────────
  /** مفتاح رابط تتبع الأوردر للعميل (يُنشأ لأوردر قديم بلا رابط) */
  @Post('orders/:id/tracking-link')
  @HttpCode(HttpStatus.OK)
  @Permissions(PERMS.DELIVERY_VIEW)
  async trackingLink(
    @Param('id', ParseUUIDPipe) id: string,
    @CurrentTenantId() tenantId: string,
  ) {
    // يمرّ بنطاق الفروع أولاً
    await this.delivery.findOrder(id, tenantId);
    return { token: await this.tracking.ensureToken(id, tenantId) };
  }

  /** رسائل واتساب التي أُرسلت (أو فشلت) لعميل الأوردر */
  @Get('orders/:id/notifications')
  @Permissions(PERMS.DELIVERY_VIEW)
  async notifications(
    @Param('id', ParseUUIDPipe) id: string,
    @CurrentTenantId() tenantId: string,
  ) {
    await this.delivery.findOrder(id, tenantId);
    return this.notifier.history(tenantId, id);
  }

  // ─── الإعدادات ─────────────────────────────────────────────
  /** إعدادات التوصيل: كود التسليم وربط واتساب (بلا مفتاح الوصول) */
  @Get('settings')
  @Permissions(PERMS.DELIVERY_VIEW)
  getSettings(@CurrentTenantId() tenantId: string) {
    return this.settings.get(tenantId);
  }

  /** تعديل إعدادات التوصيل (مفتاح واتساب يُحفظ مشفّراً) */
  @Patch('settings')
  @Permissions(PERMS.DELIVERY_AGENTS_MANAGE)
  updateSettings(
    @Body() dto: UpdateDeliverySettingsDto,
    @CurrentTenantId() tenantId: string,
  ) {
    return this.settings.update(tenantId, dto);
  }

  /** رسالة واتساب تجريبية بقالب حدث لفحص الربط */
  @Post('settings/whatsapp/test')
  @HttpCode(HttpStatus.OK)
  @Permissions(PERMS.DELIVERY_AGENTS_MANAGE)
  testWhatsApp(
    @Body() dto: TestWhatsAppDto,
    @CurrentTenantId() tenantId: string,
  ) {
    return this.notifier.sendTest(tenantId, dto);
  }

  // ─── كشف شركة الشحن ────────────────────────────────────────
  /** قراءة ملف الكشف (Excel/CSV): العناوين والصفوف وتخمين الأعمدة */
  @Post('statements/parse')
  @HttpCode(HttpStatus.OK)
  @ApiConsumes('multipart/form-data')
  @Permissions(PERMS.DELIVERY_SETTLE)
  @UseInterceptors(statementUpload)
  parseStatement(@UploadedFile() file?: Express.Multer.File) {
    return this.statements.parse(file);
  }

  /** مطابقة الكشف على أوردرات الجهة — بلا أي تغيير */
  @Post('statements/reconcile')
  @HttpCode(HttpStatus.OK)
  @Permissions(PERMS.DELIVERY_SETTLE)
  reconcileStatement(
    @Body() dto: ReconcileStatementDto,
    @CurrentTenantId() tenantId: string,
  ) {
    return this.statements.reconcile(tenantId, dto);
  }

  /** تطبيق الكشف: التسليم/عدم التسليم ورسوم الشركة، وحفظه بنتائجه */
  @Post('statements/apply')
  @Permissions(PERMS.DELIVERY_SETTLE)
  applyStatement(
    @Body() dto: ApplyStatementDto,
    @CurrentTenantId() tenantId: string,
    @CurrentUser() user: CurrentUserData,
  ) {
    return this.statements.apply(tenantId, dto, user.id);
  }

  /** الكشوف المستوردة */
  @Get('statements')
  @Permissions(PERMS.DELIVERY_VIEW)
  findStatements(
    @Query() query: StatementImportQueryDto,
    @CurrentTenantId() tenantId: string,
  ) {
    return this.statements.findAll(tenantId, query);
  }

  /** كشف مستورد بأسطره ونتيجة كل سطر */
  @Get('statements/:id')
  @Permissions(PERMS.DELIVERY_VIEW)
  findStatement(
    @Param('id', ParseUUIDPipe) id: string,
    @CurrentTenantId() tenantId: string,
  ) {
    return this.statements.findOne(id, tenantId);
  }
}
