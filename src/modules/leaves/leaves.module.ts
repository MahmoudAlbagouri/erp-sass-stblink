// src/modules/leaves/leaves.module.ts
import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';

import { LeavesService } from './leaves.service';
import { LeavesController } from './leaves.controller';
import { LeaveAccrualService } from './leave-accrual.service';
import { LeaveCarryoverCronService } from './leave-carryover.cron.service';

// ✅ استيراد DateUtils إذا كانت في موديول منفصل

import { LeaveRequest } from './entities/leave-request.entity';
import { LeaveBalance } from './entities/leave-balance.entity';
import { LeaveBalanceHistory } from './entities/leave-balance-history.entity';

import { ContractsModule } from '../contracts/contracts.module';
import { DateUtils } from '../../common/utils/date.utils';
import { LeavePolicyService } from './config/leave-policy.config';
import { ReportService } from '../../common/reports/report.service';
import { SubscriptionsModule } from '../subscriptions/subscriptions.module';
import { AttendanceModule } from '../attendance/attendance.module';
import { CompanyLeaveType } from './entities/leave-type.entity';
import { LeaveTypesService } from './leave-types.service';
import { LeaveBookingService } from './leave-booking.service';
import { LeaveBalancesService } from './leave-balances.service';
import { LeaveAllowanceChange } from './entities/leave-allowance-change.entity';
import { LeaveAllowanceService } from './leave-allowance.service';
import { LeaveTypesController } from './leave-types.controller';

@Module({
  imports: [
    TypeOrmModule.forFeature([
      LeaveRequest,
      LeaveBalance,
      LeaveBalanceHistory,
      CompanyLeaveType,
      LeaveAllowanceChange,
    ]),
    ContractsModule,
    AttendanceModule, // أيام العمل والعطلات وجدول الدوام لعدّ أيام الإجازة
    SubscriptionsModule, // استيراد موديول الاشتراكات
  ],
  controllers: [LeaveTypesController, LeavesController],
  providers: [
    LeavesService,
    LeaveAccrualService,
    LeaveCarryoverCronService,
    DateUtils, // ✅ إضافة الموديول الذي يحتوي على DateUtils
    LeavePolicyService,
    ReportService,
    LeaveTypesService,
    LeaveBookingService,
    LeaveBalancesService,
    LeaveAllowanceService,
  ],
  exports: [
    LeavesService,
    DateUtils,
    LeaveAccrualService,
    LeavePolicyService,
    LeaveTypesService,
    LeaveBalancesService,
    LeaveAllowanceService,
  ],
})
export class LeavesModule {}
