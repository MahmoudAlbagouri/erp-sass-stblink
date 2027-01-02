import {
  Injectable,
  ForbiddenException,
  NotFoundException,
  BadRequestException,
} from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import {
  scopedEmployeeWhere,
  assertEmployeeInTeam,
} from '../branches/branch-scope';
import { attachDeletedEmployees } from '../employees/deleted-employees';
import { assertStatusTransition } from '../../common/utils/status-transition.util';
import { Bonus, BonusStatus } from './entities/bonus.entity';
import { CreateBonusDto } from './dto/create-bonus.dto';
import { UpdateBonusDto } from './dto/update-bonus.dto';
import { Employee } from '../employees/entities/employee.entity';
import {
  attachPaidPayrolls,
  carriedToOf,
  isPaidOut,
  payDirectly,
} from '../../common/utils/payroll-payout.util';
import { DomainEvents } from '../../common/events/domain-events';
import { PayoutMethod } from '../../common/enums/payout.enums';
import { directPayoutAt } from '../../common/utils/payout.util';
import type { DecideBonusDto } from '../approvals/dto/money-decision.dto';
import {
  assertBulkEmployees,
  type BulkResult,
  previewBulk,
  saveBulk,
} from '../hr-settings/bulk-pay.util';
import type { BulkPreviewDto } from '../hr-settings/dto/bulk-pay.dto';
import type { BulkBonusDto } from './dto/bulk-bonus.dto';
import { ApprovalsService } from '../approvals/approvals.service';

/** ما يملكه المنفّذ (غيابه = استدعاء داخلي) */
export interface ApproveOptions {
  /** يملك صلاحية الاعتماد */
  mayApprove?: boolean;
  /** ضمن تسجيل جماعي */
  batchId?: string;
}

const BONUS_STATUS_LABEL: Record<BonusStatus, string> = {
  [BonusStatus.PENDING]: 'معلّقة',
  [BonusStatus.APPROVED]: 'معتمدة',
  [BonusStatus.REJECTED]: 'مرفوضة',
  [BonusStatus.PAID]: 'مدفوعة',
};

@Injectable()
export class BonusesService {
  constructor(
    @InjectRepository(Bonus) private bonusRepo: Repository<Bonus>,
    @InjectRepository(Employee) private empRepo: Repository<Employee>,
    private readonly events: DomainEvents,
    private readonly approvals: ApprovalsService,
  ) {}

  async create(
    dto: CreateBonusDto,
    tenantId: string,
    actorUserId?: string,
    { mayApprove = true, batchId }: ApproveOptions = {},
  ): Promise<Bonus> {
    const status = dto.status ?? BonusStatus.PENDING;
    if (![BonusStatus.PENDING, BonusStatus.APPROVED].includes(status)) {
      throw new BadRequestException('المكافأة الجديدة معلّقة أو معتمدة فقط');
    }
    if (status === BonusStatus.APPROVED && !mayApprove) {
      throw new ForbiddenException(
        'اعتماد المكافأة يحتاج صلاحيته: سجّلها بانتظار الاعتماد',
      );
    }
    const employee = await this.empRepo.findOne({
      where: { id: dto.employeeId, tenantId },
    });

    if (!employee)
      throw new NotFoundException('الموظف غير موجود أو لا ينتمي لشركتك');

    const bonus = this.bonusRepo.create({
      ...dto,
      payoutDate: new Date(dto.payoutDate),
      status,
      batchId: batchId ?? null,
      tenantId,
    });
    await this.setCarry(bonus);

    const saved = await this.bonusRepo.save(bonus);
    const ref = this.refOf(saved);
    await this.approvals.open(ref, actorUserId, { managers: false });
    if (saved.status !== BonusStatus.APPROVED) return saved;
    await this.approvals.record(ref, actorUserId, 'approved');
    this.emitApproved(saved);
    return this.payIfDue(saved, actorUserId ?? null);
  }

  /** معاينة التسجيل الجماعي: من يشملهم ومبلغ كل واحد، بلا حفظ */
  bulkPreview(dto: BulkPreviewDto, tenantId: string) {
    return previewBulk(this.bonusRepo.manager, tenantId, dto);
  }

  /** يسجّل مكافأة لكل موظف في القائمة بمبلغه (كلهم صالحون أو لا شيء) */
  async createBulk(
    { rows, batchId, ...common }: BulkBonusDto,
    tenantId: string,
    actorUserId: string,
    options: ApproveOptions,
  ): Promise<BulkResult> {
    await assertBulkEmployees(this.bonusRepo.manager, tenantId, rows);
    const done = await this.bonusRepo.find({
      where: { tenantId, batchId },
      select: { id: true, employeeId: true },
    });
    return saveBulk(
      rows,
      batchId,
      new Set(done.map((row) => row.employeeId)),
      (row) =>
        this.create(
          { ...common, employeeId: row.employeeId, amount: row.amount },
          tenantId,
          actorUserId,
          { ...options, batchId },
        ),
    );
  }

