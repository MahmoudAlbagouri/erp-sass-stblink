// src/modules/eos/eos.service.ts
import {
  Injectable,
  NotFoundException,
  BadRequestException,
} from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository, Between } from 'typeorm';
import {
  scopedEmployeeWhere,
  assertEmployeeInTeam,
} from '../branches/branch-scope';
import { attachDeletedEmployees } from '../employees/deleted-employees';
import Decimal from 'decimal.js';
import { moneyDecimalsOf, roundMoney } from '../../common/utils/money.util';
import {
  EndOfService,
  type EosCalculation,
  EOSReason,
} from './entities/eos.entity';
import { eosExclusion, eosOf, type EosResult } from './utils/eos-calculator';
import { getLabor } from '../../common/constants/labor';
import { HrSettingsService } from '../hr-settings/hr-settings.service';
import { groupOf } from '../hr-settings/insurance.util';
import { toDayKey } from '../attendance/attendance-days';
import { PayoutMethod } from '../../common/enums/payout.enums';
import { directPayoutAt } from '../../common/utils/payout.util';
import { DomainEvents } from '../../common/events/domain-events';
import { CreateEOSDto, PreviewEOSDto } from './dto/create-eos.dto';
import { UpdateEOSDto } from './dto/update-eos.dto';
import { Employee } from '../employees/entities/employee.entity';
import { ContractsService } from '../contracts/contracts.service';
import { ContractRenewal } from '../contracts/entities/contract-renewal.entity';
import type { Contract } from '../contracts/entities/contract.entity';
import { coveredUntil } from '../contracts/utils/contract-dates.util';
import { dayKeyOf } from '../../common/utils/date.utils';
import { SalariesService } from '../salaries/salaries.service';
import { tenantCalendarOf } from '../../common/utils/timezone.util';
import { isPaidViaDisbursedPayroll } from '../payroll/utils/disbursed-payroll.util';

export interface EosEstimate {
  /** قانون الدولة يُراكم له مكافأة على المنشأة */
  accrues: boolean;
  amount: number;
  serviceYears: number;
}

/** نهاية خدمة سابقة على العقد نفسه، وهل جُدِّد بعدها فتُحسب له ثانية */
interface PreviousEos {
  /** آخر يوم شملته آخر نهاية خدمة مسجّلة */
  endedAt: string;
  /** آخر يوم صُرف عنه (null = لم تستحق له مكافأة: مدته ما زالت له) */
  paidUntil: string | null;
  renewed: boolean;
}

/** آخر يوم شمله السجل: نهاية العقد إن سبقت تاريخ الانتهاء */
const endOf = (eos: EndOfService): string =>
  eos.calculation?.serviceUntil ?? dayKeyOf(eos.terminationDate);

@Injectable()
export class EOSService {
  constructor(
    @InjectRepository(EndOfService) private eosRepo: Repository<EndOfService>,
    @InjectRepository(Employee) private empRepo: Repository<Employee>,
    private contractsService: ContractsService,
    private salariesService: SalariesService,
    private readonly events: DomainEvents,
    private readonly hrSettings: HrSettingsService,
  ) {}

  /**
   * ما يتراكم للموظف من مكافأة نهاية الخدمة لو أنهت المنشأة خدمته اليوم بقانون
   * دولتها. `accrues` = false: قانونها لا يُراكم له مكافأة (معاش تأمينات، أو
   * تعويض فصل فقط) — فلا يُقاس عليها سقف قرض.
   */
  async estimate(
    tenantId: string,
    employeeId: string,
    asOf: Date = new Date(),
  ): Promise<EosEstimate> {
    const who = await this.profileOf(tenantId, employeeId);
    const { rule, contract, salary } = who;
    // انتقل تراكمها لصندوق (البحرين، ثم عُمان): ليست ديناً على المنشأة بعده
    const movedToFund =
      !!rule?.accruesUntil && toDayKey(asOf) > rule.accruesUntil;
    const accrues = !!rule?.accrues && !movedToFund && !eosExclusion(rule, who);
    if (!accrues || !contract || !salary) {
      return { accrues, amount: 0, serviceYears: 0 };
    }
    const start = new Date(contract.startDate);
    const previous = await this.previousOf(tenantId, contract);
    // انتهت خدمته ولم يُجدَّد عقده: لا شيء يتراكم له
    if (asOf < start || (previous && !previous.renewed)) {
      return { accrues, amount: 0, serviceYears: 0 };
    }
    const result = eosOf(rule, {
      startDate: start,
      endDate: coveredUntil(contract.endDate, asOf).until,
      reason: EOSReason.TERMINATION,
      basicSalary: salary.basicSalary,
      housingAllowance: salary.housingAllowance,
      totalSalary: salary.totalSalary,
      group: who.group,
      insured: who.insured,
      paidUntil: previous?.paidUntil ? new Date(previous.paidUntil) : null,
    });
    return {
      accrues,
      amount: roundMoney(
        result.amount,
        await moneyDecimalsOf(this.eosRepo.manager, tenantId),
      ),
      serviceYears: result.periodYears.toDecimalPlaces(3).toNumber(),
    };
  }

