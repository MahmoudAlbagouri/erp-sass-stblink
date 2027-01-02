// src/modules/advances/advances.controller.ts
import {
  Controller,
  Get,
  Post,
  Body,
  Param,
  Patch,
  ParseUUIDPipe,
  UseGuards,
  NotFoundException,
  Res,
} from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { apiTag } from '../../config/swagger.config';
import type { Response } from 'express';
import { advanceOutstanding } from '../hr-settings/employment-rules.service';
import { DebtPaymentsService } from '../hr-settings/debt-payments.service';
import { InstallmentDeferralsService } from '../hr-settings/installment-deferrals.service';
import { DeferInstallmentDto } from '../hr-settings/dto/installment-deferral.dto';
import { DisburseDto } from '../../common/dto/disburse.dto';
import { requestStateText } from '../../common/utils/request-state.util';
import { PAYOUT_PAYMENT_LABEL } from '../../common/enums/payout.enums';
import {
  CancelDebtDto,
  CancelDebtPaymentDto,
  CollectDebtDto,
  RepaymentMethodDto,
} from '../hr-settings/dto/debt-payment.dto';
import type { Advance } from './entities/advance.entity';
import { AdvancesService } from './advances.service';
import { CreateAdvanceDto } from './dto/create-advance.dto';
import { DecideRequestDto } from '../approvals/dto/approvals.dto';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import { PermissionsGuard } from '../../common/guards/permissions.guard';
import { SubscriptionGuard } from '../../common/guards/subscription.guard'; // ✅ استيراد الحارس
import { Permissions } from '../../common/decorators/permissions.decorator';
import { RequiresFeature } from '../../common/decorators/requires-feature.decorator'; // ✅ استيراد ديكوراتور الميزة
import {
  CurrentUser,
  type CurrentUserData,
} from '../../common/decorators/current-user.decorator';
import { CurrentTenantId } from '../../common/decorators/current-tenant-id.decorator';
import { CurrentCurrency } from '../../common/decorators/current-currency.decorator';
import {
  DETAIL_COLUMNS,
  ReportService,
  type ReportRow,
} from '../../common/reports/report.service';
import { PERMS } from '../../common/constants/permissions';
import {
  formatAmount,
  formatDate,
  formatMoney,
} from '../../common/utils/format.util';
import { FEATURES } from '../../common/constants/features'; // ✅ استيراد الثوابت

/** سُلّم المبلغ: متى وكيف */
const handoverText = (debt: Advance): string => {
  if (!debt.isDisbursed) return 'لم يُسلَّم';
  const how = PAYOUT_PAYMENT_LABEL[debt.payoutPaymentMethod ?? ''];
  return [
    'سُلّم',
    debt.disbursedAt ? formatDate(debt.disbursedAt) : null,
    how ?? null,
  ]
    .filter(Boolean)
    .join(' · ');
};

@ApiTags(apiTag('ADVANCES'))
@Controller('advances')
@UseGuards(JwtAuthGuard, SubscriptionGuard) // ✅ تفعيل حراس الاشتراك والمصادقة
export class AdvancesController {
  constructor(
    private readonly advancesService: AdvancesService,
    private readonly reportService: ReportService,
    private readonly debts: DebtPaymentsService,
    private readonly installments: InstallmentDeferralsService,
  ) {}

  /** طلب سلفة للموظف الحالي */
  @Post('my-advances')
  @Permissions(PERMS.ADVANCE_REQUEST_SELF)
  @RequiresFeature(FEATURES.ADVANCES_MODULE) // ✅ التحقق من توفر الموديول
  @UseGuards(PermissionsGuard)
  createMyAdvance(
    @CurrentUser() user: CurrentUserData,
    @CurrentTenantId() tenantId: string,
    @Body() dto: CreateAdvanceDto,
  ) {
    if (!user.employeeId)
      throw new NotFoundException('حسابك غير مرتبط بملف موظف');
    return this.advancesService.create(
      dto,
      user.employeeId,
      { ...user, tenantId },
      { self: true },
    );
  }

  /** تسجيل سلفة لموظف (من الإدارة) */
  @Post('admin/:employeeId')
  @Permissions(PERMS.ADVANCE_CREATE_ADMIN)
  @RequiresFeature(FEATURES.ADVANCES_MODULE) // ✅ التحقق من توفر الموديول
  @UseGuards(PermissionsGuard)
  createForEmployee(
    @Param('employeeId') employeeId: string,
    @CurrentTenantId() tenantId: string,
    @Body() dto: CreateAdvanceDto,
    @CurrentUser() user: CurrentUserData,
  ) {
    return this.advancesService.create(dto, employeeId, {
      ...user,
      tenantId,
    });
  }

