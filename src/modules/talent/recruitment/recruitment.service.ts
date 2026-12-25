// src/modules/talent/recruitment/recruitment.service.ts
// التوظيف: وظيفة شاغرة (مسودة ← مفتوحة ← معلّقة/مغلقة بسبب) ومرشحوها بمراحلهم،
// وكل انتقال يُحفظ بوقته ومن نقله وسببه. اكتمال العدد بالتعيين يغلقها «شُغلت».
import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import { DataSource, EntityManager } from 'typeorm';
import {
  assertBranchAllowed,
  assertBranchVisible,
  restrictToScopedBranches,
} from '../../branches/branch-scope';
import { Branch } from '../../branches/entities/branch.entity';
import { Department } from '../../departments/entities/department.entity';
import { Employee } from '../../employees/entities/employee.entity';
import { JobCandidate, JobOpening } from '../entities/recruitment.entity';
import {
  CreateCandidateDto,
  CreateOpeningDto,
  MoveCandidateDto,
  OpeningStatusDto,
  UpdateCandidateDto,
  UpdateOpeningDto,
} from '../dto/recruitment.dto';

const NOT_FOUND = 'الوظيفة غير موجودة';
const CANDIDATE_NOT_FOUND = 'المرشح غير موجود';
const blank = (value?: string | null) => value?.trim() || null;

/** وظيفة بأعداد مرشحيها في كل مرحلة */
export interface OpeningView extends JobOpening {
  stages: Record<string, number>;
  hired: number;
}

@Injectable()
export class RecruitmentService {
  constructor(@InjectDataSource() private readonly dataSource: DataSource) {}

  async openings(tenantId: string): Promise<OpeningView[]> {
    const qb = this.dataSource
      .getRepository(JobOpening)
      .createQueryBuilder('o')
      .leftJoin('o.department', 'd')
      .addSelect(['d.id', 'd.name'])
      .leftJoin('o.branch', 'b')
      .addSelect(['b.id', 'b.name'])
      .where('o.tenantId = :tenantId', { tenantId });
    restrictToScopedBranches(qb, 'o.branchId');
    const openings = await qb
      .orderBy(
        `CASE o.status WHEN 'open' THEN 0 WHEN 'on_hold' THEN 1 WHEN 'draft' THEN 2 ELSE 3 END`,
      )
      .addOrderBy('o.createdAt', 'DESC')
      .getMany();
    if (!openings.length) return [];
    const counts = await this.dataSource
      .getRepository(JobCandidate)
      .createQueryBuilder('c')
      .select('c.openingId', 'openingId')
      .addSelect('c.stage', 'stage')
      .addSelect('COUNT(*)::int', 'count')
      .where('c.tenantId = :tenantId', { tenantId })
      .andWhere('c.openingId IN (:...ids)', { ids: openings.map((o) => o.id) })
      .groupBy('c.openingId')
      .addGroupBy('c.stage')
      .getRawMany<{ openingId: string; stage: string; count: number }>();
    return openings.map((opening) => {
      const stages = Object.fromEntries(
        counts
          .filter((c) => c.openingId === opening.id)
          .map((c) => [c.stage, c.count]),
      );
      return { ...opening, stages, hired: stages.hired ?? 0 };
    });
  }

  async create(tenantId: string, dto: CreateOpeningDto, actorUserId: string) {
    const manager = this.dataSource.manager;
    await this.assertRefs(manager, tenantId, dto.departmentId, dto.branchId);
    return manager.save(
      manager.create(JobOpening, {
        tenantId,
        title: dto.title,
        departmentId: dto.departmentId ?? null,
        branchId: dto.branchId ?? null,
        headcount: dto.headcount ?? 1,
        employmentType: dto.employmentType ?? 'full_time',
        description: blank(dto.description),
        targetDate: dto.targetDate?.slice(0, 10) ?? null,
        status: 'draft',
        createdById: actorUserId,
      }),
    );
  }

