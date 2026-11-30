// src/modules/eos/eos.service.ts
import {
  Injectable,
  NotFoundException,
  BadRequestException,
} from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository, Between } from 'typeorm';
import { scopedEmployeeWhere } from '../branches/branch-scope';
import { moneyDecimalsOf, roundMoney } from '../../common/utils/money.util';
import { EndOfService, EOSReason } from './entities/eos.entity';
import { eosAmountOf, serviceYearsBetween } from './utils/eos-calculator';
import { PayoutMethod } from '../../common/enums/payout.enums';
import { directPayoutAt } from '../../common/utils/payout.util';
import { DomainEvents } from '../../common/events/domain-events';
import { CreateEOSDto } from './dto/create-eos.dto';
import { UpdateEOSDto } from './dto/update-eos.dto';
import { Employee } from '../employees/entities/employee.entity';
import { ContractsService } from '../contracts/contracts.service';
import { SalariesService } from '../salaries/salaries.service';
import { formatDate } from '../../common/utils/format.util';
import { isPaidViaDisbursedPayroll } from '../payroll/utils/disbursed-payroll.util';

@Injectable()
export class EOSService {
  constructor(
    @InjectRepository(EndOfService) private eosRepo: Repository<EndOfService>,
    @InjectRepository(Employee) private empRepo: Repository<Employee>,
    private contractsService: ContractsService,
    private salariesService: SalariesService,
    private readonly events: DomainEvents,
  ) {}

  /**
   * مكافأة نهاية خدمة الموظف لو انتهت خدمته في يوم (اليوم إن لم يُحدَّد) بإنهاء
   * من المنشأة: المستحق كاملاً. بلا عقد أو راتب = صفر.
   */
  async estimate(
    tenantId: string,
    employeeId: string,
    reason: EOSReason = EOSReason.TERMINATION,
    asOf: Date = new Date(),
  ): Promise<{ amount: number; serviceYears: number; totalSalary: number }> {
    const [contract, salary] = await Promise.all([
      this.contractsService.getByEmployeeId(employeeId, tenantId),
      this.salariesService.findByEmployee(employeeId, tenantId),
    ]);
    if (!contract || !salary) {
      return { amount: 0, serviceYears: 0, totalSalary: 0 };
    }
    const start = new Date(contract.startDate);
    if (asOf < start) {
      return {
        amount: 0,
        serviceYears: 0,
        totalSalary: Number(salary.totalSalary),
      };
    }
    const years = serviceYearsBetween(start, asOf);
    return {
      amount: roundMoney(
        eosAmountOf(years, salary.totalSalary, reason),
        await moneyDecimalsOf(this.eosRepo.manager, tenantId),
      ),
      serviceYears: years.toDecimalPlaces(3).toNumber(),
      totalSalary: Number(salary.totalSalary),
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

    // ✅ 1. التحقق من عدم وجود نهاية خدمة سابقة للموظف
    const existingEOS = await this.eosRepo.findOne({
      where: { employeeId: dto.employeeId, tenantId },
    });
    if (existingEOS) {
      throw new BadRequestException(
        `هذا الموظف لديه سجل نهاية خدمة مسجل مسبقاً بتاريخ ${formatDate(existingEOS.terminationDate)}. لا يمكن تسجيل نهاية خدمة لموظف تم إنهاء خدماته بالفعل.`,
      );
    }

    const contract = await this.contractsService.getByEmployeeId(
      dto.employeeId,
      tenantId,
    );
    if (!contract)
      throw new BadRequestException(
        'لا يوجد عقد نشط لهذا الموظف لحساب نهاية الخدمة',
      );

    const salary = await this.salariesService.findByEmployee(
      dto.employeeId,
      tenantId,
    );
    if (!salary) throw new BadRequestException('لا يوجد راتب مسجل للموظف');

    // ✅ 2. التحقق من صحة التواريخ منطقياً
    const terminationDate = new Date(dto.terminationDate);
    const payoutDate = new Date(dto.payoutDate);
    const startDate = new Date(contract.startDate);

    if (terminationDate < startDate) {
      throw new BadRequestException(
        'تاريخ انتهاء الخدمة لا يمكن أن يكون قبل تاريخ بداية العقد',
      );
    }

    if (payoutDate < terminationDate) {
      throw new BadRequestException(
        'تاريخ صرف المكافأة لا يمكن أن يكون قبل تاريخ انتهاء الخدمة',
      );
    }

    // ✅ 3. مدة الخدمة بدقة تقويمية، ثم المكافأة (المادتان 84 و85) من الراتب
    // الكلي (الأساسي + كل البدلات)
    const serviceYears = serviceYearsBetween(startDate, terminationDate);
    const totalSalaryForCalc = Number(salary.totalSalary);
    const eosAmount = eosAmountOf(serviceYears, totalSalaryForCalc, dto.reason);

    const eos = this.eosRepo.create({
      ...dto,
      terminationDate,
      payoutDate,
      serviceYears: parseFloat(serviceYears.toFixed(3)),
      eosAmount: roundMoney(
        eosAmount,
        await moneyDecimalsOf(this.eosRepo.manager, tenantId),
      ),
      // ⚠️ ملاحظة: هذا الحقل اسمه lastBasicSalary تاريخياً في الـ schema،
      // لكنه الآن يخزّن الراتب الكلي (الأساسي + البدلات) المستخدم فعلياً
      // في الحساب. راجع اقتراح الـ migration لإضافة lastTotalSalary
      // كحقل منفصل إذا أردت توضيح الاسم مستقبلاً.
      lastBasicSalary: totalSalaryForCalc,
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
    return this.eosRepo.find({
      where: { tenantId, ...scopedEmployeeWhere() },
      relations: ['employee', 'disbursedBy'],
      order: { terminationDate: 'DESC' },
    });
  }

  async findOne(id: string, tenantId: string): Promise<EndOfService> {
    const eos = await this.eosRepo.findOne({
      where: { id, tenantId },
      relations: ['employee'],
    });
    if (!eos) throw new NotFoundException('سجل نهاية الخدمة غير موجود');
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
    Object.assign(eos, dto);
    if (dto.terminationDate)
      eos.terminationDate = new Date(dto.terminationDate);
    if (dto.payoutDate) eos.payoutDate = new Date(dto.payoutDate);

    return this.payIfDue(await this.eosRepo.save(eos), actorUserId ?? null);
  }

  async remove(id: string, tenantId: string): Promise<void> {
    const eos = await this.findOne(id, tenantId);
    if (eos.isDisbursed) {
      throw new BadRequestException('صُرفت مكافأة نهاية الخدمة: لا تُحذف');
    }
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