  // ✅ مسار التصدير الجماعي للسلف
  /** تصدير السلف (excel أو pdf) */
  @Get('export/:type')
  @Permissions(PERMS.ADVANCE_VIEW)
  @RequiresFeature(FEATURES.REPORTS_EXPORT) // ✅ التحقق من ميزة التصدير
  @UseGuards(PermissionsGuard)
  async exportAdvances(
    @Param('type') type: string,
    @CurrentTenantId() tenantId: string,
    @Res() res: Response,
  ) {
    const data = await this.advancesService.findAll(tenantId);

    const columns = [
      { header: 'اسم الموظف', key: 'employeeName' },
      { header: 'المبلغ', key: 'amount' },
      { header: 'المتبقي', key: 'remaining' },
      { header: 'طريقة السداد', key: 'repaymentMethod' },
      { header: 'السبب', key: 'reason', note: true },
      { header: 'تاريخ السداد', key: 'repaymentDate' },
      { header: 'الحالة', key: 'status' },
      { header: 'تسليم المبلغ', key: 'handover' },
      { header: 'تاريخ الطلب', key: 'createdAt' },
    ];

    const formattedData = data.map((adv) => ({
      employeeName: adv.employee?.fullName || '-',
      amount: formatAmount(adv.amount),
      remaining: formatAmount(advanceOutstanding(adv).toNumber()),
      repaymentMethod:
        String(adv.repaymentMethod) === 'direct'
          ? 'تحصيل مباشر'
          : 'خصم من المسير',
      reason: adv.reason || '-',
      repaymentDate: adv.repaymentDate ? formatDate(adv.repaymentDate) : '-',
      // ✅ الإصلاح: استخدام String() لتجنب خطأ enum comparison
      status: requestStateText(adv),
      handover: handoverText(adv),
      createdAt: formatDate(adv.createdAt),
    }));

    return this.reportService.sendReport(res, type, {
      rows: formattedData,
      columns,
      title: 'تقرير السلف',
      filename: 'advances',
    });
  }

  // ✅ مسار التصدير الفردي لسلفة واحدة
  /** تصدير سلفة واحدة (excel أو pdf) */
  @Get(':id/export/:type')
  @Permissions(PERMS.ADVANCE_VIEW)
  @RequiresFeature(FEATURES.REPORTS_EXPORT) // ✅ التحقق من ميزة التصدير
  @UseGuards(PermissionsGuard)
  async exportSingleAdvance(
    @Param('id') id: string,
    @Param('type') type: string,
    @CurrentTenantId() tenantId: string,
    @CurrentCurrency() currency: string,
    @Res() res: Response,
  ) {
    const advance = await this.advancesService.findOne(id, tenantId);

    const reportData: ReportRow[] = [
      { label: 'اسم الموظف', value: advance.employee?.fullName || '-' },
      { label: 'كود الموظف', value: advance.employee?.employeeCode || '-' },
      { label: 'المسمى الوظيفي', value: advance.employee?.jobTitle || '-' },
      {
        label: 'المبلغ',
        value: formatMoney(advance.amount, currency),
      },
      {
        label: 'المتبقي',
        value: formatMoney(advanceOutstanding(advance).toNumber(), currency),
      },
      {
        label: 'طريقة السداد',
        value:
          String(advance.repaymentMethod) === 'direct'
            ? 'تحصيل مباشر'
            : 'خصم من المسير',
      },
      { label: 'السبب', value: advance.reason || '-' },
      {
        label: 'تاريخ السداد',
        value: advance.repaymentDate
          ? formatDate(advance.repaymentDate)
          : 'غير محدد',
      },
      {
        label: 'الحالة',
        value: requestStateText(advance),
      },
      {
        label: 'تسليم المبلغ',
        value: handoverText(advance),
      },
      {
        label: 'تاريخ الطلب',
        value: formatDate(advance.createdAt),
      },
    ];

    const columns = DETAIL_COLUMNS;

    return this.reportService.sendReport(res, type, {
      rows: reportData,
      columns,
      title: `سلفة: ${advance.employee?.fullName}`,
      filename: `advance_${advance.employee?.employeeCode || id}`,
    });
  }

  /** قائمة السلف */
  @Get()
  @Permissions(PERMS.ADVANCE_VIEW)
  @RequiresFeature(FEATURES.ADVANCES_MODULE) // ✅ حماية عرض القائمة
  @UseGuards(PermissionsGuard)
  findAll(@CurrentTenantId() tenantId: string) {
    return this.advancesService.findAll(tenantId);
  }

  /** تغيير حالة سلفة (اعتماد أو رفض) */
  @Patch(':id/status')
  @Permissions(PERMS.ADVANCE_APPROVE)
  @RequiresFeature(FEATURES.ADVANCES_MODULE) // ✅ حماية الموافقة
  @UseGuards(PermissionsGuard)
  updateStatus(
    @Param('id') id: string,
    @Body() dto: DecideRequestDto,
    @CurrentTenantId() tenantId: string,
    @CurrentUser() user: CurrentUserData,
  ) {
    return this.advancesService.updateStatus(id, dto, { ...user, tenantId });
  }

  /** تسجيل تسليم مبلغ السلفة للموظف (نقداً أو تحويلاً) بقيده */
  @Patch(':id/disburse')
  @Permissions(PERMS.ADVANCE_APPROVE)
  @RequiresFeature(FEATURES.ADVANCES_MODULE)
  @UseGuards(PermissionsGuard)
  disburse(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: DisburseDto,
    @CurrentTenantId() tenantId: string,
    @CurrentUser() user: CurrentUserData,
  ) {
    return this.advancesService.disburse(id, dto?.paymentMethod, {
      ...user,
      tenantId,
    });
  }