  /**
   * ما سُجّل للموظف من نهاية خدمة على عقده الحالي (ما قبل بدايته خدمة عقد سابق
   * أُغلقت). التجديد بعدها — أو تجديد يمتد بعد آخر يوم شملته، وإن سُجّل قبلها —
   * يفتح مدة جديدة.
   */
  private async previousOf(
    tenantId: string,
    contract: Contract,
    exceptId?: string,
  ): Promise<PreviousEos | null> {
    const records = (
      await this.eosRepo.find({
        where: { tenantId, employeeId: contract.employeeId },
        order: { terminationDate: 'DESC', createdAt: 'DESC' },
      })
    ).filter(
      (r) => r.id !== exceptId && endOf(r) > dayKeyOf(contract.startDate),
    );
    if (!records.length) return null;
    const [last] = records;
    const endedAt = endOf(last);
    const renewals = await this.eosRepo.manager.find(ContractRenewal, {
      where: { tenantId, contractId: contract.id },
    });
    const paid = records.find(
      (r) => Number(r.eosAmount) > 0 || Number(r.calculatedAmount ?? 0) > 0,
    );
    return {
      endedAt,
      paidUntil: paid ? endOf(paid) : null,
      renewed: renewals.some(
        (r) =>
          r.newEndDate > endedAt &&
          (r.createdAt > last.createdAt || r.previousEndDate >= endedAt),
      ),
    };
  }

  /** سجل بعده سجل أحدث حُسب من نهايته: تغييره أو حذفه يصرف أياماً مرتين أو يُسقطها */
  private async assertLatest(eos: EndOfService): Promise<void> {
    const records = await this.eosRepo.find({
      where: { tenantId: eos.tenantId, employeeId: eos.employeeId },
    });
    if (records.some((r) => r.id !== eos.id && endOf(r) > endOf(eos))) {
      throw new BadRequestException(
        'للموظف نهاية خدمة أحدث حُسبت من بعد هذه: احذف الأحدث أولاً',
      );
    }
  }

  /** قانون دولة الشركة في هذا الموظف: عقده وراتبه وفئته وهل تشمله التأمينات */
  private async profileOf(tenantId: string, employeeId: string) {
    const manager = this.eosRepo.manager;
    const employee = await this.empRepo.findOne({
      where: { id: employeeId, tenantId },
      select: { id: true, nationalityType: true },
    });
    const contract = await this.contractsService.getByEmployeeId(
      employeeId,
      tenantId,
    );
    const salary = await this.salariesService.findByEmployee(
      employeeId,
      tenantId,
    );
    const policy = await this.hrSettings.get(tenantId, manager);
    const group = groupOf(employee?.nationalityType);
    const labor = getLabor(policy.country);
    return {
      country: policy.country,
      rule: labor.eos,
      contract,
      salary,
      group,
      insured:
        policy.insuranceEnabled &&
        (salary?.insuranceEnrolled ?? true) &&
        !!group &&
        (policy.insuranceMode === 'custom' ||
          !!labor.insurance?.[group].length),
    };
  }

  /** حساب مكافأة قبل تسجيلها: المبلغ وكيف وصل إليه */
  async preview(tenantId: string, { eosId, ...input }: PreviewEOSDto) {
    const calculated = await this.calculate(tenantId, input, eosId);
    const { result, who } = calculated;
    const decimals = await moneyDecimalsOf(this.eosRepo.manager, tenantId);
    return {
      contractEnded: calculated.contractEnded,
      amount: roundMoney(result.amount, decimals),
      law: who.rule?.law ?? null,
      notes: [...(who.rule?.notes ?? [])],
      ...this.detailOf(who.country, calculated, decimals),
    };
  }

