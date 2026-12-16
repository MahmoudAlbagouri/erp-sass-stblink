// tenants.module.ts
import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { Tenant } from './entities/tenant.entity';
import { TenantsService } from './tenants.service';
import { TenantsController } from './tenants.controller';
import { TenantResetService } from './tenant-reset.service';
import { SubscriptionsModule } from '../subscriptions/subscriptions.module';

@Module({
  imports: [TypeOrmModule.forFeature([Tenant]), SubscriptionsModule],
  controllers: [TenantsController],
  providers: [TenantsService, TenantResetService],
  exports: [TenantsService],
})
export class TenantsModule {}
