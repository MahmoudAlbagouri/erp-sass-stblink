// src/modules/contracts/contracts.service.ts
import {
  Injectable,
  NotFoundException,
  BadRequestException,
  ForbiddenException,
} from '@nestjs/common';
import { ModuleRef } from '@nestjs/core';
import { InjectRepository } from '@nestjs/typeorm';
import { addMonths } from 'date-fns';
import { EntityManager, Repository, ILike, In } from 'typeorm';
import {
  scopedEmployeeWhere,
  isEmployeeVisible,
  assertEmployeeInTeam,
} from '../branches/branch-scope';
import { Contract, ContractType } from './entities/contract.entity';
import { ContractRenewal } from './entities/contract-renewal.entity';
import { CreateContractDto } from './dto/create-contract.dto';
import { UpdateContractDto } from './dto/update-contract.dto';
import { RenewContractDto } from './dto/renew-contract.dto';
import type { CurrentUserData } from '../../common/types/auth.types';
import { tenantCalendarOf } from '../../common/utils/timezone.util';
import {
  calculateContractEndDate,
  calculateProbationEndDate,
} from './utils/contract-dates.util';
import { DomainEvents } from '../../common/events/domain-events';
import { FilesService } from '../files/files.service';
import { LeaveBalance } from '../leaves/entities/leave-balance.entity';
import { LeaveAllowanceReason } from '../leaves/entities/leave-allowance-change.entity';
import { LeaveAllowanceService } from '../leaves/leave-allowance.service';
import { dayKeyOf } from '../../common/utils/date.utils';
import { PERMS } from '../../common/constants/permissions';
import { Salary } from '../salaries/entities/salary.entity';
import { SalaryChangeReason } from '../salaries/entities/salary-change.entity';
import {
  amountsInForce,
  amountsOf,
  dayAfter,
  ensureSalaryHistory,
  givenAmounts,
  recordSalaryChange,
} from '../salaries/salary-history';

/** العقد كما تعرضه الصفحات: الموظف ومرفقاته (تصل بروابط موقَّعة) */
const CONTRACT_RELATIONS = ['employee', 'attachments'];

/** YYYY-MM-DD من عمود date (نص) أو Date */
const dayOf = (value?: Date | string | null): string | null =>
  value ? new Date(value).toISOString().slice(0, 10) : null;

/** يوم + شهور، بلا أثر للمنطقة الزمنية (31 يناير + شهر = 28/29 فبراير) */
const addMonthsToDay = (day: string, months: number): string =>
  // منتصف الليل المحلي ذهاباً وإياباً: التوقيت الصيفي لا يزيح اليوم
  dayKeyOf(addMonths(new Date(`${day}T00:00:00`), months));

@Injectable()
export class ContractsService {
  constructor(
    @InjectRepository(Contract)
    private readonly repo: Repository<Contract>,
    private readonly events: DomainEvents,
    private readonly files: FilesService,
    private readonly moduleRef: ModuleRef,
  ) {}

  /** موديول الإجازات يعتمد على العقود، فخدمته تُطلب وقت الحاجة لا في البناء */
  private get allowance(): LeaveAllowanceService {
    return this.moduleRef.get(LeaveAllowanceService, { strict: false });
  }

  async create(dto: CreateContractDto, tenantId: string): Promise<Contract> {
    const { attachmentFileIds = [], ...fields } = dto;
    // التحقق من وجود عقد مسبق للموظف
    const existing = await this.repo.findOne({
      where: { employeeId: dto.employeeId, tenantId },
    });

    if (existing) {
      throw new BadRequestException('هذا الموظف لديه عقد مسجل بالفعل');
    }

    const contractStart = new Date(dto.startDate);
    // ✅ 1. حساب تاريخ نهاية فترة التجربة
    const probationEndDate = calculateProbationEndDate(
      contractStart,
      dto.probationPeriod,
    );
    // ✅ 2. حساب تاريخ نهاية العقد (إذا لم يُدخل يدوياً وكانت هناك مدة بالشهور)
    const calculatedEndDate = calculateContractEndDate(
      contractStart,
      dto.endDate,
      dto.contractDurationMonths,
    );

    const contract = this.repo.create({
      ...fields,
      attachments: await this.files.resolve(attachmentFileIds, tenantId),
      tenantId,
      endDate: calculatedEndDate, // استخدام التاريخ المحسوب
      probationEndDate: probationEndDate, // حفظ تاريخ نهاية التجربة
    });

    return await this.repo.save(contract);
  }

  async findAll(tenantId: string): Promise<Contract[]> {
    const rows = await this.repo.find({
      where: { tenantId, ...scopedEmployeeWhere() },
      relations: CONTRACT_RELATIONS,
    });
    // عقد موظف محذوف لا يُعرض: لا أحد يجدده أو يعدله
    return rows.filter((row) => !!(row.employee as unknown));
  }

