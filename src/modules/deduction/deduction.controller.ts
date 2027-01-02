// src/modules/deductions/deductions.controller.ts
import {
  Controller,
  Get,
  Post,
  Body,
  Patch,
  Param,
  ParseUUIDPipe,
  Query,
  Delete,
  ForbiddenException,
  HttpCode,
  UseGuards,
  Res,
} from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { apiTag } from '../../config/swagger.config';
import type { Response } from 'express';
import { deductionOutstanding } from './deduction-due';
import { DeductionsService } from './deduction.service';
import { type Deduction, DeductionStatus } from './entities/deduction.entity';
import { can } from '../../common/utils/can.util';
import { BulkPreviewDto } from '../hr-settings/dto/bulk-pay.dto';
import { InstallmentDeferralsService } from '../hr-settings/installment-deferrals.service';
import { DeferInstallmentDto } from '../hr-settings/dto/installment-deferral.dto';
import { BulkDeductionDto } from './dto/bulk-deduction.dto';
import { CreateDeductionDto } from './dto/create-deduction.dto';
import { DeductionLimitsQueryDto } from './dto/deduction-limits.dto';
import { UpdateDeductionDto } from './dto/update-deduction.dto';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import { PermissionsGuard } from '../../common/guards/permissions.guard';
import { SubscriptionGuard } from '../../common/guards/subscription.guard'; // ✅ استيراد الحارس
import {
  AnyPermission,
  Permissions,
} from '../../common/decorators/permissions.decorator';
import { RequiresFeature } from '../../common/decorators/requires-feature.decorator'; // ✅ استيراد ديكوراتور الميزة
import { CurrentTenantId } from '../../common/decorators/current-tenant-id.decorator';
import { CurrentCurrency } from '../../common/decorators/current-currency.decorator';
import {
  DETAIL_COLUMNS,
  ReportService,
  type ReportRow,
} from '../../common/reports/report.service';
import {
  CurrentUser,
  type CurrentUserData,
} from '../../common/decorators/current-user.decorator';
import { deductionTypeText } from '../../common/constants/pay-types';
import { totalsByType } from '../../common/utils/type-totals.util';
import { PERMS } from '../../common/constants/permissions';
import { FEATURES } from '../../common/constants/features'; // ✅ استيراد الثوابت
import { DecideDeductionDto } from '../approvals/dto/money-decision.dto';
import { requestStateText } from '../../common/utils/request-state.util';
import {
  formatAmount,
  formatDate,
  formatMoney,
} from '../../common/utils/format.util';

/** يملك صلاحية الاعتماد (أو مدير الشركة) */
const mayApprove = (user: CurrentUserData): boolean =>
  can(user, PERMS.DEDUCTION_APPROVE);

@ApiTags(apiTag('DEDUCTIONS'))
@Controller('deductions')
@UseGuards(JwtAuthGuard, SubscriptionGuard) // ✅ تفعيل حراس الاشتراك والمصادقة
export class DeductionsController {
  constructor(
    private readonly deductionsService: DeductionsService,
    private readonly reportService: ReportService,
    private readonly installments: InstallmentDeferralsService,
  ) {}

  /** إضافة خصم على موظف (دفعة واحدة أو أقساط شهرية) */
  @Post()
  @Permissions(PERMS.DEDUCTION_CREATE)
  @RequiresFeature(FEATURES.DEDUCTIONS_MODULE) // ✅ التحقق من توفر الموديول
  @UseGuards(PermissionsGuard)
  create(
    @Body() dto: CreateDeductionDto,
    @CurrentTenantId() tenantId: string,
    @CurrentUser() user: CurrentUserData,
  ) {
    return this.deductionsService.create(dto, tenantId, user.id, {
      mayApprove: mayApprove(user),
    });
  }

