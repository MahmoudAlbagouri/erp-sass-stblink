// src/modules/loans/loans.module.ts
import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { LoansService } from './loans.service';
import { LoansController } from './loans.controller';
import { Loan } from './entities/loan.entity';
import { ReportService } from '../../common/reports/report.service';
import { EOSModule } from '../eos/eos.module';
import { SubscriptionsModule } from '../subscriptions/subscriptions.module';

@Module({
  // EOSModule: سقف القرض هو مكافأة نهاية الخدمة المستحقة
  imports: [TypeOrmModule.forFeature([Loan]), SubscriptionsModule, EOSModule], // استيراد موديول الاشتراكات
  controllers: [LoansController],
  providers: [LoansService, ReportService], // إضافة ReportService إذا كنت بحاجة لتوليد تقارير
  exports: [LoansService],
})
export class LoansModule {}