  async getByEmployeeId(
    employeeId: string,
    tenantId: string,
  ): Promise<Contract | null> {
    return await this.repo.findOne({
      where: { employeeId, tenantId },
    });
  }

  async search(tenantId: string, query: string) {
    // contractType عمود enum — LIKE لا يعمل عليه في Postgres، فنطابق قيمه هنا
    const matchingTypes = Object.values(ContractType).filter((type) =>
      String(type).includes(query),
    );

    return await this.repo.find({
      where: [
        {
          tenantId,
          employee: {
            fullName: ILike(`%${query}%`),
          },
        },
        ...(matchingTypes.length
          ? [{ tenantId, contractType: In(matchingTypes) }]
          : []),
      ],
      relations: CONTRACT_RELATIONS,
    });
  }

  async findOne(id: string, tenantId: string): Promise<Contract> {
    const contract = await this.repo.findOne({
      where: { id, tenantId },
      relations: [...CONTRACT_RELATIONS, 'employee.department', 'renewals'],
      order: { renewals: { createdAt: 'DESC' } },
    });
    // عقد موظف خارج فروع المستخدم المقيَّد: كأنه غير موجود
    if (!contract || !isEmployeeVisible(contract.employee)) {
      throw new NotFoundException('العقد غير موجود');
    }
    return contract;
  }

  /**
   * تجديد العقد: يمتد من تاريخ انتهائه الحالي بالمدة المختارة (بلا فجوة بين
   * الفترتين)، ويُسجَّل التجديد (من، متى، من أي تاريخ إلى أي تاريخ). عقد مفتوح
   * بلا نهاية لا يُجدَّد، ومدة لا تصل لما بعد اليوم تُرفض.
   */
  async renew(
    id: string,
    dto: RenewContractDto,
    user: CurrentUserData,
  ): Promise<Contract> {
    const { tenantId } = user;
    await this.findOne(id, tenantId); // الفروع و404
    const canManageSalary =
      user.isSystemAdmin ||
      user.isSuperAdmin ||
      (user.permissions ?? []).includes(PERMS.SALARY_MANAGE.name);
    if (dto.salary && !canManageSalary) {
      throw new ForbiddenException(
        'تغيير الراتب مع التجديد يحتاج صلاحية إدارة الرواتب — جدّد بلا راتب جديد أو اطلبها',
      );
    }
    const renewal = await this.repo.manager.transaction(async (manager) => {
      // قفل العقد: تجديدان معاً لا يمدّانه مرتين من نفس النقطة
      const contract = await manager.findOne(Contract, {
        where: { id, tenantId },
        lock: { mode: 'pessimistic_write' },
      });
      if (!contract) throw new NotFoundException('العقد غير موجود');
      assertEmployeeInTeam(contract.employeeId, 'العقد غير موجود');
      const previousEnd = dayOf(contract.endDate);
      if (!previousEnd) {
        throw new BadRequestException(
          'العقد مفتوح بلا تاريخ انتهاء: لا يحتاج تجديداً — عدّله إن أردت تحديد نهاية له',
        );
      }
      const newEnd = addMonthsToDay(previousEnd, dto.durationMonths);
      const { today } = await tenantCalendarOf(manager, tenantId);
      if (newEnd <= today) {
        throw new BadRequestException(
          `انتهى العقد في ${previousEnd}، وتجديده ${dto.durationMonths} شهراً ينتهي في ${newEnd} قبل اليوم — اختر مدة أطول`,
        );
      }

      await manager.update(Contract, { id }, { endDate: newEnd });
      const [actor] = await manager.query<{ name: string }[]>(
        `SELECT COALESCE(e."fullName", u.username) AS name
           FROM users u
           LEFT JOIN employees e ON e.user_id = u.id AND e."deletedAt" IS NULL
          WHERE u.id = $1`,
        [user.id],
      );
      if (dto.salary) {
        await this.renewSalary(manager, contract, previousEnd, dto, user.id);
      }
      // أيام إجازة المدة الجديدة: من أول يوم فيها، وما قبله بالأيام القديمة
      if (
        dto.annualLeaveDays !== undefined &&
        dto.annualLeaveDays !== contract.annualLeaveDays
      ) {
        await this.allowance.record(manager, contract, {
          effectiveFrom: dayAfter(previousEnd),
          days: dto.annualLeaveDays,
          reason: LeaveAllowanceReason.RENEWAL,
          note: dto.notes,
          actor: { id: user.id },
        });
      }
      return manager.save(
        manager.create(ContractRenewal, {
          tenantId,
          contractId: id,
          employeeId: contract.employeeId,
          previousEndDate: previousEnd,
          newEndDate: newEnd,
          durationMonths: dto.durationMonths,
          renewedById: user.id,
          renewedByName: actor?.name ?? null,
          notes: dto.notes?.trim() || null,
        }),
      );
    });

    // يُبلَّغ الموظف، وتبدأ تنبيهات الانتهاء من التاريخ الجديد
    this.events.emit('contract.renewed', {
      tenantId,
      actorUserId: user.id,
      contractId: id,
      employeeId: renewal.employeeId,
      previousEndDate: renewal.previousEndDate,
      endDate: renewal.newEndDate,
    });
    return this.findOne(id, tenantId);
  }

