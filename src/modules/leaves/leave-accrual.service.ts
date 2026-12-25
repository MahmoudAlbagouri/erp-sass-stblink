import { Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import {
  EntityManager,
  In,
  IsNull,
  MoreThanOrEqual,
  Not,
  Repository,
} from 'typeorm';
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
import { ANNUAL_BALANCE_KINDS, getLabor } from '../../common/constants/labor';
import { serviceYearOf } from './leave-plan';
import { salaryPeriodsOf, type SalaryPeriod } from '../salaries/salary-history';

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

/**
 * قطعة من الرصيد: أيام اكتُسبت في مدة واحدة براتب واحد، وما بقي منها. الإجازة
 * والصرف يخرجان من الأقدم أولاً، فالباقي أحدث الأيام، وكل يوم يُدفع براتبه.
 */
export interface LeavePiece {
  /** رقم سنة الخدمة، أو null لمحجوز التسوية السابقة وفرق الدورة */
  year: number | null;
  from: string;
  to: string;
  earned: Decimal;
  remaining: Decimal;
  /** الراتب الإجمالي الشهري الذي اكتُسبت به (سجل الراتب) */
  monthly: Decimal;
}

/** أيام فترة راتب في دفعة، ومبلغها (غير مقرَّب) */
export interface LeavePayPeriod {
  from: string;
  to: string;
  monthly: Decimal;
  days: Decimal;
  amount: Decimal;
}

/** سنة خدمة: ما اكتُسب فيها وما خرج منها. الأيام بثلاث خانات فمجموعها هو الرصيد */
export interface LeaveYear {
  /** رقمها منذ التعيين (1 = أول سنة) */
  year: number;
  from: string;
  /** آخر يوم فيها، أو آخر يوم محسوب في السنة الجارية */
  to: string;
  serviceDays: number;
  unpaidDays: number;
  /** سقف السنة الذي جرت به */
  allowance: number;
  earnedDays: number;
  usedDays: number;
  settledDays: number;
  remainingDays: number;
}

/** رصيد الموظف كاملاً، سنةً سنة: ما يُدفع في التسوية الكاملة */
export interface FullLeaveBalance {
  /** بداية الخدمة، أو آخر يوم دفعته تسوية كاملة */
  from: string;
  /** سبقته تسوية كاملة دفعت ما قبل هذا اليوم */
  paidUntil: string | null;
  years: LeaveYear[];
  earnedDays: Decimal;
  /** محجوز من التسوية السابقة لإجازات اعتُمدت قبلها */
  reservedDays: Decimal;
  usedDays: number;
  settledDays: Decimal;
  /** أخذه زيادةً في دورة أُغلقت فلم يُرحَّل عليه */
  adjustmentDays: Decimal;
  /** مجموع ما سبق (سالب: أخذ أكثر مما استحق حتى اليوم) */
  totalDays: Decimal;
  /** ما يُدفع: المجموع، ولا يقل عن صفر */
  availableDays: Decimal;
  /** ما يزيد على الرصيد المتاح: فوق حد الترحيل، لا يُطلب إجازةً ويُصرف هنا */
  heldDays: Decimal;
  /** الرصيد قطعاً من الأقدم، كل قطعة براتبها: منها يُسعَّر الصرف */
  pieces: LeavePiece[];
}

const ZERO = new Decimal(0);

/** الراتب الساري في يوم من فترات الراتب (الأولى تغطي ما قبلها) */
const monthlyAt = (periods: SalaryPeriod[], day: string): Decimal =>
  (periods.findLast((period) => period.from <= day) ?? periods[0])?.monthly ??
  ZERO;

/**
 * يسعّر أقدم `days` من الرصيد الباقي (الأقدم يخرج أولاً): كل يوم بالراتب الذي
 * اكتُسب به ÷ 30، مجمّعة فترةً فترة. التسوية الكاملة تسعّر الرصيد كله.
 */
export function priceLeaveDays(
  pieces: LeavePiece[],
  days: Decimal.Value,
): LeavePayPeriod[] {
  const periods: LeavePayPeriod[] = [];
  let left = new Decimal(days);
  const add = (piece: LeavePiece, take: Decimal) => {
    const last = periods[periods.length - 1];
    const amount = take.times(piece.monthly).dividedBy(30);
    if (last?.monthly.eq(piece.monthly)) {
      last.to = piece.to;
      last.days = last.days.plus(take);
      last.amount = last.amount.plus(amount);
    } else {
      periods.push({
        from: piece.from,
        to: piece.to,
        monthly: piece.monthly,
        days: take,
        amount,
      });
    }
    left = left.minus(take);
  };
  for (const piece of pieces) {
    if (left.lte(0)) break;
    if (piece.remaining.gt(0)) add(piece, Decimal.min(left, piece.remaining));
  }
  const newest = pieces.findLast((piece) => piece.remaining.gt(0));
  if (left.gt(0) && newest) add(newest, left);
  return periods;
}

/** قيمة الباقي من كل سنة خدمة (غير مقرَّبة) */
export function leaveValueByYear(pieces: LeavePiece[]): Map<number, Decimal> {
  const values = new Map<number, Decimal>();
  for (const piece of pieces) {
    if (piece.year === null) continue;
    values.set(
      piece.year,
      (values.get(piece.year) ?? ZERO).plus(
        piece.remaining.times(piece.monthly).dividedBy(30),
      ),
    );
  }
  return values;
}

/** أيام الرصيد تُعرض وتُدفع بثلاث خانات */
export const leaveDays = (days: Decimal.Value): Decimal =>
  new Decimal(days).toDecimalPlaces(3);

/** الرصيد الكامل كما يخرج في الردود */
export const fullBalanceView = (full: FullLeaveBalance) => ({
  from: full.from,
  paidUntil: full.paidUntil,
  years: full.years,
  earnedDays: full.earnedDays.toNumber(),
  reservedDays: full.reservedDays.toNumber(),
  usedDays: full.usedDays,
  settledDays: full.settledDays.toNumber(),
  adjustmentDays: full.adjustmentDays.toNumber(),
  totalDays: full.totalDays.toNumber(),
  days: full.availableDays.toNumber(),
});
export type FullLeaveBalanceView = ReturnType<typeof fullBalanceView>;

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
   * رصيد الموظف كاملاً: كل ما استُحق منذ بداية الخدمة — أو منذ آخر تسوية كاملة —
   * ولم يؤخذ إجازةً ولا دُفع، سنةً سنة. حد الترحيل ينظم ما يُطلب إجازةً ولا يُسقط
   * حق الموظف في أيامه، فلا يُطبَّق هنا. ولا يقل عن الرصيد المتاح: ما أخذه زيادةً
   * في دورة أُغلقت لم يُرحَّل عليه.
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
    const partial = paid
      ? settlements.slice(0, settlements.indexOf(paid))
      : settlements;
    const start = dayKeyOf(contract.startDate);
    const paidUntil =
      paid?.paidUntil && paid.paidUntil > start ? paid.paidUntil : null;
    const from = paidUntil ?? start;
    const until = dayKeyOf(accruedUntil);

    const cycles = await manager.find(LeaveBalance, {
      where: { employeeId, tenantId, accrualStartDate: Not(IsNull()) },
      order: { accrualStartDate: 'ASC', year: 'DESC' },
    });
    const leaves = await this.leaveRepo.find({
      select: {
        id: true,
        type: true,
        startDate: true,
        endDate: true,
        days: true,
      },
      where: {
        employeeId,
        tenantId,
        type: In([...ANNUAL_BALANCE_KINDS, LeaveType.UNPAID]),
        status: LeaveStatus.APPROVED,
        endDate: MoreThanOrEqual(new Date(`${from}T00:00:00`)),
      },
    });
    const salary = await salaryPeriodsOf(manager, employeeId, tenantId);
    const { years, pieces } = this.serviceYears(
      start,
      from,
      until,
      this.allowanceSpans(cycles, from, until, balance.totalAllowance),
      leaves.filter((l) => l.type === LeaveType.UNPAID),
      salary,
    );
    // محجوز التسوية السابقة أقدم الأيام: إجازاته المعتمدة تخرج منه أولاً
    const reservedDays = new Decimal(paid?.reservedLeaveDays ?? 0);
    const before = this.dayBefore(from);
    const reserved: LeavePiece = {
      year: null,
      from: before,
      to: before,
      earned: reservedDays,
      remaining: reservedDays,
      monthly: monthlyAt(salary, before),
    };
    this.consumeOldestFirst(
      [reserved, ...pieces],
      years,
      [
        ...leaves
          .filter(
            (l) =>
              ANNUAL_BALANCE_KINDS.includes(l.type) &&
              dayKeyOf(l.startDate) >= from,
          )
          .map((l) => ({
            day: dayKeyOf(l.startDate),
            days: new Decimal(l.days),
            settled: false,
          })),
        ...partial.map((s) => ({
          day: dayKeyOf(s.settlementDate),
          days: new Decimal(s.unusedLeaveDays),
          settled: true,
        })),
      ].sort((a, b) => a.day.localeCompare(b.day)),
    );
    for (const year of years) {
      year.remainingDays = new Decimal(year.earnedDays)
        .minus(year.usedDays)
        .minus(year.settledDays)
        .toNumber();
    }

    const sum = (of: (year: LeaveYear) => number): Decimal =>
      years.reduce((total, year) => total.plus(of(year)), new Decimal(0));
    const net = sum((y) => y.remainingDays).plus(reserved.remaining);
    // الدورة المفتوحة بلا تقريبها لصفر: دَينه فيها باقٍ عليه، ودَين ما قبلها لا
    const cycle = accrual.carriedOverDays
      .plus(accrual.earnedDays)
      .minus(accrual.consumedAnnualDays)
      .minus(balance.consumedDays);
    const adjustmentDays =
      until >= dayKeyOf(accrualStartDate) && net.plus(ROUNDING_SLACK).lt(cycle)
        ? leaveDays(cycle.minus(net))
        : new Decimal(0);
    const totalDays = net.plus(adjustmentDays);
    const availableDays = Decimal.max(totalDays, 0);
    const held = leaveDays(availableDays.minus(accrual.availableDays));
    // فرق الدورة من الدورة المفتوحة: أحدث الأيام، براتب آخر يوم
    const adjustment: LeavePiece = {
      year: null,
      from: until,
      to: until,
      earned: adjustmentDays,
      remaining: adjustmentDays,
      monthly: monthlyAt(salary, until),
    };
    return {
      from,
      paidUntil,
      years,
      earnedDays: sum((y) => y.earnedDays),
      reservedDays: reserved.remaining,
      usedDays: sum((y) => y.usedDays).toNumber(),
      settledDays: sum((y) => y.settledDays),
      adjustmentDays,
      totalDays,
      availableDays,
      heldDays: held.gt(ROUNDING_SLACK) ? held : new Decimal(0),
      pieces: [reserved, ...pieces, adjustment].filter(
        (piece) => piece.year !== null || !piece.remaining.isZero(),
      ),
    };
  }

  /**
   * الإجازات والتسويات الجزئية بترتيب تاريخها، كلٌّ يخرج من أقدم أيام باقية؛ وما
   * زاد على الرصيد كله يُخصم من أحدث قطعة (يأخذ مقدّماً).
   */
  private consumeOldestFirst(
    pool: LeavePiece[],
    years: LeaveYear[],
    events: { day: string; days: Decimal; settled: boolean }[],
  ): void {
    const yearOf = new Map(years.map((year) => [year.year, year]));
    for (const event of events) {
      let left = event.days;
      const take = (piece: LeavePiece, days: Decimal) => {
        piece.remaining = piece.remaining.minus(days);
        left = left.minus(days);
        const year = piece.year === null ? undefined : yearOf.get(piece.year);
        if (!year) return;
        if (event.settled) {
          year.settledDays = leaveDays(
            new Decimal(year.settledDays).plus(days),
          ).toNumber();
        } else {
          year.usedDays = leaveDays(
            new Decimal(year.usedDays).plus(days),
          ).toNumber();
        }
      };
      for (const piece of pool) {
        if (left.lte(0)) break;
        if (piece.remaining.gt(0))
          take(piece, Decimal.min(left, piece.remaining));
      }
      if (left.gt(0)) take(pool[pool.length - 1], left);
    }
  }

  /**
   * المدة سنوات خدمة (من ذكرى التعيين لذكراه)، وما اكتُسب في كل منها — مقطّعة
   * حيث تغيّر سقف السنة أو الراتب، فلكل قطعة راتبها.
   */
  private serviceYears(
    start: string,
    from: string,
    until: string,
    spans: { from: string; allowance: number }[],
    unpaid: Pick<LeaveRequest, 'startDate' | 'endDate'>[],
    salary: SalaryPeriod[],
  ): { years: LeaveYear[]; pieces: LeavePiece[] } {
    const anniversaries: string[] = [];
    for (let year = Number(start.slice(0, 4)) + 1; ; year++) {
      const day = dayKeyOf(this.dateUtils.anniversaryForYear(start, year));
      if (day >= until) break;
      anniversaries.push(day);
    }
    const raises = salary
      .map((period) => period.from)
      .filter((day) => day > from && day < until);
    const cuts = [
      ...new Set([
        from,
        ...anniversaries,
        ...spans.map((s) => s.from),
        ...raises,
      ]),
    ]
      .filter((day) => day >= from)
      .sort();

    const years: LeaveYear[] = [];
    const pieces: LeavePiece[] = [];
    for (const [i, cut] of cuts.entries()) {
      const next = cuts[i + 1];
      const last = next ? this.dayBefore(next) : until;
      const { allowance } = spans.findLast((s) => s.from <= cut) ?? spans[0];
      const serviceDays = this.dateUtils.calculateDurationDays(
        cut,
        next ?? until,
        false,
      );
      const unpaidDays = unpaid.reduce(
        (total, l) =>
          total +
          this.dateUtils.clipDaysToPeriod(l.startDate, l.endDate, cut, last),
        0,
      );
      if (!years.length || anniversaries.includes(cut)) {
        years.push({
          year: anniversaries.filter((day) => day <= cut).length + 1,
          from: cut,
          to: last,
          serviceDays: 0,
          unpaidDays: 0,
          allowance,
          earnedDays: 0,
          usedDays: 0,
          settledDays: 0,
          remainingDays: 0,
        });
      }
      const year = years[years.length - 1];
      year.to = last;
      year.allowance = allowance;
      year.serviceDays += serviceDays;
      year.unpaidDays += unpaidDays;
      pieces.push({
        year: year.year,
        from: cut,
        to: last,
        earned: this.dailyAccrualRate(allowance).times(
          Math.max(serviceDays - unpaidDays, 0),
        ),
        remaining: ZERO,
        monthly: monthlyAt(salary, cut),
      });
    }
    // السنة تُقرَّب مرة، وآخر قطعها يأخذ فرق التقريب: مجموع قطعها = مكتسبها
    for (const year of years) {
      const own = pieces.filter((piece) => piece.year === year.year);
      let left = leaveDays(
        own.reduce((total, piece) => total.plus(piece.earned), ZERO),
      );
      year.earnedDays = left.toNumber();
      own.forEach((piece, i) => {
        piece.earned = i === own.length - 1 ? left : leaveDays(piece.earned);
        left = left.minus(piece.earned);
        piece.remaining = piece.earned;
      });
    }
    return { years, pieces };
  }

  private dayBefore(day: string): string {
    return dayKeyOf(subDays(new Date(`${day}T00:00:00`), 1));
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

  /**
   * سقف دورة تبدأ في يوم: أيام العقد، أو زيادة قانون الدولة بمدة الخدمة إن
   * زادت عليها (السعودية: 30 يوماً بعد خمس سنوات). تُطبَّق عند فتح كل دورة.
   */
  async allowanceAt(
    contract: Contract,
    cycleStart: Date | string,
    manager: EntityManager = this.leaveRepo.manager,
  ): Promise<number> {
    const [tenant] = await manager.query<{ country: string | null }[]>(
      `SELECT "country" FROM tenants WHERE "id" = $1`,
      [contract.tenantId],
    );
    const years = Number(
      serviceYearOf(dayKeyOf(contract.startDate), dayKeyOf(cycleStart)).slice(
        1,
      ),
    );
    const step = (getLabor(tenant?.country).annualLeave.steps ?? [])
      .filter((s) => years >= s.afterYears)
      .reduce((max, s) => Math.max(max, s.days), 0);
    return Math.max(contract.annualLeaveDays, step);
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
      .select(['l.startDate', 'l.endDate', 'l.days'])
      .where('l.employeeId = :employeeId', { employeeId })
      .andWhere('l.tenantId = :tenantId', { tenantId })
      .andWhere('l.type IN (:...types)', { types: ANNUAL_BALANCE_KINDS })
      .andWhere('l.status = :status', { status: LeaveStatus.APPROVED })
      .andWhere('l.startDate >= :fromDate', { fromDate });
    if (before) {
      query.andWhere('l.startDate < :before', { before: dayKeyOf(before) });
    }
    const leaves = await query.getMany();

    // أيام الطلب المعدودة (أيام العمل، نصف يوم) كما حُسبت عند اعتماده
    return leaves
      .reduce((total, leave) => total.plus(leave.days ?? 0), new Decimal(0))
      .toNumber();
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
