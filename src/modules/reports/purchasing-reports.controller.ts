// src/modules/reports/purchasing-reports.controller.ts
// تقارير المشتريات والموردين: قائمة التقارير، تشغيل تقرير بفلاتره، وتصديره Excel.
// كل تقرير مقيَّد بفروع المستخدم.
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

@ApiTags(apiTag('PURCHASE_REPORTS'))
@Controller('reports/purchasing')
@UseGuards(...REPORT_GUARDS)
@RequiresFeature(FEATURES.PURCHASING_MODULE)
export class PurchasingReportsController {
  constructor(private readonly reports: CommerceReportsService) {}

  /** تقارير المشتريات والموردين المتاحة: عنوان كل تقرير ووصفه وفلاتره */
  @Get()
  @Permissions(PERMS.PURCHASE_REPORTS_VIEW)
  catalog() {
    return this.reports.catalog('purchasing');
  }

  /**
   * تقرير مشتريات بفلاتره: by-period، by-supplier، by-product، payments،
   * returns، supplier-aging
   */
  @Get(':key')
  @Permissions(PERMS.PURCHASE_REPORTS_VIEW)
  run(
    @Param('key') key: string,
    @Query() query: CommerceReportQueryDto,
    @CurrentUser() user: CurrentUserData,
    @CurrentTenantId() tenantId: string,
  ) {
    return this.reports.run('purchasing', key, user, tenantId, query);
  }

  /** تصدير تقرير مشتريات Excel */
  @Get(':key/export/excel')
  @Permissions(PERMS.PURCHASE_REPORTS_VIEW)
  @RequiresFeature(FEATURES.REPORTS_EXPORT)
  async export(
    @Param('key') key: string,
    @Query() query: CommerceReportQueryDto,
    @CurrentUser() user: CurrentUserData,
    @CurrentTenantId() tenantId: string,
    @Res() res: Response,
  ) {
    await this.reports.assertFeature(user, FEATURES.PURCHASING_MODULE.name);
    await this.reports.exportExcel(
      res,
      'purchasing',
      key,
      user,
      tenantId,
      query,
    );
  }
}
