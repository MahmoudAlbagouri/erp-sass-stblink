import {
  Controller,
  Get,
  Param,
  ParseIntPipe,
  Res,
  UseGuards,
} from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import Decimal from 'decimal.js';
import type { Response } from 'express';
import { FEATURES } from '../../common/constants/features';
import { getLabor } from '../../common/constants/labor';
import { PERMS } from '../../common/constants/permissions';
import { CurrentTenantId } from '../../common/decorators/current-tenant-id.decorator';
import { Permissions } from '../../common/decorators/permissions.decorator';
import { RequiresFeature } from '../../common/decorators/requires-feature.decorator';
import { PermissionsGuard } from '../../common/guards/permissions.guard';
import { SubscriptionGuard } from '../../common/guards/subscription.guard';
import { ReportService } from '../../common/reports/report.service';
import { apiTag } from '../../config/swagger.config';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import { HrSettingsService } from '../hr-settings/hr-settings.service';
import type { TaxCategory } from '../hr-settings/income-tax.util';
import { PayrollTaxService } from './payroll-tax.service';
import { CompanyWide } from '../../common/decorators/data-scope.decorator';

const CATEGORY_LABEL: Record<TaxCategory, string> = {
  main: 'جهة عمل أصلية',
  disabled: 'ذو إعاقة',
  secondary: 'جهة غير أصلية',
  exempt: 'معفى',
};

@ApiTags(apiTag('PAYROLL'))
@CompanyWide()
@Controller('payroll-tax')
@UseGuards(JwtAuthGuard, SubscriptionGuard, PermissionsGuard)
export class PayrollTaxController {
  constructor(
    private readonly taxes: PayrollTaxService,
    private readonly reports: ReportService,
    private readonly hrSettings: HrSettingsService,
  ) {}

  /** كشف ضريبة الرواتب لسنة: ما يُورَّد كل شهر، وتسوية كل موظف */
  @Get(':year')
  @Permissions(PERMS.PAYROLL_VIEW)
  @RequiresFeature(FEATURES.PAYROLL_MODULE)
  statement(
    @CurrentTenantId() tenantId: string,
    @Param('year', ParseIntPipe) year: number,
  ) {
    return this.taxes.statement(tenantId, year);
  }

  /** تصدير كشف ضريبة الرواتب (excel أو pdf) */
  @Get(':year/export/:type')
  @Permissions(PERMS.PAYROLL_EXPORT)
  @RequiresFeature(FEATURES.REPORTS_EXPORT)
  async export(
    @CurrentTenantId() tenantId: string,
    @Param('year', ParseIntPipe) year: number,
    @Param('type') type: string,
    @Res() res: Response,
  ): Promise<void> {
    const statement = await this.taxes.statement(tenantId, year);
    const labor = getLabor(await this.hrSettings.countryOf(tenantId));
    const money = (value: string) =>
      new Decimal(value).toNumber().toLocaleString('en-US');
    const { totals } = statement;
    await this.reports.sendReport(res, type, {
      title: `كشف ${statement.name ?? 'ضريبة الرواتب'} لسنة ${year}`,
      filename: `payroll_tax_${year}`,
      columns: [
        { header: 'الرقم الوظيفي', key: 'code' },
        { header: labor.nationalIdLabel, key: 'nationalId' },
        { header: 'اسم الموظف', key: 'name' },
        { header: 'المعاملة', key: 'category' },
        { header: 'الأيام', key: 'days' },
        { header: 'الإيراد الخاضع', key: 'taxable' },
        { header: 'حصة التأمينات', key: 'insurance' },
        { header: 'الوعاء', key: 'base' },
        { header: 'خُصم قبل النظام', key: 'openingTax', hideEmpty: true },
        { header: 'المخصوم', key: 'tax' },
        { header: 'المستحق فعلاً', key: 'due' },
        { header: 'الفرق', key: 'difference' },
        ...(statement.levyName
          ? [{ header: statement.levyName, key: 'levies' }]
          : []),
      ],
      rows: [
        ...statement.rows.map((row) => ({
          code: row.employeeCode,
          nationalId: row.nationalId ?? '-',
          name: row.fullName,
          category: CATEGORY_LABEL[row.category],
          days: row.days,
          taxable: money(row.taxable),
          insurance: money(row.insurance),
          base: money(row.base),
          openingTax: money(row.openingTax),
          tax: money(row.tax),
          due: money(row.due),
          difference: money(row.difference),
          levies: money(row.levies),
        })),
      ],
      totals: [
        {
          code: '',
          nationalId: '',
          name: 'الإجمالي',
          category: '',
          days: '',
          taxable: money(totals.taxable),
          insurance: money(totals.insurance),
          base: money(totals.base),
          openingTax: '',
          tax: money(totals.tax),
          due: money(totals.due),
          difference: money(totals.difference),
          levies: money(totals.levies),
        },
      ],
    });
  }
}
