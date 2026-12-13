import {
  Injectable,
  NotFoundException,
  BadRequestException,
} from '@nestjs/common';
import { InjectRepository, InjectDataSource } from '@nestjs/typeorm';
import { DataSource, MoreThanOrEqual, Not, Repository } from 'typeorm';
import { restrictToScopedBranches } from '../branches/branch-scope';
import Decimal from 'decimal.js';
import { moneyDecimalsOf, roundMoney } from '../../common/utils/money.util';
import { Settlement, SettlementType } from './entities/settlement.entity';
import { ConfirmSettlementDto } from './dto/confirm-settlement.dto';
import { LeaveBalance } from '../leaves/entities/leave-balance.entity';
import {
  LeaveBalanceHistory,
  LeaveBalanceAction,
} from '../leaves/entities/leave-balance-history.entity';
import { SalariesService } from '../salaries/salaries.service';
import { ContractsService } from '../contracts/contracts.service';
import {
  type FullLeaveBalance,
  LeaveAccrualService,
} from '../leaves/leave-accrual.service';
import { LeavePolicyService } from '../leaves/config/leave-policy.config';
import { dayKeyOf } from '../../common/utils/date.utils';
import type { CurrentUserData } from '../../common/decorators/current-user.decorator';
import { isPaidViaDisbursedPayroll } from '../payroll/utils/disbursed-payroll.util';
import { DomainEvents } from '../../common/events/domain-events';
import { PayoutMethod } from '../../common/enums/payout.enums';
import { directPayoutAt } from '../../common/utils/payout.util';
import { tenantCalendarOf } from '../../common/utils/timezone.util';

/** كيف وصل الرصيد إلى رقمه */
export interface LeaveBreakdown {
  from: string;
  serviceDays: number;
  unpaidDays: number;
  /** سقف السنة (null = تغيّر خلال المدة) */
  annualLeaveDays: number | null;
  earnedDays: number;
  carriedOverDays: number;
  usedDays: number;
  settledDays: number;
  days: number;
}

/** الرصيد المتاح (بحد الترحيل) في الحقول، ورصيد التسوية الكاملة في `full` */
export interface SettlementPreview {
  employeeId: string;
  /** اليوم الذي حُسب الرصيد حتى نهايته (YYYY-MM-DD) */
  settlementDate: string;
  year: number;
  serviceDays: number;
  availableDays: number;
  dailyRate: number;
  totalAmountIfFull: number;
  /** بداية الدورة المحسوبة: بداية العقد، أو آخر ذكرى تعيين أو تسوية كاملة */
  accrualFrom: string;
  /** آخر يوم حُسب: يوم التسوية، أو نهاية العقد إن انتهى قبلها */
  accrualUntil: string;
  /** انتهى العقد قبل يوم التسوية: ما بعده لا يُحسب حتى يُجدَّد */
  contractEnded: boolean;
  annualLeaveDays: number;
  earnedDays: number;
  carriedOverDays: number;
  /** إجازات سنوية معتمدة من هذه الدورة */
  usedDays: number;
  /** سُوّي نقداً من هذه الدورة */
  settledDays: number;
  unpaidDays: number;
  /** التسوية الكاملة: كل أيامه منذ بداية الخدمة أو آخر تسوية كاملة، بلا حد ترحيل */
  full: LeaveBreakdown & {
    /** الأيام التي تُدفع (تُقرَّب لأعلى) */
    payDays: number;
  };
  /** أيام فوق حد الترحيل: تُصرف في التسوية الكاملة وحدها */
  heldDays: number;
  carryOverCap: number;
}

const days3 = (days: Decimal): number => days.toDecimalPlaces(3).toNumber();
/** ما يُدفع: يوم كامل عن كسره (من نفس الرقم الذي يُعرض) */
const payableDays = (days: Decimal): number => Math.ceil(days3(days));

const breakdownOf = (full: FullLeaveBalance): LeaveBreakdown => ({
  from: full.from,
  serviceDays: full.serviceDays,
  unpaidDays: full.unpaidDays,
  annualLeaveDays: full.annualLeaveDays,
  earnedDays: days3(full.earnedDays),
  carriedOverDays: days3(full.carriedOverDays),
  usedDays: full.usedDays,
  settledDays: full.settledDays,
  days: days3(full.availableDays),
});

