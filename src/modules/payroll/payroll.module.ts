// src/modules/payroll/payroll.module.ts
import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { Payroll } from './entities/payroll.entity';
import { PayrollItem } from './entities/payroll-item.entity';
import { PayrollBankFile } from './entities/payroll-bank-file.entity';
import { PayrollBankFilesService } from './bank-files/payroll-bank-files.service';
import { PayrollBankFilesController } from './bank-files/payroll-bank-files.controller';
import { PayrollService } from './payroll.service';
import { PayrollReviewService } from './payroll-review.service';
import { PayrollController } from './payroll.controller';
import { MyPayslipsController } from './my-payslips.controller';
import { MyPayslipsService } from './my-payslips.service';
import { EmployeeStatementController } from './employee-statement.controller';
import { EmployeeStatementService } from './employee-statement.service';
import { PayrollTaxController } from './payroll-tax.controller';
import { PayrollTaxService } from './payroll-tax.service';
import { ReportService } from '../../common/reports/report.service';
import { Salary } from '../salaries/entities/salary.entity';
import { Loan } from '../loans/entities/loan.entity';
import { Advance } from '../advances/entities/advance.entity';
import { LeaveRequest } from '../leaves/entities/leave-request.entity';
import { Employee } from '../employees/entities/employee.entity';
import { SalariesModule } from '../salaries/salaries.module'; // ✅ استيراد الموديول
import { SubscriptionsModule } from '../subscriptions/subscriptions.module';
import { AttendanceModule } from '../attendance/attendance.module';

@Module({
  imports: [
    // 1. تسجيل الجداول (Entities) فقط هنا
    TypeOrmModule.forFeature([
      Payroll,
      PayrollItem,
      PayrollBankFile,
      Salary,
      Loan,
      Advance,
      LeaveRequest,
      Employee,
    ]),

    // 2. استيراد الموديولات الخارجية هنا (خارج forFeature)
    SalariesModule,
    SubscriptionsModule, // استيراد موديول الاشتراكات
    AttendanceModule, // الغياب والتأخير والإضافي في المسير
  ],
  // MyPayslipsController أولاً: انظر تعليقه
  controllers: [
    MyPayslipsController,
    PayrollBankFilesController,
    PayrollController,
    PayrollTaxController,
    EmployeeStatementController,
  ],
  providers: [
    PayrollService,
    PayrollReviewService,
    PayrollBankFilesService,
    MyPayslipsService,
    PayrollTaxService,
    EmployeeStatementService,
    ReportService,
  ],
  exports: [PayrollService],
})
export class PayrollModule {}
