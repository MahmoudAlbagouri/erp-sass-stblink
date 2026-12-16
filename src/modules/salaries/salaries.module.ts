// src/modules/salaries/salaries.module.ts
import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { SalariesService } from './salaries.service';
import { SalariesController } from './salaries.controller';
import { Salary } from './entities/salary.entity';
import { SalaryChange } from './entities/salary-change.entity';
import { SalaryHistoryService } from './salary-history.service';
import { ReportService } from '../../common/reports/report.service';
import { SubscriptionsModule } from '../subscriptions/subscriptions.module';

@Module({
  // تسجيل الـ Entity في TypeOrm لإنشاء الجدول في قاعدة البيانات
  imports: [
    TypeOrmModule.forFeature([Salary, SalaryChange]),
    SubscriptionsModule,
  ], // استيراد موديول الاشتراكات
  controllers: [SalariesController],
  providers: [SalariesService, SalaryHistoryService, ReportService],
  // تصدير الخدمة إذا كنت ستحتاج لاستخدامها في موديولات أخرى مستقبلاً (مثل PayrollModule)
  exports: [SalariesService, SalaryHistoryService],
})
export class SalariesModule {}
