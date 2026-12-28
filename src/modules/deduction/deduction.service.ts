import {
  BadRequestException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository, Between } from 'typeorm';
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
import { ApprovalsService } from '../approvals/approvals.service';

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
  ) {}

  async create(
    dto: CreateDeductionDto,
    tenantId: string,
    actorUserId?: string,
  ): Promise<Deduction> {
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
      // ✅ تعيين الحالة الافتراضية
      status: dto.status || DeductionStatus.PENDING,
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
  ): Promise<Deduction> {
    const deduction = await this.findOne(id, tenantId);
    if (deduction.isDisbursed) {
      throw new BadRequestException('حُصّل هذا الخصم: لا يُعدَّل');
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

    Object.assign(deduction, dto);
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
    status: DeductionStatus,
    tenantId: string,
    actorUserId?: string,
  ): Promise<Deduction> {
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
    const saved = await this.deductionRepo.save(deduction);
    await this.approvals.record(
      this.refOf(saved),
      actorUserId,
      status === DeductionStatus.ACTIVE ? 'approved' : 'rejected',
    );
    if (!wasActive && status === DeductionStatus.ACTIVE) {
      this.emitActivated(saved);
      return this.collectIfDue(saved, actorUserId ?? null);
    }
    return saved;
  }

  async remove(id: string, tenantId: string): Promise<void> {
    const deduction = await this.findOne(id, tenantId);
    await this.deductionRepo.remove(deduction);
  }

  // ✅ دالة مساعدة لـ PayrollService لجلب الخصومات النشطة لشهر معين
  async getActiveForMonth(
    month: number,
    year: number,
    tenantId: string,
  ): Promise<Deduction[]> {
    // نطاق الشهر الحالي
    const monthEnd = new Date(year, month, 0, 23, 59, 59);

    // جلب الخصومات التي:
    // 1. بدأت قبل أو خلال هذا الشهر
    // 2. حالتها نشطة (أو يمكن الاعتماد على paidInstallments < installmentsCount)
    // 3. لم تنتهِ دفعاتها بعد
    return this.deductionRepo
      .find({
        where: {
          tenantId,
          startDate: Between(new Date(2000, 0, 1), monthEnd),
          status: DeductionStatus.ACTIVE, // ✅ جلب النشط فقط
        },
        relations: ['employee'],
      })
      .then((deductions) =>
        deductions.filter(
          (d) =>
            d.paidInstallments < d.installmentsCount && d.startDate <= monthEnd,
        ),
      );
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