  /** معاينة مكافأة أو خصم جماعي: الأسماء والمبالغ قبل الحفظ */
  @Post('bulk/preview')
  @HttpCode(200)
  @Permissions(PERMS.DEDUCTION_CREATE)
  @RequiresFeature(FEATURES.DEDUCTIONS_MODULE)
  @UseGuards(PermissionsGuard)
  bulkPreview(
    @Body() dto: BulkPreviewDto,
    @CurrentTenantId() tenantId: string,
    @CurrentUser() user: CurrentUserData,
  ) {
    // النسبة تكشف راتب كل موظف: لمن يملك عرض الرواتب
    if (dto.mode === 'percent' && !can(user, PERMS.SALARY_VIEW)) {
      throw new ForbiddenException(
        'النسبة من الراتب تحتاج صلاحية عرض الرواتب: استخدم مبلغاً ثابتاً',
      );
    }
    return this.deductionsService.bulkPreview(dto, tenantId);
  }

  /** تسجيل خصم لعدة موظفين دفعة واحدة بما ظهر في المعاينة */
  @Post('bulk')
  @Permissions(PERMS.DEDUCTION_CREATE)
  @RequiresFeature(FEATURES.DEDUCTIONS_MODULE)
  @UseGuards(PermissionsGuard)
  createBulk(
    @Body() dto: BulkDeductionDto,
    @CurrentTenantId() tenantId: string,
    @CurrentUser() user: CurrentUserData,
  ) {
    return this.deductionsService.createBulk(dto, tenantId, user.id, {
      mayApprove: mayApprove(user),
    });
  }

  /** اعتماد أو رفض كل المعلّق من تسجيل جماعي */
  @Patch('bulk/:batchId/status')
  @Permissions(PERMS.DEDUCTION_APPROVE)
  @RequiresFeature(FEATURES.DEDUCTIONS_MODULE)
  @UseGuards(PermissionsGuard)
  decideBatch(
    @Param('batchId', ParseUUIDPipe) batchId: string,
    @Body() dto: DecideDeductionDto,
    @CurrentTenantId() tenantId: string,
    @CurrentUser() user: CurrentUserData,
  ) {
    return this.deductionsService.decideBatch(batchId, dto, tenantId, user.id);
  }

  // ✅ مسار التصدير الجماعي للخصومات
  /** تصدير الخصومات (excel أو pdf) */
  @Get('export/:type')
  @Permissions(PERMS.DEDUCTION_VIEW)
  @RequiresFeature(FEATURES.REPORTS_EXPORT) // ✅ التحقق من ميزة التصدير
  @UseGuards(PermissionsGuard)
  async exportDeductions(
    @Param('type') type: string,
    @CurrentTenantId() tenantId: string,
    @Res() res: Response,
  ) {
    const data = await this.deductionsService.findAll(tenantId);

    const columns = [
      { header: 'اسم الموظف', key: 'employeeName' },
      { header: 'الخصم', key: 'name' },
      { header: 'النوع', key: 'type' },
      { header: 'الحالة', key: 'status' },
      { header: 'إجمالي المبلغ', key: 'totalAmount' },
      { header: 'القسط الشهري', key: 'monthlyAmount' },
      { header: 'عدد الدفعات', key: 'installmentsCount' },
      { header: 'المدفوع / المتبقي', key: 'paymentsStatus' },
      { header: 'المتبقي', key: 'remaining' },
      { header: 'تاريخ البدء', key: 'startDate' },
      { header: 'ملاحظات', key: 'notes', note: true },
    ];

    const formattedData = data.map((d) => ({
      employeeName: d.employee?.fullName || '-',
      name: d.name,
      type: deductionTypeText(d.type),
      status: requestStateText(d),
      totalAmount: formatAmount(d.totalAmount),
      monthlyAmount: formatAmount(d.monthlyAmount),
      installmentsCount: d.installmentsCount,
      paymentsStatus: `${d.paidInstallments} / ${d.installmentsCount}`,
      remaining: formatAmount(remainingOf(d)),
      startDate: formatDate(d.startDate),
      notes: d.notes || '-',
    }));

    return this.reportService.sendReport(res, type, {
      rows: formattedData,
      columns,
      totals: totalsByType(
        data.filter((d) => ['active', 'completed'].includes(d.status)),
        (d) => deductionTypeText(d.type),
        (d) => d.totalAmount,
        { label: 'employeeName', amount: 'totalAmount' },
      ),
      title: 'تقرير الخصومات',
      filename: 'deductions',
    });
  }

