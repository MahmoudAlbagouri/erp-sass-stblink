// src/modules/delivery/delivery.module.ts
import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { CatalogModule } from '../catalog/catalog.module';
import { SalesModule } from '../sales/sales.module';
import { SubscriptionsModule } from '../subscriptions/subscriptions.module';
import { DeliveryExtrasController } from './delivery-extras.controller';
import { DeliveryNotifierService } from './delivery-notifier.service';
import { DeliverySettingsService } from './delivery-settings.service';
import { DeliveryStatementsService } from './delivery-statements.service';
import { DeliveryTrackingService } from './delivery-tracking.service';
import { DeliveryController } from './delivery.controller';
import { DeliveryService } from './delivery.service';
import { DriverController } from './driver.controller';
import { DriverGuard } from './driver.guard';
import {
  DeliveryAgent,
  DeliveryNotification,
  DeliveryOrder,
  DeliverySettings,
  DeliverySettlement,
  DeliveryStatementImport,
  DeliveryZone,
} from './entities/delivery.entity';
import { PublicTrackingController } from './public-tracking.controller';
import { WhatsAppCloudClient } from './whatsapp-cloud.client';

/**
 * التوصيل والشحن: أوردرات تخرج مع طيار المحل أو شركة شحن، وتسوية ما حصّلته
 * كل جهة.
 *
 * لا يملك فواتير: كل أوردر خلفه فاتورة بيع عبر SalesInvoicesService، فيمرّ
 * بنفس مسار المخزون والترقيم والضريبة، والأوردر الذي لم يُسلَّم يُرجَع
 * بمرتجع بيع عبر SalesReturnsService. التوثيق: docs/modules/delivery.md
 */
@Module({
  imports: [
    TypeOrmModule.forFeature([
      DeliveryAgent,
      DeliveryZone,
      DeliveryOrder,
      DeliverySettlement,
      DeliverySettings,
      DeliveryNotification,
      DeliveryStatementImport,
    ]),
    CatalogModule, // ProductsService (صنف رسوم التوصيل)
    SalesModule, // SalesInvoicesService, SalesReturnsService
    SubscriptionsModule, // SubscriptionGuard
  ],
  // DriverController أولاً: مساره ‎/delivery/driver بهوية الطيار لا بجلسة مستخدم
  controllers: [
    DriverController,
    PublicTrackingController,
    DeliveryExtrasController,
    DeliveryController,
  ],
  providers: [
    DeliveryService,
    DriverGuard,
    DeliverySettingsService,
    DeliveryTrackingService,
    DeliveryNotifierService,
    DeliveryStatementsService,
    WhatsAppCloudClient,
  ],
  exports: [DeliveryService], // شاشة الكاشير تسجّل أوردرات التوصيل
})
export class DeliveryModule {}
