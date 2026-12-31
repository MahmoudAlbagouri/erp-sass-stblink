import {
  Controller,
  Get,
  Post,
  Patch,
  Delete,
  Param,
  Res,
  UseGuards,
  BadRequestException,
  Body,
  NotFoundException,
  Query,
  ParseUUIDPipe,
} from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { apiTag } from '../../config/swagger.config';
import type { Response } from 'express';
import Decimal from 'decimal.js';
import { PayrollService } from './payroll.service';
import { GeneratePayrollDto } from './dto/generate-payroll.dto';
import { PayrollItem } from './entities/payroll-item.entity';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import { PermissionsGuard } from '../../common/guards/permissions.guard';
import { SubscriptionGuard } from '../../common/guards/subscription.guard';
import { Permissions } from '../../common/decorators/permissions.decorator';
import { RequiresFeature } from '../../common/decorators/requires-feature.decorator';
import {
  CurrentUser,
  type CurrentUserData,
} from '../../common/decorators/current-user.decorator';
import { CurrentTenantId } from '../../common/decorators/current-tenant-id.decorator';
import { PayrollReviewService } from './payroll-review.service';
import {
  type ReportColumn,
  ReportService,
} from '../../common/reports/report.service';
import { formatAmount } from '../../common/utils/format.util';
import { getLabor } from '../../common/constants/labor';
import { HrSettingsService } from '../hr-settings/hr-settings.service';
import { PERMS } from '../../common/constants/permissions';
import { FEATURES } from '../../common/constants/features';
import { CompanyWide } from '../../common/decorators/data-scope.decorator';

@ApiTags(apiTag('PAYROLL'))
@CompanyWide()
@Controller('payroll')
@UseGuards(JwtAuthGuard, SubscriptionGuard)
export class PayrollController {
  constructor(
    private readonly payrollService: PayrollService,
    private readonly reviews: PayrollReviewService,
    private readonly reportService: ReportService,
    private readonly hrSettings: HrSettingsService,
  ) {}

  /** قائمة مسيرات الرواتب */
  @Get()
  @Permissions(PERMS.PAYROLL_VIEW)
  @RequiresFeature(FEATURES.PAYROLL_MODULE)
  @UseGuards(PermissionsGuard)
  getAllPayrolls(
    @CurrentTenantId() tenantId: string,
    @Query('year') year?: number,
    @Query('month') month?: number,
  ) {
    return this.payrollService.findAllPayrolls(
      tenantId,
      year ? Number(year) : undefined,
      month ? Number(month) : undefined,
    );
  }

  /**
   * إعداد مسودة مسير شهر (بلا أثر مالي): للشركة كلها، أو لفرع (`branchId`)، أو
   * نهائي/استثنائي لموظفين بعينهم (`employeeIds`). من التحق أو انتهت خدمته خلال
   * الشهر يُصرف له عن أيامه، وكل يوم براتب فترته من سجل الراتب.
   */
  @Post('generate/:month/:year')
  @Permissions(PERMS.PAYROLL_GENERATE)
  @RequiresFeature(FEATURES.PAYROLL_MODULE)
  @UseGuards(PermissionsGuard)
  generate(
    @Param('month') month: number,
    @Param('year') year: number,
    @CurrentTenantId() tenantId: string,
    @Body() dto: GeneratePayrollDto,
  ) {
    if (!tenantId) throw new BadRequestException('Tenant ID is missing');
    return this.payrollService.generateMonthlyPayroll(
      Number(month),
      Number(year),
      tenantId,
      dto ?? {},
    );
  }

  // ✅ Endpoint جديد لتأكيد صرف المسير
  /** تأكيد صرف المسير: تُرقَّم أقساط القروض والخصومات ويُقفل المسير */
  @Patch(':id/disburse')
  @Permissions(PERMS.PAYROLL_GENERATE)
  @RequiresFeature(FEATURES.PAYROLL_MODULE)
  @UseGuards(PermissionsGuard)
  disbursePayroll(
    @Param('id', ParseUUIDPipe) id: string,
    @CurrentUser() user: CurrentUserData,
    @CurrentTenantId() tenantId: string,
  ) {
    if (!user.id) throw new BadRequestException('User ID is missing');
    return this.payrollService.disbursePayroll(id, tenantId, user.id);
  }

