// src/modules/talent/performance/performance.service.ts
// تقييم الأداء: الدورة مسودة ← تُفتح لموظفين فينشأ لكل منهم تقييم يملؤه مديره
// المباشر (يوم الفتح) أو صاحب الصلاحية ← يُسلَّم بدرجة موزونة وتقدير ← يقرّ الموظف
// بالاطلاع. المسلَّم لا يُعدَّل.
import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import Decimal from 'decimal.js';
import { DataSource, EntityManager, In, Not } from 'typeorm';
import {
  scopedBranchIds,
  assertEmployeeVisible,
  restrictToScopedEmployeeRows,
  scopedEmployeeIds,
} from '../../branches/branch-scope';
import { PERMS } from '../../../common/constants/permissions';
import { DomainEvents } from '../../../common/events/domain-events';
import type { CurrentUserData } from '../../../common/types/auth.types';
import { Employee } from '../../employees/entities/employee.entity';
import {
  PerformanceReview,
  ReviewCycle,
  type ReviewCriterion,
} from '../entities/performance.entity';
import { ratingOf } from '../talent.constants';
import { hasPermission, visibleEmployees } from '../talent-access';
import {
  AcknowledgeReviewDto,
  CreateCycleDto,
  OpenCycleDto,
  ReviewQueryDto,
  SaveReviewDto,
  UpdateCycleDto,
} from '../dto/performance.dto';

const CYCLE_NOT_FOUND = 'دورة التقييم غير موجودة';
const REVIEW_NOT_FOUND = 'التقييم غير موجود';
const blank = (value?: string | null) => value?.trim() || null;

/** دورة بأعداد تقييماتها */
export interface CycleView extends ReviewCycle {
  counts: {
    total: number;
    pending: number;
    submitted: number;
    acknowledged: number;
  };
}

@Injectable()
export class PerformanceService {
  constructor(
    @InjectDataSource() private readonly dataSource: DataSource,
    private readonly events: DomainEvents,
  ) {}

  // ═══════════════════════════ الدورات ═══════════════════════════

  async cycles(tenantId: string): Promise<CycleView[]> {
    const cycles = await this.dataSource.getRepository(ReviewCycle).find({
      where: { tenantId },
      order: { periodStart: 'DESC', createdAt: 'DESC' },
    });
    if (!cycles.length) return [];
    const qb = this.dataSource
      .getRepository(PerformanceReview)
      .createQueryBuilder('r')
      .leftJoin('r.employee', 'e')
      .select('r.cycleId', 'cycleId')
      .addSelect('r.status', 'status')
      .addSelect('COUNT(*)::int', 'count')
      .where('r.tenantId = :tenantId', { tenantId })
      .andWhere('r.cycleId IN (:...ids)', { ids: cycles.map((c) => c.id) });
    restrictToScopedEmployeeRows(qb, 'e');
    const rows = await qb
      .groupBy('r.cycleId')
      .addGroupBy('r.status')
      .getRawMany<{ cycleId: string; status: string; count: number }>();
    return cycles.map((cycle) => {
      const mine = rows.filter((r) => r.cycleId === cycle.id);
      const of = (status: string) =>
        mine.find((r) => r.status === status)?.count ?? 0;
      return {
        ...cycle,
        counts: {
          total: mine.reduce((sum, r) => sum + r.count, 0),
          pending: of('pending'),
          submitted: of('submitted'),
          acknowledged: of('acknowledged'),
        },
      };
    });
  }

  async createCycle(
    tenantId: string,
    dto: CreateCycleDto,
    actorUserId: string,
  ): Promise<ReviewCycle> {
    assertPeriod(dto.periodStart, dto.periodEnd, dto.dueOn ?? null);
    return this.dataSource.getRepository(ReviewCycle).save({
      tenantId,
      name: dto.name,
      periodStart: dto.periodStart.slice(0, 10),
      periodEnd: dto.periodEnd.slice(0, 10),
      dueOn: dto.dueOn?.slice(0, 10) ?? null,
      criteria: criteriaOf(dto.criteria),
      status: 'draft',
      createdById: actorUserId,
    });
  }