  /** إلغاء سلفة معتمدة لم يُسدَّد منها شيء (إن سُلّم المبلغ فقد أعاده الموظف) */
  @Patch(':id/cancel')
  @Permissions(PERMS.ADVANCE_APPROVE)
  @RequiresFeature(FEATURES.ADVANCES_MODULE)
  @UseGuards(PermissionsGuard)
  cancel(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: CancelDebtDto,
    @CurrentTenantId() tenantId: string,
    @CurrentUser() user: CurrentUserData,
  ) {
    return this.advancesService.cancel(id, dto, { ...user, tenantId });
  }

  /** ما حُصّل من الموظف مباشرة لهذه السلفة (والملغى بسببه) */
  @Get(':id/collections')
  @Permissions(PERMS.ADVANCE_VIEW)
  @RequiresFeature(FEATURES.ADVANCES_MODULE)
  @UseGuards(PermissionsGuard)
  collections(
    @Param('id', ParseUUIDPipe) id: string,
    @CurrentTenantId() tenantId: string,
  ) {
    return this.debts.list('advance', id, tenantId);
  }

  /** تسجيل مبلغ دفعه الموظف خارج المسير: ينقص المتبقي عليه بقيد محاسبي */
  @Post(':id/collections')
  @Permissions(PERMS.ADVANCE_APPROVE)
  @RequiresFeature(FEATURES.ADVANCES_MODULE)
  @UseGuards(PermissionsGuard)
  collect(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: CollectDebtDto,
    @CurrentTenantId() tenantId: string,
    @CurrentUser() user: CurrentUserData,
  ) {
    return this.debts.collect('advance', id, dto, { ...user, tenantId });
  }

  /** إلغاء تحصيل سُجّل خطأً: يعود المبلغ على الموظف ويُعكس قيده */
  @Patch(':id/collections/:paymentId/cancel')
  @Permissions(PERMS.ADVANCE_APPROVE)
  @RequiresFeature(FEATURES.ADVANCES_MODULE)
  @UseGuards(PermissionsGuard)
  cancelCollection(
    @Param('id', ParseUUIDPipe) id: string,
    @Param('paymentId', ParseUUIDPipe) paymentId: string,
    @Body() dto: CancelDebtPaymentDto,
    @CurrentTenantId() tenantId: string,
    @CurrentUser() user: CurrentUserData,
  ) {
    return this.debts.cancel('advance', id, paymentId, dto, {
      ...user,
      tenantId,
    });
  }

  /** أقساط السلفة المؤجَّلة بأسبابها ومن سجّلها (والمتراجَع عنه) */
  @Get(':id/deferrals')
  @Permissions(PERMS.ADVANCE_VIEW)
  @RequiresFeature(FEATURES.ADVANCES_MODULE)
  @UseGuards(PermissionsGuard)
  deferrals(
    @Param('id', ParseUUIDPipe) id: string,
    @CurrentTenantId() tenantId: string,
  ) {
    return this.installments.list('advance', id, tenantId);
  }

  /** تأجيل قسط شهر: لا يُخصم في مسيره، ويُخصم في الشهور التالية */
  @Post(':id/deferrals')
  @Permissions(PERMS.INSTALLMENT_DEFER)
  @RequiresFeature(FEATURES.ADVANCES_MODULE)
  @UseGuards(PermissionsGuard)
  defer(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: DeferInstallmentDto,
    @CurrentTenantId() tenantId: string,
    @CurrentUser() user: CurrentUserData,
  ) {
    return this.installments.defer('advance', id, dto, { ...user, tenantId });
  }

  /** التراجع عن تأجيل لم يُصرف مسير شهره */
  @Patch(':id/deferrals/:deferralId/cancel')
  @Permissions(PERMS.INSTALLMENT_DEFER)
  @RequiresFeature(FEATURES.ADVANCES_MODULE)
  @UseGuards(PermissionsGuard)
  cancelDeferral(
    @Param('id', ParseUUIDPipe) id: string,
    @Param('deferralId', ParseUUIDPipe) deferralId: string,
    @CurrentTenantId() tenantId: string,
    @CurrentUser() user: CurrentUserData,
  ) {
    return this.installments.cancel('advance', id, deferralId, {
      ...user,
      tenantId,
    });
  }

  /** تغيير طريقة سداد ما بقي: خصم من المسير، أو تحصيل مباشر */
  @Patch(':id/repayment-method')
  @Permissions(PERMS.ADVANCE_APPROVE)
  @RequiresFeature(FEATURES.ADVANCES_MODULE)
  @UseGuards(PermissionsGuard)
  setRepaymentMethod(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: RepaymentMethodDto,
    @CurrentTenantId() tenantId: string,
  ) {
    return this.debts.setMethod('advance', id, dto.repaymentMethod, tenantId);
  }
}