  /** حذف مسودة مسير لم يُصرف، لإعادة إعدادها بعد تصحيح ما فيها (المصروف لا يُحذف) */
  @Delete(':id')
  @Permissions(PERMS.PAYROLL_DELETE)
  @RequiresFeature(FEATURES.PAYROLL_MODULE)
  @UseGuards(PermissionsGuard)
  deleteDraft(
    @Param('id', ParseUUIDPipe) id: string,
    @CurrentTenantId() tenantId: string,
  ) {
    return this.payrollService.deleteDraft(id, tenantId);
  }

  /**
   * مراجعة المسير قبل صرفه: من تغيّر صافيه عن الشهر السابق وأسبابه، ومن تنقصه
   * بيانات أو لا صافي له، ومن خارج مسيرات الشهر، والمعلّق الذي يخصه.
   */
  @Get(':id/review')
  @Permissions(PERMS.PAYROLL_VIEW)
  @RequiresFeature(FEATURES.PAYROLL_MODULE)
  @UseGuards(PermissionsGuard)
  review(@Param('id') id: string, @CurrentTenantId() tenantId: string) {
    return this.reviews.review(id, tenantId);
  }

  /** مسير واحد ببنود موظفيه */
  @Get(':id')
  @Permissions(PERMS.PAYROLL_VIEW)
  @RequiresFeature(FEATURES.PAYROLL_MODULE)
  @UseGuards(PermissionsGuard)
  getDetails(@Param('id') id: string, @CurrentTenantId() tenantId: string) {
    return this.payrollService.findOneWithDetails(id, tenantId);
  }

  /** تصدير مسيرات شهر كلها في كشف واحد (excel أو pdf) */
  @Get('export/:type/:month/:year')
  @Permissions(PERMS.PAYROLL_EXPORT)
  @RequiresFeature(FEATURES.REPORTS_EXPORT)
  @UseGuards(PermissionsGuard)
  async exportPayroll(
    @Param('type') type: string,
    @Param('month') month: number,
    @Param('year') year: number,
    @CurrentTenantId() tenantId: string,
    @Res() res: Response,
  ) {
    const payrolls = await this.payrollService.findByMonth(
      Number(month),
      Number(year),
      tenantId,
    );
    if (!payrolls.length)
      throw new BadRequestException('لا يوجد مسير لهذا الشهر');
    const items: PayrollItem[] = [];
    for (const { id } of payrolls) {
      const payroll = await this.payrollService.findOneWithDetails(
        id,
        tenantId,
      );
      items.push(...(payroll?.items ?? []));
    }
    return this.sendReport(
      res,
      type,
      tenantId,
      items,
      Number(month),
      Number(year),
    );
  }

  /** تصدير مسير واحد (excel أو pdf) */
  @Get(':id/export/:type')
  @Permissions(PERMS.PAYROLL_EXPORT)
  @RequiresFeature(FEATURES.REPORTS_EXPORT)
  @UseGuards(PermissionsGuard)
  async exportOne(
    @Param('id', ParseUUIDPipe) id: string,
    @Param('type') type: string,
    @CurrentTenantId() tenantId: string,
    @Res() res: Response,
  ) {
    const payroll = await this.payrollService.findOneWithDetails(id, tenantId);
    if (!payroll) throw new NotFoundException('المسير غير موجود');
    return this.sendReport(
      res,
      type,
      tenantId,
      payroll.items ?? [],
      payroll.month,
      payroll.year,
    );
  }