  async updateCycle(
    tenantId: string,
    id: string,
    dto: UpdateCycleDto,
  ): Promise<ReviewCycle> {
    return this.dataSource.transaction(async (manager) => {
      const cycle = await this.lockedCycle(manager, tenantId, id);
      if (cycle.status !== 'draft') {
        throw new ConflictException('فُتحت الدورة: معاييرها وفترتها لا تتغير');
      }
      const start = dto.periodStart?.slice(0, 10) ?? cycle.periodStart;
      const end = dto.periodEnd?.slice(0, 10) ?? cycle.periodEnd;
      const due =
        dto.dueOn === undefined
          ? (cycle.dueOn ?? null)
          : (dto.dueOn?.slice(0, 10) ?? null);
      assertPeriod(start, end, due);
      if (dto.name !== undefined) cycle.name = dto.name;
      if (dto.criteria) cycle.criteria = criteriaOf(dto.criteria);
      Object.assign(cycle, { periodStart: start, periodEnd: end, dueOn: due });
      return manager.save(cycle);
    });
  }

  async removeCycle(tenantId: string, id: string): Promise<void> {
    await this.dataSource.transaction(async (manager) => {
      const cycle = await this.lockedCycle(manager, tenantId, id);
      if (cycle.status !== 'draft') {
        throw new ConflictException('لا تُحذف دورة فُتحت: أغلقها');
      }
      await manager.softRemove(cycle);
    });
  }

  /** فتح الدورة: تقييم لكل موظف نشط مختار، ومقيّمه مديره المباشر الآن */
  async openCycle(
    tenantId: string,
    id: string,
    dto: OpenCycleDto,
  ): Promise<CycleView> {
    await this.dataSource.transaction(async (manager) => {
      const cycle = await this.lockedCycle(manager, tenantId, id);
      if (cycle.status !== 'draft') {
        throw new ConflictException('الدورة فُتحت من قبل');
      }
      const employees = await this.targets(manager, tenantId, dto);
      if (!employees.length) {
        throw new BadRequestException('لا موظفين نشطين لتقييمهم');
      }
      await manager.save(
        employees.map((employee) =>
          manager.create(PerformanceReview, {
            tenantId,
            cycleId: cycle.id,
            employeeId: employee.id,
            reviewerEmployeeId: employee.managerId ?? null,
            status: 'pending',
            scores: [],
          }),
        ),
      );
      cycle.status = 'open';
      cycle.openedAt = new Date();
      await manager.save(cycle);
    });
    return (await this.cycles(tenantId)).find((c) => c.id === id)!;
  }

  async closeCycle(tenantId: string, id: string): Promise<CycleView> {
    await this.dataSource.transaction(async (manager) => {
      const cycle = await this.lockedCycle(manager, tenantId, id);
      if (cycle.status !== 'open') {
        throw new ConflictException('تُغلق الدورة المفتوحة فقط');
      }
      cycle.status = 'closed';
      cycle.closedAt = new Date();
      await manager.save(cycle);
    });
    return (await this.cycles(tenantId)).find((c) => c.id === id)!;
  }

  // ═══════════════════════════ التقييمات ═══════════════════════════

  /** تقييمات الشركة (مقيّدة بفروع المستخدم وفريقه) */
  reviews(tenantId: string, q: ReviewQueryDto): Promise<PerformanceReview[]> {
    const qb = this.reviewQuery(tenantId);
    restrictToScopedEmployeeRows(qb, 'e');
    if (q.cycleId) qb.andWhere('r.cycleId = :cycleId', q);
    if (q.status) qb.andWhere('r.status = :status', q);
    return qb.orderBy('e.fullName', 'ASC').getMany();
  }

  /** تقييمات فريقي: ما أنا مقيّمه (المدير المباشر يوم الفتح) */
  team(tenantId: string, employeeId?: string): Promise<PerformanceReview[]> {
    if (!employeeId) return Promise.resolve([]);
    return this.reviewQuery(tenantId)
      .andWhere('r.reviewerEmployeeId = :employeeId', { employeeId })
      .andWhere(`c.status <> 'draft'`)
      .orderBy('c.periodStart', 'DESC')
      .addOrderBy('e.fullName', 'ASC')
      .getMany();
  }

  /** تقييماتي المسلَّمة (المعلّق لا يراه الموظف) */
  mine(tenantId: string, employeeId?: string): Promise<PerformanceReview[]> {
    if (!employeeId) return Promise.resolve([]);
    return this.reviewQuery(tenantId)
      .andWhere('r.employeeId = :employeeId', { employeeId })
      .andWhere(`r.status <> 'pending'`)
      .orderBy('c.periodStart', 'DESC')
      .getMany();
  }