@Injectable()
export class SettlementsService {
  constructor(
    @InjectRepository(Settlement)
    private readonly repo: Repository<Settlement>,
    private readonly salariesService: SalariesService,
    private readonly contractsService: ContractsService,
    private readonly accrualService: LeaveAccrualService,
    private readonly leavePolicy: LeavePolicyService,
    @InjectDataSource() private readonly dataSource: DataSource,
    private readonly events: DomainEvents,
  ) {}

  /**
   * يوم التسوية: المختار أو اليوم بتقويم الشركة، ولا يكون في المستقبل — الرصيد
   * يُحسب لما استُحق فعلاً.
   */
  private async settlementDayOf(
    tenantId: string,
    value?: string,
  ): Promise<string> {
    const { today } = await tenantCalendarOf(this.dataSource.manager, tenantId);
    const day = value ? value.slice(0, 10) : today;
    if (day > today) {
      throw new BadRequestException(
        'تاريخ التسوية لا يكون في المستقبل — اختر اليوم أو تاريخاً سابقاً',
      );
    }
    return day;
  }

  async calculateSettlement(
    employeeId: string,
    tenantId: string,
    date?: string,
  ): Promise<SettlementPreview> {
    const day = await this.settlementDayOf(tenantId, date);
    const settlementDate = new Date(day);
    const currentYear = settlementDate.getFullYear();

    const [contract, salary] = await Promise.all([
      this.contractsService.getByEmployeeId(employeeId, tenantId),
      this.salariesService.findByEmployee(employeeId, tenantId),
    ]);

    if (!contract) throw new NotFoundException('لا يوجد عقد نشط لهذا الموظف');
    if (!salary)
      throw new NotFoundException('لم يُعثر على راتب مسجّل لهذا الموظف');

    const standing = await this.accrualService.standing(
      contract,
      settlementDate,
    );
    const { balance, accrualStartDate, accruedUntil, contractEnded, accrual } =
      standing;
    const full = await this.accrualService.fullBalance(contract, standing);
    const payDays = payableDays(full.availableDays);

    const dailyRate = new Decimal(salary.totalSalary).dividedBy(30);
    const decimals = await moneyDecimalsOf(this.dataSource.manager, tenantId);

    return {
      employeeId,
      settlementDate: day,
      year: currentYear,
      serviceDays: accrual.serviceDays,
      availableDays: days3(accrual.availableDays),
      dailyRate: roundMoney(dailyRate, decimals),
      totalAmountIfFull: roundMoney(dailyRate.times(payDays), decimals),
      accrualFrom: dayKeyOf(accrualStartDate),
      accrualUntil: dayKeyOf(accruedUntil),
      contractEnded,
      annualLeaveDays: balance.totalAllowance,
      earnedDays: days3(accrual.earnedDays),
      carriedOverDays: accrual.carriedOverDays.toNumber(),
      usedDays: accrual.consumedAnnualDays,
      settledDays: balance.consumedDays,
      unpaidDays: accrual.unpaidDays,
      full: { ...breakdownOf(full), payDays },
      heldDays: days3(full.heldDays),
      carryOverCap: this.leavePolicy.get().maxCarryOverDays,
    };
  }

