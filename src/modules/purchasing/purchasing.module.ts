// src/modules/purchasing/purchasing.module.ts
import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { CatalogModule } from '../catalog/catalog.module';
import { InventoryModule } from '../inventory/inventory.module';
import { SubscriptionsModule } from '../subscriptions/subscriptions.module';
import {
  PurchaseInvoice,
  PurchaseInvoiceLine,
} from './entities/purchase-invoice.entity';
import {
  PurchaseOrder,
  PurchaseOrderLine,
} from './entities/purchase-order.entity';
import {
  PurchaseReturn,
  PurchaseReturnLine,
} from './entities/purchase-return.entity';
import { SupplierPayment } from './entities/supplier-payment.entity';
import {
  LandedCost,
  LandedCostAllocation,
  LandedCostCharge,
  LandedCostInvoice,
} from './entities/landed-cost.entity';
import { LandedCostsController } from './landed-costs.controller';
import { LandedCostsService } from './landed-costs.service';
import { Supplier } from './entities/supplier.entity';
import { PurchaseEntryController } from './purchase-entry.controller';
import { PurchaseEntryService } from './purchase-entry.service';
import { PurchaseInvoicesController } from './purchase-invoices.controller';
import { PurchaseInvoicesService } from './purchase-invoices.service';
import { PurchaseOrdersController } from './purchase-orders.controller';
import { PurchaseOrdersService } from './purchase-orders.service';
import { PurchaseReturnsController } from './purchase-returns.controller';
import { PurchaseReturnsService } from './purchase-returns.service';
import { SupplierPaymentsController } from './supplier-payments.controller';
import { SupplierPaymentsService } from './supplier-payments.service';
import { SuppliersController } from './suppliers.controller';
import { SuppliersService } from './suppliers.service';

/**
 * موديول المشتريات والموردين: الموردون وكشوف حساباتهم، أوامر الشراء والاستلام
 * عليها، فواتير الشراء، مرتجعات الشراء، والسداد.
 *
 * يعتمد على الأصناف (الأصناف، الوحدات، الضرائب) وعلى المخزون: البضاعة تدخل
 * وتخرج عبر StockService.apply فقط — لا يكتب في جداول المخزون مباشرة.
 */
@Module({
  imports: [
    TypeOrmModule.forFeature([
      Supplier,
      PurchaseInvoice,
      PurchaseInvoiceLine,
      PurchaseOrder,
      PurchaseOrderLine,
      PurchaseReturn,
      PurchaseReturnLine,
      SupplierPayment,
      LandedCost,
      LandedCostCharge,
      LandedCostInvoice,
      LandedCostAllocation,
    ]),
    CatalogModule, // ProductsService, CatalogSettingsService
    InventoryModule, // StockService, WarehousesService
    SubscriptionsModule, // SubscriptionGuard
  ],
  controllers: [
    SuppliersController,
    PurchaseEntryController,
    PurchaseInvoicesController,
    PurchaseOrdersController,
    PurchaseReturnsController,
    SupplierPaymentsController,
    LandedCostsController,
  ],
  providers: [
    SuppliersService,
    PurchaseInvoicesService,
    PurchaseEntryService,
    PurchaseOrdersService,
    PurchaseReturnsService,
    SupplierPaymentsService,
    LandedCostsService,
  ],
  exports: [
    SuppliersService,
    PurchaseInvoicesService,
    PurchaseOrdersService,
    SupplierPaymentsService,
  ],
})
export class PurchasingModule {}
