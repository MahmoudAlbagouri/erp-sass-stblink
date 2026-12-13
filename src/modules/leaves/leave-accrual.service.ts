import { Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { EntityManager, IsNull, Not, Repository } from 'typeorm';
import Decimal from 'decimal.js';
import { subDays } from 'date-fns';
import { Contract } from '../contracts/entities/contract.entity';
import { coveredUntil } from '../contracts/utils/contract-dates.util';
import {
  Settlement,
  SettlementType,
} from '../settlements/entities/settlement.entity';
import { LeaveBalance } from './entities/leave-balance.entity';
import {
  LeaveRequest,
  LeaveStatus,
  LeaveType,
} from './entities/leave-request.entity';
import { DateUtils, dayKeyOf } from '../../common/utils/date.utils';
import { LeavePolicyService } from './config/leave-policy.config';

export interface AccrualParams {
  employeeId: string;
  tenantId: string;
  accrualStartDate: Date | string;
  asOfDate: Date | string;
  annualLeaveDays: number;
  carriedOverDays?: number;
  consumedDaysFromBalance?: number; // ✅ إضافة جديدة لحساب التسويات
  /** إغلاق دورة: ما يبدأ من الإجازات بعدها يُخصم من الدورة التالية لا منها */
  consumedBefore?: Date | string;
}

export interface AccrualResult {
  serviceDays: number;
  unpaidDays: number;
  netServiceDays: number;
  dailyAccrualRate: Decimal;
  earnedDays: Decimal;
  consumedAnnualDays: number;
  carriedOverDays: Decimal;
  availableDays: Decimal;
}

/** رصيد موظف حتى يوم: الدورة المفتوحة، وما حُسب منها، وهل أوقفته نهاية العقد */
export interface LeaveStanding {
  /** صف الدورة المفتوحة (غير محفوظ إن لم يكن للموظف صف بعد) */
  balance: LeaveBalance;
  accrualStartDate: Date | string;
  /** آخر يوم حُسب: اليوم المطلوب، أو نهاية العقد إن سبقته */
  accruedUntil: Date;
  contractEnded: boolean;
  accrual: AccrualResult;
}

/** رصيد التسوية الكاملة، وكيف وصل إليه */
export interface FullLeaveBalance {
  /** بداية الخدمة، أو آخر يوم دفعته تسوية كاملة */
  from: string;
  serviceDays: number;
  unpaidDays: number;
  /** سقف السنة الذي حُسبت به المدة (null = تغيّر خلالها) */
  annualLeaveDays: number | null;
  earnedDays: Decimal;
  /** محجوز من التسوية السابقة لإجازات اعتُمدت قبلها */
  carriedOverDays: Decimal;
  usedDays: number;
  settledDays: number;
  availableDays: Decimal;
  /** ما يزيد على الرصيد المتاح: فوق حد الترحيل، لا يُطلب إجازةً ويُصرف هنا */
  heldDays: Decimal;
}

/** فرق تقريب المرحَّل عند الذكرى (3 خانات) ليس رصيداً */
const ROUNDING_SLACK = new Decimal('0.01');

@Injectable()
export class LeaveAccrualService {
  constructor(
    @InjectRepository(LeaveRequest)
    private readonly leaveRepo: Repository<LeaveRequest>,
    private readonly dateUtils: DateUtils,
    private readonly policyService: LeavePolicyService,
  ) {}

  /**
   * دورة الاستحقاق المفتوحة: الأحدث بداية. لا ترتبط بالسنة الميلادية — تبقى
   * مفتوحة حتى ذكرى التعيين (الترحيل) أو تسوية كاملة، فأول يناير لا يعيد العدّ
   * من بداية العقد ولا ينسى ما سُوّي.
   */
  async openCycle(
    contract: Contract,
    manager: EntityManager = this.leaveRepo.manager,
    lock = false,
  ): Promise<LeaveBalance> {
    const { employeeId, tenantId } = contract;
    const open = await manager.findOne(LeaveBalance, {
      where: { employeeId, tenantId },
      order: {
        accrualStartDate: { direction: 'DESC', nulls: 'LAST' },
        year: 'ASC',
      },
      ...(lock ? { lock: { mode: 'pessimistic_write' as const } } : {}),
    });
    return (
      open ??
      manager.create(LeaveBalance, {
        employeeId,
        tenantId,
        year: new Date(contract.startDate).getFullYear(),
        totalAllowance: contract.annualLeaveDays,
        consumedDays: 0,
        carriedOverDays: 0,
        accrualStartDate: contract.startDate,
      })
    );
  }

  /**
   * رصيد الموظف حتى يوم — الحساب الوحيد لكل من يعرضه أو يخصم منه (الطلب،
   * الملخص، الملف الشخصي، التسوية). يقف عند نهاية العقد، وتجديده يكمله.
   */
  async standing(
    contract: Contract,
    asOf: Date | string,
    options: { manager?: EntityManager; lock?: boolean } = {},
  ): Promise<LeaveStanding> {
    const balance = await this.openCycle(
      contract,
      options.manager,
      options.lock,
    );
    const accrualStartDate = balance.accrualStartDate ?? contract.startDate;
    const { until, ended } = coveredUntil(contract.endDate, asOf);
    const accrual = await this.calculateAccrual({
      employeeId: contract.employeeId,
      tenantId: contract.tenantId,
      accrualStartDate,
      asOfDate: until,
      annualLeaveDays: balance.totalAllowance,
      carriedOverDays: balance.carriedOverDays,
      consumedDaysFromBalance: balance.consumedDays,
    });
    return {
      balance,
      accrualStartDate,
      accruedUntil: until,
      contractEnded: ended,
      accrual,
    };
  }

  /**
   * رصيد التسوية الكاملة: كل ما استُحق منذ بداية الخدمة — أو منذ آخر تسوية
   * كاملة — ولم يؤخذ إجازةً ولا دُفع. حد الترحيل ينظم ما يُطلب إجازةً ولا يُسقط حق
   * الموظف في أيامه، فلا يُطبَّق هنا. ولا يقل عن الرصيد المتاح: ما أخذه زيادةً في
   * دورة أُغلقت لم يُرحَّل عليه.
   */
  async fullBalance(
    contract: Contract,
    { balance, accrual, accrualStartDate, accruedUntil }: LeaveStanding,
    manager: EntityManager = this.leaveRepo.manager,
  ): Promise<FullLeaveBalance> {
    const { employeeId, tenantId } = contract;
    const settlements = await manager.find(Settlement, {
      where: { employeeId, tenantId },
      order: { createdAt: 'DESC' },
    });
    const paid = settlements.find(
      (s) => s.settlementType === SettlementType.FULL,
    );
    const settledDays = (
      paid ? settlements.slice(0, settlements.indexOf(paid)) : settlements
    ).reduce((total, s) => total + s.unusedLeaveDays, 0);
    const reserved = new Decimal(paid?.reservedLeaveDays ?? 0);

    const start = dayKeyOf(contract.startDate);
    const from =
      paid?.paidUntil && paid.paidUntil > start ? paid.paidUntil : start;
    const until = dayKeyOf(accruedUntil);
    const cycles = await manager.find(LeaveBalance, {
      where: { employeeId, tenantId, accrualStartDate: Not(IsNull()) },
      order: { accrualStartDate: 'ASC', year: 'DESC' },
    });
    const spans = this.allowanceSpans(
      cycles,
      from,
      until,
      balance.totalAllowance,
    );

    let serviceDays = 0;
    let unpaidDays = 0;
    let earnedDays = new Decimal(0);
    for (const [i, span] of spans.entries()) {
      const next = spans[i + 1]?.from;
      const days = this.dateUtils.calculateDurationDays(
        span.from,
        next ?? until,
        false,
      );
      const unpaid = await this.getUnpaidDaysInPeriod(
        employeeId,
        tenantId,
        span.from,
        next ? subDays(new Date(`${next}T00:00:00`), 1) : until,
      );
      serviceDays += days;
      unpaidDays += unpaid;
      earnedDays = earnedDays.plus(
        this.dailyAccrualRate(span.allowance).times(Math.max(days - unpaid, 0)),
      );
    }
    const usedDays = await this.getConsumedAnnualDaysInPeriod(
      employeeId,
      tenantId,
      from,
    );
    const availableDays = Decimal.max(
      reserved.plus(earnedDays).minus(usedDays).minus(settledDays),
      0,
    );

    if (availableDays.plus(ROUNDING_SLACK).lt(accrual.availableDays)) {
      return {
        from: dayKeyOf(accrualStartDate),
        serviceDays: accrual.serviceDays,
        unpaidDays: accrual.unpaidDays,
        annualLeaveDays: balance.totalAllowance,
        earnedDays: accrual.earnedDays,
        carriedOverDays: accrual.carriedOverDays,
        usedDays: accrual.consumedAnnualDays,
        settledDays: balance.consumedDays,
        availableDays: accrual.availableDays,
        heldDays: new Decimal(0),
      };
    }
    const held = availableDays.minus(accrual.availableDays);
    return {
      from,
      serviceDays,
      unpaidDays,
      annualLeaveDays: spans.length === 1 ? spans[0].allowance : null,
      earnedDays,
      carriedOverDays: reserved,
      usedDays,
      settledDays,
      availableDays,
      heldDays: held.gt(ROUNDING_SLACK) ? held : new Decimal(0),
    };
  }

  /** المدة مقسومة حيث تغيّر سقف السنة: كل دورة بالسقف الذي جرت به */
  private allowanceSpans(
    cycles: LeaveBalance[],
    from: string,
    until: string,
    fallback: number,
  ): { from: string; allowance: number }[] {
    const spans = [{ from, allowance: cycles[0]?.totalAllowance ?? fallback }];
    for (const { accrualStartDate, totalAllowance } of cycles) {
      const start = dayKeyOf(accrualStartDate!);
      const current = spans[spans.length - 1];
      if (start <= current.from) current.allowance = totalAllowance;
      else if (start >= until) break;
      else if (totalAllowance !== current.allowance)
        spans.push({ from: start, allowance: totalAllowance });
    }
    return spans;
  }

  dailyAccrualRate(annualLeaveDays: number): Decimal {
    return new Decimal(annualLeaveDays).dividedBy(365);
  }

  /**
   * أيام Unpaid تُقصّ (clip) على asOfDate عن قصد:
   * "مدة الخدمة" مفهوم زمني، فلا معنى لخصم أيام غياب لم تُعَش بعد.
   */
  async getUnpaidDaysInPeriod(
    employeeId: string,
    tenantId: string,
    from: Date | string,
    to: Date | string,
  ): Promise<number> {
    const toDate = dayKeyOf(to);
    const fromDate = dayKeyOf(from);

    const leaves = await this.leaveRepo
      .createQueryBuilder('l')
      .select(['l.startDate', 'l.endDate'])
      .where('l.employeeId = :employeeId', { employeeId })
      .andWhere('l.tenantId = :tenantId', { tenantId })
      .andWhere('l.type = :type', { type: LeaveType.UNPAID })
      .andWhere('l.status = :status', { status: LeaveStatus.APPROVED })
      .andWhere('l.startDate <= :toDate', { toDate })
      .andWhere('l.endDate >= :fromDate', { fromDate })
      .getMany();

    return leaves.reduce((total, leave) => {
      return (
        total +
        this.dateUtils.clipDaysToPeriod(
          leave.startDate,
          leave.endDate,
          from,
          to,
        )
      );
    }, 0);
  }

  /**
   * الإجازة السنوية (Annual) هي "استهلاك رصيد" وليست مفهوماً زمنياً،
   * فتُخصم بالكامل فور الموافقة عليها بصرف النظر عن asOfDate.
   */
  async getConsumedAnnualDaysInPeriod(
    employeeId: string,
    tenantId: string,
    accrualStartDate: Date | string,
    before?: Date | string,
  ): Promise<number> {
    const fromDate = dayKeyOf(accrualStartDate);

    const query = this.leaveRepo
      .createQueryBuilder('l')
      .select(['l.startDate', 'l.endDate'])
      .where('l.employeeId = :employeeId', { employeeId })
      .andWhere('l.tenantId = :tenantId', { tenantId })
      .andWhere('l.type = :type', { type: LeaveType.ANNUAL })
      .andWhere('l.status = :status', { status: LeaveStatus.APPROVED })
      .andWhere('l.startDate >= :fromDate', { fromDate });
    if (before) {
      query.andWhere('l.startDate < :before', { before: dayKeyOf(before) });
    }
    const leaves = await query.getMany();

    return leaves.reduce((total, leave) => {
      return (
        total +
        this.dateUtils.calculateDurationDays(
          leave.startDate,
          leave.endDate,
          true,
        )
      );
    }, 0);
  }

  async calculateAccrual(params: AccrualParams): Promise<AccrualResult> {
    const {
      employeeId,
      tenantId,
      accrualStartDate,
      asOfDate,
      annualLeaveDays,
      carriedOverDays = 0,
      consumedDaysFromBalance = 0, // ✅ القيمة الافتراضية صفر
      consumedBefore,
    } = params;

    const serviceDays = this.dateUtils.calculateDurationDays(
      accrualStartDate,
      asOfDate,
      false,
    );

    const [unpaidDays, consumedAnnualDays] = await Promise.all([
      this.getUnpaidDaysInPeriod(
        employeeId,
        tenantId,
        accrualStartDate,
        asOfDate,
      ),
      this.getConsumedAnnualDaysInPeriod(
        employeeId,
        tenantId,
        accrualStartDate,
        consumedBefore,
      ),
    ]);

    const netServiceDays = Math.max(serviceDays - unpaidDays, 0);
    const dailyAccrualRate = this.dailyAccrualRate(annualLeaveDays);
    const earnedDays = dailyAccrualRate.times(netServiceDays);
    const carried = new Decimal(carriedOverDays);

    // ✅ طرح أيام التسوية (consumedDays) من الرصيد المتاح
    const availableDays = carried
      .plus(earnedDays)
      .minus(consumedAnnualDays)
      .minus(consumedDaysFromBalance);

    return {
      serviceDays,
      unpaidDays,
      netServiceDays,
      dailyAccrualRate,
      earnedDays,
      consumedAnnualDays,
      carriedOverDays: carried,
      availableDays: Decimal.max(availableDays, 0), // التأكد من عدم وجود رصيد سالب
    };
  }

  /**
   * سياسة "الحد الائتماني القابل للإعداد" (Configurable Credit Limit).
   */
  getAllowedRequestLimit(
    accrual: AccrualResult,
    annualLeaveDays: number,
  ): Decimal {
    const policy = this.policyService.get();

    const extraCredit =
      policy.creditLimitMode === 'FIXED_DAYS'
        ? new Decimal(policy.creditLimitFixedDays)
        : new Decimal(annualLeaveDays).times(policy.creditLimitPercent);

    return Decimal.max(accrual.availableDays.plus(extraCredit), 0);
  }
}
