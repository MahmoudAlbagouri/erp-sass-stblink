import { Module } from '@nestjs/common';
import { AttendanceModule } from '../attendance/attendance.module';
import { SubscriptionsModule } from '../subscriptions/subscriptions.module';
import { OrgChartController } from './org-chart.controller';
import { OrgChartService } from './org-chart.service';

/** الهيكل التنظيمي (docs/modules/org-chart.md) */
@Module({
  imports: [SubscriptionsModule, AttendanceModule],
  controllers: [OrgChartController],
  providers: [OrgChartService],
})
export class OrgChartModule {}
