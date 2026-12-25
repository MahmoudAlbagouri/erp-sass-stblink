// src/modules/talent/training/training.service.ts
// التدريب: دورة مخططة بموعدها وساعاتها وتكلفتها، يُسجَّل فيها موظفون، ثم نتيجة
// كل منهم (أتمّ، لم ينجح، تغيّب، انسحب) وتمامها أو إلغاؤها بسبب.
import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import { DataSource, EntityManager, In } from 'typeorm';
import {
  assertBranchVisible,
  restrictToScopedBranches,
} from '../../branches/branch-scope';
import { DomainEvents } from '../../../common/events/domain-events';
import { Employee } from '../../employees/entities/employee.entity';
import {
  TrainingCourse,
  TrainingEnrollment,
} from '../entities/training.entity';
import { visibleEmployees } from '../talent-access';
import {
  CancelCourseDto,
  CreateCourseDto,
  EnrollDto,
  EnrollmentResultDto,
  UpdateCourseDto,
} from '../dto/training.dto';

const NOT_FOUND = 'الدورة غير موجودة';
const blank = (value?: string | null) => value?.trim() || null;

/** دورة بعدد المسجلين ونتائجهم (داخل فروع المستخدم) */
export interface CourseView extends TrainingCourse {
  enrolled: number;
  completed: number;
}

@Injectable()
export class TrainingService {
  constructor(
    @InjectDataSource() private readonly dataSource: DataSource,
    private readonly events: DomainEvents,
  ) {}

  async courses(tenantId: string): Promise<CourseView[]> {
    const courses = await this.dataSource.getRepository(TrainingCourse).find({
      where: { tenantId },
      order: { startsOn: 'DESC', createdAt: 'DESC' },
    });
    if (!courses.length) return [];
    const enrollments = await this.enrollmentRows(
      tenantId,
      courses.map((c) => c.id),
    );
    return courses.map((course) => {
      const mine = enrollments.filter((e) => e.courseId === course.id);
      return {
        ...course,
        enrolled: mine.length,
        completed: mine.filter((e) => e.outcome === 'completed').length,
      };
    });
  }

  /** المسجلون في دورة (داخل فروع المستخدم) */
  async enrollments(tenantId: string, courseId: string) {
    await this.course(this.dataSource.manager, tenantId, courseId);
    return this.enrollmentRows(tenantId, [courseId]);
  }

  create(tenantId: string, dto: CreateCourseDto, actorUserId: string) {
    assertDays(dto.startsOn, dto.endsOn);
    return this.dataSource.getRepository(TrainingCourse).save({
      tenantId,
      title: dto.title,
      provider: blank(dto.provider),
      mode: dto.mode ?? 'internal',
      startsOn: dto.startsOn.slice(0, 10),
      endsOn: dto.endsOn.slice(0, 10),
      hours: dto.hours ?? null,
      cost: dto.cost ?? null,
      location: blank(dto.location),
      notes: blank(dto.notes),
      status: 'planned',
      createdById: actorUserId,
    });
  }

  async update(tenantId: string, id: string, dto: UpdateCourseDto) {
    return this.dataSource.transaction(async (manager) => {
      const course = await this.course(manager, tenantId, id, true);
      if (course.status === 'cancelled') {
        throw new ConflictException('الدورة ملغاة');
      }
      const startsOn = dto.startsOn?.slice(0, 10) ?? course.startsOn;
      const endsOn = dto.endsOn?.slice(0, 10) ?? course.endsOn;
      assertDays(startsOn, endsOn);
      Object.assign(course, {
        startsOn,
        endsOn,
        ...(dto.title !== undefined && { title: dto.title }),
        ...(dto.provider !== undefined && { provider: blank(dto.provider) }),
        ...(dto.mode !== undefined && { mode: dto.mode }),
        ...(dto.hours !== undefined && { hours: dto.hours ?? null }),
        ...(dto.cost !== undefined && { cost: dto.cost ?? null }),
        ...(dto.location !== undefined && { location: blank(dto.location) }),
        ...(dto.notes !== undefined && { notes: blank(dto.notes) }),
      });
      return manager.save(course);
    });
  }

  /** تسجيل موظفين (من سُجّل من قبل يُتجاهل) */
  async enroll(
    tenantId: string,
    id: string,
    dto: EnrollDto,
    actorUserId: string,
  ) {
    const added = await this.dataSource.transaction(async (manager) => {
      const course = await this.course(manager, tenantId, id, true);
      if (course.status !== 'planned') {
        throw new ConflictException('التسجيل في الدورات المخططة فقط');
      }
      const employees = await visibleEmployees(
        manager,
        tenantId,
        dto.employeeIds,
      );
      if (employees.some((e) => e.status === 'terminated')) {
        throw new BadRequestException('لا يُسجَّل موظف منتهي الخدمة');
      }
      const existing = await manager.find(TrainingEnrollment, {
        where: {
          tenantId,
          courseId: id,
          employeeId: In(employees.map((e) => e.id)),
        },
        withDeleted: true,
      });
      const taken = new Set(existing.map((e) => e.employeeId));
      const fresh = employees.filter((e) => !taken.has(e.id));
      if (fresh.length) {
        await manager.save(
          fresh.map((e) =>
            manager.create(TrainingEnrollment, {
              tenantId,
              courseId: id,
              employeeId: e.id,
              outcome: 'enrolled',
            }),
          ),
        );
      }
      return { course, ids: fresh.map((e) => e.id) };
    });
    if (added.ids.length) {
      this.events.emit('training.enrolled', {
        tenantId,
        actorUserId,
        courseId: id,
        employeeIds: added.ids,
        title: added.course.title,
        startsOn: added.course.startsOn,
      });
    }
    return this.enrollmentRows(tenantId, [id]);
  }

