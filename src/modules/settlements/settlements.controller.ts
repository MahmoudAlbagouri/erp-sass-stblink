import {
  Controller,
  Get,
  Post,
  Patch,
  Body,
  Param,
  UseGuards,
  ParseUUIDPipe,
  Query,
  Res,
} from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { apiTag } from '../../config/swagger.config';
import type { Response } from 'express';
import { payoutStatusCells } from './settlement-payout-status';
import { SettlementsService } from './settlements.service';
import { ConfirmSettlementDto } from './dto/confirm-settlement.dto';
import { CalculateSettlementDto } from './dto/calculate-settlement.dto';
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
import { ReportService } from '../../common/reports/report.service';
import { DisburseDto } from '../../common/dto/disburse.dto';
import { PERMS } from '../../common/constants/permissions';
import { FEATURES } from '../../common/constants/features';
import { DISPLAY_LOCALE, formatDate } from '../../common/utils/format.util';

@ApiTags(apiTag('SETTLEMENTS'))
@Controller('settlements')
@UseGuards(JwtAuthGuard, SubscriptionGuard)
export class SettlementsController {
  constructor(
    private readonly settlementsService: SettlementsService,
    private readonly reportService: ReportService,
  ) {}

  /**
   * حساب مستحقات بدل الإجازة لموظف (معاينة بلا حفظ) حتى تاريخ التسوية: اليوم
   * إن غاب، أو تاريخ سابق (نهاية العقد مثلاً) — لا يكون في المستقبل.
   */
  @Post('calculate/:employeeId')
  @Permissions(PERMS.SETTLEMENT_VIEW)
  @RequiresFeature(FEATURES.SETTLEMENTS_MODULE)
  @UseGuards(PermissionsGuard)
  calculate(
    @Param('employeeId', ParseUUIDPipe) employeeId: string,
    @Body() dto: CalculateSettlementDto,
    @CurrentTenantId() tenantId: string,
  ) {
    return this.settlementsService.calculateSettlement(
      employeeId,
      tenantId,
      dto.settlementDate,
    );
  }

  /** تأكيد التسوية وحفظها */
  @Post('confirm')
  @Permissions(PERMS.SETTLEMENT_CREATE)
  @RequiresFeature(FEATURES.SETTLEMENTS_MODULE)
  @UseGuards(PermissionsGuard)
  confirm(
    @Body() dto: ConfirmSettlementDto,
    @CurrentTenantId() tenantId: string,
    @CurrentUser() user: CurrentUserData,
  ) {
    return this.settlementsService.confirmSettlement(dto, tenantId, user.id);
  }

  // ✅ Endpoint جديد لتأكيد الصرف
  /** تأكيد صرف تسوية مباشرة خارج المسير */
  @Patch(':id/disburse')
  @Permissions(PERMS.SETTLEMENT_CREATE)
  @RequiresFeature(FEATURES.SETTLEMENTS_MODULE)
  @UseGuards(PermissionsGuard)
  disburse(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: DisburseDto,
    @CurrentUser() user: CurrentUserData,
    @CurrentTenantId() tenantId: string,
  ) {
    return this.settlementsService.disburseSettlement(
      id,
      tenantId,
      user,
      dto?.paymentMethod,
    );
  }

  /** تصدير التسويات (excel أو pdf) */
  @Get('export/:type')
  @Permissions(PERMS.SETTLEMENT_EXPORT)
  @RequiresFeature(FEATURES.REPORTS_EXPORT)
  @UseGuards(PermissionsGuard)
  async exportSettlements(
    @Param('type') type: string,
    @CurrentTenantId() tenantId: string,
    @Res() res: Response,
  ) {
    const data = await this.settlementsService.findAll(tenantId);

    const columns = [
      { header: 'الموظف', key: 'employeeName' },
      { header: 'كود الموظف', key: 'employeeCode' },
      { header: 'تاريخ التسوية', key: 'settlementDate' },
      { header: 'أيام بدل الإجازة', key: 'unusedLeaveDays' },
      { header: 'إجمالي المبلغ', key: 'totalAmount' },
      { header: 'الحالة', key: 'payoutStatus' },
      { header: 'موعد الصرف', key: 'payoutWhen' },
      { header: 'صرف بواسطة', key: 'disbursedBy' },
      { header: 'ملاحظات', key: 'notes', note: true },
    ];

    const formattedData = data.map((s) => ({
      employeeName: s.employee?.fullName || '-',
      employeeCode: s.employee?.employeeCode || '-',
      settlementDate: formatDate(s.settlementDate),
      unusedLeaveDays: `${s.unusedLeaveDays} يوم`,
      totalAmount: Number(s.totalAmount).toLocaleString(DISPLAY_LOCALE, {
        minimumFractionDigits: 2,
      }),
      payoutStatus: payoutStatusCells(s).status,
      payoutWhen: payoutStatusCells(s).when,
      disbursedBy: s.isDisbursed ? (s.disbursedBy?.username ?? 'النظام') : '-',
      notes: s.notes || '-',
    }));

    return this.reportService.sendReport(res, type, {
      rows: formattedData,
      columns,
      title: 'تقرير تسويات بدل الاجازة',
      filename: 'settlements',
    });
  }

  /**
   * كشف التسوية لموظف قبل تأكيدها: كل سنة خدمة بأيامها ومبلغها، والراتب وبدل
   * الإجازة بتاريخ كل تغيير، ومكافآته للعلم (لمن يرى المكافآت)
   */
  @Get('statement/:employeeId')
  @Permissions(PERMS.SETTLEMENT_VIEW)
  @RequiresFeature(FEATURES.SETTLEMENTS_MODULE)
  @UseGuards(PermissionsGuard)
  previewStatement(
    @Param('employeeId', ParseUUIDPipe) employeeId: string,
    @Query() dto: CalculateSettlementDto,
    @CurrentTenantId() tenantId: string,
    @CurrentUser() user: CurrentUserData,
  ) {
    return this.settlementsService.previewStatement(
      employeeId,
      tenantId,
      user,
      dto.settlementDate,
    );
  }

  /** كشف تسوية مؤكدة، كما حُفظ يوم تأكيدها */
  @Get(':id/statement')
  @Permissions(PERMS.SETTLEMENT_VIEW)
  @RequiresFeature(FEATURES.SETTLEMENTS_MODULE)
  @UseGuards(PermissionsGuard)
  statement(
    @Param('id', ParseUUIDPipe) id: string,
    @CurrentTenantId() tenantId: string,
    @CurrentUser() user: CurrentUserData,
  ) {
    return this.settlementsService.statementOf(id, tenantId, user);
  }

  /** قائمة التسويات */
  @Get()
  @Permissions(PERMS.SETTLEMENT_VIEW)
  @RequiresFeature(FEATURES.SETTLEMENTS_MODULE)
  @UseGuards(PermissionsGuard)
  findAll(@CurrentTenantId() tenantId: string) {
    return this.settlementsService.findAll(tenantId);
  }

  /** تسويات موظف واحد */
  @Get('employee/:employeeId')
  @Permissions(PERMS.SETTLEMENT_VIEW)
  @RequiresFeature(FEATURES.SETTLEMENTS_MODULE)
  @UseGuards(PermissionsGuard)
  findByEmployee(
    @Param('employeeId', ParseUUIDPipe) employeeId: string,
    @CurrentTenantId() tenantId: string,
  ) {
    return this.settlementsService.findByEmployee(employeeId, tenantId);
  }
}
