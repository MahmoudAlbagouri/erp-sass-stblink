import { Module } from '@nestjs/common';
import { AttendanceModule } from '../attendance/attendance.module';
import { SubscriptionsModule } from '../subscriptions/subscriptions.module';
import { OffboardingController } from './offboarding.controller';
import { OffboardingService } from './offboarding.service';

/** إنهاء خدمة الموظف وإخلاء طرفه */
@Module({
  imports: [AttendanceModule, SubscriptionsModule],
  controllers: [OffboardingController],
  providers: [OffboardingService],
  exports: [OffboardingService],
})
export class OffboardingModule {}