  // ✅ مسار التصدير الفردي للخصم
  /** تصدير خصم واحد (excel أو pdf) */
  @Get(':id/export/:type')
  @Permissions(PERMS.DEDUCTION_VIEW)
  @RequiresFeature(FEATURES.REPORTS_EXPORT) // ✅ التحقق من ميزة التصدير
  @UseGuards(PermissionsGuard)
  async exportSingleDeduction(
    @Param('id') id: string,
    @Param('type') type: string,
    @CurrentTenantId() tenantId: string,
    @CurrentCurrency() currency: string,
    @Res() res: Response,
  ) {
    const deduction = await this.deductionsService.findOne(id, tenantId);

    const reportData: ReportRow[] = [
      { label: 'اسم الموظف', value: deduction.employee?.fullName || '-' },
      { label: 'كود الموظف', value: deduction.employee?.employeeCode || '-' },
      { label: 'المسمى الوظيفي', value: deduction.employee?.jobTitle || '-' },
      { label: 'الخصم', value: deduction.name },
      { label: 'النوع', value: deductionTypeText(deduction.type) },
      { label: 'الحالة', value: requestStateText(deduction) },
      {
        label: 'إجمالي المبلغ',
        value: formatMoney(deduction.totalAmount, currency),
      },
      {
        label: 'القسط الشهري',
        value: formatMoney(deduction.monthlyAmount, currency),
      },
      { label: 'عدد الدفعات الكلي', value: deduction.installmentsCount },
      { label: 'الدفعات المسددة', value: deduction.paidInstallments },
      {
        label: 'الدفعات المتبقية',
        value: deduction.installmentsCount - deduction.paidInstallments,
      },
      {
        label: 'المتبقي',
        value: formatMoney(remainingOf(deduction), currency),
      },
      {
        label: 'تاريخ بدء الخصم',
        value: formatDate(deduction.startDate),
      },
      { label: 'ملاحظات', value: deduction.notes || '-' },
    ];

    const columns = DETAIL_COLUMNS;

    return this.reportService.sendReport(res, type, {
      rows: reportData,
      columns,
      title: `خصم: ${deduction.employee?.fullName}`,
      filename: `deduction_${deduction.employee?.employeeCode || id}`,
    });
  }

  /** قائمة الخصومات */
  @Get()
  @Permissions(PERMS.DEDUCTION_VIEW)
  @RequiresFeature(FEATURES.DEDUCTIONS_MODULE) // ✅ حماية عرض القائمة
  @UseGuards(PermissionsGuard)
  findAll(@CurrentTenantId() tenantId: string) {
    return this.deductionsService.findAll(tenantId);
  }

  /** حد الجزاءات في قانون الدولة لموظف في شهر، وما عليه فيه (للتنبيه) */
  @Get('limits/:employeeId')
  @AnyPermission(PERMS.DEDUCTION_CREATE, PERMS.DEDUCTION_UPDATE)
  @RequiresFeature(FEATURES.DEDUCTIONS_MODULE)
  @UseGuards(PermissionsGuard)
  limits(
    @Param('employeeId', ParseUUIDPipe) employeeId: string,
    @Query() query: DeductionLimitsQueryDto,
    @CurrentTenantId() tenantId: string,
  ) {
    return this.deductionsService.limits(
      tenantId,
      employeeId,
      query.date,
      query.excludeId,
    );
  }

  /** خصم واحد */
  @Get(':id')
  @Permissions(PERMS.DEDUCTION_VIEW)
  @RequiresFeature(FEATURES.DEDUCTIONS_MODULE) // ✅ حماية عرض التفاصيل
  @UseGuards(PermissionsGuard)
  findOne(@Param('id') id: string, @CurrentTenantId() tenantId: string) {
    return this.deductionsService.findOne(id, tenantId);
  }