  /** نتيجة موظف: أتمّ، لم ينجح، تغيّب، انسحب (أو عاد مسجلاً) */
  async record(
    tenantId: string,
    enrollmentId: string,
    dto: EnrollmentResultDto,
  ) {
    return this.dataSource.transaction(async (manager) => {
      const enrollment = await this.lockedEnrollment(
        manager,
        tenantId,
        enrollmentId,
      );
      const course = await this.course(manager, tenantId, enrollment.courseId);
      if (course.status === 'cancelled') {
        throw new ConflictException('الدورة ملغاة');
      }
      enrollment.outcome = dto.outcome;
      if (dto.attendedHours !== undefined) {
        enrollment.attendedHours = dto.attendedHours ?? null;
      }
      if (dto.score !== undefined) enrollment.score = dto.score ?? null;
      if (dto.note !== undefined) enrollment.note = blank(dto.note);
      enrollment.recordedAt = dto.outcome === 'enrolled' ? null : new Date();
      return manager.save(enrollment);
    });
  }

  /** حذف تسجيل خطأ: قبل تسجيل نتيجته فقط */
  async unenroll(tenantId: string, enrollmentId: string): Promise<void> {
    await this.dataSource.transaction(async (manager) => {
      const enrollment = await this.lockedEnrollment(
        manager,
        tenantId,
        enrollmentId,
      );
      if (enrollment.outcome !== 'enrolled') {
        throw new ConflictException('سُجّلت نتيجته: غيّرها بدل الحذف');
      }
      await manager.remove(enrollment);
    });
  }

  async complete(tenantId: string, id: string) {
    return this.dataSource.transaction(async (manager) => {
      const course = await this.course(manager, tenantId, id, true);
      if (course.status !== 'planned') {
        throw new ConflictException('تتم الدورات المخططة فقط');
      }
      course.status = 'completed';
      course.completedAt = new Date();
      return manager.save(course);
    });
  }

  async cancel(tenantId: string, id: string, dto: CancelCourseDto) {
    return this.dataSource.transaction(async (manager) => {
      const course = await this.course(manager, tenantId, id, true);
      if (course.status !== 'planned') {
        throw new ConflictException('تُلغى الدورات المخططة فقط');
      }
      course.status = 'cancelled';
      course.cancelReason = dto.reason;
      return manager.save(course);
    });
  }

  /** دوراتي */
  async mine(tenantId: string, employeeId?: string) {
    if (!employeeId) return [];
    return this.dataSource.getRepository(TrainingEnrollment).find({
      where: { tenantId, employeeId },
      relations: { course: true },
      order: { createdAt: 'DESC' },
    });
  }

  // ═══════════════════════════ مساعدات ═══════════════════════════

  private async course(
    manager: EntityManager,
    tenantId: string,
    id: string,
    lock = false,
  ): Promise<TrainingCourse> {
    const course = await manager.findOne(TrainingCourse, {
      where: { id, tenantId },
      ...(lock && { lock: { mode: 'pessimistic_write' as const } }),
    });
    if (!course) throw new NotFoundException(NOT_FOUND);
    return course;
  }

  private async lockedEnrollment(
    manager: EntityManager,
    tenantId: string,
    id: string,
  ): Promise<TrainingEnrollment> {
    const enrollment = await manager.findOne(TrainingEnrollment, {
      where: { id, tenantId },
      lock: { mode: 'pessimistic_write' },
    });
    if (!enrollment) throw new NotFoundException('التسجيل غير موجود');
    const employee = await manager.findOne(Employee, {
      where: { id: enrollment.employeeId, tenantId },
      select: { id: true, branchId: true },
    });
    assertBranchVisible(employee?.branchId, 'التسجيل غير موجود');
    return enrollment;
  }

  private enrollmentRows(tenantId: string, courseIds: string[]) {
    const qb = this.dataSource
      .getRepository(TrainingEnrollment)
      .createQueryBuilder('t')
      .leftJoin('t.employee', 'e')
      .addSelect(['e.id', 'e.fullName', 'e.employeeCode', 'e.branchId'])
      .where('t.tenantId = :tenantId', { tenantId })
      .andWhere('t.courseId IN (:...courseIds)', { courseIds });
    restrictToScopedBranches(qb, 'e.branchId');
    return qb.orderBy('t.createdAt', 'ASC').getMany();
  }
}

function assertDays(startsOn: string, endsOn: string): void {
  if (endsOn.slice(0, 10) < startsOn.slice(0, 10)) {
    throw new BadRequestException('نهاية الدورة لا تسبق بدايتها');
  }
}
