// src/modules/leaves/leave-allowance.service.ts
//
// كتابة سجل بدل الإجازة. كل تغيير في معاملة واحدة: يُسجَّل بتاريخ سريانه، ثم يُعاد
// حساب المرحَّل في الدورات التي بعد آخر تسوية كاملة، ثم يُطابَق العقد والدورة
// المفتوحة مع ما يسري اليوم. ما دفعته تسوية لا يتغير.
import {
  BadRequestException,
  Injectable,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import { Cron } from '@nestjs/schedule';
import { InjectDataSource } from '@nestjs/typeorm';
import {
  Between,
  DataSource,
  EntityManager,
  IsNull,
  LessThanOrEqual,
  Not,
} from 'typeorm';
import { addDays } from 'date-fns';
import { scopedEmployeeWhere } from '../branches/branch-scope';
import { Contract } from '../contracts/entities/contract.entity';
import { actorNameOf, type SalaryActor } from '../salaries/salary-history';
import { assertEffectiveDay } from '../salaries/salary-history.service';
import { dayKeyOf } from '../../common/utils/date.utils';
import { tenantCalendarOf } from '../../common/utils/timezone.util';
import {
  LeaveAllowanceChange,
  LeaveAllowanceReason,
} from './entities/leave-allowance-change.entity';
import { LeaveBalance } from './entities/leave-balance.entity';
import {
  allowanceOn,
  allowancePeriodsOf,
  periodsFromCycles,
} from './leave-allowance-history';
import { LeaveAccrualService } from './leave-accrual.service';
import {
  CreateLeaveAllowanceDto,
  UpdateLeaveAllowanceDto,
} from './dto/leave-allowance.dto';

interface AllowanceInput {
  effectiveFrom: string;
  days: number;
  reason: LeaveAllowanceReason;
  note?: string | null;
  actor?: SalaryActor | null;
}

@Injectable()
export class LeaveAllowanceService {
  private readonly logger = new Logger(LeaveAllowanceService.name);

  constructor(
    @InjectDataSource() private readonly dataSource: DataSource,
    private readonly accrual: LeaveAccrualService,
  ) {}

  /** عقد الموظف في نطاق المستخدم، مقفولاً: تغييران معاً لا يتداخلان */
  private async lockedContract(
    manager: EntityManager,
    employeeId: string,
    tenantId: string,
  ): Promise<Contract> {
    const visible = await manager.findOne(Contract, {
      select: { id: true },
      where: { employeeId, tenantId, ...scopedEmployeeWhere() },
    });
    const contract =
      visible &&
      (await manager.findOne(Contract, {
        where: { id: visible.id, tenantId },
        lock: { mode: 'pessimistic_write' },
      }));
    if (!contract) throw new NotFoundException('لا يوجد عقد لهذا الموظف');
    return contract;
  }

  private async changeOf(
    manager: EntityManager,
    changeId: string,
    tenantId: string,
  ): Promise<LeaveAllowanceChange> {
    const change = await manager.findOne(LeaveAllowanceChange, {
      where: { id: changeId, tenantId },
    });
    if (!change)
      throw new NotFoundException('الفترة غير موجودة في سجل بدل الإجازة');
    return change;
  }

  /** عقد بلا سجل يُفتح سجله من دورات رصيده (أو من أيام العقد من بدايته) */
  private async ensure(
    manager: EntityManager,
    contract: Contract,
  ): Promise<void> {
    const { id: contractId, employeeId, tenantId } = contract;
    if (
      await manager.exists(LeaveAllowanceChange, {
        where: { contractId, tenantId },
      })
    )
      return;
    const periods = await periodsFromCycles(manager, contract);
    await manager.save(
      periods.map((period) =>
        manager.create(LeaveAllowanceChange, {
          tenantId,
          contractId,
          employeeId,
          effectiveFrom: period.from,
          days: period.days,
          reason: LeaveAllowanceReason.OPENING,
          appliedAt: new Date(),
        }),
      ),
    );
  }

  /**
   * ينفّذ تعديلاً على السجل ثم أثره كله: المرحَّل بين الدورات بفرق ما تغيّر،
   * والعقد والدورة المفتوحة بما يسري اليوم.
   */
  private async change(
    manager: EntityManager,
    contract: Contract,
    write: () => Promise<unknown>,
  ): Promise<void> {
    const before = await allowancePeriodsOf(manager, contract);
    await write();
    const after = await allowancePeriodsOf(manager, contract);
    await this.accrual.recarry(manager, contract, before, after);
    await this.sync(manager, contract);
  }

  /** العقد وسقف الدورة المفتوحة = ما يسري اليوم بتقويم الشركة */
  private async sync(
    manager: EntityManager,
    contract: Contract,
  ): Promise<void> {
    const { tenantId, employeeId } = contract;
    const { today } = await tenantCalendarOf(manager, tenantId);
    const days = allowanceOn(
      await allowancePeriodsOf(manager, contract),
      today,
    );
    if (contract.annualLeaveDays !== days) {
      await manager.update(
        Contract,
        { id: contract.id, tenantId },
        { annualLeaveDays: days },
      );
      contract.annualLeaveDays = days;
    }
    const open = await this.accrual.openCycle(contract, manager, true);
    if (open.id && open.totalAllowance !== days) {
      await manager.update(
        LeaveBalance,
        { id: open.id, tenantId, employeeId },
        { totalAllowance: days },
      );
    }
    await manager.update(
      LeaveAllowanceChange,
      {
        contractId: contract.id,
        tenantId,
        effectiveFrom: LessThanOrEqual(today),
        appliedAt: IsNull(),
      },
      { appliedAt: new Date() },
    );
  }

  /** صف بنفس التاريخ يُستبدل: تصحيح لا فترة جديدة */
  private async write(
    manager: EntityManager,
    contract: Contract,
    input: AllowanceInput,
  ): Promise<void> {
    const { id: contractId, employeeId, tenantId } = contract;
    const { effectiveFrom } = input;
    const row =
      (await manager.findOne(LeaveAllowanceChange, {
        where: { contractId, tenantId, effectiveFrom },
      })) ?? manager.create(LeaveAllowanceChange);
    Object.assign(row, {
      tenantId,
      contractId,
      employeeId,
      effectiveFrom,
      days: input.days,
      reason: input.reason,
      note: input.note?.trim() || null,
      appliedAt: null,
      createdById: input.actor?.id ?? null,
      createdByName:
        input.actor?.name ??
        (await actorNameOf(manager, input.actor?.id ?? null)),
    });
    await manager.save(LeaveAllowanceChange, row);
  }

  /** يسجّل أياماً تسري من يوم، داخل معاملة صاحبها (التجديد وترحيل الدورة) */
  async record(
    manager: EntityManager,
    contract: Contract,
    input: AllowanceInput,
  ): Promise<void> {
    await this.ensure(manager, contract);
    await this.change(manager, contract, () =>
      this.write(manager, contract, input),
    );
  }

  /**
   * تعديل العقد نفسه: أيامه الجديدة تسري من تاريخها (الافتراضي اليوم)، وتغيير
   * بدايته ينقل أول السجل معها. لا تنزل عن زيادة القانون بمدة الخدمة.
   */
  async followContract(
    manager: EntityManager,
    contract: Contract,
    before: { annualLeaveDays: number; startDate: string },
    meta: {
      from?: string;
      reason?: LeaveAllowanceReason;
      actor?: SalaryActor | null;
    },
  ): Promise<void> {
    const days = contract.annualLeaveDays;
    const start = dayKeyOf(contract.startDate);
    await this.ensure(manager, {
      ...contract,
      annualLeaveDays: before.annualLeaveDays,
      startDate: new Date(`${before.startDate}T00:00:00`),
    });
    if (start !== before.startDate) {
      const [first, second] = await manager.find(LeaveAllowanceChange, {
        where: { contractId: contract.id, tenantId: contract.tenantId },
        order: { effectiveFrom: 'ASC' },
        take: 2,
      });
      const next = second && dayKeyOf(second.effectiveFrom);
      if (
        dayKeyOf(first.effectiveFrom) === before.startDate &&
        (!next || next > start)
      ) {
        await manager.update(
          LeaveAllowanceChange,
          { id: first.id },
          { effectiveFrom: start },
        );
      }
    }
    if (days === before.annualLeaveDays) return;
    const { today } = await tenantCalendarOf(manager, contract.tenantId);
    const asked = meta.from ?? today;
    assertEffectiveDay(asked, today);
    const effectiveFrom = asked < start ? start : asked;
    await this.change(manager, contract, async () => {
      // ما كُتب في العقد هو المتفق عليه من هذا اليوم: يحل محل ما سُجِّل بعده حتى
      // اليوم، ويبقى المجدول
      if (effectiveFrom < today) {
        await manager.softDelete(LeaveAllowanceChange, {
          contractId: contract.id,
          tenantId: contract.tenantId,
          effectiveFrom: Between(this.dayAfter(effectiveFrom), today),
        });
      }
      let inForce = Math.max(
        days,
        await this.accrual.lawStepAt(contract, effectiveFrom, manager),
      );
      await this.write(manager, contract, {
        effectiveFrom,
        days: inForce,
        reason: meta.reason ?? LeaveAllowanceReason.OTHER,
        actor: meta.actor,
      });
      for (const day of this.accrual.anniversariesBetween(
        start,
        effectiveFrom,
        today,
      )) {
        const step = await this.accrual.lawStepAt(contract, day, manager);
        if (step <= inForce) continue;
        inForce = step;
        await this.write(manager, contract, {
          effectiveFrom: day,
          days: step,
          reason: LeaveAllowanceReason.LAW,
        });
      }
    });
  }

  private dayAfter(day: string): string {
    return dayKeyOf(addDays(new Date(`${day}T00:00:00`), 1));
  }

  /**
   * سقف دورة بعينها كلها ([from, to)): يستبدل ما تغيّر داخلها، وما بعدها يبقى
   * بما كان يسري فيه.
   */
  async setCycle(
    contract: Contract,
    cycle: { from: string; to: string | null },
    days: number,
    actor?: SalaryActor | null,
  ): Promise<void> {
    await this.dataSource.transaction(async (manager) => {
      const locked = await this.lockedContract(
        manager,
        contract.employeeId,
        contract.tenantId,
      );
      const { id: contractId, tenantId } = locked;
      const { today } = await tenantCalendarOf(manager, tenantId);
      await this.ensure(manager, locked);
      const periods = await allowancePeriodsOf(manager, locked);
      const next = cycle.to ? allowanceOn(periods, cycle.to) : null;
      await this.change(manager, locked, async () => {
        const last = cycle.to
          ? dayKeyOf(addDays(new Date(`${cycle.to}T00:00:00`), -1))
          : today;
        await manager.softDelete(LeaveAllowanceChange, {
          contractId,
          tenantId,
          effectiveFrom: Between(cycle.from, last),
        });
        await this.write(manager, locked, {
          effectiveFrom: cycle.from,
          days,
          reason: LeaveAllowanceReason.CORRECTION,
          actor,
        });
        const kept =
          cycle.to &&
          (await manager.exists(LeaveAllowanceChange, {
            where: { contractId, tenantId, effectiveFrom: cycle.to },
          }));
        if (cycle.to && !kept && next !== null && next !== days) {
          await this.write(manager, locked, {
            effectiveFrom: cycle.to,
            days: next,
            reason: LeaveAllowanceReason.OTHER,
            actor,
          });
        }
      });
    });
  }

  /** سجل بدل الإجازة من الأحدث، بحالة كل فترة اليوم */
  async list(employeeId: string, tenantId: string) {
    return this.dataSource.transaction(async (manager) => {
      const contract = await this.lockedContract(manager, employeeId, tenantId);
      await this.ensure(manager, contract);
      const { today } = await tenantCalendarOf(manager, tenantId);
      const rows = await manager.find(LeaveAllowanceChange, {
        where: { contractId: contract.id, tenantId },
        order: { effectiveFrom: 'DESC' },
      });
      const current = rows.find((row) => dayKeyOf(row.effectiveFrom) <= today);
      return {
        employeeId,
        contractStart: dayKeyOf(contract.startDate),
        today,
        /** ما قبله دفعته تسوية كاملة: تغييره في السجل لا يغيّر ما دُفع */
        settledUntil: await this.accrual.lastFullPaidDay(manager, contract),
        changes: rows.map((row) => ({
          ...row,
          effectiveFrom: dayKeyOf(row.effectiveFrom),
          status:
            row === current
              ? 'current'
              : dayKeyOf(row.effectiveFrom) > today
                ? 'scheduled'
                : 'past',
        })),
      };
    });
  }

  private async assertDay(
    manager: EntityManager,
    contract: Contract,
    day: string,
    except?: string,
  ): Promise<void> {
    const { today } = await tenantCalendarOf(manager, contract.tenantId);
    assertEffectiveDay(day, today);
    const start = dayKeyOf(contract.startDate);
    if (day < start) {
      throw new BadRequestException(
        `عقد الموظف يبدأ في ${start} — اختر هذا التاريخ أو ما بعده`,
      );
    }
    const taken = await manager.exists(LeaveAllowanceChange, {
      where: {
        contractId: contract.id,
        tenantId: contract.tenantId,
        effectiveFrom: day,
        ...(except ? { id: Not(except) } : {}),
      },
    });
    if (taken) {
      throw new BadRequestException(
        `يوجد تغيير يسري من ${day} في السجل — عدّله بدلاً من إضافة آخر بنفس التاريخ`,
      );
    }
  }

  /** فترة تُضاف للسجل: تغيير سابق لم يُسجَّل، أو قادم يُجدول */
  async add(
    employeeId: string,
    dto: CreateLeaveAllowanceDto,
    tenantId: string,
    actor: SalaryActor,
  ) {
    await this.dataSource.transaction(async (manager) => {
      const contract = await this.lockedContract(manager, employeeId, tenantId);
      await this.ensure(manager, contract);
      await this.assertDay(manager, contract, dto.effectiveFrom);
      await this.change(manager, contract, () =>
        this.write(manager, contract, { ...dto, actor }),
      );
    });
    return this.list(employeeId, tenantId);
  }

  async update(
    changeId: string,
    dto: UpdateLeaveAllowanceDto,
    tenantId: string,
    actor: SalaryActor,
  ) {
    const employeeId = await this.dataSource.transaction(async (manager) => {
      const { employeeId } = await this.changeOf(manager, changeId, tenantId);
      const contract = await this.lockedContract(manager, employeeId, tenantId);
      const change = await this.changeOf(manager, changeId, tenantId);
      if (
        dto.effectiveFrom &&
        dto.effectiveFrom !== dayKeyOf(change.effectiveFrom)
      ) {
        await this.assertDay(manager, contract, dto.effectiveFrom, change.id);
        change.effectiveFrom = dto.effectiveFrom;
      }
      await this.change(manager, contract, async () => {
        Object.assign(change, {
          days: dto.days ?? change.days,
          reason: dto.reason ?? change.reason,
          note: dto.note !== undefined ? dto.note.trim() || null : change.note,
          appliedAt: null,
          createdById: actor.id,
          createdByName: actor.name ?? (await actorNameOf(manager, actor.id)),
        });
        await manager.save(LeaveAllowanceChange, change);
      });
      return employeeId;
    });
    return this.list(employeeId, tenantId);
  }

  /** حذف فترة: ما قبلها يمتد مكانها. آخر ما سرى حتى اليوم لا يُحذف وحده */
  async remove(changeId: string, tenantId: string) {
    const employeeId = await this.dataSource.transaction(async (manager) => {
      const { employeeId } = await this.changeOf(manager, changeId, tenantId);
      const contract = await this.lockedContract(manager, employeeId, tenantId);
      const change = await this.changeOf(manager, changeId, tenantId);
      const { today } = await tenantCalendarOf(manager, tenantId);
      if (dayKeyOf(change.effectiveFrom) <= today) {
        const others = await manager.count(LeaveAllowanceChange, {
          where: {
            contractId: contract.id,
            tenantId,
            id: Not(change.id),
            effectiveFrom: LessThanOrEqual(today),
          },
        });
        if (!others) {
          throw new BadRequestException(
            'هذا هو بدل الإجازة الوحيد الساري في السجل — عدّله بدلاً من حذفه',
          );
        }
      }
      await this.change(manager, contract, () =>
        manager.softRemove(LeaveAllowanceChange, change),
      );
      return employeeId;
    });
    return this.list(employeeId, tenantId);
  }

  /** ما سرى قبل يوم من الأحدث (للعرض في كشف التسوية) */
  async changesUntil(
    manager: EntityManager,
    contract: Contract,
    until: string,
  ) {
    const rows = await manager.find(LeaveAllowanceChange, {
      where: {
        contractId: contract.id,
        tenantId: contract.tenantId,
        effectiveFrom: LessThanOrEqual(until),
      },
      order: { effectiveFrom: 'ASC' },
    });
    if (!rows.length) {
      return (await periodsFromCycles(manager, contract)).map((period) => ({
        ...period,
        reason: LeaveAllowanceReason.OPENING,
        note: null as string | null,
      }));
    }
    return rows.map((row) => ({
      from: dayKeyOf(row.effectiveFrom),
      days: row.days,
      reason: row.reason,
      note: row.note ?? null,
    }));
  }

  /** كل ساعة: ما حان يومه بتقويم شركته يصل للعقد والدورة المفتوحة */
  @Cron('0 12 * * * *', { name: 'leave-allowance-due' })
  async applyDue(): Promise<number> {
    const horizon = dayKeyOf(addDays(new Date(), 1));
    const due = await this.dataSource.manager.find(LeaveAllowanceChange, {
      select: { contractId: true, tenantId: true },
      where: { appliedAt: IsNull(), effectiveFrom: LessThanOrEqual(horizon) },
    });
    const contracts = new Map(due.map((r) => [r.contractId, r.tenantId]));
    let applied = 0;
    for (const [id, tenantId] of contracts) {
      try {
        await this.dataSource.transaction(async (manager) => {
          const contract = await manager.findOne(Contract, {
            where: { id, tenantId },
            lock: { mode: 'pessimistic_write' },
          });
          if (contract) await this.sync(manager, contract);
        });
        applied++;
      } catch (err) {
        this.logger.error(`تعذر تطبيق تغيير بدل الإجازة للعقد ${id}`, err);
      }
    }
    return applied;
  }
}