  async update(tenantId: string, id: string, dto: UpdateOpeningDto) {
    return this.dataSource.transaction(async (manager) => {
      const opening = await this.lockedOpening(manager, tenantId, id);
      if (opening.status === 'closed') {
        throw new ConflictException('الوظيفة مغلقة');
      }
      await this.assertRefs(manager, tenantId, dto.departmentId, dto.branchId);
      Object.assign(opening, {
        ...(dto.title !== undefined && { title: dto.title }),
        ...(dto.departmentId !== undefined && {
          departmentId: dto.departmentId ?? null,
        }),
        ...(dto.branchId !== undefined && { branchId: dto.branchId ?? null }),
        ...(dto.headcount !== undefined && { headcount: dto.headcount }),
        ...(dto.employmentType !== undefined && {
          employmentType: dto.employmentType,
        }),
        ...(dto.description !== undefined && {
          description: blank(dto.description),
        }),
        ...(dto.targetDate !== undefined && {
          targetDate: dto.targetDate?.slice(0, 10) ?? null,
        }),
      });
      return manager.save(opening);
    });
  }

  /** فتح أو تعليق أو إغلاق (بسبب). المغلقة لا تُفتح ثانية: أنشئ وظيفة جديدة */
  async setStatus(tenantId: string, id: string, dto: OpeningStatusDto) {
    return this.dataSource.transaction(async (manager) => {
      const opening = await this.lockedOpening(manager, tenantId, id);
      if (opening.status === 'closed') {
        throw new ConflictException('الوظيفة مغلقة: أنشئ وظيفة جديدة');
      }
      if (dto.status === 'draft' && opening.openedAt) {
        throw new ConflictException('فُتحت الوظيفة: لا تعود مسودة');
      }
      opening.status = dto.status;
      if (dto.status === 'open' && !opening.openedAt)
        opening.openedAt = new Date();
      if (dto.status === 'closed') {
        opening.closedAt = new Date();
        opening.closeReason = dto.closeReason ?? 'other';
      }
      return manager.save(opening);
    });
  }

  async candidates(tenantId: string, openingId: string) {
    await this.lockedOpening(
      this.dataSource.manager,
      tenantId,
      openingId,
      false,
    );
    return this.dataSource.getRepository(JobCandidate).find({
      where: { tenantId, openingId },
      order: { stageChangedAt: 'DESC' },
    });
  }

  async addCandidate(
    tenantId: string,
    openingId: string,
    dto: CreateCandidateDto,
    actorUserId: string,
  ) {
    return this.dataSource.transaction(async (manager) => {
      const opening = await this.lockedOpening(manager, tenantId, openingId);
      if (opening.status !== 'open') {
        throw new ConflictException('يُضاف المرشحون للوظيفة المفتوحة فقط');
      }
      const now = new Date();
      return manager.save(
        manager.create(JobCandidate, {
          tenantId,
          openingId,
          fullName: dto.fullName,
          phone: blank(dto.phone),
          email: blank(dto.email),
          source: dto.source ?? 'other',
          expectedSalary: dto.expectedSalary ?? null,
          rating: dto.rating ?? null,
          notes: blank(dto.notes),
          stage: 'applied',
          stageChangedAt: now,
          history: [
            { stage: 'applied', at: now.toISOString(), byId: actorUserId },
          ],
        }),
      );
    });
  }

  async updateCandidate(tenantId: string, id: string, dto: UpdateCandidateDto) {
    return this.dataSource.transaction(async (manager) => {
      const candidate = await this.lockedCandidate(manager, tenantId, id);
      Object.assign(candidate, {
        ...(dto.fullName !== undefined && { fullName: dto.fullName }),
        ...(dto.phone !== undefined && { phone: blank(dto.phone) }),
        ...(dto.email !== undefined && { email: blank(dto.email) }),
        ...(dto.source !== undefined && { source: dto.source }),
        ...(dto.expectedSalary !== undefined && {
          expectedSalary: dto.expectedSalary ?? null,
        }),
        ...(dto.rating !== undefined && { rating: dto.rating ?? null }),
        ...(dto.notes !== undefined && { notes: blank(dto.notes) }),
      });
      return manager.save(candidate);
    });
  }

