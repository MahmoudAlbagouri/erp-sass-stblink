// src/modules/reports/inventory-reports.controller.ts
// تقارير المخزون: قائمة التقارير، تشغيل تقرير بفلاتره، وتصديره Excel.
// كل تقرير مقيَّد بمخازن فروع المستخدم.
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

@ApiTags(apiTag('INVENTORY_REPORTS'))
@Controller('reports/inventory')
@UseGuards(...REPORT_GUARDS)
@RequiresFeature(FEATURES.INVENTORY_MODULE)
export class InventoryReportsController {
  constructor(private readonly reports: CommerceReportsService) {}

  /** تقارير المخزون المتاحة: عنوان كل تقرير ووصفه وفلاتره */
  @Get()
  @Permissions(PERMS.INVENTORY_REPORTS_VIEW)
  catalog() {
    return this.reports.catalog('inventory');
  }

  /** تقرير مخزون بفلاتره: valuation، movement-summary، stagnant، reorder، expiry */
  @Get(':key')
  @Permissions(PERMS.INVENTORY_REPORTS_VIEW)
  run(
    @Param('key') key: string,
    @Query() query: CommerceReportQueryDto,
    @CurrentUser() user: CurrentUserData,
    @CurrentTenantId() tenantId: string,
  ) {
    return this.reports.run('inventory', key, user, tenantId, query);
  }

  /** تصدير تقرير مخزون Excel */
  @Get(':key/export/excel')
  @Permissions(PERMS.INVENTORY_REPORTS_VIEW)
  @RequiresFeature(FEATURES.REPORTS_EXPORT)
  async export(
    @Param('key') key: string,
    @Query() query: CommerceReportQueryDto,
    @CurrentUser() user: CurrentUserData,
    @CurrentTenantId() tenantId: string,
    @Res() res: Response,
  ) {
    await this.reports.assertFeature(user, FEATURES.INVENTORY_MODULE.name);
    await this.reports.exportExcel(
      res,
      'inventory',
      key,
      user,
      tenantId,
      query,
    );
  }
}
