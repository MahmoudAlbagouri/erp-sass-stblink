// src/modules/zatca/zatca.module.ts
import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { SubscriptionsModule } from '../subscriptions/subscriptions.module';
import { ZatcaDocument, ZatcaUnit } from './entities/zatca.entity';
import { ZatcaApiService } from './zatca-api.service';
import { ZatcaDocumentsService } from './zatca-documents.service';
import { ZatcaOnboardingService } from './zatca-onboarding.service';
import { ZatcaController } from './zatca.controller';
import { ZatcaService } from './zatca.service';

/**
 * الربط مع هيئة الزكاة والضريبة والجمارك (المرحلة الثانية). لا يستورد
 * المبيعات: هي التي تستدعيه عند الإصدار، وهو يقرأ جداولها.
 */
@Module({
  imports: [
    TypeOrmModule.forFeature([ZatcaUnit, ZatcaDocument]),
    SubscriptionsModule,
  ],
  controllers: [ZatcaController],
  providers: [
    ZatcaApiService,
    ZatcaService,
    ZatcaOnboardingService,
    ZatcaDocumentsService,
  ],
  exports: [ZatcaService, ZatcaOnboardingService],
})
export class ZatcaModule {}