  /**
   * الخدمة من بداية العقد حتى تاريخ الانتهاء، ولا تتجاوز نهاية العقد: ما بعدها
   * يُحسب حين يُجدَّد. من صُرفت له نهاية خدمة ثم جُدِّد عقده تُحسب له من بعدها.
   */
  private async calculate(
    tenantId: string,
    input: { employeeId: string; terminationDate: string; reason: EOSReason },
    exceptId?: string,
  ) {
    const who = await this.profileOf(tenantId, input.employeeId);
    if (!who.contract)
      throw new BadRequestException(
        'لا يوجد عقد نشط لهذا الموظف لحساب نهاية الخدمة',
      );
    if (!who.salary) throw new BadRequestException('لا يوجد راتب مسجل للموظف');
    // الخدمة تُحسب لما انقضى: اليوم أو قبله (بتقويم الشركة)
    const { today } = await tenantCalendarOf(this.eosRepo.manager, tenantId);
    if (toDayKey(input.terminationDate) > today) {
      throw new BadRequestException(
        'تاريخ انتهاء الخدمة لا يكون في المستقبل — اختر اليوم أو تاريخاً سابقاً',
      );
    }
    const startDate = new Date(who.contract.startDate);
    const endDate = new Date(input.terminationDate);
    if (endDate < startDate) {
      throw new BadRequestException(
        'تاريخ انتهاء الخدمة لا يمكن أن يكون قبل تاريخ بداية العقد',
      );
    }
    const { until, ended } = coveredUntil(who.contract.endDate, endDate);
    const previous = await this.previousOf(tenantId, who.contract, exceptId);
    if (previous && !previous.renewed) {
      throw new BadRequestException(
        `سُجّلت نهاية خدمة هذا الموظف حتى ${previous.endedAt}. ${
          who.contract.endDate
            ? 'جدّد عقده أولاً'
            : 'عقده مفتوح بلا نهاية: عدّل بداية عقده لتاريخ عودته أولاً'
        } لتُحسب له نهاية خدمة جديدة من بعدها.`,
      );
    }
    if (previous && dayKeyOf(until) <= previous.endedAt) {
      throw new BadRequestException(
        `سُجّلت نهاية خدمة هذا الموظف حتى ${previous.endedAt}: اختر تاريخاً بعده`,
      );
    }
    const paidUntil = previous?.paidUntil ?? null;
    const result = eosOf(who.rule, {
      startDate,
      endDate: until,
      reason: input.reason,
      basicSalary: who.salary.basicSalary,
      housingAllowance: who.salary.housingAllowance,
      totalSalary: who.salary.totalSalary,
      group: who.group,
      insured: who.insured,
      paidUntil: paidUntil ? new Date(paidUntil) : null,
    });
    return {
      who,
      salary: who.salary,
      result,
      serviceFrom: paidUntil ?? dayKeyOf(startDate),
      continues: !!paidUntil,
      serviceUntil: until,
      contractEnded: ended,
    };
  }

  /** كيف حُسبت: تُحفظ مع السجل، فالقانون والراتب يتغيران بعدها */
  private detailOf(
    country: string,
    {
      result,
      serviceFrom,
      serviceUntil,
      continues,
    }: {
      result: EosResult;
      serviceFrom: string;
      serviceUntil: Date;
      continues: boolean;
    },
    decimals: number,
  ): EosCalculation {
    const gross = roundMoney(result.wage.times(result.months), decimals);
    const amounts = result.lines.map((line) =>
      roundMoney(result.wage.times(line.months), decimals),
    );
    const uncapped = result.lines.reduce(
      (total, line) => total.plus(line.months),
      new Decimal(0),
    );
    // مجموع الأسطر هو المستحق: فرق التقريب على آخرها (إلا ما قصّه السقف)
    if (amounts.length && uncapped.minus(result.months).abs().lt('0.0001')) {
      amounts[amounts.length - 1] = amounts
        .slice(0, -1)
        .reduce((left, amount) => left.minus(amount), new Decimal(gross))
        .toNumber();
    }
    return {
      country,
      serviceFrom,
      serviceUntil: dayKeyOf(serviceUntil),
      ...(continues
        ? {
            totalServiceYears: result.serviceYears
              .toDecimalPlaces(3)
              .toNumber(),
          }
        : {}),
      basis: result.basis,
      wage: roundMoney(result.wage, decimals),
      serviceYears: result.periodYears.toDecimalPlaces(3).toNumber(),
      countedYears: result.countedYears.toDecimalPlaces(3).toNumber(),
      period: result.period,
      lines: result.lines.map((line, i) => ({
        fromYear: line.fromYear,
        toYear: line.toYear,
        perYear: line.perYear,
        years: line.years.toDecimalPlaces(3).toNumber(),
        months: line.months.toDecimalPlaces(3).toNumber(),
        amount: amounts[i],
      })),
      gross,
      months: result.months.toDecimalPlaces(4).toNumber(),
      factor: result.factor.toDecimalPlaces(4).toNumber(),
      note: result.note,
    };
  }

