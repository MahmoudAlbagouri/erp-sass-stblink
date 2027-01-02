import {
  Injectable,
  NotFoundException,
  BadRequestException,
} from '@nestjs/common';
import { InjectRepository, InjectDataSource } from '@nestjs/typeorm';
import {
  Between,
  DataSource,
  EntityManager,
  In,
  LessThanOrEqual,
  MoreThanOrEqual,
  Not,
  Repository,
} from 'typeorm';
import {
  restrictToScopedEmployeeRows,
  assertEmployeeInTeam,
} from '../branches/branch-scope';
import { attachDeletedEmployees } from '../employees/deleted-employees';
import Decimal from 'decimal.js';
import {
  moneyDecimalsOf,
  roundMoney,
  roundMoneyParts,
} from '../../common/utils/money.util';
import {
  Settlement,
  SettlementType,
  type SettlementPayPeriod,
} from './entities/settlement.entity';
import { ConfirmSettlementDto } from './dto/confirm-settlement.dto';
import { LeaveBalance } from '../leaves/entities/leave-balance.entity';
import {
  LeaveBalanceHistory,
  LeaveBalanceAction,
} from '../leaves/entities/leave-balance-history.entity';
import { SalariesService } from '../salaries/salaries.service';
import { ContractsService } from '../contracts/contracts.service';
import {
  fullBalanceView,
  type FullLeaveBalance,
  type FullLeaveBalanceView,
  LeaveAccrualService,
  leaveDays,
  leaveValueByYear,
  priceLeaveDays,
} from '../leaves/leave-accrual.service';
import { LeaveAllowanceService } from '../leaves/leave-allowance.service';
import { salaryChangesUntil } from '../salaries/salary-history';
import { Employee } from '../employees/entities/employee.entity';
import { Bonus, BonusStatus } from '../bonuses/entities/bonus.entity';
import type { Contract } from '../contracts/entities/contract.entity';
import {
  statementYears,
  type SettlementStatementData,
  type StatementYear,
} from './settlement-statement';
import { PERMS } from '../../common/constants/permissions';
import { LeavePolicyService } from '../leaves/config/leave-policy.config';
import { attachPayoutStatus } from './settlement-payout-status';
import { dayKeyOf } from '../../common/utils/date.utils';
import type { CurrentUserData } from '../../common/decorators/current-user.decorator';
import {
  attachPaidPayrolls,
  carriedToOf,
  payDirectly,
} from '../../common/utils/payroll-payout.util';
import { DomainEvents } from '../../common/events/domain-events';
import { PayoutMethod } from '../../common/enums/payout.enums';
import { directPayoutAt } from '../../common/utils/payout.util';
import { tenantCalendarOf } from '../../common/utils/timezone.util';

/** الرصيد المتاح (بحد الترحيل) في الحقول، ورصيد التسوية الكاملة في `full` */
export interface SettlementPreview {
  employeeId: string;
  /** اليوم الذي حُسب الرصيد حتى نهايته (YYYY-MM-DD) */
  settlementDate: string;
  year: number;
  serviceDays: number;
  availableDays: number;
  /** الراتب الإجمالي الحالي (آخر راتب) */
  monthlySalary: number;
  /** أجر اليوم بالراتب الحالي (للعرض) */
  dailyRate: number;
  /** مبلغ التسوية الكاملة: كل يوم براتب الفترة التي اكتُسب فيها */
  totalAmountIfFull: number;
  /**
   * الرصيد الباقي فترةً فترة من الأقدم، بأيامها ومبلغها. الجزئية تصرف من أوله
   * (الأقدم يخرج أولاً)، والكاملة تصرفه كله.
   */
  payPeriods: SettlementPayPeriod[];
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
  full: FullLeaveBalanceView & {
    /** قيمة الباقي من كل سنة (بنفس ترتيب `years`) */
    yearValues: number[];
    reservedValue: number;
    adjustmentValue: number;
  };
  /** أيام فوق حد الترحيل: تُصرف في التسوية الكاملة وحدها */
  heldDays: number;
  carryOverCap: number;
}

@Injectable()
export class SettlementsService {
  constructor(
    @InjectRepository(Settlement)
    private readonly repo: Repository<Settlement>,
    private readonly salariesService: SalariesService,
    private readonly contractsService: ContractsService,
    private readonly accrualService: LeaveAccrualService,
    private readonly leavePolicy: LeavePolicyService,
    private readonly allowance: LeaveAllowanceService,
    @InjectDataSource() private readonly dataSource: DataSource,
    private readonly events: DomainEvents,
  ) {}

