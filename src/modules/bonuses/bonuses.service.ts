import {
  Injectable,
  NotFoundException,
  BadRequestException,
} from '@nestjs/common';
import { InjectRepository, InjectDataSource } from '@nestjs/typeorm';
import { Between, DataSource, Repository } from 'typeorm';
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
import { isPaidViaDisbursedPayroll } from '../payroll/utils/disbursed-payroll.util';
import { DomainEvents } from '../../common/events/domain-events';
import { PayoutMethod } from '../../common/enums/payout.enums';
import { directPayoutAt } from '../../common/utils/payout.util';
import { ApprovalsService } from '../approvals/approvals.service';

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
    @InjectDataSource() private readonly dataSource: DataSource,
    private readonly events: DomainEvents,
    private readonly approvals: ApprovalsService,
  ) {}

  async create(
    dto: CreateBonusDto,
    tenantId: string,
    actorUserId?: string,
  ): Promise<Bonus> {
    const employee = await this.empRepo.findOne({
      where: { id: dto.employeeId, tenantId },
    });

    if (!employee)
      throw new NotFoundException('الموظف غير موجود أو لا ينتمي لشركتك');

    const bonus = this.bonusRepo.create({
      ...dto,
      payoutDate: new Date(dto.payoutDate),
      // ✅ تعيين الحالة الافتراضية إذا لم يتم تحديدها
      status: dto.status || BonusStatus.PENDING,
      tenantId,
    });

    const saved = await this.bonusRepo.save(bonus);
    const ref = this.refOf(saved);
    await this.approvals.open(ref, actorUserId, { managers: false });
    if (saved.status !== BonusStatus.APPROVED) return saved;
    await this.approvals.record(ref, actorUserId, 'approved');
    this.emitApproved(saved);
    return this.payIfDue(saved, actorUserId ?? null);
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
    bonus.isDisbursed = true;
    bonus.disbursedById = actorUserId ?? undefined;
    bonus.disbursedAt = at;
    const saved = await this.bonusRepo.save(bonus);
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

  /** دخلت مسيراً صُرف: دُفعت معه */
  private paidInPayroll(bonus: Bonus): Promise<boolean> {
    if (bonus.payoutMethod === PayoutMethod.DIRECT) {
      return Promise.resolve(false);
    }
    return isPaidViaDisbursedPayroll(
      this.dataSource,
      bonus.employeeId,
      bonus.tenantId,
      new Date(bonus.payoutDate),
      bonus.createdAt,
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
    return attachDeletedEmployees(this.bonusRepo.manager, tenantId, rows);
  }

  async findOne(id: string, tenantId: string): Promise<Bonus> {
    const bonus = await this.bonusRepo.findOne({
      where: { id, tenantId },
      relations: ['employee', 'disbursedBy'],
    });
    if (!bonus) throw new NotFoundException('المكافأة غير موجودة');
    await attachDeletedEmployees(this.bonusRepo.manager, tenantId, [bonus]);
    assertEmployeeInTeam(bonus.employeeId, 'المكافأة غير موجودة');
    return bonus;
  }

  async update(
    id: string,
    dto: UpdateBonusDto,
    tenantId: string,
    actorUserId?: string,
  ): Promise<Bonus> {
    const bonus = await this.findOne(id, tenantId);
    if (bonus.isDisbursed) {
      throw new BadRequestException('صُرفت هذه المكافأة: لا تُعدَّل');
    }
    if (
      bonus.status === BonusStatus.APPROVED &&
      (await this.paidInPayroll(bonus))
    ) {
      throw new BadRequestException(
        'دُفعت هذه المكافأة ضمن مسير رواتب مصروف: لا تُعدَّل',
      );
    }

    if (dto.employeeId && dto.employeeId !== bonus.employeeId) {
      const emp = await this.empRepo.findOne({
        where: { id: dto.employeeId, tenantId },
      });
      if (!emp) throw new NotFoundException('الموظف الجديد غير موجود');
    }

    Object.assign(bonus, dto);
    if (dto.payoutDate) bonus.payoutDate = new Date(dto.payoutDate);

    return this.payIfDue(await this.bonusRepo.save(bonus), actorUserId ?? null);
  }

  // ✅ دالة جديدة لتحديث حالة المكافأة (موافقة / رفض)
  async updateStatus(
    id: string,
    status: BonusStatus,
    tenantId: string,
    actorUserId?: string,
  ): Promise<Bonus> {
    const bonus = await this.findOne(id, tenantId);
    // مكافأة صُرفت مباشرة لا تُرفض (المال خرج فعلاً)
    assertStatusTransition(
      bonus.status,
      status,
      {
        [BonusStatus.PENDING]: [BonusStatus.APPROVED, BonusStatus.REJECTED],
        [BonusStatus.APPROVED]: bonus.isDisbursed ? [] : [BonusStatus.REJECTED],
      },
      BONUS_STATUS_LABEL,
    );

    const wasApproved = bonus.status === BonusStatus.APPROVED;
    bonus.status = status;
    const saved = await this.bonusRepo.save(bonus);
    await this.approvals.record(
      this.refOf(saved),
      actorUserId,
      status === BonusStatus.APPROVED ? 'approved' : 'rejected',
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
    if (await this.paidInPayroll(bonus)) {
      throw new BadRequestException(
        'تم صرف هذا المبلغ بالفعل ضمن مسير رواتب مصروف لنفس الشهر — لا يمكن تسجيله كصرف استثنائي مباشر',
      );
    }

    if (paymentMethod) bonus.payoutPaymentMethod = paymentMethod;
    return this.markPaid(bonus, userId, new Date());
  }

  async remove(id: string, tenantId: string): Promise<void> {
    const bonus = await this.findOne(id, tenantId);
    if (bonus.isDisbursed) {
      throw new BadRequestException('صُرفت هذه المكافأة: لا تُحذف');
    }
    await this.bonusRepo.remove(bonus);
  }

  // ✅ دالة مساعدة لـ PayrollService لجلب مكافآت شهر معين
  async findByMonthAndYear(
    month: number,
    year: number,
    tenantId: string,
  ): Promise<Bonus[]> {
    const monthStart = new Date(year, month - 1, 1);
    const monthEnd = new Date(year, month, 0, 23, 59, 59);

    return this.bonusRepo.find({
      where: {
        tenantId,
        payoutDate: Between(monthStart, monthEnd),
      },
      relations: ['employee'],
    });
  }
}
