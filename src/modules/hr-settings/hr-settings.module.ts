import { Global, Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { EmploymentRulesService } from './employment-rules.service';
import { HrSettings } from './entities/hr-settings.entity';
import { HrSettingsController } from './hr-settings.controller';
import { HrSettingsService } from './hr-settings.service';

/**
 * إعدادات الموارد البشرية وقواعد الطلبات (docs/modules/hr-settings.md). عام:
 * المسير والطلبات والقروض تقرأ منه بلا استيراد.
 */
@Global()
@Module({
  imports: [TypeOrmModule.forFeature([HrSettings])],
  controllers: [HrSettingsController],
  providers: [HrSettingsService, EmploymentRulesService],
  exports: [HrSettingsService, EmploymentRulesService],
})
export class HrSettingsModule {}