  /** تعديل خصم */
  @Patch(':id')
  @Permissions(PERMS.DEDUCTION_UPDATE)
  @RequiresFeature(FEATURES.DEDUCTIONS_MODULE) // ✅ حماية التعديل
  @UseGuards(PermissionsGuard)
  update(
    @Param('id') id: string,
    @Body() dto: UpdateDeductionDto,
    @CurrentTenantId() tenantId: string,
    @CurrentUser() user: CurrentUserData,
  ) {
    return this.deductionsService.update(id, dto, tenantId, user.id, {
      mayApprove: mayApprove(user),
    });
  }

  // ✅ Endpoint جديد لتغيير حالة الخصم
  /** تغيير حالة خصم (نشط، مكتمل، ملغي) */
  @Patch(':id/status')
  @Permissions(PERMS.DEDUCTION_APPROVE)
  @RequiresFeature(FEATURES.DEDUCTIONS_MODULE) // ✅ حماية تغيير الحالة
  @UseGuards(PermissionsGuard)
  updateStatus(
    @Param('id') id: string,
    @Body() dto: DecideDeductionDto,
    @CurrentTenantId() tenantId: string,
    @CurrentUser() user: CurrentUserData,
  ) {
    return this.deductionsService.updateStatus(id, dto, tenantId, user.id);
  }

  /** أقساط الخصم المؤجَّلة بأسبابها ومن سجّلها (والمتراجَع عنه) */
  @Get(':id/deferrals')
  @Permissions(PERMS.DEDUCTION_VIEW)
  @RequiresFeature(FEATURES.DEDUCTIONS_MODULE)
  @UseGuards(PermissionsGuard)
  deferrals(
    @Param('id', ParseUUIDPipe) id: string,
    @CurrentTenantId() tenantId: string,
  ) {
    return this.installments.list('deduction', id, tenantId);
  }

  /** تأجيل قسط شهر: لا يُخصم في مسيره، ويُخصم في الشهور التالية */
  @Post(':id/deferrals')
  @Permissions(PERMS.INSTALLMENT_DEFER)
  @RequiresFeature(FEATURES.DEDUCTIONS_MODULE)
  @UseGuards(PermissionsGuard)
  defer(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: DeferInstallmentDto,
    @CurrentTenantId() tenantId: string,
    @CurrentUser() user: CurrentUserData,
  ) {
    return this.installments.defer('deduction', id, dto, { ...user, tenantId });
  }

  /** التراجع عن تأجيل لم يُصرف مسير شهره */
  @Patch(':id/deferrals/:deferralId/cancel')
  @Permissions(PERMS.INSTALLMENT_DEFER)
  @RequiresFeature(FEATURES.DEDUCTIONS_MODULE)
  @UseGuards(PermissionsGuard)
  cancelDeferral(
    @Param('id', ParseUUIDPipe) id: string,
    @Param('deferralId', ParseUUIDPipe) deferralId: string,
    @CurrentTenantId() tenantId: string,
    @CurrentUser() user: CurrentUserData,
  ) {
    return this.installments.cancel('deduction', id, deferralId, {
      ...user,
      tenantId,
    });
  }

  /** حذف خصم */
  @Delete(':id')
  @Permissions(PERMS.DEDUCTION_DELETE)
  @RequiresFeature(FEATURES.DEDUCTIONS_MODULE) // ✅ حماية الحذف
  @UseGuards(PermissionsGuard)
  remove(@Param('id') id: string, @CurrentTenantId() tenantId: string) {
    return this.deductionsService.remove(id, tenantId);
  }
}

/** ما بقي على الموظف: المعتمد وحده يُخصم منه */
const remainingOf = (row: Deduction): number =>
  row.status === DeductionStatus.ACTIVE
    ? deductionOutstanding(row).toNumber()
    : 0;
