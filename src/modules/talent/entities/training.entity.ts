// src/modules/talent/entities/training.entity.ts
import { Column, Entity, Index, JoinColumn, ManyToOne } from 'typeorm';
import { TenantOwnedEntity } from '../../../common/entities/tenant-owned.entity';
import { decimalTransformer } from '../../../common/utils/decimal.transformer';
import { Employee } from '../../employees/entities/employee.entity';
import type {
  CourseCancelReason,
  CourseMode,
  CourseStatus,
  EnrollmentOutcome,
} from '../talent.constants';

/** دورة تدريبية: موعدها وساعاتها وتكلفتها المخططة، ثم تمامها أو إلغاؤها وسببه */
@Entity('training_courses')
@Index(['tenantId', 'status'])
export class TrainingCourse extends TenantOwnedEntity {
  @Column({ type: 'varchar', length: 150 })
  title!: string;

  /** الجهة المقدّمة (فارغ = داخلي) */
  @Column({ type: 'varchar', length: 150, nullable: true })
  provider?: string | null;

  @Column({ type: 'varchar', length: 10, default: 'internal' })
  mode!: CourseMode;

  @Column({ name: 'starts_on', type: 'date' })
  startsOn!: string;

  @Column({ name: 'ends_on', type: 'date' })
  endsOn!: string;

  @Column({
    type: 'decimal',
    precision: 6,
    scale: 1,
    nullable: true,
    transformer: decimalTransformer,
  })
  hours?: number | null;

  /** التكلفة الإجمالية على الشركة (يوم التخطيط) */
  @Column({
    type: 'decimal',
    precision: 15,
    scale: 3,
    nullable: true,
    transformer: decimalTransformer,
  })
  cost?: number | null;

  @Column({ type: 'varchar', length: 150, nullable: true })
  location?: string | null;

  @Column({ type: 'varchar', length: 10, default: 'planned' })
  status!: CourseStatus;

  @Column({
    name: 'cancel_reason',
    type: 'varchar',
    length: 20,
    nullable: true,
  })
  cancelReason?: CourseCancelReason | null;

  @Column({ type: 'text', nullable: true })
  notes?: string | null;

  @Column({ name: 'completed_at', type: 'timestamptz', nullable: true })
  completedAt?: Date | null;

  @Column({ name: 'created_by_id', type: 'uuid', nullable: true })
  createdById?: string | null;
}

/** موظف في دورة: نتيجته وساعات حضوره ودرجته */
@Entity('training_enrollments')
@Index(['tenantId', 'courseId', 'employeeId'], { unique: true })
@Index(['tenantId', 'employeeId'])
export class TrainingEnrollment extends TenantOwnedEntity {
  @Column({ name: 'course_id', type: 'uuid' })
  courseId!: string;

  @ManyToOne(() => TrainingCourse, { onDelete: 'CASCADE' })
  @JoinColumn({ name: 'course_id' })
  course?: TrainingCourse;

  @Column({ name: 'employee_id', type: 'uuid' })
  employeeId!: string;

  @ManyToOne(() => Employee, { onDelete: 'CASCADE' })
  @JoinColumn({ name: 'employee_id' })
  employee?: Employee;

  @Column({ type: 'varchar', length: 12, default: 'enrolled' })
  outcome!: EnrollmentOutcome;

  @Column({
    name: 'attended_hours',
    type: 'decimal',
    precision: 6,
    scale: 1,
    nullable: true,
    transformer: decimalTransformer,
  })
  attendedHours?: number | null;

  /** درجة الاختبار إن وُجد (0–100) */
  @Column({
    type: 'decimal',
    precision: 5,
    scale: 2,
    nullable: true,
    transformer: decimalTransformer,
  })
  score?: number | null;

  @Column({ type: 'text', nullable: true })
  note?: string | null;

  /** لحظة تسجيل النتيجة */
  @Column({ name: 'recorded_at', type: 'timestamptz', nullable: true })
  recordedAt?: Date | null;
}
