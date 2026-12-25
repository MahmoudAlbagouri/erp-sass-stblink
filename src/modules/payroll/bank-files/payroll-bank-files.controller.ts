// src/modules/payroll/bank-files/payroll-bank-files.controller.ts
import {
  Controller,
  Get,
  Param,
  ParseUUIDPipe,
  Query,
  Res,
  UseGuards,
} from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import type { Response } from 'express';
import { apiTag } from '../../../config/swagger.config';
import { JwtAuthGuard } from '../../auth/guards/jwt-auth.guard';
import { PermissionsGuard } from '../../../common/guards/permissions.guard';
import { SubscriptionGuard } from '../../../common/guards/subscription.guard';
import { Permissions } from '../../../common/decorators/permissions.decorator';
import { RequiresFeature } from '../../../common/decorators/requires-feature.decorator';
import { CurrentTenantId } from '../../../common/decorators/current-tenant-id.decorator';
import {
  CurrentUser,
  type CurrentUserData,
} from '../../../common/decorators/current-user.decorator';
import { PERMS } from '../../../common/constants/permissions';
import { FEATURES } from '../../../common/constants/features';
import { BankFileQueryDto } from '../dto/bank-file.dto';
import { PayrollBankFilesService } from './payroll-bank-files.service';
import { CompanyWide } from '../../../common/decorators/data-scope.decorator';

@ApiTags(apiTag('PAYROLL'))
@CompanyWide()
@Controller('payroll')
@UseGuards(JwtAuthGuard, SubscriptionGuard, PermissionsGuard)
@RequiresFeature(FEATURES.PAYROLL_MODULE)
@Permissions(PERMS.PAYROLL_BANK_FILE)
export class PayrollBankFilesController {
  constructor(private readonly bankFiles: PayrollBankFilesService) {}

  /**
   * فحص ملف البنك قبل إصداره: من سيدخل الملف وإجمالي التحويل، وما ينقص المنشأة
   * أو كل موظف، ومن يُصرف له خارجه (نقداً أو بلا صافٍ)
   */
  @Get(':id/bank-file/check')
  check(
    @CurrentTenantId() tenantId: string,
    @Param('id', ParseUUIDPipe) id: string,
    @Query() query: BankFileQueryDto,
  ) {
    return this.bankFiles.check(tenantId, id, query.format);
  }

  /** إصدار ملف البنك (تنزيل) وتسجيله في ملفات المسير */
  @Get(':id/bank-file')
  async download(
    @CurrentTenantId() tenantId: string,
    @CurrentUser() user: CurrentUserData,
    @Param('id', ParseUUIDPipe) id: string,
    @Query() query: BankFileQueryDto,
    @Res() res: Response,
  ) {
    const file = await this.bankFiles.generate(tenantId, id, query.format, {
      skipInvalid: query.skipInvalid,
      userId: user.id,
    });
    res.setHeader('Content-Type', file.contentType);
    res.setHeader(
      'Content-Disposition',
      `attachment; filename="${file.fileName}"; filename*=UTF-8''${encodeURIComponent(file.fileName)}`,
    );
    res.setHeader('Access-Control-Expose-Headers', 'Content-Disposition');
    res.send(Buffer.from(file.content, 'utf8'));
  }

  /** ملفات البنك الصادرة لهذا المسير: الصيغة والعدد والإجمالي ومتى ومن */
  @Get(':id/bank-files')
  history(
    @CurrentTenantId() tenantId: string,
    @Param('id', ParseUUIDPipe) id: string,
  ) {
    return this.bankFiles.history(tenantId, id);
  }
}