  /**
   * نقل مرشح لمرحلة: يُحفظ الانتقال بوقته ومن نقله. الرفض بسبب من القائمة،
   * والتعيين نهائي ويعدّ في عدد الوظيفة (اكتماله يغلقها «شُغلت»).
   */
  async move(
    tenantId: string,
    id: string,
    dto: MoveCandidateDto,
    actorUserId: string,
  ) {
    return this.dataSource.transaction(async (manager) => {
      const candidate = await this.lockedCandidate(manager, tenantId, id);
      const opening = await this.lockedOpening(
        manager,
        tenantId,
        candidate.openingId,
      );
      if (candidate.stage === 'hired') {
        throw new ConflictException('عُيّن المرشح: لا تتغير مرحلته');
      }
      if (candidate.stage === dto.stage) return candidate;
      if (
        opening.status === 'closed' &&
        dto.stage !== 'rejected' &&
        dto.stage !== 'withdrawn'
      ) {
        throw new ConflictException('الوظيفة مغلقة');
      }
      if (dto.stage === 'hired') {
        if (dto.employeeId) {
          const employee = await manager.findOne(Employee, {
            where: { id: dto.employeeId, tenantId },
            select: { id: true },
          });
          if (!employee) throw new NotFoundException('الموظف غير موجود');
          candidate.hiredEmployeeId = employee.id;
        }
      }
      const now = new Date();
      candidate.stage = dto.stage;
      candidate.stageChangedAt = now;
      candidate.rejectReason =
        dto.stage === 'rejected' ? (dto.reason ?? null) : null;
      candidate.history = [
        ...candidate.history,
        {
          stage: dto.stage,
          at: now.toISOString(),
          byId: actorUserId,
          ...(dto.stage === 'rejected' && { reason: dto.reason ?? null }),
          ...(blank(dto.note) && { note: blank(dto.note) }),
        },
      ];
      const saved = await manager.save(candidate);

      if (dto.stage === 'hired') {
        const hired = await manager.count(JobCandidate, {
          where: { tenantId, openingId: opening.id, stage: 'hired' },
        });
        if (hired >= opening.headcount && opening.status !== 'closed') {
          opening.status = 'closed';
          opening.closedAt = now;
          opening.closeReason = 'filled';
          await manager.save(opening);
        }
      }
      return saved;
    });
  }

  // ═══════════════════════════ مساعدات ═══════════════════════════

  private async assertRefs(
    manager: EntityManager,
    tenantId: string,
    departmentId?: string | null,
    branchId?: string | null,
  ): Promise<void> {
    if (departmentId) {
      const found = await manager.exists(Department, {
        where: { id: departmentId, tenantId },
      });
      if (!found) throw new BadRequestException('القسم غير موجود');
    }
    if (branchId) {
      const found = await manager.exists(Branch, {
        where: { id: branchId, tenantId },
      });
      if (!found) throw new BadRequestException('الفرع غير موجود');
      assertBranchAllowed(branchId);
    }
  }

  private async lockedOpening(
    manager: EntityManager,
    tenantId: string,
    id: string,
    lock = true,
  ): Promise<JobOpening> {
    const opening = await manager.findOne(JobOpening, {
      where: { id, tenantId },
      ...(lock && { lock: { mode: 'pessimistic_write' as const } }),
    });
    if (!opening) throw new NotFoundException(NOT_FOUND);
    // وظيفة بلا فرع للشركة كلها: لا يراها المقيّد بفروع
    assertBranchVisible(opening.branchId, NOT_FOUND);
    return opening;
  }

  private async lockedCandidate(
    manager: EntityManager,
    tenantId: string,
    id: string,
  ): Promise<JobCandidate> {
    const candidate = await manager.findOne(JobCandidate, {
      where: { id, tenantId },
      lock: { mode: 'pessimistic_write' },
    });
    if (!candidate) throw new NotFoundException(CANDIDATE_NOT_FOUND);
    const opening = await manager.findOne(JobOpening, {
      where: { id: candidate.openingId, tenantId },
      select: { id: true, branchId: true },
    });
    assertBranchVisible(opening?.branchId, CANDIDATE_NOT_FOUND);
    return candidate;
  }
}