  /** يعتمد أو يرفض كل المعلّق من تسجيل جماعي واحد */
  async decideBatch(
    batchId: string,
    decision: DecideBonusDto,
    tenantId: string,
    actorUserId: string,
  ): Promise<{ decided: number }> {
    const pending = await this.bonusRepo.find({
      where: {
        tenantId,
        batchId,
        status: BonusStatus.PENDING,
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

  private refOf(bonus: Bonus) {
    return {
      tenantId: bonus.tenantId,
      type: 'bonus' as const,
      requestId: bonus.id,
      employeeId: bonus.employeeId,
    };
  }

  /**
   * مكافأة «صرف مباشر» معتمدة حان تاريخها تُصرف فوراً بقيدها (يأخذها الموظف في
   * يومها)، والمستقبلية تصرفها المهمة الدورية في تاريخها.
   */
  private async payIfDue(
    bonus: Bonus,
    actorUserId: string | null,
  ): Promise<Bonus> {
    if (
      bonus.payoutMethod !== PayoutMethod.DIRECT ||
      bonus.status !== BonusStatus.APPROVED ||
      bonus.isDisbursed
    ) {
      return bonus;
    }
    const at = await directPayoutAt(
      this.bonusRepo.manager,
      bonus.tenantId,
      bonus.payoutDate,
    );
    return at ? this.markPaid(bonus, actorUserId, at) : bonus;
  }

  private async markPaid(
    bonus: Bonus,
    actorUserId: string | null,
    at: Date,
  ): Promise<Bonus> {
    const saved = await payDirectly(this.bonusRepo.manager, Bonus, bonus, {
      isDisbursed: true,
      disbursedById: actorUserId ?? undefined,
      disbursedAt: at,
    });
    this.events.emit('bonus.disbursed', {
      tenantId: saved.tenantId,
      actorUserId,
      bonusId: saved.id,
      employeeId: saved.employeeId,
      amount: Number(saved.amount),
    });
    return saved;
  }

  /** ما حان تاريخ صرفه المباشر (المهمة الدورية) */
  async payDue(id: string): Promise<void> {
    const bonus = await this.bonusRepo.findOneBy({ id });
    if (bonus) await this.payIfDue(bonus, null);
  }

  /** معتمدة مع المسير ومسير شهرها صُرف قبلها: تدخل المسير التالي بدل أن تضيع */
  private async setCarry(bonus: Bonus): Promise<void> {
    if (bonus.status !== BonusStatus.APPROVED || isPaidOut(bonus)) return;
    bonus.carriedTo = await carriedToOf(
      this.bonusRepo.manager,
      bonus,
      bonus.payoutDate,
    );
  }

  /** المكافأة اعتُمدت: يُبلَّغ الموظف */
  private emitApproved(bonus: Bonus): void {
    this.events.emit('bonus.approved', {
      tenantId: bonus.tenantId,
      bonusId: bonus.id,
      employeeId: bonus.employeeId,
      amount: Number(bonus.amount),
      payoutDate: bonus.payoutDate,
      reason: bonus.notes ?? null,
    });
  }

  async findAll(tenantId: string): Promise<Bonus[]> {
    const rows = await this.bonusRepo.find({
      where: { tenantId, ...scopedEmployeeWhere() },
      relations: ['employee', 'disbursedBy'],
      order: { payoutDate: 'DESC', createdAt: 'DESC' },
    });
    await attachPaidPayrolls(this.bonusRepo.manager, tenantId, rows);
    return attachDeletedEmployees(this.bonusRepo.manager, tenantId, rows);
  }

  async findOne(id: string, tenantId: string): Promise<Bonus> {
    const bonus = await this.bonusRepo.findOne({
      where: { id, tenantId },
      relations: ['employee', 'disbursedBy'],
    });
    if (!bonus) throw new NotFoundException('المكافأة غير موجودة');
    await attachDeletedEmployees(this.bonusRepo.manager, tenantId, [bonus]);
    await attachPaidPayrolls(this.bonusRepo.manager, tenantId, [bonus]);
    assertEmployeeInTeam(bonus.employeeId, 'المكافأة غير موجودة');
    return bonus;
  }

  async update(
    id: string,
    dto: UpdateBonusDto,
    tenantId: string,
    actorUserId?: string,
    { mayApprove = true }: ApproveOptions = {},
  ): Promise<Bonus> {
    const bonus = await this.findOne(id, tenantId);
    if (bonus.isDisbursed) {
      throw new BadRequestException('صُرفت هذه المكافأة: لا تُعدَّل');
    }
    if (bonus.paidPayrollId) {
      throw new BadRequestException(
        'دُفعت هذه المكافأة ضمن مسير رواتب مصروف: لا تُعدَّل',
      );
    }

    if (![BonusStatus.PENDING, BonusStatus.APPROVED].includes(bonus.status)) {
      throw new BadRequestException('المكافأة المرفوضة أو الملغاة لا تُعدَّل');
    }
    if (bonus.status === BonusStatus.APPROVED && !mayApprove) {
      throw new ForbiddenException(
        'المكافأة معتمدة: تعديلها يحتاج صلاحية الاعتماد',
      );
    }
    // الحالة تتغير بالاعتماد والرفض وحدهما: لهما مسارهما وسجلهما
    const { status, ...changes } = dto;
    if (status && status !== bonus.status) {
      throw new BadRequestException(
        'حالة المكافأة لا تتغير من التعديل: استخدم الاعتماد أو الرفض',
      );
    }

    if (dto.employeeId && dto.employeeId !== bonus.employeeId) {
      const emp = await this.empRepo.findOne({
        where: { id: dto.employeeId, tenantId },
      });
      if (!emp) throw new NotFoundException('الموظف الجديد غير موجود');
    }

    Object.assign(bonus, changes);
    if (dto.payoutDate) bonus.payoutDate = new Date(dto.payoutDate);
    await this.setCarry(bonus);

    return this.payIfDue(await this.bonusRepo.save(bonus), actorUserId ?? null);
  }

  // ✅ دالة جديدة لتحديث حالة المكافأة (موافقة / رفض)
  async updateStatus(
    id: string,
    decision: DecideBonusDto,
    tenantId: string,
    actorUserId?: string,
  ): Promise<Bonus> {
    const status = decision.status as BonusStatus;
    const bonus = await this.findOne(id, tenantId);
    // مكافأة صُرفت مباشرة لا تُرفض (المال خرج فعلاً)
    assertStatusTransition(
      bonus.status,
      status,
      {
        [BonusStatus.PENDING]: [BonusStatus.APPROVED, BonusStatus.REJECTED],
        [BonusStatus.APPROVED]: isPaidOut(bonus) ? [] : [BonusStatus.REJECTED],
      },
      BONUS_STATUS_LABEL,
    );

    const wasApproved = bonus.status === BonusStatus.APPROVED;
    bonus.status = status;
    // رفض ما اعتُمد إلغاء له
    if (wasApproved) bonus.cancelledAt = new Date();
    await this.setCarry(bonus);
    const saved = await this.bonusRepo.save(bonus);
    await this.approvals.record(
      this.refOf(saved),
      actorUserId,
      status === BonusStatus.APPROVED ? 'approved' : 'rejected',
      decision,
    );
    if (!wasApproved && status === BonusStatus.APPROVED) {
      this.emitApproved(saved);
      return this.payIfDue(saved, actorUserId ?? null);
    }
    return saved;
  }

  /**
   * ✅ تأكيد الصرف الاستثنائي المباشر (Off-Cycle Disbursement)
   * يُستخدم عند صرف المكافأة للموظف مباشرة خارج دورة المسير الشهري.
   * ملاحظة: المبلغ يظل محسوباً ضمن إجمالي مستحقات الموظف عند توليد
   * المسير الشهري (للشفافية)، لكن PayrollService يخصمه فوراً من الصافي
   * عبر حقل prepaidBonuses في PayrollItem لتفادي ازدواجية الصرف —
   * وإن كان هذا الصرف بعد توليد مسودة موجودة بالفعل، تتم إعادة
   * المزامنة تلقائياً عند disbursePayroll.
   */
  async disburseBonus(
    id: string,
    tenantId: string,
    userId: string,
    paymentMethod?: string,
  ): Promise<Bonus> {
    const bonus = await this.bonusRepo.findOne({ where: { id, tenantId } });
    if (!bonus) throw new NotFoundException('المكافأة غير موجودة');
    assertEmployeeInTeam(bonus.employeeId, 'المكافأة غير موجودة');
    if (bonus.status !== BonusStatus.APPROVED) {
      throw new BadRequestException(
        'لا يمكن صرف مكافأة غير معتمدة (يجب اعتمادها أولاً)',
      );
    }
    if (bonus.isDisbursed) {
      throw new BadRequestException('تم صرف هذه المكافأة مسبقاً');
    }

    // ✅ منع الصرف الاستثنائي لمكافأة سبق ودخلت ضمن مسير رواتب تم
    // صرفه بالفعل — عندها تكون قد صُرفت ماليًا مسبقاً عبر المسير نفسه
    if (bonus.paidPayrollId) {
      throw new BadRequestException(
        'تم صرف هذا المبلغ بالفعل ضمن مسير رواتب مصروف لنفس الشهر — لا يمكن تسجيله كصرف استثنائي مباشر',
      );
    }

    if (paymentMethod) bonus.payoutPaymentMethod = paymentMethod;
    return this.markPaid(bonus, userId, new Date());
  }

  async remove(id: string, tenantId: string): Promise<void> {
    const bonus = await this.findOne(id, tenantId);
    if (isPaidOut(bonus)) {
      throw new BadRequestException('صُرفت هذه المكافأة: لا تُحذف');
    }
    await this.bonusRepo.remove(bonus);
  }
}