  async create(
    dto: CreateEOSDto,
    tenantId: string,
    actorUserId?: string,
  ): Promise<EndOfService> {
    const employee = await this.empRepo.findOne({
      where: { id: dto.employeeId, tenantId },
    });
    if (!employee)
      throw new NotFoundException('الموظف غير موجود أو لا ينتمي لشركتك');

    // المكافأة بقانون دولة الشركة: شرائحه وأساس أجره وسقفه وأثر السبب. وموظف
    // سُجّلت له نهاية خدمة لا تُسجَّل له ثانية إلا بعد تجديد عقده، ومن بعدها
    const calculation = await this.calculate(tenantId, dto);
    const { who, salary, result } = calculation;
    const terminationDate = new Date(dto.terminationDate);
    const payoutDate = new Date(dto.payoutDate);
    if (payoutDate < terminationDate) {
      throw new BadRequestException(
        'تاريخ صرف المكافأة لا يمكن أن يكون قبل تاريخ انتهاء الخدمة',
      );
    }
    const decimals = await moneyDecimalsOf(this.eosRepo.manager, tenantId);
    const calculated = roundMoney(result.amount, decimals);

    const { amount, ...rest } = dto;
    const eos = this.eosRepo.create({
      ...rest,
      terminationDate,
      payoutDate,
      serviceYears: parseFloat(result.periodYears.toFixed(3)),
      eosAmount:
        amount === undefined ? calculated : roundMoney(amount, decimals),
      calculatedAmount: calculated,
      calculation: this.detailOf(who.country, calculation, decimals),
      // الاسم تاريخي: الأجر الذي حُسبت به المكافأة (أساسه بقانون الدولة)
      lastBasicSalary: result.basis
        ? roundMoney(result.wage, decimals)
        : Number(salary.totalSalary),
      tenantId,
    });

    return this.payIfDue(await this.eosRepo.save(eos), actorUserId ?? null);
  }

  /** صرف مباشر حان تاريخه يُصرف فوراً؛ والمستقبلي تصرفه المهمة الدورية في يومه */
  private async payIfDue(
    eos: EndOfService,
    actorUserId: string | null,
  ): Promise<EndOfService> {
    if (eos.payoutMethod !== PayoutMethod.DIRECT || eos.isDisbursed) return eos;
    const at = await directPayoutAt(
      this.eosRepo.manager,
      eos.tenantId,
      eos.payoutDate,
    );
    return at ? this.markPaid(eos, actorUserId, at) : eos;
  }

  private async markPaid(
    eos: EndOfService,
    actorUserId: string | null,
    at: Date,
  ): Promise<EndOfService> {
    eos.payoutMethod = PayoutMethod.DIRECT;
    eos.isDisbursed = true;
    eos.disbursedById = actorUserId;
    eos.disbursedAt = at;
    const saved = await this.eosRepo.save(eos);
    this.events.emit('eos.disbursed', {
      tenantId: saved.tenantId,
      actorUserId,
      eosId: saved.id,
      employeeId: saved.employeeId,
      amount: Number(saved.eosAmount),
    });
    return saved;
  }

  /** صرف مكافأة نهاية خدمة مباشرة الآن (خارج المسير) بقيدها */
  async disburse(
    id: string,
    tenantId: string,
    actorUserId: string,
    paymentMethod?: string,
  ): Promise<EndOfService> {
    const eos = await this.findOne(id, tenantId);
    if (eos.isDisbursed) {
      throw new BadRequestException('صُرفت مكافأة نهاية الخدمة من قبل');
    }
    await this.assertNotInPaidPayroll(eos);
    if (paymentMethod) eos.payoutPaymentMethod = paymentMethod;
    return this.markPaid(eos, actorUserId, new Date());
  }

  /** مستحقة ضمن مسير صُرف: دُفعت معه */
  private async assertNotInPaidPayroll(eos: EndOfService): Promise<void> {
    if (eos.payoutMethod !== PayoutMethod.PAYROLL) return;
    const paid = await isPaidViaDisbursedPayroll(
      this.eosRepo.manager.connection,
      eos.employeeId,
      eos.tenantId,
      new Date(eos.payoutDate),
      eos.createdAt,
    );
    if (paid) {
      throw new BadRequestException(
        'دُفعت ضمن مسير رواتب مصروف لنفس الشهر — لا تُصرف أو تُعدَّل بعده',
      );
    }
  }

