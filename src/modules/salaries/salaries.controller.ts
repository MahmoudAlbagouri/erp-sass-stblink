// src/modules/salaries/salaries.controller.ts
import {
  Controller,
  Get,
  Post,
  Body,
  Patch,
  Delete,
  Param,
  UseGuards,
  Res,
} from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { apiTag } from '../../config/swagger.config';
import type { Response } from 'express';
import { SalariesService } from './salaries.service';
import { CreateSalaryDto } from './dto/create-salary.dto';
import { UpdateSalaryDto } from './dto/update-salary.dto';
import {
  CreateSalaryChangeDto,
  UpdateSalaryChangeDto,
} from './dto/salary-change.dto';
import { SalaryHistoryService } from './salary-history.service';
import { CurrentUser } from '../../common/decorators/current-user.decorator';
import type { CurrentUserData } from '../../common/types/auth.types';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import { PermissionsGuard } from '../../common/guards/permissions.guard';
import { SubscriptionGuard } from '../../common/guards/subscription.guard'; // ✅ استيراد الحارس
import { Permissions } from '../../common/decorators/permissions.decorator';
import { RequiresFeature } from '../../common/decorators/requires-feature.decorator'; // ✅ استيراد ديكوراتور الميزة
import { CurrentTenantId } from '../../common/decorators/current-tenant-id.decorator';
import { CurrentCurrency } from '../../common/decorators/current-currency.decorator';
import {
  DETAIL_COLUMNS,
  ReportService,
  type ReportRow,
} from '../../common/reports/report.service';
import { PERMS } from '../../common/constants/permissions';
import {
  formatAmount,
  formatDate,
  formatMoney,
} from '../../common/utils/format.util';
import { FEATURES } from '../../common/constants/features'; // ✅ استيراد الثوابت

@ApiTags(apiTag('SALARIES'))
@Controller('salaries')
@UseGuards(JwtAuthGuard, SubscriptionGuard) // ✅ تفعيل حراس الاشتراك والمصادقة
export class SalariesController {
  constructor(
    private readonly salariesService: SalariesService,
    private readonly history: SalaryHistoryService,
    private readonly reportService: ReportService,
  ) {}

  /** تحديد راتب موظف وبدلاته */
  @Post()
  @Permissions(PERMS.SALARY_MANAGE)
  @RequiresFeature(FEATURES.EMPLOYEES_MODULE) // ✅ الراتب جزء من موديول الموظفين الأساسي
  @UseGuards(PermissionsGuard)
  create(
    @Body() dto: CreateSalaryDto,
    @CurrentTenantId() tenantId: string,
    @CurrentUser() user: CurrentUserData,
  ) {
    return this.salariesService.create(dto, tenantId, { id: user.id });
  }

  /** سجل راتب الموظف: كل فترة بتاريخ سريانها وسببها، ومن سجّلها */
  @Get(':id/changes')
  @Permissions(PERMS.SALARY_VIEW)
  @RequiresFeature(FEATURES.EMPLOYEES_MODULE)
  @UseGuards(PermissionsGuard)
  changes(@Param('id') id: string, @CurrentTenantId() tenantId: string) {
    return this.history.list(id, tenantId);
  }

  /** إضافة فترة للسجل: راتب سابق، أو تغيير قادم يُطبَّق في يومه */
  @Post(':id/changes')
  @Permissions(PERMS.SALARY_MANAGE)
  @RequiresFeature(FEATURES.EMPLOYEES_MODULE)
  @UseGuards(PermissionsGuard)
  addChange(
    @Param('id') id: string,
    @Body() dto: CreateSalaryChangeDto,
    @CurrentUser() user: CurrentUserData,
  ) {
    return this.history.add(id, dto, user.tenantId, { id: user.id });
  }

  /** تعديل فترة في سجل الراتب (تاريخها، مبالغها، سببها) */
  @Patch('changes/:changeId')
  @Permissions(PERMS.SALARY_MANAGE)
  @RequiresFeature(FEATURES.EMPLOYEES_MODULE)
  @UseGuards(PermissionsGuard)
  updateChange(
    @Param('changeId') changeId: string,
    @Body() dto: UpdateSalaryChangeDto,
    @CurrentUser() user: CurrentUserData,
  ) {
    return this.history.update(changeId, dto, user.tenantId, { id: user.id });
  }

  /** حذف فترة من سجل الراتب (لا يُحذف آخر راتب سارٍ وحده) */
  @Delete('changes/:changeId')
  @Permissions(PERMS.SALARY_MANAGE)
  @RequiresFeature(FEATURES.EMPLOYEES_MODULE)
  @UseGuards(PermissionsGuard)
  removeChange(
    @Param('changeId') changeId: string,
    @CurrentTenantId() tenantId: string,
  ) {
    return this.history.remove(changeId, tenantId);
  }

