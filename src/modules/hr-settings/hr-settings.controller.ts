import {
  Body,
  Controller,
  Get,
  HttpCode,
  Patch,
  Post,
  UseGuards,
} from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { apiTag } from '../../config/swagger.config';
import { PERMS } from '../../common/constants/permissions';
import { CurrentTenantId } from '../../common/decorators/current-tenant-id.decorator';
import { Permissions } from '../../common/decorators/permissions.decorator';
import { PermissionsGuard } from '../../common/guards/permissions.guard';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import { NoAudit } from '../audit/audit.decorator';
import {
  InsurancePreviewDto,
  UpdateHrSettingsDto,
} from './dto/hr-settings.dto';
import { HrSettingsService } from './hr-settings.service';
import { CompanyWide } from '../../common/decorators/data-scope.decorator';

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

  /** قانون عمل دولة الشركة: مسميات الجنسية والهوية، التأمينات بنسب هذا الشهر، نهاية الخدمة، والإجازة */
  @Get('labor')
  labor(@CurrentTenantId() tenantId: string) {
    return this.settings.labor(tenantId);
  }

  /** تأمينات راتب قبل حفظه بنفس حساب المسير (لا يُحفظ شيء) */
  @CompanyWide()
  @Post('insurance-preview')
  @HttpCode(200)
  @NoAudit()
  insurancePreview(
    @CurrentTenantId() tenantId: string,
    @Body() dto: InsurancePreviewDto,
  ) {
    return this.settings.previewInsurance(tenantId, dto);
  }

  /** راتب قبل حفظه: تأميناته وضريبته وصافيه المتوقع لشهر كامل (لا يُحفظ شيء) */
  @CompanyWide()
  @Post('pay-preview')
  @HttpCode(200)
  @NoAudit()
  payPreview(
    @CurrentTenantId() tenantId: string,
    @Body() dto: InsurancePreviewDto,
  ) {
    return this.settings.previewPay(tenantId, dto);
  }

  /** تعديل إعدادات الموارد البشرية: التأمينات، الضريبة، القروض، المهلة، ودورة الاعتماد */
  @CompanyWide()
  @Patch()
  @Permissions(PERMS.HR_SETTINGS_MANAGE)
  update(
    @CurrentTenantId() tenantId: string,
    @Body() dto: UpdateHrSettingsDto,
  ) {
    return this.settings.update(tenantId, dto);
  }
}