  /** ما حان تاريخ صرفه المباشر (المهمة الدورية) */
  async payDue(id: string): Promise<void> {
    const eos = await this.eosRepo.findOneBy({ id });
    if (eos) await this.payIfDue(eos, null);
  }

  async findAll(tenantId: string): Promise<EndOfService[]> {
    const rows = await this.eosRepo.find({
      where: { tenantId, ...scopedEmployeeWhere() },
      relations: ['employee', 'disbursedBy'],
      order: { terminationDate: 'DESC' },
    });
    return attachDeletedEmployees(this.eosRepo.manager, tenantId, rows);
  }

  async findOne(id: string, tenantId: string): Promise<EndOfService> {
    const eos = await this.eosRepo.findOne({
      where: { id, tenantId },
      relations: ['employee'],
    });
    if (!eos) throw new NotFoundException('سجل نهاية الخدمة غير موجود');
    await attachDeletedEmployees(this.eosRepo.manager, tenantId, [eos]);
    assertEmployeeInTeam(eos.employeeId, 'سجل نهاية الخدمة غير موجود');
    return eos;
  }

  async update(
    id: string,
    dto: UpdateEOSDto,
    tenantId: string,
    actorUserId?: string,
  ): Promise<EndOfService> {
    const eos = await this.findOne(id, tenantId);

    // ✅ منع تغيير بيانات موظف آخر بالخطأ عند التعديل
    if (dto.employeeId && dto.employeeId !== eos.employeeId) {
      throw new BadRequestException(
        'لا يمكن نقل سجل نهاية الخدمة لموظف آخر. يرجى حذف السجل وإنشاء جديد.',
      );
    }

    if (eos.isDisbursed) {
      throw new BadRequestException('صُرفت مكافأة نهاية الخدمة: لا تُعدَّل');
    }
    await this.assertNotInPaidPayroll(eos);
    const { amount, ...rest } = dto;
    const recalculate =
      (dto.terminationDate !== undefined &&
        toDayKey(dto.terminationDate) !== toDayKey(eos.terminationDate)) ||
      (dto.reason !== undefined && dto.reason !== eos.reason);
    // مبلغ عدّلته الإدارة بيدها يبقى، إلا أن يُعدَّل صراحة
    const overridden =
      eos.calculatedAmount !== null &&
      Number(eos.eosAmount) !== Number(eos.calculatedAmount);
    if (recalculate) await this.assertLatest(eos);
    Object.assign(eos, rest);
    if (dto.terminationDate)
      eos.terminationDate = new Date(dto.terminationDate);
    if (dto.payoutDate) eos.payoutDate = new Date(dto.payoutDate);

    const decimals = await moneyDecimalsOf(this.eosRepo.manager, tenantId);
    if (recalculate) {
      const calculation = await this.calculate(
        tenantId,
        {
          employeeId: eos.employeeId,
          terminationDate: toDayKey(eos.terminationDate),
          reason: eos.reason,
        },
        eos.id,
      );
      const { who, result } = calculation;
      eos.serviceYears = parseFloat(result.periodYears.toFixed(3));
      eos.calculatedAmount = roundMoney(result.amount, decimals);
      eos.calculation = this.detailOf(who.country, calculation, decimals);
      if (!overridden) eos.eosAmount = eos.calculatedAmount;
    }
    if (amount !== undefined) eos.eosAmount = roundMoney(amount, decimals);

    return this.payIfDue(await this.eosRepo.save(eos), actorUserId ?? null);
  }

  async remove(id: string, tenantId: string): Promise<void> {
    const eos = await this.findOne(id, tenantId);
    if (eos.isDisbursed) {
      throw new BadRequestException('صُرفت مكافأة نهاية الخدمة: لا تُحذف');
    }
    await this.assertLatest(eos);
    await this.eosRepo.remove(eos);
  }

  async findByPayoutMonth(
    month: number,
    year: number,
    tenantId: string,
  ): Promise<EndOfService[]> {
    const monthStart = new Date(year, month - 1, 1);
    const monthEnd = new Date(year, month, 0, 23, 59, 59);

    return this.eosRepo.find({
      where: { tenantId, payoutDate: Between(monthStart, monthEnd) },
      relations: ['employee'],
    });
  }
}
