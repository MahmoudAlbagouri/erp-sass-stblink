// src/modules/reports/sales-reports.controller.ts
// تقارير المبيعات والعملاء: قائمة التقارير، تشغيل تقرير بفلاتره، وتصديره Excel.
// كل تقرير مقيَّد بفروع المستخدم، والتكلفة والربح لمن يملك view_sales_profit.
import { Controller, Get, Param, Query, Res, UseGuards } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import type { Response } from 'express';
import { FEATURES } from '../../common/constants/features';
import { PERMS } from '../../common/constants/permissions';
import { CurrentTenantId } from '../../common/decorators/current-tenant-id.decorator';
import { CurrentUser } from '../../common/decorators/current-user.decorator';
import { Permissions } from '../../common/decorators/permissions.decorator';
import { RequiresFeature } from '../../common/decorators/requires-feature.decorator';
import type { CurrentUserData } from '../../common/types/auth.types';
import { apiTag } from '../../config/swagger.config';
import { CommerceReportsService } from './commerce-reports.service';
import { CommerceReportQueryDto } from './dto/reports.dto';
import { REPORT_GUARDS } from './report-guards';

@ApiTags(apiTag('SALES_REPORTS'))
@Controller('reports/sales')
@UseGuards(...REPORT_GUARDS)
@RequiresFeature(FEATURES.SALES_MODULE)
export class SalesReportsController {
  constructor(private readonly reports: CommerceReportsService) {}

  /** تقارير المبيعات والعملاء المتاحة: عنوان كل تقرير ووصفه وفلاتره */
  @Get()
  @Permissions(PERMS.SALES_REPORTS_VIEW)
  catalog() {
    return this.reports.catalog('sales');
  }

  /**
   * تقرير مبيعات بفلاتره: by-period، by-product، by-customer، by-seller،
   * by-branch، by-method، collections، returns، customer-aging
   */
  @Get(':key')
  @Permissions(PERMS.SALES_REPORTS_VIEW)
  run(
    @Param('key') key: string,
    @Query() query: CommerceReportQueryDto,
    @CurrentUser() user: CurrentUserData,
    @CurrentTenantId() tenantId: string,
  ) {
    return this.reports.run('sales', key, user, tenantId, query);
  }

  /** تصدير تقرير مبيعات Excel */
  @Get(':key/export/excel')
  @Permissions(PERMS.SALES_REPORTS_VIEW)
  @RequiresFeature(FEATURES.REPORTS_EXPORT)
  async export(
    @Param('key') key: string,
    @Query() query: CommerceReportQueryDto,
    @CurrentUser() user: CurrentUserData,
    @CurrentTenantId() tenantId: string,
    @Res() res: Response,
  ) {
    await this.reports.assertFeature(user, FEATURES.SALES_MODULE.name);
    await this.reports.exportExcel(res, 'sales', key, user, tenantId, query);
  }
}