  async review(
    tenantId: string,
    id: string,
    user: CurrentUserData,
  ): Promise<PerformanceReview> {
    const review = await this.reviewQuery(tenantId)
      .andWhere('r.id = :id', { id })
      .getOne();
    if (!review) throw new NotFoundException(REVIEW_NOT_FOUND);
    const own =
      review.employeeId === user.employeeId && review.status !== 'pending';
    const reviewer =
      !!user.employeeId && review.reviewerEmployeeId === user.employeeId;
    const staff =
      hasPermission(user, PERMS.PERFORMANCE_VIEW.name) ||
      hasPermission(user, PERMS.PERFORMANCE_MANAGE.name);
    if (!own && !reviewer && !staff)
      throw new NotFoundException(REVIEW_NOT_FOUND);
    if (staff && !own && !reviewer) {
      assertEmployeeVisible(review.employee, REVIEW_NOT_FOUND);
    }
    return review;
  }

  /** حفظ الدرجات والملاحظات قبل التسليم (جزئياً) */
  async save(
    tenantId: string,
    id: string,
    dto: SaveReviewDto,
    user: CurrentUserData,
  ): Promise<PerformanceReview> {
    await this.dataSource.transaction(async (manager) => {
      const { review, cycle } = await this.editable(
        manager,
        tenantId,
        id,
        user,
      );
      if (dto.scores)
        review.scores = mergeScores(cycle.criteria, review.scores, dto.scores);
      if (dto.strengths !== undefined) review.strengths = blank(dto.strengths);
      if (dto.improvements !== undefined) {
        review.improvements = blank(dto.improvements);
      }
      await manager.save(review);
    });
    return this.review(tenantId, id, user);
  }

  /** تسليم التقييم: كل المعايير مقيّمة، والدرجة الموزونة والتقدير تُحسب هنا */
  async submit(
    tenantId: string,
    id: string,
    dto: SaveReviewDto,
    user: CurrentUserData,
  ): Promise<PerformanceReview> {
    const submitted = await this.dataSource.transaction(async (manager) => {
      const { review, cycle } = await this.editable(
        manager,
        tenantId,
        id,
        user,
      );
      if (dto.scores)
        review.scores = mergeScores(cycle.criteria, review.scores, dto.scores);
      if (dto.strengths !== undefined) review.strengths = blank(dto.strengths);
      if (dto.improvements !== undefined) {
        review.improvements = blank(dto.improvements);
      }
      const missing = cycle.criteria.filter(
        (c) => !review.scores.some((s) => s.key === c.key),
      );
      if (missing.length) {
        throw new BadRequestException(
          `قيّم كل المعايير قبل التسليم: ${missing.map((c) => c.name).join('، ')}`,
        );
      }
      const overall = cycle.criteria
        .reduce(
          (sum, c) =>
            sum.plus(
              new Decimal(
                review.scores.find((s) => s.key === c.key)!.score,
              ).times(c.weight),
            ),
          new Decimal(0),
        )
        .div(100)
        .toDecimalPlaces(2)
        .toNumber();
      review.overallScore = overall;
      review.rating = ratingOf(overall);
      review.status = 'submitted';
      review.submittedAt = new Date();
      review.submittedById = user.id;
      return manager.save(review);
    });
    this.events.emit('performance_review.submitted', {
      tenantId,
      actorUserId: user.id,
      reviewId: submitted.id,
      employeeId: submitted.employeeId,
    });
    return this.review(tenantId, id, user);
  }

  /** يقرّ الموظف بالاطلاع على تقييمه المسلَّم، وله تعليق */
  async acknowledge(
    tenantId: string,
    id: string,
    dto: AcknowledgeReviewDto,
    user: CurrentUserData,
  ): Promise<PerformanceReview> {
    if (!user.employeeId) throw new NotFoundException(REVIEW_NOT_FOUND);
    await this.dataSource.transaction(async (manager) => {
      const review = await manager.findOne(PerformanceReview, {
        where: { id, tenantId, employeeId: user.employeeId },
        lock: { mode: 'pessimistic_write' },
      });
      if (!review || review.status === 'pending') {
        throw new NotFoundException(REVIEW_NOT_FOUND);
      }
      if (review.status === 'acknowledged') return;
      review.status = 'acknowledged';
      review.acknowledgedAt = new Date();
      review.employeeComment = blank(dto.comment);
      await manager.save(review);
    });
    return this.review(tenantId, id, user);
  }

  // ═══════════════════════════ مساعدات ═══════════════════════════

  private reviewQuery(tenantId: string) {
    return this.dataSource
      .getRepository(PerformanceReview)
      .createQueryBuilder('r')
      .leftJoinAndSelect('r.cycle', 'c')
      .leftJoin('r.employee', 'e')
      .addSelect([
        'e.id',
        'e.fullName',
        'e.employeeCode',
        'e.branchId',
        'e.jobTitle',
      ])
      .leftJoin('r.reviewer', 'rv')
      .addSelect(['rv.id', 'rv.fullName'])
      .where('r.tenantId = :tenantId', { tenantId });
  }

