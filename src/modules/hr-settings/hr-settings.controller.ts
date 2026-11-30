import { Body, Controller, Get, Patch, UseGuards } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { apiTag } from '../../config/swagger.config';
import { PERMS } from '../../common/constants/permissions';
import { CurrentTenantId } from '../../common/decorators/current-tenant-id.decorator';
import { Permissions } from '../../common/decorators/permissions.decorator';
import { PermissionsGuard } from '../../common/guards/permissions.guard';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import { UpdateHrSettingsDto } from './dto/hr-settings.dto';
import { HrSettingsService } from './hr-settings.service';

@ApiTags(apiTag('HR_SETTINGS'))
@Controller('hr-settings')
@UseGuards(JwtAuthGuard, PermissionsGuard)
export class HrSettingsController {
  constructor(private readonly settings: HrSettingsService) {}

  /** إعدادات الموارد البشرية (تُقرأ في نماذج الراتب والطلبات) */
  @Get()
  get(@CurrentTenantId() tenantId: string) {
    return this.settings.get(tenantId);
  }

  /** تعديل إعدادات الموارد البشرية: التأمينات، حد الخصم، المهلة، ودورة الاعتماد */
  @Patch()
  @Permissions(PERMS.HR_SETTINGS_MANAGE)
  update(
    @CurrentTenantId() tenantId: string,
    @Body() dto: UpdateHrSettingsDto,
  ) {
    return this.settings.update(tenantId, dto);
  }
}