  /** أقدم `days` من الرصيد مسعّرة فترةً فترة (مقرّبة، ومجموعها هو المبلغ) */
  private payPeriodsOf(
    full: FullLeaveBalance,
    days: Decimal.Value,
    decimals: number,
  ): { periods: SettlementPayPeriod[]; amount: number } {
    const priced = priceLeaveDays(full.pieces, days);
    const amounts = roundMoneyParts(
      priced.map((period) => period.amount),
      decimals,
    );
    const periods = priced.map((period, i) => ({
      from: period.from,
      to: period.to,
      monthlySalary: roundMoney(period.monthly, decimals),
      days: leaveDays(period.days).toNumber(),
      amount: amounts[i],
    }));
    return {
      periods,
      amount: roundMoney(
        amounts.reduce((sum, amount) => sum.plus(amount), new Decimal(0)),
        decimals,
      ),
    };
  }

  /** قيمة الباقي من كل سنة ومن المحجوز وفرق الدورة، مقرّبة ومجموعها المبلغ */
  private valuesOf(full: FullLeaveBalance, decimals: number) {
    const byYear = leaveValueByYear(full.pieces);
    const extra = (
      pick: (piece: FullLeaveBalance['pieces'][number]) => boolean,
    ) =>
      full.pieces
        .filter((piece) => piece.year === null && pick(piece))
        .reduce(
          (sum, piece) =>
            sum.plus(piece.remaining.times(piece.monthly).dividedBy(30)),
          new Decimal(0),
        );
    const reserved = extra((piece) => piece.to < full.from);
    const adjustment = extra((piece) => piece.to >= full.from);
    const rounded = roundMoneyParts(
      [
        reserved,
        ...full.years.map((year) => byYear.get(year.year) ?? 0),
        adjustment,
      ],
      decimals,
    );
    return {
      reservedValue: rounded[0],
      yearValues: rounded.slice(1, -1),
      adjustmentValue: rounded[rounded.length - 1],
    };
  }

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

    const dailyRate = new Decimal(salary.totalSalary).dividedBy(30);
    const decimals = await moneyDecimalsOf(this.dataSource.manager, tenantId);
    const pay = this.payPeriodsOf(full, full.availableDays, decimals);

