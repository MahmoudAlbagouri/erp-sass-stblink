import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { BiometricDevice } from './entities/biometric-device.entity';
import { AttendanceLog } from './entities/attendance-log.entity';
import { Employee } from '../employees/entities/employee.entity';
import { DeviceCommand } from './entities/device-command.entity';
import { AttendanceSettings } from './entities/attendance-settings.entity';
import { PublicHoliday } from './entities/public-holiday.entity';
import { BiometricTemplate } from './entities/biometric-template.entity';
import { AdmsController } from './adms.controller';
import { AdmsService } from './adms.service';
import { AttendanceController } from './attendance.controller';
import { AttendanceService } from './attendance.service';
import { AttendanceDevicesService } from './attendance-devices.service';
import { AttendanceLogsService } from './attendance-logs.service';
import { AttendanceReportsService } from './attendance-reports.service';
import { AttendanceSettingsController } from './attendance-settings.controller';
import { AttendanceSettingsService } from './attendance-settings.service';
import { AttendanceImportService } from './attendance-import.service';
import { BiometricSyncService } from './biometric-sync.service';
import { DevicePushController } from './device-push.controller';
import { DevicePushService } from './device-push.service';
import { PunchIngestService } from './punch-ingest.service';
import { MyAttendanceController } from './my-attendance.controller';
import { MyAttendanceService } from './my-attendance.service';
import { MobileDevicesController } from './mobile-devices.controller';
import { ShiftsModule } from '../shifts/shifts.module';
import { BiometricDevicesQuotaResolver } from './biometric-devices-quota.resolver';
import { SubscriptionsModule } from '../subscriptions/subscriptions.module';
import { AttendanceLockService } from './attendance-lock.service';
import { AttendanceRequest } from './entities/attendance-request.entity';
import { AttendanceRequestsService } from './attendance-requests.service';
import { AttendanceRequestsController } from './attendance-requests.controller';
import { ShiftPlanningService } from './shift-planning.service';
import { ShiftPlanningController } from './shift-planning.controller';
import { AttendanceSheetService } from './attendance-sheet.service';
import { AttendanceSheetController } from './attendance-sheet.controller';
import { ReportService } from '../../common/reports/report.service'; // ✅ لتصدير سجلات الحضور PDF/Excel

@Module({
  imports: [
    TypeOrmModule.forFeature([
      BiometricDevice,
      AttendanceLog,
      DeviceCommand,
      Employee,
      AttendanceSettings,
      PublicHoliday,
      BiometricTemplate,
      AttendanceRequest,
    ]),
    ShiftsModule, // ✅ استيراد موديول الورديات لحل مشكلة UnknownDependenciesException
    SubscriptionsModule, // ✅ استيراد موديول الاشتراكات
  ],
  controllers: [
    AdmsController,
    DevicePushController,
    AttendanceController,
    AttendanceSettingsController,
    MyAttendanceController,
    MobileDevicesController,
    AttendanceRequestsController,
    ShiftPlanningController,
    AttendanceSheetController,
  ],
  providers: [
    AdmsService,
    AttendanceService,
    AttendanceDevicesService,
    AttendanceLogsService,
    AttendanceReportsService,
    AttendanceSettingsService,
    AttendanceLockService,
    AttendanceImportService,
    BiometricSyncService,
    DevicePushService,
    PunchIngestService,
    MyAttendanceService,
    BiometricDevicesQuotaResolver,
    ReportService, // ✅ جديد
    AttendanceRequestsService,
    ShiftPlanningService,
    AttendanceSheetService,
  ],
  exports: [
    AttendanceService,
    AttendanceReportsService,
    AttendanceSettingsService,
    AttendanceLockService,
    BiometricSyncService,
    AttendanceRequestsService,
  ],
})
export class AttendanceModule {}
