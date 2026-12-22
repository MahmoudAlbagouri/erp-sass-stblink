// src/modules/reports/reports.module.ts
import { Module } from '@nestjs/common';
import { CommonModule } from '../../common/common.module';
import { SubscriptionsModule } from '../subscriptions/subscriptions.module';
import { CommerceReportsService } from './commerce-reports.service';
import { InventoryReportsController } from './inventory-reports.controller';
import { InventoryReportsService } from './inventory-reports.service';
import { PurchasingReportsController } from './purchasing-reports.controller';
import { PurchasingReportsService } from './purchasing-reports.service';
import { SalesReportsController } from './sales-reports.controller';
import { SalesReportsService } from './sales-reports.service';

/** التقارير التجارية: المبيعات والعملاء، المشتريات والموردون، المخزون */
@Module({
  imports: [
    CommonModule, // ReportService (تصدير Excel)
    SubscriptionsModule, // SubscriptionGuard + فحص ميزة الموديول عند التصدير
  ],
  controllers: [
    SalesReportsController,
    PurchasingReportsController,
    InventoryReportsController,
  ],
  providers: [
    CommerceReportsService,
    SalesReportsService,
    PurchasingReportsService,
    InventoryReportsService,
  ],
})
export class ReportsModule {}