  async confirmSettlement(
    dto: ConfirmSettlementDto,
    tenantId: string,
    actorUserId?: string,
  ): Promise<Settlement> {
    const settlementDate = new Date(
      await this.settlementDayOf(tenantId, dto.settlementDate),
    );
    const settlementYear = settlementDate.getFullYear();

    const duplicate = await this.repo.findOne({
      where: { employeeId: dto.employeeId, tenantId, settlementDate },
    });
    if (duplicate)
      throw new BadRequestException('يوجد تسوية مسجّلة بالفعل بنفس التاريخ.');

    const [contract, salary] = await Promise.all([
      this.contractsService.getByEmployeeId(dto.employeeId, tenantId),
      this.salariesService.findByEmployee(dto.employeeId, tenantId),
    ]);
    if (!contract) throw new NotFoundException('لا يوجد عقد نشط لهذا الموظف');
    if (!salary)
      throw new NotFoundException('لم يُعثر على راتب مسجّل لهذا الموظف');

    const queryRunner = this.dataSource.createQueryRunner();
    await queryRunner.connect();
    await queryRunner.startTransaction();

    let settled: Settlement;
    try {
      const standing = await this.accrualService.standing(
        contract,
        settlementDate,
        { manager: queryRunner.manager, lock: true },
      );
      const { balance, accrualStartDate, accruedUntil, accrual } = standing;
      const isFull = dto.settlementType === SettlementType.FULL;
      const full = isFull
        ? await this.accrualService.fullBalance(
            contract,
            standing,
            queryRunner.manager,
          )
        : null;
      const availableDays = full?.availableDays ?? accrual.availableDays;
      const dailyRate = new Decimal(salary.totalSalary).dividedBy(30);

      let daysToDeduct: Decimal;
      if (isFull) {
        // تسوية صفر تبدأ دورة جديدة فتمحو ما على الموظف من أيام
        if (availableDays.isZero()) {
          throw new BadRequestException(
            'لا رصيد إجازات متاحاً للتسوية حتى هذا التاريخ',
          );
        }
        daysToDeduct = availableDays;
      } else {
        const requested = new Decimal(dto.daysToSettle ?? 0);
        if (requested.lessThanOrEqualTo(0)) {
          throw new BadRequestException(
            'يجب تحديد عدد أيام صحيح وأكبر من صفر للتسوية الجزئية',
          );
        }
        if (requested.greaterThan(availableDays)) {
          throw new BadRequestException(
            `عدد الأيام المطلوب صرفها (${requested.toFixed(2)}) يتجاوز الرصيد المتاح (${availableDays.toFixed(2)} يوم)`,
          );
        }
        daysToDeduct = requested;
      }

      const roundedDays = payableDays(daysToDeduct);
      const decimals = await moneyDecimalsOf(queryRunner.manager, tenantId);
      const totalAmount = roundMoney(dailyRate.times(roundedDays), decimals);

      const paidFrom = full?.from ?? dayKeyOf(accrualStartDate);
      let paidUntil = dayKeyOf(accruedUntil);
      let reservedLeaveDays = 0;
      if (isFull) {
        // دورة جديدة من آخر يوم دُفع عنه (لا من يوم التسوية: ما بعد نهاية العقد
        // لم يُدفع، ويُحسب إن جُدِّد). ما دُفع انتهى مع دورته فلا يُخصم منها.
        if (paidUntil < paidFrom) paidUntil = paidFrom;
        const start = new Date(paidUntil);
        // إجازات معتمدة تبدأ بعدها خُصمت من المبلغ: محجوزة لها فلا تُخصم مرتين
        reservedLeaveDays =
          await this.accrualService.getConsumedAnnualDaysInPeriod(
            dto.employeeId,
            tenantId,
            paidUntil,
          );
        balance.accrualStartDate = start;
        balance.consumedDays = 0;
        balance.carriedOverDays = reservedLeaveDays;
        // دورات بدأت بعد آخر يوم دُفع (تسوية بتاريخ سابق للذكرى) تُعاد مع الجديدة
        if (balance.id) {
          await queryRunner.manager.delete(LeaveBalance, {
            employeeId: dto.employeeId,
            tenantId,
            accrualStartDate: MoreThanOrEqual(start),
            id: Not(balance.id),
          });
        }
      } else {
        balance.consumedDays += roundedDays;
      }

      await queryRunner.manager.save(LeaveBalance, balance);

      const settlement = queryRunner.manager.create(Settlement, {
        employeeId: dto.employeeId,
        tenantId,
        settlementDate,
        settlementType: dto.settlementType,
        paidFrom,
        paidUntil,
        reservedLeaveDays,
        unusedLeaveDays: roundedDays,
        dailyRate: roundMoney(dailyRate, decimals),
        totalAmount,
        notes:
          dto.notes ??
          (isFull
            ? 'تسوية كاملة بدل الاجازة'
            : `تسوية جزئية (${roundedDays} يوم)`),
        // ✅ الصرف يكون افتراضياً غير مفعل عند الإنشاء
        isDisbursed: false,
        payoutMethod: dto.payoutMethod ?? PayoutMethod.PAYROLL,
        payoutPaymentMethod: dto.payoutPaymentMethod ?? null,
        payoutDate: dto.payoutDate?.slice(0, 10) ?? null,
      });
      const saved = await queryRunner.manager.save(Settlement, settlement);

      const remainingAfter = Decimal.max(availableDays.minus(daysToDeduct), 0);

      await queryRunner.manager.save(LeaveBalanceHistory, {
        employeeId: dto.employeeId,
        tenantId,
        action: LeaveBalanceAction.SETTLEMENT,
        daysChange: -roundedDays,
        balanceAfter: parseFloat(remainingAfter.toFixed(3)),
        referenceId: saved.id,
        cycleYear: settlementYear,
        notes: `تسوية ${
          isFull ? 'كاملة' : 'جزئية'
        } بتاريخ ${dto.settlementDate} — ${roundedDays} يوم بقيمة ${totalAmount}`,
      });

      await queryRunner.commitTransaction();
      this.events.emit('settlement.confirmed', {
        tenantId,
        settlementId: saved.id,
        employeeId: saved.employeeId,
        days: roundedDays,
        amount: Number(totalAmount),
      });
      settled = saved;
    } catch (err) {
      await queryRunner.rollbackTransaction();
      throw err;
    } finally {
      await queryRunner.release();
    }
    return this.payIfDue(settled, actorUserId ?? null);
  }

