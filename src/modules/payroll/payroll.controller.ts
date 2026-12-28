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
import { ReportService } from '../../common/reports/report.service';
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
    const payroll = { items };
    if (!payroll.items.length) {
      throw new BadRequestException('لم يتم العثور على بيانات للتصدير');
    }

    const labor = getLabor(await this.hrSettings.countryOf(tenantId));
    const insuranceName = labor.insurance?.name ?? 'التأمينات';
    const taxName = payroll.items.find((i) => i.incomeTaxCalc)?.incomeTaxCalc
      ?.name;
    const columns = [
      { header: 'الرقم الوظيفي', key: 'employeeCode' },
      { header: labor.nationalIdLabel, key: 'nationalId' },
      { header: 'اسم الموظف', key: 'fullName' },
      { header: 'الراتب الأساسي', key: 'basicSalary' },
      { header: 'بدل السكن', key: 'housingAllowance' },
      { header: 'بدلات أخرى', key: 'otherAllowances' },
      { header: 'إضافي ومكافآت', key: 'additions' },
      { header: 'إجمالي المستحق', key: 'totalGross' },
      { header: insuranceName, key: 'insurance' },
      ...(taxName
        ? [
            { header: taxName, key: 'incomeTax' },
            { header: 'استقطاعات قانونية', key: 'levies' },
          ]
        : []),
      { header: 'القروض والسلف', key: 'debt' },
      { header: 'خصومات أخرى', key: 'deductions' },
      { header: 'صُرف مسبقاً', key: 'prepaid' },
      { header: 'الصافي', key: 'netSalary' },
      { header: `${insuranceName} — المنشأة`, key: 'insuranceEmployer' },
      { header: 'ملاحظات', key: 'notes' },
    ];

    // من بنود المسير نفسها (لا من الراتب الحالي): مسير شهر مضى لا يتغير
    // بتعديل الراتب بعده
    const sum = (...values: unknown[]) =>
      values.reduce<Decimal>(
        (total, value) => total.plus(Number(value) || 0),
        new Decimal(0),
      );
    const figures = payroll.items.map((item) => ({
      item,
      basic: sum(item.basicSalary),
      housing: sum(item.housingAllowance),
      other: sum(item.transportAllowance, item.otherAllowances),
      additions: sum(
        item.overtimeAmount,
        item.bonusesAmount,
        item.settlementsAmount,
        item.eosAmount,
      ),
      insurance: sum(item.insuranceDeduction),
      incomeTax: sum(item.incomeTax),
      levies: sum(item.leviesDeduction),
      debt: sum(item.loanDeduction, item.advanceDeduction),
      deductions: sum(
        item.unpaidLeaveDeduction,
        item.absenceDeduction,
        item.lateDeduction,
        item.otherDeductions,
      ),
      prepaid: sum(
        item.prepaidBonuses,
        item.prepaidSettlements,
        item.prepaidEos,
        item.prepaidAllowances,
      ),
      net: sum(item.netSalary),
      employer: sum(item.insuranceEmployer),
    }));
    const money = (value: Decimal) => value.toNumber().toLocaleString('en-US');
    const rowOf = (f: Omit<(typeof figures)[number], 'item'>) => ({
      basicSalary: money(f.basic),
      housingAllowance: money(f.housing),
      otherAllowances: money(f.other),
      additions: money(f.additions),
      totalGross: money(
        f.basic.plus(f.housing).plus(f.other).plus(f.additions),
      ),
      insurance: money(f.insurance),
      incomeTax: money(f.incomeTax),
      levies: money(f.levies),
      debt: money(f.debt),
      deductions: money(f.deductions),
      prepaid: money(f.prepaid),
      netSalary: money(f.net),
      insuranceEmployer: money(f.employer),
    });

    const data = figures.map((f) => ({
      employeeCode: f.item.employee?.employeeCode || '-',
      nationalId: f.item.employee?.nationalId || '-',
      fullName: f.item.employee?.fullName || '-',
      ...rowOf(f),
      notes: f.item.notes?.replace(/\n/g, ' | ') ?? '',
    }));

    const total = (pick: (f: (typeof figures)[number]) => Decimal) =>
      figures.reduce((acc, f) => acc.plus(pick(f)), new Decimal(0));
    data.push({
      employeeCode: '',
      nationalId: '',
      fullName: 'الإجمالي',
      ...rowOf({
        basic: total((f) => f.basic),
        housing: total((f) => f.housing),
        other: total((f) => f.other),
        additions: total((f) => f.additions),
        insurance: total((f) => f.insurance),
        incomeTax: total((f) => f.incomeTax),
        levies: total((f) => f.levies),
        debt: total((f) => f.debt),
        deductions: total((f) => f.deductions),
        prepaid: total((f) => f.prepaid),
        net: total((f) => f.net),
        employer: total((f) => f.employer),
      }),
      notes: '',
    });

    return this.reportService.sendReport(res, type, {
      rows: data,
      columns,
      title: `كشف رواتب شهر ${month}/${year}`,
      filename: `payroll_${year}_${month}`,
    });
  }
}
