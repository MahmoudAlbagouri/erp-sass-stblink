// src/modules/attendance/shift-planning.service.ts
// تخطيط الدوام: من يعمل بأي وردية من أي يوم (تعيين بتاريخ سريان، فردي أو
// جماعي)، ودورات التناوب، وفترات رمضان. التقييم يقرأها من جدول الدوام
// (shifts/utils/roster.ts)؛ هنا كتابتها وقواعدها:
//  - التعيين سطر جديد بتاريخه، لا تعديل لما قبله. بأثر رجعي ممنوع في فترة مقفلة.
//  - أول تعيين لموظف يحفظ قبله ورديته القديمة، فلا يتغير حساب ما مضى.
//  - employees.shift_id يبقى وردية اليوم (للعرض والتوافق)، ويُزامن كل ساعة.
import {
  BadRequestException,
  ConflictException,
  Injectable,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import { Cron } from '@nestjs/schedule';
import {
  DataSource,
  EntityManager,
  In,
  LessThanOrEqual,
  MoreThanOrEqual,
} from 'typeorm';
import type { CurrentUserData } from '../../common/decorators/current-user.decorator';
import { tenantCalendarOf } from '../../common/utils/timezone.util';
import {
  scopedBranchIds,
  assertEmployeeVisible,
  scopedEmployeeIds,
} from '../branches/branch-scope';
import { Employee } from '../employees/entities/employee.entity';
import { ShiftAssignment } from '../shifts/entities/shift-assignment.entity';
import { ShiftRotation } from '../shifts/entities/shift-rotation.entity';
import { Shift } from '../shifts/entities/shift.entity';
import { SpecialPeriod } from '../shifts/entities/special-period.entity';
import { User } from '../users/entities/user.entity';
import { dayDiff, isValidDay, toDayKey } from './attendance-days';
import {
  AttendanceLockService,
  assertOpenFrom,
} from './attendance-lock.service';
import type {
  AssignShiftDto,
  CreateRotationDto,
  CreateSpecialPeriodDto,
  SpecialPeriodQueryDto,
  UpdateRotationDto,
  UpdateSpecialPeriodDto,
} from './dto/shift-planning.dto';

/** أول تعيين لموظف: ورديته قبل جدول الدوام تسري من هذا اليوم */
export const BASELINE_DAY = '2000-01-01';
const MAX_PLAN_AHEAD_DAYS = 366;
const MAX_SPECIAL_PERIOD_DAYS = 40;

export interface AssignmentView {
  id: string;
  employeeId: string;
  effectiveFrom: string;
  shiftId: string | null;
  shiftName: string | null;
  rotationId: string | null;
  rotationName: string | null;
  note: string | null;
  createdByName: string | null;
  createdAt: Date;
  /** يسري اليوم (آخر سطر بدأ) */
  current: boolean;
  /** لم يبدأ بعد: يُحذف */
  planned: boolean;
}

@Injectable()
export class ShiftPlanningService {
  private readonly logger = new Logger(ShiftPlanningService.name);

  constructor(
    private readonly dataSource: DataSource,
    private readonly lock: AttendanceLockService,
  ) {}

  // ═════════════════════════════ التعيين ═════════════════════════════

  /** سجل دوام موظف: كل سطر بتاريخ سريانه، والساري اليوم معلَّم */
  async assignmentsOf(
    tenantId: string,
    employeeId: string,
  ): Promise<AssignmentView[]> {
    const manager = this.dataSource.manager;
    const employee = await manager.findOne(Employee, {
      where: { id: employeeId, tenantId },
      select: { id: true, branchId: true },
    });
    if (!employee) throw new NotFoundException('الموظف غير موجود');
    assertEmployeeVisible(employee, 'الموظف غير موجود');

    const [{ today }, rows, shifts, rotations] = await Promise.all([
      tenantCalendarOf(manager, tenantId),
      manager.find(ShiftAssignment, {
        where: { tenantId, employeeId },
        order: { effectiveFrom: 'DESC' },
      }),
      manager.find(Shift, {
        where: { tenantId },
        select: { id: true, name: true },
      }),
      manager.find(ShiftRotation, {
        where: { tenantId },
        select: { id: true, name: true },
      }),
    ]);
    const shiftName = new Map(shifts.map((s) => [s.id, s.name]));
    const rotationName = new Map(rotations.map((r) => [r.id, r.name]));
    const current = rows.find((r) => toDayKey(r.effectiveFrom) <= today);
    return rows.map((row) => ({
      id: row.id,
      employeeId: row.employeeId,
      effectiveFrom: toDayKey(row.effectiveFrom),
      shiftId: row.shiftId ?? null,
      shiftName: row.shiftId ? (shiftName.get(row.shiftId) ?? null) : null,
      rotationId: row.rotationId ?? null,
      rotationName: row.rotationId
        ? (rotationName.get(row.rotationId) ?? null)
        : null,
      note: row.note ?? null,
      createdByName: row.createdByName ?? null,
      createdAt: row.createdAt,
      current: row.id === current?.id,
      planned: toDayKey(row.effectiveFrom) > today,
    }));
  }

  /**
   * يعيّن دواماً لموظفين من يوم: وردية، أو تناوب، أو لا شيء. يوم مضى يُقبل ما لم
   * يكن مقفلاً للشركة أو صُرف راتب شهره (أو ما بعده) لأحدهم.
   */
  async assign(
    dto: AssignShiftDto,
    user: CurrentUserData,
  ): Promise<{ assigned: number; effectiveFrom: string }> {
    const { tenantId } = user;
    if (dto.shiftId && dto.rotationId) {
      throw new BadRequestException('وردية أو تناوب، لا الاثنان');
    }
    const ids = [...new Set(dto.employeeIds)];
    const from = dto.effectiveFrom;
    if (!isValidDay(from))
      throw new BadRequestException('تاريخ السريان غير صالح');

    return this.dataSource.transaction(async (manager) => {
      const { today } = await tenantCalendarOf(manager, tenantId);
      if (dayDiff(today, from) > MAX_PLAN_AHEAD_DAYS) {
        throw new BadRequestException('يُخطَّط الدوام لسنة قادمة على الأكثر');
      }
      await this.assertTargetExists(manager, tenantId, dto);

      const allowed = scopedBranchIds();
      const team = scopedEmployeeIds();
      const employees = await manager.find(Employee, {
        where: {
          tenantId,
          id: In(team ? ids.filter((id) => team.includes(id)) : ids),
          ...(allowed ? { branchId: In(allowed) } : {}),
        },
        select: { id: true, shiftId: true, branchId: true },
      });
      if (employees.length !== ids.length) {
        throw new NotFoundException('موظف غير موجود أو خارج فروعك');
      }
      // بأثر رجعي: لا يمس يوماً مقفلاً ولا شهراً صُرف راتبه
      if (from < today) await assertOpenFrom(manager, tenantId, from, ids);

      const actor = await manager.findOne(User, {
        where: { id: user.id },
        select: { id: true, username: true, email: true },
      });
      const stamp = {
        tenantId,
        createdById: user.id,
        createdByName: actor?.username ?? actor?.email ?? null,
      };
      const existing = await manager.find(ShiftAssignment, {
        where: { tenantId, employeeId: In(ids) },
        select: { id: true, employeeId: true, effectiveFrom: true },
      });
      const hasRows = new Set(existing.map((r) => r.employeeId));
      const sameDay = new Map(
        existing
          .filter((r) => toDayKey(r.effectiveFrom) === from)
          .map((r) => [r.employeeId, r.id]),
      );

      for (const employee of employees) {
        // أول تعيين: ورديته القديمة تبقى لما قبله
        if (!hasRows.has(employee.id) && from > BASELINE_DAY) {
          await manager.save(
            manager.create(ShiftAssignment, {
              tenantId,
              employeeId: employee.id,
              shiftId: employee.shiftId ?? null,
              rotationId: null,
              effectiveFrom: BASELINE_DAY,
              note: 'الوردية قبل جدول الدوام',
              createdById: null,
              createdByName: null,
            }),
          );
        }
        const row = {
          ...stamp,
          employeeId: employee.id,
          shiftId: dto.shiftId ?? null,
          rotationId: dto.rotationId ?? null,
          effectiveFrom: from,
          note: dto.note?.trim() || null,
        };
        const replaced = sameDay.get(employee.id);
        if (replaced) await manager.update(ShiftAssignment, replaced, row);
        else await manager.save(manager.create(ShiftAssignment, row));
      }

      await syncCurrentShifts(manager, tenantId, today, ids);
      return { assigned: employees.length, effectiveFrom: from };
    });
  }

  /** حذف تعيين لم يبدأ بعد (ما بدأ صار تاريخاً: يُصحَّح بتعيين جديد) */
  async removeAssignment(id: string, tenantId: string): Promise<void> {
    await this.dataSource.transaction(async (manager) => {
      const row = await manager.findOne(ShiftAssignment, {
        where: { id, tenantId },
      });
      if (!row) throw new NotFoundException('التعيين غير موجود');
      const employee = await manager.findOne(Employee, {
        where: { id: row.employeeId, tenantId },
        select: { id: true, branchId: true },
      });
      assertEmployeeVisible(employee, 'التعيين غير موجود');
      const { today } = await tenantCalendarOf(manager, tenantId);
      if (toDayKey(row.effectiveFrom) <= today) {
        throw new ConflictException(
          'بدأ هذا التعيين: صحّحه بتعيين جديد من التاريخ المطلوب',
        );
      }
      await manager.delete(ShiftAssignment, { id, tenantId });
    });
  }

  /**
   * تغيير وردية الموظف من ملفه: يُسجَّل تعييناً من اليوم (وقبله ورديته
   * القديمة إن لم يكن له سجل). يُستدعى داخل معاملة تعديل الموظف.
   */
  static async recordProfileChange(
    manager: EntityManager,
    tenantId: string,
    employeeId: string,
    previousShiftId: string | null,
    shiftId: string | null,
    actorUserId?: string | null,
  ): Promise<void> {
    const { today } = await tenantCalendarOf(manager, tenantId);
    const rows = await manager.find(ShiftAssignment, {
      where: { tenantId, employeeId },
      select: { id: true, effectiveFrom: true },
    });
    if (rows.length === 0) {
      await manager.save(
        manager.create(ShiftAssignment, {
          tenantId,
          employeeId,
          shiftId: previousShiftId,
          effectiveFrom: BASELINE_DAY,
          note: 'الوردية قبل جدول الدوام',
        }),
      );
    }
    const same = rows.find((r) => toDayKey(r.effectiveFrom) === today);
    const row = {
      tenantId,
      employeeId,
      shiftId,
      rotationId: null,
      effectiveFrom: today,
      note: 'من ملف الموظف',
      createdById: actorUserId ?? null,
    };
    if (same) await manager.update(ShiftAssignment, same.id, row);
    else await manager.save(manager.create(ShiftAssignment, row));
  }

  private async assertTargetExists(
    manager: EntityManager,
    tenantId: string,
    dto: Pick<AssignShiftDto, 'shiftId' | 'rotationId'>,
  ): Promise<void> {
    if (dto.shiftId) {
      const found = await manager.exists(Shift, {
        where: { id: dto.shiftId, tenantId },
      });
      if (!found) throw new NotFoundException('الوردية غير موجودة');
    }
    if (dto.rotationId) {
      const found = await manager.exists(ShiftRotation, {
        where: { id: dto.rotationId, tenantId },
      });
      if (!found) throw new NotFoundException('التناوب غير موجود');
    }
  }

  /** وردية اليوم لكل موظف له تعيين بدأ: كل ساعة (تعيين مخطَّط يبدأ بيومه) */
  @Cron('0 7 * * * *')
  async syncAll(): Promise<void> {
    const tenants = await this.dataSource.query<{ tenantId: string }[]>(
      `SELECT DISTINCT tenant_id AS "tenantId" FROM shift_assignments`,
    );
    for (const { tenantId } of tenants) {
      try {
        const manager = this.dataSource.manager;
        const { today } = await tenantCalendarOf(manager, tenantId);
        await syncCurrentShifts(manager, tenantId, today);
      } catch (err) {
        this.logger.error(
          `مزامنة ورديات ${tenantId}: ${(err as Error).message}`,
        );
      }
    }
  }

  // ═════════════════════════════ التناوب ═════════════════════════════

  findRotations(tenantId: string): Promise<ShiftRotation[]> {
    return this.dataSource.manager.find(ShiftRotation, {
      where: { tenantId },
      order: { name: 'ASC' },
    });
  }

  async createRotation(
    tenantId: string,
    dto: CreateRotationDto,
  ): Promise<ShiftRotation> {
    const manager = this.dataSource.manager;
    await this.assertCycle(manager, tenantId, dto.cycle);
    if (!isValidDay(dto.anchorDate)) {
      throw new BadRequestException('يوم بداية الدورة غير صالح');
    }
    return manager.save(
      manager.create(ShiftRotation, {
        tenantId,
        name: dto.name.trim(),
        cycle: dto.cycle,
        anchorDate: dto.anchorDate,
      }),
    );
  }

  /**
   * تعديل التناوب: الاسم دائماً؛ الدورة ويوم بدايتها ما لم يحكم أياماً مضت
   * لأحد (غيّرها بتناوب جديد يُعيَّن من تاريخ، فلا يتغير حساب ما مضى).
   */
  async updateRotation(
    id: string,
    tenantId: string,
    dto: UpdateRotationDto,
  ): Promise<ShiftRotation> {
    const manager = this.dataSource.manager;
    const rotation = await manager.findOne(ShiftRotation, {
      where: { id, tenantId },
    });
    if (!rotation) throw new NotFoundException('التناوب غير موجود');
    const pattern =
      (dto.cycle &&
        JSON.stringify(dto.cycle) !== JSON.stringify(rotation.cycle)) ||
      (dto.anchorDate && dto.anchorDate !== toDayKey(rotation.anchorDate));
    if (pattern) {
      const { today } = await tenantCalendarOf(manager, tenantId);
      const governs = await manager.exists(ShiftAssignment, {
        where: {
          tenantId,
          rotationId: id,
          effectiveFrom: LessThanOrEqual(today),
        },
      });
      if (governs) {
        throw new ConflictException(
          'التناوب يحكم أياماً مضت: أنشئ تناوباً بالدورة الجديدة وعيّنه من تاريخ',
        );
      }
      if (dto.cycle) await this.assertCycle(manager, tenantId, dto.cycle);
      if (dto.anchorDate && !isValidDay(dto.anchorDate)) {
        throw new BadRequestException('يوم بداية الدورة غير صالح');
      }
    }
    Object.assign(rotation, {
      ...(dto.name ? { name: dto.name.trim() } : {}),
      ...(dto.cycle ? { cycle: dto.cycle } : {}),
      ...(dto.anchorDate ? { anchorDate: dto.anchorDate } : {}),
    });
    return manager.save(rotation);
  }

  async removeRotation(id: string, tenantId: string): Promise<void> {
    const manager = this.dataSource.manager;
    const used = await manager.exists(ShiftAssignment, {
      where: { tenantId, rotationId: id },
    });
    if (used) {
      throw new ConflictException('التناوب معيَّن لموظفين: لا يُحذف');
    }
    const result = await manager.delete(ShiftRotation, { id, tenantId });
    if (!result.affected) throw new NotFoundException('التناوب غير موجود');
  }

  private async assertCycle(
    manager: EntityManager,
    tenantId: string,
    cycle: (string | null)[],
  ): Promise<void> {
    const uuid =
      /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
    if (
      cycle.some(
        (id) => id !== null && (typeof id !== 'string' || !uuid.test(id)),
      )
    ) {
      throw new BadRequestException('كل يوم في الدورة وردية أو راحة');
    }
    const ids = [...new Set(cycle.filter((id): id is string => !!id))];
    if (ids.length === 0) {
      throw new BadRequestException('الدورة تحتاج يوم عمل واحداً على الأقل');
    }
    const found = await manager.count(Shift, {
      where: { tenantId, id: In(ids) },
    });
    if (found !== ids.length) {
      throw new NotFoundException('وردية في الدورة غير موجودة');
    }
  }

  // ═════════════════════════════ الفترات الخاصة ═════════════════════════════

  findSpecialPeriods(
    tenantId: string,
    query: SpecialPeriodQueryDto,
  ): Promise<SpecialPeriod[]> {
    return this.dataSource.manager.find(SpecialPeriod, {
      where: {
        tenantId,
        ...(query.year
          ? {
              startDate: LessThanOrEqual(`${query.year}-12-31`),
              endDate: MoreThanOrEqual(`${query.year}-01-01`),
            }
          : {}),
      },
      order: { startDate: 'ASC' },
    });
  }

  async createSpecialPeriod(
    tenantId: string,
    dto: CreateSpecialPeriodDto,
  ): Promise<SpecialPeriod> {
    const kind = dto.kind ?? 'ramadan';
    this.assertPeriodRange(dto.startDate, dto.endDate);
    await this.assertNoOverlap(tenantId, kind, dto.startDate, dto.endDate);
    await this.lock.assertCompanyRangeOpen(
      tenantId,
      dto.startDate,
      dto.endDate,
    );
    const manager = this.dataSource.manager;
    return manager.save(
      manager.create(SpecialPeriod, {
        tenantId,
        kind,
        name: dto.name.trim(),
        startDate: dto.startDate,
        endDate: dto.endDate,
      }),
    );
  }

  async updateSpecialPeriod(
    id: string,
    tenantId: string,
    dto: UpdateSpecialPeriodDto,
  ): Promise<SpecialPeriod> {
    const manager = this.dataSource.manager;
    const period = await manager.findOne(SpecialPeriod, {
      where: { id, tenantId },
    });
    if (!period) throw new NotFoundException('الفترة غير موجودة');
    const startDate = dto.startDate ?? toDayKey(period.startDate);
    const endDate = dto.endDate ?? toDayKey(period.endDate);
    this.assertPeriodRange(startDate, endDate);
    if (
      startDate !== toDayKey(period.startDate) ||
      endDate !== toDayKey(period.endDate)
    ) {
      await this.assertNoOverlap(tenantId, period.kind, startDate, endDate, id);
      // القديمة والجديدة معاً: تغيير الفترة يمس أيامهما كلتيهما
      await this.lock.assertCompanyRangeOpen(
        tenantId,
        toDayKey(period.startDate),
        toDayKey(period.endDate),
      );
      await this.lock.assertCompanyRangeOpen(tenantId, startDate, endDate);
    }
    Object.assign(period, {
      ...(dto.name ? { name: dto.name.trim() } : {}),
      startDate,
      endDate,
    });
    return manager.save(period);
  }

  async removeSpecialPeriod(id: string, tenantId: string): Promise<void> {
    const manager = this.dataSource.manager;
    const period = await manager.findOne(SpecialPeriod, {
      where: { id, tenantId },
    });
    if (!period) throw new NotFoundException('الفترة غير موجودة');
    await this.lock.assertCompanyRangeOpen(
      tenantId,
      toDayKey(period.startDate),
      toDayKey(period.endDate),
    );
    await manager.delete(SpecialPeriod, { id, tenantId });
  }

  private assertPeriodRange(startDate: string, endDate: string): void {
    if (!isValidDay(startDate) || !isValidDay(endDate)) {
      throw new BadRequestException('تاريخ الفترة غير صالح');
    }
    if (endDate < startDate) {
      throw new BadRequestException('نهاية الفترة قبل بدايتها');
    }
    if (dayDiff(startDate, endDate) + 1 > MAX_SPECIAL_PERIOD_DAYS) {
      throw new BadRequestException(
        `الفترة لا تتجاوز ${MAX_SPECIAL_PERIOD_DAYS} يوماً`,
      );
    }
  }

  private async assertNoOverlap(
    tenantId: string,
    kind: string,
    startDate: string,
    endDate: string,
    exceptId?: string,
  ): Promise<void> {
    const overlapping = await this.dataSource.manager.find(SpecialPeriod, {
      where: {
        tenantId,
        kind: kind as SpecialPeriod['kind'],
        startDate: LessThanOrEqual(endDate),
        endDate: MoreThanOrEqual(startDate),
      },
      select: { id: true },
    });
    if (overlapping.some((p) => p.id !== exceptId)) {
      throw new ConflictException('الفترة تتداخل مع فترة أخرى من نوعها');
    }
  }
}

/**
 * وردية ملف الموظف = وردية تعيينه الساري اليوم (null لتناوب أو بلا دوام). للعرض
 * والتوافق: التقييم يقرأ التعيينات نفسها.
 */
export async function syncCurrentShifts(
  manager: EntityManager,
  tenantId: string,
  today: string,
  employeeIds?: string[],
): Promise<void> {
  await manager.query(
    `UPDATE employees e SET shift_id = cur.shift_id
       FROM (SELECT DISTINCT ON (employee_id) employee_id, shift_id
               FROM shift_assignments
              WHERE tenant_id = $1 AND effective_from <= $2
                ${employeeIds ? 'AND employee_id = ANY($3::uuid[])' : ''}
              ORDER BY employee_id, effective_from DESC) cur
      WHERE e.id = cur.employee_id
        AND e.tenant_id = $1
        AND e.shift_id IS DISTINCT FROM cur.shift_id`,
    employeeIds ? [tenantId, today, employeeIds] : [tenantId, today],
  );
}