  /** صرف مباشر حان تاريخه يُصرف فوراً؛ والمستقبلي تصرفه المهمة الدورية في يومه */
  private async payIfDue(
    settlement: Settlement,
    actorUserId: string | null,
  ): Promise<Settlement> {
    if (
      settlement.payoutMethod !== PayoutMethod.DIRECT ||
      settlement.isDisbursed
    ) {
      return settlement;
    }
    const at = await directPayoutAt(
      this.repo.manager,
      settlement.tenantId,
      settlement.payoutDate ?? settlement.settlementDate,
    );
    return at ? this.markPaid(settlement, actorUserId, at) : settlement;
  }

  private async markPaid(
    settlement: Settlement,
    actorUserId: string | null,
    at: Date,
  ): Promise<Settlement> {
    settlement.isDisbursed = true;
    settlement.disbursedById = actorUserId ?? undefined;
    settlement.disbursedAt = at;
    const saved = await this.repo.save(settlement);
    this.events.emit('settlement.disbursed', {
      tenantId: saved.tenantId,
      actorUserId,
      settlementId: saved.id,
      employeeId: saved.employeeId,
      amount: Number(saved.totalAmount),
    });
    return saved;
  }

  /** ما حان تاريخ صرفه المباشر (المهمة الدورية) */
  async payDue(id: string): Promise<void> {
    const settlement = await this.repo.findOneBy({ id });
    if (settlement) await this.payIfDue(settlement, null);
  }

  // ✅ دالة جديدة لتأكيد الصرف
  async disburseSettlement(
    settlementId: string,
    tenantId: string,
    user: CurrentUserData,
    paymentMethod?: string,
  ): Promise<Settlement> {
    const settlement = await this.repo.findOne({
      where: { id: settlementId, tenantId },
    });

    if (!settlement) throw new NotFoundException('التسوية غير موجودة');
    if (settlement.isDisbursed) {
      throw new BadRequestException('هذه التسوية مصروفة مسبقاً');
    }

    // ✅ منع الصرف الاستثنائي لتسوية سبق ودخلت ضمن مسير رواتب تم صرفه
    // بالفعل — عندها تكون قد صُرفت ماليًا مسبقاً عبر المسير نفسه
    const alreadyPaid =
      settlement.payoutMethod === PayoutMethod.PAYROLL &&
      (await isPaidViaDisbursedPayroll(
        this.dataSource,
        settlement.employeeId,
        tenantId,
        new Date(settlement.settlementDate),
        settlement.createdAt,
      ));
    if (alreadyPaid) {
      throw new BadRequestException(
        'تم صرف هذا المبلغ بالفعل ضمن مسير رواتب مصروف لنفس الشهر — لا يمكن تسجيله كصرف استثنائي مباشر',
      );
    }

    if (paymentMethod) settlement.payoutPaymentMethod = paymentMethod;
    return this.markPaid(settlement, user.id, new Date());
  }

  async findAll(tenantId: string): Promise<Settlement[]> {
    const qb = this.repo
      .createQueryBuilder('s')
      .leftJoinAndSelect('s.employee', 'employee')
      .leftJoinAndSelect('s.disbursedBy', 'disbursedBy') // ✅ جلب بيانات المستخدم الذي قام بالصرف
      .where('s.tenantId = :tenantId', { tenantId });
    restrictToScopedBranches(qb, 'employee.branchId');

    return qb.orderBy('s.createdAt', 'DESC').getMany();
  }

  async findByEmployee(
    employeeId: string,
    tenantId: string,
  ): Promise<Settlement | null> {
    return await this.repo.findOne({
      where: { employeeId, tenantId },
      relations: { employee: true, disbursedBy: true },
      order: { createdAt: 'DESC' },
    });
  }
}
