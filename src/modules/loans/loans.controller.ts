// src/modules/loans/loans.controller.ts
import {
  Controller,
  Get,
  Post,
  Body,
  Patch,
  Param,
  ParseUUIDPipe,
  UseGuards,
  NotFoundException,
  Res,
} from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { apiTag } from '../../config/swagger.config';
import type { Response } from 'express';
import { loanOutstanding } from '../hr-settings/employment-rules.service';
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
import type { Loan } from './entities/loan.entity';
import { LoansService } from './loans.service';
import { CreateLoanDto } from './dto/create-loan.dto';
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
const handoverText = (debt: Loan): string => {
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

@ApiTags(apiTag('LOANS'))
@Controller('loans')
@UseGuards(JwtAuthGuard, SubscriptionGuard) // ✅ تفعيل حراس الاشتراك والمصادقة
export class LoansController {
  constructor(
    private readonly loansService: LoansService,
    private readonly reportService: ReportService,
    private readonly debts: DebtPaymentsService,
    private readonly installments: InstallmentDeferralsService,
  ) {}

  /** سقف قرضي: نهاية خدمتي المستحقة، وما يتسع له راتبي شهرياً */
  @Get('my-limits')
  @Permissions(PERMS.LOAN_REQUEST_SELF)
  @RequiresFeature(FEATURES.LOANS_MODULE)
  @UseGuards(PermissionsGuard)
  myLimits(
    @CurrentUser() user: CurrentUserData,
    @CurrentTenantId() tenantId: string,
  ) {
    if (!user.employeeId)
      throw new NotFoundException('حسابك غير مرتبط بملف موظف');
    return this.loansService.limits(tenantId, user.employeeId);
  }

  /** سقف قرض موظف: نهاية خدمته المستحقة، وما يتسع له راتبه شهرياً */
  @Get('limits/:employeeId')
  @Permissions(PERMS.LOAN_CREATE_ADMIN)
  @RequiresFeature(FEATURES.LOANS_MODULE)
  @UseGuards(PermissionsGuard)
  limits(
    @Param('employeeId', ParseUUIDPipe) employeeId: string,
    @CurrentTenantId() tenantId: string,
  ) {
    return this.loansService.limits(tenantId, employeeId);
  }

  /** طلب قرض للموظف الحالي */
  @Post('my-loans')
  @Permissions(PERMS.LOAN_REQUEST_SELF)
  @RequiresFeature(FEATURES.LOANS_MODULE) // ✅ التحقق من توفر الموديول
  @UseGuards(PermissionsGuard)
  createMyLoan(
    @CurrentUser() user: CurrentUserData,
    @CurrentTenantId() tenantId: string,
    @Body() dto: CreateLoanDto,
  ) {
    if (!user.employeeId)
      throw new NotFoundException(
        'حسابك غير مرتبط بملف موظف، لا يمكنك طلب قرض',
      );
    return this.loansService.create(
      dto,
      user.employeeId,
      { ...user, tenantId },
      { self: true },
    );
  }

  // ✅ مسار جديد: إنشاء قرض لموظف من قبل المدير
  /** تسجيل قرض لموظف (من الإدارة) */
  @Post('admin/:employeeId')
  @Permissions(PERMS.LOAN_CREATE_ADMIN)
  @RequiresFeature(FEATURES.LOANS_MODULE) // ✅ التحقق من توفر الموديول
  @UseGuards(PermissionsGuard)
  createForEmployee(
    @Param('employeeId') employeeId: string,
    @CurrentTenantId() tenantId: string,
    @Body() dto: CreateLoanDto,
    @CurrentUser() user: CurrentUserData,
  ) {
    return this.loansService.create(dto, employeeId, { ...user, tenantId });
  }

  // ✅ مسار التصدير الجماعي للقروض
  /** تصدير القروض (excel أو pdf) */
  @Get('export/:type')
  @Permissions(PERMS.LOAN_VIEW)
  @RequiresFeature(FEATURES.REPORTS_EXPORT) // ✅ التحقق من ميزة التصدير
  @UseGuards(PermissionsGuard)
  async exportLoans(
    @Param('type') type: string,
    @CurrentTenantId() tenantId: string,
    @Res() res: Response,
  ) {
    const data = await this.loansService.findAll(tenantId);

    const columns = [
      { header: 'اسم الموظف', key: 'employeeName' },
      { header: 'إجمالي القرض', key: 'totalAmount' },
      { header: 'القسط الشهري', key: 'monthlyInstallment' },
      { header: 'عدد الأقساط الكلي', key: 'installmentsCount' },
      { header: 'الأقساط المسددة', key: 'paidInstallments' },
      { header: 'الأقساط المتبقية', key: 'remainingInstallments' },
      { header: 'المتبقي', key: 'remainingAmount' },
      { header: 'طريقة السداد', key: 'repaymentMethod' },
      { header: 'الحالة', key: 'status' },
      { header: 'تسليم المبلغ', key: 'handover' },
      { header: 'تاريخ البداية', key: 'startDate' },
      { header: 'السبب', key: 'reason', note: true },
    ];

    const formattedData = data.map((l) => ({
      employeeName: l.employee?.fullName || '-',
      totalAmount: formatAmount(l.totalAmount),
      monthlyInstallment: formatAmount(l.monthlyInstallment),
      installmentsCount: l.installmentsCount,
      paidInstallments: l.paidInstallments || 0,
      remainingInstallments: l.installmentsCount - (l.paidInstallments || 0),
      status: requestStateText(l),
      handover: handoverText(l),
      remainingAmount: formatAmount(loanOutstanding(l).toNumber()),
      repaymentMethod:
        String(l.repaymentMethod) === 'direct'
          ? 'تحصيل مباشر'
          : 'خصم من المسير',
      startDate: formatDate(l.startDate),
      reason: l.reason || '-',
    }));

    return this.reportService.sendReport(res, type, {
      rows: formattedData,
      columns,
      title: 'تقرير القروض',
      filename: 'loans',
    });
  }

  // ✅ مسار التصدير الفردي للقرض
  /** تصدير قرض واحد (excel أو pdf) */
  @Get(':id/export/:type')
  @Permissions(PERMS.LOAN_VIEW)
  @RequiresFeature(FEATURES.REPORTS_EXPORT) // ✅ التحقق من ميزة التصدير
  @UseGuards(PermissionsGuard)
  async exportSingleLoan(
    @Param('id') id: string,
    @Param('type') type: string,
    @CurrentTenantId() tenantId: string,
    @CurrentCurrency() currency: string,
    @Res() res: Response,
  ) {
    const loan = await this.loansService.findOne(id, tenantId);

    const paid = loan.paidInstallments || 0;
    const remaining = loan.installmentsCount - paid;

    const reportData: ReportRow[] = [
      { label: 'اسم الموظف', value: loan.employee?.fullName || '-' },
      { label: 'كود الموظف', value: loan.employee?.employeeCode || '-' },
      { label: 'المسمى الوظيفي', value: loan.employee?.jobTitle || '-' },
      {
        label: 'إجمالي القرض',
        value: formatMoney(loan.totalAmount, currency),
      },
      {
        label: 'القسط الشهري',
        value: formatMoney(loan.monthlyInstallment, currency),
      },
      { label: 'عدد الأقساط الكلي', value: loan.installmentsCount },
      { label: 'الأقساط المسددة', value: paid },
      { label: 'الأقساط المتبقية', value: remaining },
      {
        label: 'المبلغ المتبقي',
        value: formatMoney(loanOutstanding(loan).toNumber(), currency),
      },
      {
        label: 'طريقة السداد',
        value:
          String(loan.repaymentMethod) === 'direct'
            ? 'تحصيل مباشر'
            : 'خصم من المسير',
      },
      {
        label: 'نسبة السداد',
        value: `${Math.round((Number(loan.paidAmount) / Number(loan.totalAmount)) * 100)}%`,
      },
      {
        label: 'الحالة',
        value: requestStateText(loan),
      },
      {
        label: 'تسليم المبلغ',
        value: handoverText(loan),
      },
      {
        label: 'تاريخ بداية السداد',
        value: formatDate(loan.startDate),
      },
      { label: 'السبب', value: loan.reason || '-' },
    ];

    const columns = DETAIL_COLUMNS;

    return this.reportService.sendReport(res, type, {
      rows: reportData,
      columns,
      title: `قرض: ${loan.employee?.fullName}`,
      filename: `loan_${loan.employee?.employeeCode || id}`,
    });
  }

  /** قائمة القروض */
  @Get()
  @Permissions(PERMS.LOAN_VIEW)
  @RequiresFeature(FEATURES.LOANS_MODULE) // ✅ حماية عرض القائمة
  @UseGuards(PermissionsGuard)
  findAll(@CurrentTenantId() tenantId: string) {
    return this.loansService.findAll(tenantId);
  }

  /** تغيير حالة قرض (اعتماد أو رفض) */
  @Patch(':id/status')
  @Permissions(PERMS.LOAN_APPROVE)
  @RequiresFeature(FEATURES.LOANS_MODULE) // ✅ حماية الموافقة على القرض
  @UseGuards(PermissionsGuard)
  updateStatus(
    @Param('id') id: string,
    @Body() dto: DecideRequestDto,
    @CurrentTenantId() tenantId: string,
    @CurrentUser() user: CurrentUserData,
  ) {
    return this.loansService.updateStatus(id, dto, { ...user, tenantId });
  }

  /** تسجيل تسليم مبلغ القرض للموظف (نقداً أو تحويلاً) بقيده */
  @Patch(':id/disburse')
  @Permissions(PERMS.LOAN_APPROVE)
  @RequiresFeature(FEATURES.LOANS_MODULE)
  @UseGuards(PermissionsGuard)
  disburse(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: DisburseDto,
    @CurrentTenantId() tenantId: string,
    @CurrentUser() user: CurrentUserData,
  ) {
    return this.loansService.disburse(id, dto?.paymentMethod, {
      ...user,
      tenantId,
    });
  }

  /** إلغاء قرض معتمد لم يُسدَّد منه شيء (إن سُلّم المبلغ فقد أعاده الموظف) */
  @Patch(':id/cancel')
  @Permissions(PERMS.LOAN_APPROVE)
  @RequiresFeature(FEATURES.LOANS_MODULE)
  @UseGuards(PermissionsGuard)
  cancel(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: CancelDebtDto,
    @CurrentTenantId() tenantId: string,
    @CurrentUser() user: CurrentUserData,
  ) {
    return this.loansService.cancel(id, dto, { ...user, tenantId });
  }

  /** ما حُصّل من الموظف مباشرة لهذا القرض (والملغى بسببه) */
  @Get(':id/collections')
  @Permissions(PERMS.LOAN_VIEW)
  @RequiresFeature(FEATURES.LOANS_MODULE)
  @UseGuards(PermissionsGuard)
  collections(
    @Param('id', ParseUUIDPipe) id: string,
    @CurrentTenantId() tenantId: string,
  ) {
    return this.debts.list('loan', id, tenantId);
  }

  /** تسجيل مبلغ دفعه الموظف خارج المسير: ينقص المتبقي عليه بقيد محاسبي */
  @Post(':id/collections')
  @Permissions(PERMS.LOAN_APPROVE)
  @RequiresFeature(FEATURES.LOANS_MODULE)
  @UseGuards(PermissionsGuard)
  collect(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: CollectDebtDto,
    @CurrentTenantId() tenantId: string,
    @CurrentUser() user: CurrentUserData,
  ) {
    return this.debts.collect('loan', id, dto, { ...user, tenantId });
  }

  /** إلغاء تحصيل سُجّل خطأً: يعود المبلغ على الموظف ويُعكس قيده */
  @Patch(':id/collections/:paymentId/cancel')
  @Permissions(PERMS.LOAN_APPROVE)
  @RequiresFeature(FEATURES.LOANS_MODULE)
  @UseGuards(PermissionsGuard)
  cancelCollection(
    @Param('id', ParseUUIDPipe) id: string,
    @Param('paymentId', ParseUUIDPipe) paymentId: string,
    @Body() dto: CancelDebtPaymentDto,
    @CurrentTenantId() tenantId: string,
    @CurrentUser() user: CurrentUserData,
  ) {
    return this.debts.cancel('loan', id, paymentId, dto, {
      ...user,
      tenantId,
    });
  }

  /** أقساط القرض المؤجَّلة بأسبابها ومن سجّلها (والمتراجَع عنه) */
  @Get(':id/deferrals')
  @Permissions(PERMS.LOAN_VIEW)
  @RequiresFeature(FEATURES.LOANS_MODULE)
  @UseGuards(PermissionsGuard)
  deferrals(
    @Param('id', ParseUUIDPipe) id: string,
    @CurrentTenantId() tenantId: string,
  ) {
    return this.installments.list('loan', id, tenantId);
  }

  /** تأجيل قسط شهر: لا يُخصم في مسيره، ويُخصم في الشهور التالية */
  @Post(':id/deferrals')
  @Permissions(PERMS.INSTALLMENT_DEFER)
  @RequiresFeature(FEATURES.LOANS_MODULE)
  @UseGuards(PermissionsGuard)
  defer(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: DeferInstallmentDto,
    @CurrentTenantId() tenantId: string,
    @CurrentUser() user: CurrentUserData,
  ) {
    return this.installments.defer('loan', id, dto, { ...user, tenantId });
  }

  /** التراجع عن تأجيل لم يُصرف مسير شهره */
  @Patch(':id/deferrals/:deferralId/cancel')
  @Permissions(PERMS.INSTALLMENT_DEFER)
  @RequiresFeature(FEATURES.LOANS_MODULE)
  @UseGuards(PermissionsGuard)
  cancelDeferral(
    @Param('id', ParseUUIDPipe) id: string,
    @Param('deferralId', ParseUUIDPipe) deferralId: string,
    @CurrentTenantId() tenantId: string,
    @CurrentUser() user: CurrentUserData,
  ) {
    return this.installments.cancel('loan', id, deferralId, {
      ...user,
      tenantId,
    });
  }

  /** تغيير طريقة سداد ما بقي: خصم من المسير، أو تحصيل مباشر */
  @Patch(':id/repayment-method')
  @Permissions(PERMS.LOAN_APPROVE)
  @RequiresFeature(FEATURES.LOANS_MODULE)
  @UseGuards(PermissionsGuard)
  setRepaymentMethod(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: RepaymentMethodDto,
    @CurrentTenantId() tenantId: string,
  ) {
    return this.debts.setMethod('loan', id, dto.repaymentMethod, tenantId);
  }
}
