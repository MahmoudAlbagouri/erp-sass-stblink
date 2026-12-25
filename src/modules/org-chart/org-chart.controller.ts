import {
  Body,
  Controller,
  Get,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  UseGuards,
} from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { apiTag } from '../../config/swagger.config';
import { FEATURES } from '../../common/constants/features';
import { PERMS } from '../../common/constants/permissions';
import { CurrentTenantId } from '../../common/decorators/current-tenant-id.decorator';
import {
  CurrentUser,
  type CurrentUserData,
} from '../../common/decorators/current-user.decorator';
import { Permissions } from '../../common/decorators/permissions.decorator';
import { RequiresFeature } from '../../common/decorators/requires-feature.decorator';
import { PermissionsGuard } from '../../common/guards/permissions.guard';
import { SubscriptionGuard } from '../../common/guards/subscription.guard';
import { Audited } from '../audit/audit.decorator';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import {
  AutoAssignDto,
  MoveEmployeesDto,
  ReorderDto,
  UpdateOrgDepartmentDto,
  UpdateOrgEmployeeDto,
} from './dto/org-chart.dto';
import { OrgChartService } from './org-chart.service';
import { CompanyWide } from '../../common/decorators/data-scope.decorator';

@ApiTags(apiTag('ORG_CHART'))
@Controller('org-chart')
@UseGuards(JwtAuthGuard, SubscriptionGuard, PermissionsGuard)
@RequiresFeature(FEATURES.EMPLOYEES_MODULE)
export class OrgChartController {
  constructor(private readonly org: OrgChartService) {}

  /** الهيكل التنظيمي كاملاً: كل موظف ومديره وبياناته وحالة حضوره اليوم */
  @Get()
  @Permissions(PERMS.ORG_CHART_VIEW)
  chart(@CurrentTenantId() tenantId: string) {
    return this.org.chart(tenantId);
  }

  /** نقل موظف أو أكثر تحت مدير في الهيكل */
  @CompanyWide()
  @Patch('move')
  @Permissions(PERMS.ORG_CHART_MANAGE)
  @Audited({ entity: 'employee' })
  async move(
    @CurrentUser() user: CurrentUserData,
    @Body() dto: MoveEmployeesDto,
  ) {
    await this.org.move(user, dto);
    return { moved: dto.employeeIds.length };
  }

  /** ترتيب من يتبعون مديراً واحداً */
  @CompanyWide()
  @Patch('reorder')
  @Permissions(PERMS.ORG_CHART_MANAGE)
  async reorder(@CurrentUser() user: CurrentUserData, @Body() dto: ReorderDto) {
    await this.org.reorder(user, dto.employeeIds);
    return { ordered: dto.employeeIds.length };
  }

  /** تعديل بطاقة موظف من الهيكل: مسماه وقسمه ومديره وصورته */
  @CompanyWide()
  @Patch('employees/:id')
  @Permissions(PERMS.ORG_CHART_MANAGE)
  @Audited({ entity: 'employee' })
  async updateEmployee(
    @CurrentUser() user: CurrentUserData,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: UpdateOrgEmployeeDto,
  ) {
    await this.org.updateEmployee(user, id, dto);
    return { id };
  }

  /** رئيس قسم ولونه في الهيكل */
  @CompanyWide()
  @Patch('departments/:id')
  @Permissions(PERMS.ORG_CHART_MANAGE)
  @Audited({ entity: 'department' })
  async updateDepartment(
    @CurrentUser() user: CurrentUserData,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: UpdateOrgDepartmentDto,
  ) {
    await this.org.updateDepartment(user, id, dto);
    return { id };
  }

  /** معاينة التوزيع التلقائي على رؤساء الأقسام (بلا حفظ) */
  @CompanyWide()
  @Post('auto-assign/preview')
  @Permissions(PERMS.ORG_CHART_MANAGE)
  autoAssignPreview(
    @CurrentTenantId() tenantId: string,
    @Body() dto: AutoAssignDto,
  ) {
    return this.org.autoAssignPreview(tenantId, dto);
  }

  /** التوزيع التلقائي: كل موظف بلا مدير تحت رئيس قسمه */
  @CompanyWide()
  @Post('auto-assign')
  @Permissions(PERMS.ORG_CHART_MANAGE)
  @Audited({ entity: 'employee' })
  autoAssign(@CurrentUser() user: CurrentUserData, @Body() dto: AutoAssignDto) {
    return this.org.autoAssign(user, dto);
  }
}
