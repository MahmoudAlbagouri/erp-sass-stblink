// src/modules/salaries/salary-history.service.ts
import {
  BadRequestException,
  Injectable,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import { Cron } from '@nestjs/schedule';
import { InjectDataSource } from '@nestjs/typeorm';
import {
  DataSource,
  EntityManager,
  IsNull,
  LessThanOrEqual,
  Not,
} from 'typeorm';
import { addDays } from 'date-fns';
import { scopedEmployeeWhere } from '../branches/branch-scope';
import { Salary } from './entities/salary.entity';
import { SalaryChange } from './entities/salary-change.entity';
import {
  CreateSalaryChangeDto,
  UpdateSalaryChangeDto,
} from './dto/salary-change.dto';
import {
  amountsOf,
  ensureSalaryHistory,
  givenAmounts,
  recordSalaryChange,
  syncSalary,
  totalOf,
  type SalaryActor,
} from './salary-history';
import { dayKeyOf } from '../../common/utils/date.utils';
import { tenantCalendarOf } from '../../common/utils/timezone.util';

/** حالة الفترة يوم العرض */
export type SalaryChangeStatus = 'current' | 'past' | 'scheduled';

/** أبعد تاريخ سريان يُقبل: سنتان من اليوم (يمنع خطأ كتابة كسنة 2207) */
const MAX_AHEAD_DAYS = 730;

export function assertEffectiveDay(day: string, today: string): void {
  const limit = dayKeyOf(
    addDays(new Date(`${today}T00:00:00`), MAX_AHEAD_DAYS),
  );
  if (day > limit) {
    throw new BadRequestException(
      `تاريخ السريان ${day} بعيد جداً — لا يتجاوز سنتين من اليوم`,
    );
  }
}

@Injectable()
export class SalaryHistoryService {
  private readonly logger = new Logger(SalaryHistoryService.name);

  constructor(@InjectDataSource() private readonly dataSource: DataSource) {}

  /** صف راتب تراه الشركة ونطاق فروع المستخدم، مقفولاً للتعديل */
  private async lockedSalary(
    manager: EntityManager,
    salaryId: string,
    tenantId: string,
  ): Promise<Salary> {
    const visible = await manager.exists(Salary, {
      where: { id: salaryId, tenantId, ...scopedEmployeeWhere() },
    });
    const salary =
      visible &&
      (await manager.findOne(Salary, {
        where: { id: salaryId, tenantId },
        lock: { mode: 'pessimistic_write' },
      }));
    if (!salary) throw new NotFoundException('الراتب غير موجود');
    return salary;
  }

  private async changeOf(
    manager: EntityManager,
    changeId: string,
    tenantId: string,
  ): Promise<SalaryChange> {
    const change = await manager.findOne(SalaryChange, {
      where: { id: changeId, tenantId },
    });
    if (!change) throw new NotFoundException('الفترة غير موجودة في سجل الراتب');
    return change;
  }

  private async assertDayFree(
    manager: EntityManager,
    salary: Salary,
    day: string,
    except?: string,
  ): Promise<void> {
    const taken = await manager.exists(SalaryChange, {
      where: {
        salaryId: salary.id,
        tenantId: salary.tenantId,
        effectiveFrom: day,
        ...(except ? { id: Not(except) } : {}),
      },
    });
    if (taken) {
      throw new BadRequestException(
        `يوجد راتب يسري من ${day} في السجل — عدّله بدلاً من إضافة آخر بنفس التاريخ`,
      );
    }
  }

  /** سجل راتب الموظف من الأحدث، بحالة كل فترة اليوم */
  async list(salaryId: string, tenantId: string) {
    const salary = await this.dataSource.manager.findOne(Salary, {
      where: { id: salaryId, tenantId, ...scopedEmployeeWhere() },
    });
    if (!salary) throw new NotFoundException('الراتب غير موجود');
    const { today } = await tenantCalendarOf(this.dataSource.manager, tenantId);
    const rows = await this.dataSource.manager.find(SalaryChange, {
      where: { salaryId, tenantId },
      order: { effectiveFrom: 'DESC' },
    });
    const current = rows.find((row) => dayKeyOf(row.effectiveFrom) <= today);
    return {
      salaryId,
      employeeId: salary.employeeId,
      today,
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
  }

  /** فترة تُضاف للسجل: راتب سابق قبل السجل، أو تغيير قادم يُجدول */
  async add(
    salaryId: string,
    dto: CreateSalaryChangeDto,
    tenantId: string,
    actor: SalaryActor,
  ) {
    await this.dataSource.transaction(async (manager) => {
      const salary = await this.lockedSalary(manager, salaryId, tenantId);
      const { today } = await tenantCalendarOf(manager, tenantId);
      assertEffectiveDay(dto.effectiveFrom, today);
      await ensureSalaryHistory(manager, salary);
      await this.assertDayFree(manager, salary, dto.effectiveFrom);
      await recordSalaryChange(manager, {
        salary,
        effectiveFrom: dto.effectiveFrom,
        amounts: amountsOf(dto),
        reason: dto.reason,
        note: dto.note,
        actor,
      });
    });
    return this.list(salaryId, tenantId);
  }

  /** تعديل فترة: تاريخها أو مبالغها أو سببها، ثم يُطابَق الراتب الحالي */
  async update(
    changeId: string,
    dto: UpdateSalaryChangeDto,
    tenantId: string,
    actor: SalaryActor,
  ) {
    const salaryId = await this.dataSource.transaction(async (manager) => {
      const { salaryId } = await this.changeOf(manager, changeId, tenantId);
      const salary = await this.lockedSalary(manager, salaryId, tenantId);
      const change = await this.changeOf(manager, changeId, tenantId);
      if (
        dto.effectiveFrom &&
        dto.effectiveFrom !== dayKeyOf(change.effectiveFrom)
      ) {
        const { today } = await tenantCalendarOf(manager, tenantId);
        assertEffectiveDay(dto.effectiveFrom, today);
        await this.assertDayFree(manager, salary, dto.effectiveFrom, change.id);
        change.effectiveFrom = dto.effectiveFrom;
      }
      const amounts = amountsOf({ ...amountsOf(change), ...givenAmounts(dto) });
      Object.assign(change, amounts, {
        totalSalary: totalOf(amounts),
        reason: dto.reason ?? change.reason,
        note: dto.note !== undefined ? dto.note.trim() || null : change.note,
        appliedAt: null,
        createdById: actor.id,
        createdByName: actor.name ?? change.createdByName,
      });
      await manager.save(SalaryChange, change);
      await syncSalary(manager, salary);
      return salaryId;
    });
    return this.list(salaryId, tenantId);
  }

  /**
   * حذف فترة. آخر راتب سرى حتى اليوم لا يُحذف وحده (يبقى للموظف راتب)؛ حذف
   * الفترة الحالية يعيد الراتب لما قبلها.
   */
  async remove(changeId: string, tenantId: string) {
    const salaryId = await this.dataSource.transaction(async (manager) => {
      const { salaryId } = await this.changeOf(manager, changeId, tenantId);
      const salary = await this.lockedSalary(manager, salaryId, tenantId);
      const change = await this.changeOf(manager, changeId, tenantId);
      const { today } = await tenantCalendarOf(manager, tenantId);
      if (dayKeyOf(change.effectiveFrom) <= today) {
        const others = await manager.count(SalaryChange, {
          where: {
            salaryId,
            tenantId,
            id: Not(change.id),
            effectiveFrom: LessThanOrEqual(today),
          },
        });
        if (!others) {
          throw new BadRequestException(
            'هذا هو الراتب الوحيد الساري في السجل — عدّله بدلاً من حذفه',
          );
        }
      }
      await manager.softRemove(SalaryChange, change);
      await syncSalary(manager, salary);
      return salaryId;
    });
    return this.list(salaryId, tenantId);
  }

  /**
   * كل ساعة: ما حان يوم سريانه (بتقويم كل شركة) يُطبَّق على صف الراتب، فيقرؤه
   * المسير ونهاية الخدمة من يومه.
   */
  @Cron('0 7 * * * *', { name: 'salary-changes-due' })
  async applyDue(): Promise<number> {
    const horizon = dayKeyOf(addDays(new Date(), 1));
    const due = await this.dataSource.manager.find(SalaryChange, {
      select: { salaryId: true, tenantId: true },
      where: { appliedAt: IsNull(), effectiveFrom: LessThanOrEqual(horizon) },
    });
    const salaries = new Map(due.map((row) => [row.salaryId, row.tenantId]));
    let applied = 0;
    for (const [salaryId, tenantId] of salaries) {
      try {
        await this.dataSource.transaction(async (manager) => {
          const salary = await manager.findOne(Salary, {
            where: { id: salaryId, tenantId },
            lock: { mode: 'pessimistic_write' },
          });
          if (salary) await syncSalary(manager, salary);
        });
        applied++;
      } catch (err) {
        this.logger.error(`تعذر تطبيق تغيير الراتب ${salaryId}`, err);
      }
    }
    return applied;
  }
}