  // ✅ مسار التصدير الجماعي
  /** تصدير الرواتب (excel أو pdf) */
  @Get('export/:type')
  @Permissions(PERMS.SALARY_VIEW)
  @RequiresFeature(FEATURES.REPORTS_EXPORT) // ✅ التحقق من ميزة التصدير
  @UseGuards(PermissionsGuard)
  async exportSalaries(
    @Param('type') type: string,
    @CurrentTenantId() tenantId: string,
    @Res() res: Response,
  ) {
    const data = await this.salariesService.findAll(tenantId);

    const columns = [
      { header: 'اسم الموظف', key: 'employeeName' },
      { header: 'كود الموظف', key: 'employeeCode' },
      { header: 'الأجر الأساسي', key: 'basicSalary' },
      { header: 'بدل السكن', key: 'housingAllowance' },
      { header: 'بدل النقل', key: 'transportAllowance' },
      { header: 'بدلات أخرى', key: 'otherAllowances' },
      { header: 'الإجمالي', key: 'totalSalary' },
    ];

    const formattedData = data.map((sal) => ({
      employeeName: sal.employee?.fullName || '-',
      employeeCode: sal.employee?.employeeCode || '-',
      basicSalary: formatAmount(sal.basicSalary),
      housingAllowance: formatAmount(sal.housingAllowance),
      transportAllowance: formatAmount(sal.transportAllowance),
      otherAllowances: formatAmount(sal.otherAllowances),
      totalSalary: formatAmount(sal.totalSalary),
    }));

    return this.reportService.sendReport(res, type, {
      rows: formattedData,
      columns,
      title: 'تقرير الرواتب',
      filename: 'salaries',
    });
  }

  // ✅ مسار التصدير الفردي (يجب أن يكون قبل findOne)
  /** تصدير راتب موظف واحد (excel أو pdf) */
  @Get(':id/export/:type')
  @Permissions(PERMS.SALARY_VIEW)
  @RequiresFeature(FEATURES.REPORTS_EXPORT) // ✅ التحقق من ميزة التصدير
  @UseGuards(PermissionsGuard)
  async exportSingleSalary(
    @Param('id') id: string,
    @Param('type') type: string,
    @CurrentTenantId() tenantId: string,
    @CurrentCurrency() currency: string,
    @Res() res: Response,
  ) {
    const salary = await this.salariesService.findOne(id, tenantId);

    const reportData: ReportRow[] = [
      { label: 'اسم الموظف', value: salary.employee?.fullName || '-' },
      { label: 'كود الموظف', value: salary.employee?.employeeCode || '-' },
      { label: 'المسمى الوظيفي', value: salary.employee?.jobTitle || '-' },
      { label: 'القسم', value: salary.employee?.department?.name || '-' },
      {
        label: 'الأجر الأساسي',
        value: formatMoney(salary.basicSalary, currency),
      },
      {
        label: 'بدل السكن',
        value: formatMoney(salary.housingAllowance, currency),
      },
      {
        label: 'بدل النقل',
        value: formatMoney(salary.transportAllowance, currency),
      },
      {
        label: 'بدلات أخرى',
        value: formatMoney(salary.otherAllowances, currency),
      },
      {
        label: 'إجمالي الراتب',
        value: formatMoney(salary.totalSalary, currency),
      },
      {
        label: 'تاريخ آخر تحديث',
        value: formatDate(salary.updatedAt || salary.createdAt),
      },
    ];

    const columns = DETAIL_COLUMNS;

    return this.reportService.sendReport(res, type, {
      rows: reportData,
      columns,
      title: `كشف راتب: ${salary.employee?.fullName}`,
      filename: `salary_${salary.employee?.employeeCode || id}`,
    });
  }

  /** قائمة رواتب الموظفين */
  @Get()
  @Permissions(PERMS.SALARY_VIEW)
  @RequiresFeature(FEATURES.EMPLOYEES_MODULE) // ✅ حماية عرض القائمة كجزء من الموظفين
  @UseGuards(PermissionsGuard)
  findAll(@CurrentTenantId() tenantId: string) {
    return this.salariesService.findAll(tenantId);
  }

  /** تعديل راتب موظف */
  @Patch(':id')
  @Permissions(PERMS.SALARY_MANAGE)
  @RequiresFeature(FEATURES.EMPLOYEES_MODULE) // ✅ حماية التعديل كجزء من الموظفين
  @UseGuards(PermissionsGuard)
  update(
    @Param('id') id: string,
    @Body() dto: UpdateSalaryDto,
    @CurrentTenantId() tenantId: string,
    @CurrentUser() user: CurrentUserData,
  ) {
    return this.salariesService.update(id, dto, tenantId, { id: user.id });
  }
}