  /** راتب المدة الجديدة: يسري من اليوم التالي لنهاية العقد السابقة */
  private async renewSalary(
    manager: EntityManager,
    contract: Contract,
    previousEnd: string,
    dto: RenewContractDto,
    userId: string,
  ): Promise<void> {
    const salary = await manager.findOne(Salary, {
      where: { employeeId: contract.employeeId, tenantId: contract.tenantId },
      lock: { mode: 'pessimistic_write' },
    });
    if (!salary) {
      throw new BadRequestException(
        'لا يوجد راتب مسجّل للموظف — حدّد راتبه أولاً ثم جدّد بالراتب الجديد',
      );
    }
    const from = dayAfter(previousEnd);
    await ensureSalaryHistory(manager, salary);
    const base = await amountsInForce(manager, salary, from);
    await recordSalaryChange(manager, {
      salary,
      effectiveFrom: from,
      amounts: amountsOf({ ...base, ...givenAmounts(dto.salary ?? {}) }),
      reason: SalaryChangeReason.RENEWAL,
      note: dto.notes,
      actor: { id: userId },
    });
  }

  async update(
    id: string,
    dto: UpdateContractDto,
    tenantId: string,
    actorId: string | null = null,
  ): Promise<Contract> {
    const contract = await this.findOne(id, tenantId);
    const previousEnd = dayOf(contract.endDate);
    const before = {
      annualLeaveDays: contract.annualLeaveDays,
      startDate: dayOf(contract.startDate),
    };
    const { attachmentFileIds, annualLeaveFrom, annualLeaveReason, ...fields } =
      dto;

    // ✅ إعادة حساب التواريخ عند التحديث إذا تغيرت المدخلات ذات الصلة
    const startDate = dto.startDate
      ? new Date(dto.startDate)
      : contract.startDate;

    Object.assign(contract, fields);
    if (attachmentFileIds !== undefined) {
      contract.attachments = await this.files.resolve(
        attachmentFileIds,
        tenantId,
      );
    }

    if (dto.probationPeriod !== undefined) {
      // null (وليس undefined) حتى يُمسح التاريخ فعلياً من قاعدة البيانات
      contract.probationEndDate =
        calculateProbationEndDate(startDate, dto.probationPeriod) ?? null;
    }

    const endDate = calculateContractEndDate(
      startDate,
      dto.endDate,
      dto.contractDurationMonths,
    );
    if (endDate) contract.endDate = endDate;
    const saved = await this.repo.manager.transaction(async (manager) => {
      const result = await manager.save(Contract, contract);
      const startDate = dayOf(result.startDate)!;
      const start = before.startDate ?? startDate;
      if (
        result.annualLeaveDays !== before.annualLeaveDays ||
        startDate !== start
      ) {
        await this.moveLeaveCycle(manager, result, start);
        await this.allowance.followContract(
          manager,
          result,
          { annualLeaveDays: before.annualLeaveDays, startDate: start },
          {
            from: annualLeaveFrom,
            reason: annualLeaveReason,
            actor: { id: actorId },
          },
        );
      }
      return result;
    });

    // امتد تاريخ الانتهاء = تجديد (يُبلَّغ الموظف، وتبدأ تنبيهات التاريخ الجديد)
    const newEnd = dayOf(saved.endDate);
    if (newEnd && previousEnd && newEnd > previousEnd) {
      this.events.emit('contract.renewed', {
        tenantId,
        contractId: saved.id,
        employeeId: saved.employeeId,
        previousEndDate: previousEnd,
        endDate: newEnd,
      });
    }
    return saved;
  }

  /**
   * تصحيح بداية العقد يصل للدورة التي بدأت معه، لا لدورة بدأت من ذكرى أو تسوية.
   * وأيام الإجازة يحملها سجل بدل الإجازة بتاريخها.
   */
  private async moveLeaveCycle(
    manager: EntityManager,
    contract: Contract,
    previousStart: string,
  ): Promise<void> {
    if (dayOf(contract.startDate) === previousStart) return;
    const open = await manager.findOne(LeaveBalance, {
      where: { employeeId: contract.employeeId, tenantId: contract.tenantId },
      order: {
        accrualStartDate: { direction: 'DESC', nulls: 'LAST' },
        year: 'ASC',
      },
      lock: { mode: 'pessimistic_write' },
    });
    if (!open || dayOf(open.accrualStartDate) !== previousStart) return;
    open.accrualStartDate = contract.startDate;
    await manager.save(LeaveBalance, open);
  }

  async remove(id: string, tenantId: string): Promise<void> {
    const contract = await this.findOne(id, tenantId);
    await this.repo.remove(contract);
  }
}