    return {
      employeeId,
      settlementDate: day,
      year: currentYear,
      serviceDays: accrual.serviceDays,
      availableDays: leaveDays(accrual.availableDays).toNumber(),
      monthlySalary: roundMoney(salary.totalSalary, decimals),
      dailyRate: roundMoney(dailyRate, decimals),
      totalAmountIfFull: pay.amount,
      payPeriods: pay.periods,
      accrualFrom: dayKeyOf(accrualStartDate),
      accrualUntil: dayKeyOf(accruedUntil),
      contractEnded,
      annualLeaveDays: standing.allowance,
      earnedDays: leaveDays(accrual.earnedDays).toNumber(),
      carriedOverDays: accrual.carriedOverDays.toNumber(),
      usedDays: accrual.consumedAnnualDays,
      settledDays: balance.consumedDays,
      unpaidDays: accrual.unpaidDays,
      full: { ...fullBalanceView(full), ...this.valuesOf(full, decimals) },
      heldDays: full.heldDays.toNumber(),
      carryOverCap: this.leavePolicy.get().maxCarryOverDays,
    };
  }

  /** ما في الكشف غير السنوات: الراتب وبدل الإجازة بتواريخ تغيّرهما حتى يومه */
  private async statementData(
    manager: EntityManager,
    contract: Contract | null,
    base: Omit<SettlementStatementData, 'salaryChanges' | 'allowanceChanges'>,
  ): Promise<SettlementStatementData> {
    if (!contract) return { ...base, salaryChanges: [], allowanceChanges: [] };
    const salaryChanges = await salaryChangesUntil(
      manager,
      contract,
      base.until,
    );
    const allowanceChanges = await this.allowance.changesUntil(
      manager,
      contract,
      base.until,
    );
    return { ...base, salaryChanges, allowanceChanges };
  }

  /**
   * الموظف ومكافآته في مدة خدمته: للعلم، لا تدخل في المبلغ. null لمن لا يرى
   * المكافآت.
   */
  private async statementHeader(
    contract: Contract | null,
    { employeeId, tenantId }: { employeeId: string; tenantId: string },
    until: string,
    user: CurrentUserData,
  ) {
    const { manager } = this.dataSource;
    const employee = await manager.findOne(Employee, {
      where: { id: employeeId, tenantId },
      relations: { department: true, branch: true },
      withDeleted: true,
    });
    const seesBonuses =
      user.isSystemAdmin ||
      user.isSuperAdmin ||
      (user.permissions ?? []).includes(PERMS.BONUS_VIEW.name);
    const bonuses = seesBonuses
      ? await manager.find(Bonus, {
          where: {
            employeeId,
            tenantId,
            status: In([BonusStatus.APPROVED, BonusStatus.PAID]),
            payoutDate: contract
              ? Between(
                  dayKeyOf(contract.startDate) as unknown as Date,
                  until as unknown as Date,
                )
              : LessThanOrEqual(until as unknown as Date),
          },
          order: { payoutDate: 'ASC' },
        })
      : null;
    return {
      employee: {
        id: employeeId,
        fullName: employee?.fullName ?? '',
        employeeCode: employee?.employeeCode ?? null,
        jobTitle: employee?.jobTitle ?? null,
        departmentName: employee?.department?.name ?? null,
        branchName: employee?.branch?.name ?? null,
        contractStart: contract ? dayKeyOf(contract.startDate) : null,
      },
      bonuses:
        bonuses?.map((bonus) => ({
          id: bonus.id,
          date: dayKeyOf(bonus.payoutDate),
          amount: Number(bonus.amount),
          notes: bonus.notes ?? null,
        })) ?? null,
    };
  }

  /** كشف ما يستحقه الموظف لو سُوّي رصيده كاملاً في يوم (بلا حفظ) */
  async previewStatement(
    employeeId: string,
    tenantId: string,
    user: CurrentUserData,
    date?: string,
  ) {
    assertEmployeeInTeam(employeeId, 'الموظف غير موجود');
    const day = await this.settlementDayOf(tenantId, date);
    const [contract, salary] = await Promise.all([
      this.contractsService.getByEmployeeId(employeeId, tenantId),
      this.salariesService.findByEmployee(employeeId, tenantId),
    ]);
    if (!contract) throw new NotFoundException('لا يوجد عقد نشط لهذا الموظف');
    if (!salary)
      throw new NotFoundException('لم يُعثر على راتب مسجّل لهذا الموظف');
    const standing = await this.accrualService.standing(
      contract,
      new Date(day),
    );
    const full = await this.accrualService.fullBalance(contract, standing);
    const decimals = await moneyDecimalsOf(this.dataSource.manager, tenantId);
    const pay = this.payPeriodsOf(full, full.availableDays, decimals);
    return {
      ...(await this.statementHeader(
        contract,
        { employeeId, tenantId },
        day,
        user,
      )),
      settlementDate: day,
      settlement: null,
      statement: await this.statementData(this.dataSource.manager, contract, {
        from: full.from,
        until: dayKeyOf(standing.accruedUntil),
        years: statementYears(full, full.availableDays, decimals, true),
        totalDays: full.availableDays.toNumber(),
        totalAmount: pay.amount,
      }),
    };
  }

  /** كشف تسوية مؤكدة كما حُفظ يومها؛ والأقدم من الكشف بفترات راتبها وحدها */
  async statementOf(id: string, tenantId: string, user: CurrentUserData) {
    const settlement = await this.repo
      .createQueryBuilder('s')
      .addSelect('s.statement')
      .where('s.id = :id AND s.tenantId = :tenantId', { id, tenantId })
      .getOne();
    if (!settlement) throw new NotFoundException('التسوية غير موجودة');
    assertEmployeeInTeam(settlement.employeeId, 'التسوية غير موجودة');
    const contract = await this.contractsService.getByEmployeeId(
      settlement.employeeId,
      tenantId,
    );
    // حُذف الموظف وعقده بعدها: كشف ما صُرف له يبقى مقروءاً
    const day = dayKeyOf(settlement.settlementDate);
    await attachPaidPayrolls(this.dataSource.manager, tenantId, [settlement]);
    return {
      ...(await this.statementHeader(contract, settlement, day, user)),
      settlementDate: day,
      settlement: {
        id: settlement.id,
        settlementType: settlement.settlementType,
        isDisbursed: settlement.isDisbursed,
        disbursedAt: settlement.disbursedAt ?? null,
        paidPayroll: settlement.paidPayroll ?? null,
        notes: settlement.notes ?? null,
      },
      statement:
        settlement.statement ??
        (await this.statementData(this.dataSource.manager, contract, {
          from:
            settlement.paidFrom ??
            (contract ? dayKeyOf(contract.startDate) : day),
          until: settlement.paidUntil ?? day,
          years: this.oldStatementYears(settlement),
          totalDays: settlement.unusedLeaveDays,
          totalAmount: Number(settlement.totalAmount),
        })),
    };
  }

  /** تسوية قبل حفظ الكشف: فترة راتب لكل سطر، بلا تفصيل سنوات */
  private oldStatementYears(settlement: Settlement): StatementYear[] {
    return (settlement.payPeriods ?? []).map((period) => ({
      year: null,
      from: period.from,
      to: period.to,
      earnedDays: period.days,
      usedDays: 0,
      settledDays: 0,
      days: period.days,
      amount: period.amount,
      lines: [],
    }));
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
      // الرصيد كاملاً بقطعه: منه تُسعَّر الكاملة والجزئية (الأقدم يخرج أولاً)
      const full = await this.accrualService.fullBalance(
        contract,
        standing,
        queryRunner.manager,
      );
      // ما يُعرض هو ما يُدفع: نفس الأيام بكسورها، بلا تقريب ليوم كامل
      const availableDays = isFull
        ? full.availableDays
        : leaveDays(accrual.availableDays);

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
            `عدد الأيام المطلوب صرفها (${requested.toString()}) يتجاوز الرصيد المتاح (${availableDays.toString()} يوم)`,
          );
        }
        daysToDeduct = requested;
      }

      const paidDays = daysToDeduct.toNumber();
      const decimals = await moneyDecimalsOf(queryRunner.manager, tenantId);
      // كل يوم براتب الفترة التي اكتُسب فيها (سجل الراتب)
      const pay = this.payPeriodsOf(full, daysToDeduct, decimals);
      const totalAmount = pay.amount;

      const paidFrom = isFull ? full.from : dayKeyOf(accrualStartDate);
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
        balance.consumedDays = daysToDeduct
          .plus(balance.consumedDays)
          .toNumber();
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
        unusedLeaveDays: paidDays,
        dailyRate: roundMoney(
          new Decimal(totalAmount).dividedBy(daysToDeduct),
          Math.max(decimals, 3),
        ),
        totalAmount,
        payPeriods: pay.periods,
        statement: await this.statementData(queryRunner.manager, contract, {
          from: isFull ? full.from : paidFrom,
          until: isFull ? paidUntil : dayKeyOf(accruedUntil),
          years: statementYears(full, daysToDeduct, decimals, isFull),
          totalDays: paidDays,
          totalAmount,
        }),
        notes:
          dto.notes ??
          (isFull
            ? 'تسوية كاملة بدل الاجازة'
            : `تسوية جزئية (${paidDays} يوم)`),
        // ✅ الصرف يكون افتراضياً غير مفعل عند الإنشاء
        isDisbursed: false,
        payoutMethod: dto.payoutMethod ?? PayoutMethod.PAYROLL,
        payoutPaymentMethod: dto.payoutPaymentMethod ?? null,
        payoutDate: dto.payoutDate?.slice(0, 10) ?? null,
      });
      // تسوية بتاريخ شهر صُرف مسيره (نهاية عقد سابقة مثلاً): تدخل المسير التالي
      settlement.carriedTo = await carriedToOf(
        queryRunner.manager,
        settlement,
        settlementDate,
      );
      const saved = await queryRunner.manager.save(Settlement, settlement);

      const remainingAfter = Decimal.max(availableDays.minus(daysToDeduct), 0);

      await queryRunner.manager.save(LeaveBalanceHistory, {
        employeeId: dto.employeeId,
        tenantId,
        action: LeaveBalanceAction.SETTLEMENT,
        daysChange: -paidDays,
        balanceAfter: parseFloat(remainingAfter.toFixed(3)),
        referenceId: saved.id,
        cycleYear: settlementYear,
        notes: `تسوية ${
          isFull ? 'كاملة' : 'جزئية'
        } بتاريخ ${dto.settlementDate} — ${paidDays} يوم بقيمة ${totalAmount}`,
      });

      await queryRunner.commitTransaction();
      this.events.emit('settlement.confirmed', {
        tenantId,
        settlementId: saved.id,
        employeeId: saved.employeeId,
        days: paidDays,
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
    const saved = await payDirectly(this.repo.manager, Settlement, settlement, {
      isDisbursed: true,
      disbursedById: actorUserId ?? undefined,
      disbursedAt: at,
    });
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
    assertEmployeeInTeam(settlement.employeeId, 'التسوية غير موجودة');
    if (settlement.isDisbursed) {
      throw new BadRequestException('هذه التسوية مصروفة مسبقاً');
    }

    // ✅ منع الصرف الاستثنائي لتسوية سبق ودخلت ضمن مسير رواتب تم صرفه
    // بالفعل — عندها تكون قد صُرفت ماليًا مسبقاً عبر المسير نفسه
    if (settlement.paidPayrollId) {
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
    restrictToScopedEmployeeRows(qb, 'employee');

    const rows = await qb.orderBy('s.createdAt', 'DESC').getMany();
    await attachPayoutStatus(this.repo.manager, tenantId, rows);
    return attachDeletedEmployees(this.repo.manager, tenantId, rows);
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