  private async lockedCycle(
    manager: EntityManager,
    tenantId: string,
    id: string,
  ): Promise<ReviewCycle> {
    const cycle = await manager.findOne(ReviewCycle, {
      where: { id, tenantId },
      lock: { mode: 'pessimistic_write' },
    });
    if (!cycle) throw new NotFoundException(CYCLE_NOT_FOUND);
    return cycle;
  }

  /** التقييم مفتوح للتعديل لمقيّمه أو صاحب صلاحية الإدارة، والدورة مفتوحة */
  private async editable(
    manager: EntityManager,
    tenantId: string,
    id: string,
    user: CurrentUserData,
  ): Promise<{ review: PerformanceReview; cycle: ReviewCycle }> {
    const review = await manager.findOne(PerformanceReview, {
      where: { id, tenantId },
      lock: { mode: 'pessimistic_write' },
    });
    if (!review) throw new NotFoundException(REVIEW_NOT_FOUND);
    const reviewer =
      !!user.employeeId && review.reviewerEmployeeId === user.employeeId;
    const managerPerm = hasPermission(user, PERMS.PERFORMANCE_MANAGE.name);
    if (!reviewer && !managerPerm) {
      throw new ForbiddenException(
        'التقييم لمديره المباشر أو لمن يدير التقييمات',
      );
    }
    if (managerPerm && !reviewer) {
      const employee = await manager.findOne(Employee, {
        where: { id: review.employeeId, tenantId },
        select: { id: true, branchId: true },
      });
      assertEmployeeVisible(employee, REVIEW_NOT_FOUND);
    }
    if (review.employeeId === user.employeeId) {
      throw new ForbiddenException('لا يقيّم الموظف نفسه');
    }
    const cycle = await manager.findOneOrFail(ReviewCycle, {
      where: { id: review.cycleId, tenantId },
    });
    if (cycle.status !== 'open') {
      throw new ConflictException('الدورة ليست مفتوحة للتقييم');
    }
    if (review.status !== 'pending') {
      throw new ConflictException('سُلّم التقييم: لا يُعدَّل');
    }
    return { review, cycle };
  }

  private async targets(
    manager: EntityManager,
    tenantId: string,
    dto: OpenCycleDto,
  ): Promise<Employee[]> {
    if (dto.employeeIds?.length) {
      const chosen = await visibleEmployees(manager, tenantId, dto.employeeIds);
      return chosen.filter((e) => e.status !== 'terminated');
    }
    const branches = scopedBranchIds();
    const team = scopedEmployeeIds();
    return manager.find(Employee, {
      where: {
        tenantId,
        status: Not('terminated'),
        ...(dto.departmentId && { departmentId: dto.departmentId }),
        ...(branches && { branchId: In(branches) }),
        ...(team && { id: In(team) }),
      },
    });
  }
}

/** المعايير بمفاتيح ثابتة، ومجموع أوزانها 100 */
function criteriaOf(
  input: { name: string; weight: number }[],
): ReviewCriterion[] {
  const total = input.reduce((sum, c) => sum + c.weight, 0);
  if (total !== 100) {
    throw new BadRequestException('مجموع أوزان المعايير يجب أن يكون 100');
  }
  return input.map((c, index) => ({
    key: `c${index + 1}`,
    name: c.name,
    weight: c.weight,
  }));
}

function assertPeriod(start: string, end: string, due: string | null): void {
  if (end.slice(0, 10) < start.slice(0, 10)) {
    throw new BadRequestException('نهاية الفترة لا تسبق بدايتها');
  }
  if (due && due.slice(0, 10) < start.slice(0, 10)) {
    throw new BadRequestException('موعد التسليم لا يسبق بداية الفترة');
  }
}

/** الدرجات الجديدة فوق المحفوظة، لمعايير الدورة وحدها */
function mergeScores(
  criteria: ReviewCriterion[],
  current: PerformanceReview['scores'],
  next: { key: string; score: number; comment?: string | null }[],
): PerformanceReview['scores'] {
  const keys = new Set(criteria.map((c) => c.key));
  const unknown = next.find((s) => !keys.has(s.key));
  if (unknown) throw new BadRequestException(`معيار غير معروف: ${unknown.key}`);
  const merged = new Map(current.map((s) => [s.key, s]));
  for (const s of next) {
    merged.set(s.key, {
      key: s.key,
      score: s.score,
      comment: blank(s.comment),
    });
  }
  return criteria
    .filter((c) => merged.has(c.key))
    .map((c) => merged.get(c.key)!);
}