  private async sendReport(
    res: Response,
    type: string,
    tenantId: string,
    items: PayrollItem[],
    month: number,
    year: number,
  ) {
    if (!items.length) {
      throw new BadRequestException('لم يتم العثور على بيانات للتصدير');
    }

    const labor = getLabor(await this.hrSettings.countryOf(tenantId));
    const insuranceName = labor.insurance?.name ?? 'التأمينات';
    const taxName = items.find((i) => i.incomeTaxCalc)?.incomeTaxCalc?.name;
    // من بنود المسير نفسها (لا من الراتب الحالي): مسير شهر مضى لا يتغير
    // بتعديل الراتب بعده. كل بدل وخصم بعموده، والفارغ لا يُطبع في الـ PDF
    const dec = (value: unknown) => new Decimal((value as Decimal.Value) || 0);
    const figures: {
      key: string;
      header: string;
      of: (item: PayrollItem) => Decimal;
      always?: boolean;
    }[] = [
      {
        key: 'basicSalary',
        header: 'الراتب الأساسي',
        of: (i) => dec(i.basicSalary),
        always: true,
      },
      {
        key: 'housing',
        header: 'بدل السكن',
        of: (i) => dec(i.housingAllowance),
      },
      {
        key: 'transport',
        header: 'بدل النقل',
        of: (i) => dec(i.transportAllowance),
      },
      {
        key: 'otherAllowances',
        header: 'بدلات أخرى',
        of: (i) => dec(i.otherAllowances),
      },
      { key: 'overtime', header: 'إضافي', of: (i) => dec(i.overtimeAmount) },
      { key: 'bonuses', header: 'مكافآت', of: (i) => dec(i.bonusesAmount) },
      {
        key: 'leavePay',
        header: 'بدل إجازة',
        of: (i) => dec(i.settlementsAmount),
      },
      { key: 'eos', header: 'نهاية خدمة', of: (i) => dec(i.eosAmount) },
      {
        key: 'totalGross',
        header: 'إجمالي المستحق',
        always: true,
        of: (i) =>
          dec(i.basicSalary)
            .plus(dec(i.housingAllowance))
            .plus(dec(i.transportAllowance))
            .plus(dec(i.otherAllowances))
            .plus(dec(i.overtimeAmount))
            .plus(dec(i.bonusesAmount))
            .plus(dec(i.settlementsAmount))
            .plus(dec(i.eosAmount)),
      },
      {
        key: 'insurance',
        header: insuranceName,
        of: (i) => dec(i.insuranceDeduction),
      },
      ...(taxName
        ? [
            {
              key: 'incomeTax',
              header: taxName,
              of: (i: PayrollItem) => dec(i.incomeTax),
            },
            {
              key: 'levies',
              header: 'استقطاعات قانونية',
              of: (i: PayrollItem) => dec(i.leviesDeduction),
            },
          ]
        : []),
      { key: 'loans', header: 'قروض', of: (i) => dec(i.loanDeduction) },
      { key: 'advances', header: 'سلف', of: (i) => dec(i.advanceDeduction) },
      {
        key: 'deductions',
        header: 'خصومات',
        of: (i) => dec(i.otherDeductions),
      },
      { key: 'absence', header: 'غياب', of: (i) => dec(i.absenceDeduction) },
      { key: 'late', header: 'تأخير', of: (i) => dec(i.lateDeduction) },
      {
        key: 'unpaidLeave',
        header: 'إجازة بلا أجر',
        of: (i) => dec(i.unpaidLeaveDeduction),
      },
      {
        key: 'prepaid',
        header: 'صُرف مسبقاً',
        of: (i) =>
          dec(i.prepaidBonuses)
            .plus(dec(i.prepaidSettlements))
            .plus(dec(i.prepaidEos))
            .plus(dec(i.prepaidAllowances)),
      },
      {
        key: 'netSalary',
        header: 'الصافي',
        of: (i) => dec(i.netSalary),
        always: true,
      },
      {
        key: 'insuranceEmployer',
        header: `${insuranceName} — المنشأة`,
        of: (i) => dec(i.insuranceEmployer),
      },
    ];
    const columns: ReportColumn[] = [
      { header: 'الرقم الوظيفي', key: 'employeeCode' },
      { header: labor.nationalIdLabel, key: 'nationalId', hideEmpty: true },
      { header: 'اسم الموظف', key: 'fullName' },
      ...figures.map(({ key, header, always }) => ({
        key,
        header,
        hideEmpty: !always,
      })),
      { header: 'ملاحظات', key: 'notes', note: true },
    ];
    const amounts = (pick: (of: (item: PayrollItem) => Decimal) => Decimal) =>
      Object.fromEntries(
        figures.map((f) => [f.key, formatAmount(pick(f.of).toNumber())]),
      );

    return this.reportService.sendReport(res, type, {
      rows: items.map((item) => ({
        employeeCode: item.employee?.employeeCode || '-',
        nationalId: item.employee?.nationalId || '-',
        fullName: item.employee?.fullName || '-',
        ...amounts((of) => of(item)),
        notes: item.notes?.replace(/\n/g, ' | ') ?? '',
      })),
      totals: [
        {
          employeeCode: '',
          nationalId: '',
          fullName: 'الإجمالي',
          ...amounts((of) =>
            items.reduce((sum, item) => sum.plus(of(item)), new Decimal(0)),
          ),
          notes: '',
        },
      ],
      columns,
      title: `كشف رواتب شهر ${month}/${year}`,
      filename: `payroll_${year}_${month}`,
    });
  }
}
