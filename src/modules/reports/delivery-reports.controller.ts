// src/modules/reports/delivery-reports.controller.ts
// تقارير التوصيل والشحن: قائمة التقارير، تشغيل تقرير بفلاتره، وتصديره Excel.
// كل تقرير مقيَّد بفروع المستخدم (بمخزن الأوردر).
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

@ApiTags(apiTag('DELIVERY_REPORTS'))
@Controller('reports/delivery')
@UseGuards(...REPORT_GUARDS)
@RequiresFeature(FEATURES.DELIVERY_MODULE)
export class DeliveryReportsController {
  constructor(private readonly reports: CommerceReportsService) {}

  /** تقارير التوصيل المتاحة: عنوان كل تقرير ووصفه وفلاتره */
  @Get()
  @Permissions(PERMS.DELIVERY_VIEW)
  catalog() {
    return this.reports.catalog('delivery');
  }

  /** تقرير توصيل بفلاتره: by-agent، fail-reasons، by-zone، by-period، cash-aging */
  @Get(':key')
  @Permissions(PERMS.DELIVERY_VIEW)
  run(
    @Param('key') key: string,
    @Query() query: CommerceReportQueryDto,
    @CurrentUser() user: CurrentUserData,
    @CurrentTenantId() tenantId: string,
  ) {
    return this.reports.run('delivery', key, user, tenantId, query);
  }

  /** تصدير تقرير توصيل Excel */
  @Get(':key/export/excel')
  @Permissions(PERMS.DELIVERY_VIEW)
  @RequiresFeature(FEATURES.REPORTS_EXPORT)
  async export(
    @Param('key') key: string,
    @Query() query: CommerceReportQueryDto,
    @CurrentUser() user: CurrentUserData,
    @CurrentTenantId() tenantId: string,
    @Res() res: Response,
  ) {
    await this.reports.assertFeature(user, FEATURES.DELIVERY_MODULE.name);
    await this.reports.exportExcel(res, 'delivery', key, user, tenantId, query);
  }
}
