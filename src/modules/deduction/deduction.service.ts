import {
  BadRequestException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import Decimal from 'decimal.js';
import { In, LessThanOrEqual, Repository } from 'typeorm';
import {
  scopedEmployeeWhere,
  assertEmployeeInTeam,
} from '../branches/branch-scope';
import { attachDeletedEmployees } from '../employees/deleted-employees';
import { assertStatusTransition } from '../../common/utils/status-transition.util';
import { Deduction, DeductionStatus } from './entities/deduction.entity';
import { CreateDeductionDto } from './dto/create-deduction.dto';
import { UpdateDeductionDto } from './dto/update-deduction.dto';
import { Employee } from '../employees/entities/employee.entity';
import { moneyDecimalsOf, roundMoney } from '../../common/utils/money.util';
import { DomainEvents } from '../../common/events/domain-events';
import { PayoutMethod } from '../../common/enums/payout.enums';
import { directPayoutAt } from '../../common/utils/payout.util';
import type { DecideDeductionDto } from '../approvals/dto/money-decision.dto';
import type { ApproveOptions } from '../bonuses/bonuses.service';
import { Salary } from '../salaries/entities/salary.entity';
import { HrSettingsService } from '../hr-settings/hr-settings.service';
import { tenantCalendarOf } from '../../common/utils/timezone.util';
import { deductionDue } from './deduction-due';
import { type LegalLimit, penaltyLimitOf } from './deduction-limits';
import {
  assertBulkEmployees,
  type BulkResult,
  previewBulk,
  saveBulk,
} from '../hr-settings/bulk-pay.util';
import type { BulkPreviewDto } from '../hr-settings/dto/bulk-pay.dto';
import { attachDeferrals } from '../hr-settings/installment-deferrals.service';
import { isPenalty } from '../../common/constants/pay-types';
import type { BulkDeductionDto } from './dto/bulk-deduction.dto';
import { ApprovalsService } from '../approvals/approvals.service';

/** ما يلزم لتنبيه مُدخل الخصم بحد قانون دولته */
export interface DeductionLimitsView {
  /** الشهر الذي يبدأ فيه الخصم (YYYY-MM) */
  month: string;
  /**
   * ما عليه من جزاءات في الشهر نفسه (المعلّق والمعتمد)، ومعها غير المصنّف.
   * التلفيات والعهدة وغيرها ليست جزاءات
   */
  current: number;
  /** حد الجزاءات في الشهر؛ null = لا حد مؤكد في قانون الدولة */
  penalty: LegalLimit | null;
}

const DEDUCTION_STATUS_LABEL: Record<DeductionStatus, string> = {
  [DeductionStatus.PENDING]: 'معلّق',
  [DeductionStatus.ACTIVE]: 'نشط',
  [DeductionStatus.COMPLETED]: 'مكتمل',
  [DeductionStatus.CANCELLED]: 'ملغي',
};

@Injectable()
export class DeductionsService {
  constructor(
    @InjectRepository(Deduction) private deductionRepo: Repository<Deduction>,
    @InjectRepository(Employee) private empRepo: Repository<Employee>,
    private readonly events: DomainEvents,
    private readonly approvals: ApprovalsService,
    private readonly settings: HrSettingsService,
  ) {}

  async create(
    dto: CreateDeductionDto,
    tenantId: string,
    actorUserId?: string,
    { mayApprove = true, batchId }: ApproveOptions = {},
  ): Promise<Deduction> {
    const status = dto.status ?? DeductionStatus.PENDING;
    if (![DeductionStatus.PENDING, DeductionStatus.ACTIVE].includes(status)) {
      throw new BadRequestException('الخصم الجديد معلّق أو معتمد فقط');
    }
    if (status === DeductionStatus.ACTIVE && !mayApprove) {
      throw new ForbiddenException(
        'اعتماد الخصم يحتاج صلاحيته: سجّله بانتظار الاعتماد',
      );
    }
    assertSingleIfDirect(dto.payoutMethod, dto.installmentsCount);
    const employee = await this.empRepo.findOne({
      where: { id: dto.employeeId, tenantId },
    });

    if (!employee)
      throw new NotFoundException('الموظف غير موجود أو لا ينتمي لشركتك');

    // ✅ حساب المبلغ الشهري تلقائياً
    const monthlyAmount = roundMoney(
      dto.totalAmount / dto.installmentsCount,
      await moneyDecimalsOf(this.deductionRepo.manager, tenantId),
    );

    const deduction = this.deductionRepo.create({
      ...dto,
      startDate: new Date(dto.startDate),
      monthlyAmount,
      paidInstallments: 0,
      paidAmount: 0,
      status,
      batchId: batchId ?? null,
      tenantId,
    });

    const saved = await this.deductionRepo.save(deduction);
    const ref = this.refOf(saved);
    await this.approvals.open(ref, actorUserId, { managers: false });
    if (saved.status !== DeductionStatus.ACTIVE) return saved;
    await this.approvals.record(ref, actorUserId, 'approved');
    this.emitActivated(saved);
    return this.collectIfDue(saved, actorUserId ?? null);
  }

  /** معاينة التسجيل الجماعي: من يشملهم ومبلغ كل واحد، بلا حفظ */
  bulkPreview(dto: BulkPreviewDto, tenantId: string) {
    return previewBulk(this.deductionRepo.manager, tenantId, dto);
  }

  /** يسجّل خصماً لكل موظف في القائمة بمبلغه (كلهم صالحون أو لا شيء) */
  async createBulk(
    { rows, batchId, ...common }: BulkDeductionDto,
    tenantId: string,
    actorUserId: string,
    options: ApproveOptions,
  ): Promise<BulkResult> {
    assertSingleIfDirect(common.payoutMethod, common.installmentsCount);
    await assertBulkEmployees(this.deductionRepo.manager, tenantId, rows);
    const done = await this.deductionRepo.find({
      where: { tenantId, batchId },
      select: { id: true, employeeId: true },
    });
    return saveBulk(
      rows,
      batchId,
      new Set(done.map((row) => row.employeeId)),
      (row) =>
        this.create(
          { ...common, employeeId: row.employeeId, totalAmount: row.amount },
          tenantId,
          actorUserId,
          { ...options, batchId },
        ),
    );
  }

  /** يعتمد أو يرفض كل المعلّق من تسجيل جماعي واحد */
  async decideBatch(
    batchId: string,
    decision: DecideDeductionDto,
    tenantId: string,
    actorUserId: string,
  ): Promise<{ decided: number }> {
    const pending = await this.deductionRepo.find({
      where: {
        tenantId,
        batchId,
        status: DeductionStatus.PENDING,
        ...scopedEmployeeWhere(),
      },
      select: { id: true },
    });
    if (!pending.length) {
      throw new BadRequestException('لا شيء بانتظار الاعتماد في هذا التسجيل');
    }
    for (const { id } of pending) {
      await this.updateStatus(id, decision, tenantId, actorUserId);
    }
    return { decided: pending.length };
  }

  private refOf(deduction: Deduction) {
    return {
      tenantId: deduction.tenantId,
      type: 'deduction' as const,
      requestId: deduction.id,
      employeeId: deduction.employeeId,
    };
  }

  /**
   * خصم «تحصيل مباشر» نشط حان تاريخه: دفعه الموظف فيُقيَّد ويكتمل، ولا يدخل
   * المسير إلا ملاحظة.
   */
  private async collectIfDue(
    deduction: Deduction,
    actorUserId: string | null,
  ): Promise<Deduction> {
    if (
      deduction.payoutMethod !== PayoutMethod.DIRECT ||
      deduction.status !== DeductionStatus.ACTIVE ||
      deduction.isDisbursed
    ) {
      return deduction;
    }
    const at = await directPayoutAt(
      this.deductionRepo.manager,
      deduction.tenantId,
      deduction.startDate,
    );
    if (!at) return deduction;
    deduction.isDisbursed = true;
    deduction.disbursedById = actorUserId;
    deduction.disbursedAt = at;
    deduction.paidInstallments = deduction.installmentsCount;
    deduction.paidAmount = deduction.totalAmount;
    deduction.status = DeductionStatus.COMPLETED;
    return this.deductionRepo.save(deduction);
  }

  /** ما حان تاريخ تحصيله المباشر (المهمة الدورية) */
  async payDue(id: string): Promise<void> {
    const deduction = await this.deductionRepo.findOneBy({ id });
    if (deduction) await this.collectIfDue(deduction, null);
  }

  /** الخصم صار نافذاً على الراتب: يُبلَّغ الموظف */
  private emitActivated(deduction: Deduction): void {
    this.events.emit('deduction.activated', {
      tenantId: deduction.tenantId,
      deductionId: deduction.id,
      employeeId: deduction.employeeId,
      totalAmount: Number(deduction.totalAmount),
      monthlyAmount: Number(deduction.monthlyAmount),
      installments: Number(deduction.installmentsCount),
      reason: deduction.name,
    });
  }

  async findAll(tenantId: string): Promise<Deduction[]> {
    const rows = await this.deductionRepo.find({
      where: { tenantId, ...scopedEmployeeWhere() },
      relations: ['employee'],
      order: { startDate: 'DESC', createdAt: 'DESC' },
    });
    await attachDeferrals(this.deductionRepo.manager, tenantId, rows);
    return attachDeletedEmployees(this.deductionRepo.manager, tenantId, rows);
  }

  async findOne(id: string, tenantId: string): Promise<Deduction> {
    const deduction = await this.deductionRepo.findOne({
      where: { id, tenantId },
      relations: ['employee'],
    });
    if (!deduction) throw new NotFoundException('الخصم غير موجود');
    await attachDeletedEmployees(this.deductionRepo.manager, tenantId, [
      deduction,
    ]);
    assertEmployeeInTeam(deduction.employeeId, 'الخصم غير موجود');
    return deduction;
  }

  async update(
    id: string,
    dto: UpdateDeductionDto,
    tenantId: string,
    actorUserId?: string,
    { mayApprove = true }: ApproveOptions = {},
  ): Promise<Deduction> {
    const deduction = await this.findOne(id, tenantId);
    if (deduction.isDisbursed) {
      throw new BadRequestException('حُصّل هذا الخصم: لا يُعدَّل');
    }
    // ما خُصم في رواتب صُرفت لا يتغير موظفه ولا مبلغه من تحته
    if (Number(deduction.paidAmount) > 0) {
      throw new BadRequestException(
        'خُصم جزء من هذا الخصم في المسير: لا يُعدَّل، ويمكن إلغاء ما بقي منه',
      );
    }
    if (
      ![DeductionStatus.PENDING, DeductionStatus.ACTIVE].includes(
        deduction.status,
      )
    ) {
      throw new BadRequestException('الخصم المكتمل أو الملغي لا يُعدَّل');
    }
    if (deduction.status === DeductionStatus.ACTIVE && !mayApprove) {
      throw new ForbiddenException('الخصم معتمد: تعديله يحتاج صلاحية الاعتماد');
    }
    // الحالة تتغير بالاعتماد والإلغاء وحدهما: لهما مسارهما وسجلهما
    const { status, ...changes } = dto;
    if (status && status !== deduction.status) {
      throw new BadRequestException(
        'حالة الخصم لا تتغير من التعديل: استخدم الاعتماد أو الإلغاء',
      );
    }
    assertSingleIfDirect(
      dto.payoutMethod ?? deduction.payoutMethod,
      dto.installmentsCount ?? deduction.installmentsCount,
    );

    if (dto.employeeId && dto.employeeId !== deduction.employeeId) {
      const emp = await this.empRepo.findOne({
        where: { id: dto.employeeId, tenantId },
      });
      if (!emp) throw new NotFoundException('الموظف الجديد غير موجود');
    }

    Object.assign(deduction, changes);
    if (dto.startDate) deduction.startDate = new Date(dto.startDate);

    // ✅ إعادة حساب المبلغ الشهري إذا تغير المبلغ الكلي أو عدد الدفعات
    if (dto.totalAmount || dto.installmentsCount) {
      const total = dto.totalAmount ?? deduction.totalAmount;
      const count = dto.installmentsCount ?? deduction.installmentsCount;
      deduction.monthlyAmount = roundMoney(
        total / count,
        await moneyDecimalsOf(this.deductionRepo.manager, tenantId),
      );
    }

    return this.collectIfDue(
      await this.deductionRepo.save(deduction),
      actorUserId ?? null,
    );
  }

  // ✅ دالة جديدة لتحديث حالة الخصم يدوياً
  async updateStatus(
    id: string,
    decision: DecideDeductionDto,
    tenantId: string,
    actorUserId?: string,
  ): Promise<Deduction> {
    const status = decision.status as DeductionStatus;
    const deduction = await this.findOne(id, tenantId);
    // "مكتمل" يضعه المسير مع آخر دفعة، والملغي والمكتمل لا يعودان
    assertStatusTransition(
      deduction.status,
      status,
      {
        [DeductionStatus.PENDING]: [
          DeductionStatus.ACTIVE,
          DeductionStatus.CANCELLED,
        ],
        [DeductionStatus.ACTIVE]: [DeductionStatus.CANCELLED],
      },
      DEDUCTION_STATUS_LABEL,
    );

    const wasActive = deduction.status === DeductionStatus.ACTIVE;
    deduction.status = status;
    if (wasActive) deduction.cancelledAt = new Date();
    const saved = await this.deductionRepo.save(deduction);
    await this.approvals.record(
      this.refOf(saved),
      actorUserId,
      status === DeductionStatus.ACTIVE ? 'approved' : 'rejected',
      decision,
    );
    if (!wasActive && status === DeductionStatus.ACTIVE) {
      this.emitActivated(saved);
      return this.collectIfDue(saved, actorUserId ?? null);
    }
    return saved;
  }

  /** حد الجزاءات لموظف في شهر، وما عليه فيه (تنبيه لمُدخل الخصم، لا يمنعه) */
  async limits(
    tenantId: string,
    employeeId: string,
    date?: string,
    excludeId?: string,
  ): Promise<DeductionLimitsView> {
    const manager = this.deductionRepo.manager;
    assertEmployeeInTeam(employeeId, 'الموظف غير موجود');
    const { today } = await tenantCalendarOf(manager, tenantId);
    const month = (date || today).slice(0, 7);
    const [year, mon] = month.split('-').map(Number);
    const monthEnd = new Date(Date.UTC(year, mon, 0));
    const [salary, rows, decimals, country] = await Promise.all([
      manager.findOne(Salary, { where: { employeeId, tenantId } }),
      this.deductionRepo.find({
        where: {
          tenantId,
          employeeId,
          status: In([DeductionStatus.PENDING, DeductionStatus.ACTIVE]),
          payoutMethod: PayoutMethod.PAYROLL,
          startDate: LessThanOrEqual(monthEnd),
        },
      }),
      moneyDecimalsOf(manager, tenantId),
      this.settings.countryOf(tenantId),
    ]);
    const current = rows
      .filter((row) => row.id !== excludeId && isPenalty(row.type))
      .reduce((sum, row) => sum.plus(deductionDue(row)), new Decimal(0));
    return {
      month,
      current: roundMoney(current, decimals),
      penalty: salary ? penaltyLimitOf(country, salary, decimals) : null,
    };
  }

  async remove(id: string, tenantId: string): Promise<void> {
    const deduction = await this.findOne(id, tenantId);
    if (deduction.isDisbursed || Number(deduction.paidAmount) > 0) {
      throw new BadRequestException(
        'خُصم من الموظف جزء منه أو كله: لا يُحذف، ويمكن إلغاء ما بقي',
      );
    }
    await this.deductionRepo.remove(deduction);
  }
}

/** التحصيل المباشر دفعة واحدة: التقسيط من الراتب وحده */
function assertSingleIfDirect(
  method: PayoutMethod | undefined,
  installments: number,
): void {
  if (method === PayoutMethod.DIRECT && Number(installments) > 1) {
    throw new BadRequestException(
      'التحصيل المباشر دفعة واحدة — للتقسيط اختر الخصم من المسير',
    );
  }
}
