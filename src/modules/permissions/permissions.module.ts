// src/modules/permissions/permissions.module.ts
import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { DiscoveryModule } from '@nestjs/core';
import { Permission } from './entities/permission.entity';
import { PermissionsService } from './permissions.service';
import { PermissionsController } from './permissions.controller';
import { PermissionCoreService } from './permission-core.service';
import { PermissionDiscoveryService } from './permission-discovery.service';
import { PermissionFeaturesRegistry } from './permission-features.registry';
import { SubscriptionsModule } from '../subscriptions/subscriptions.module';

@Module({
  imports: [
    TypeOrmModule.forFeature([Permission]),
    DiscoveryModule,
    SubscriptionsModule,
  ],
  controllers: [PermissionsController],
  providers: [
    PermissionsService,
    PermissionCoreService, // ← مضاف
    PermissionDiscoveryService,
    // أي ميزة باقة تحتاجها كل صلاحية (يملؤه الاستكشاف عند التشغيل)
    PermissionFeaturesRegistry,
  ],
  exports: [
    PermissionsService,
    PermissionCoreService,
    PermissionFeaturesRegistry,
  ],
})
export class PermissionsModule {}
