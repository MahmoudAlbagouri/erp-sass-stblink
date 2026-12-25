// src/modules/talent/entities/performance.entity.ts
import { Column, Entity, Index, JoinColumn, ManyToOne } from 'typeorm';
import { TenantOwnedEntity } from '../../../common/entities/tenant-owned.entity';
import { decimalTransformer } from '../../../common/utils/decimal.transformer';
import { Employee } from '../../employees/entities/employee.entity';
import type { CycleStatus, Rating, ReviewStatus } from '../talent.constants';

/** معيار تقييم بوزنه (مجموع الأوزان 100) */
export interface ReviewCriterion {
  key: string;
  name: string;
  weight: number;
}

/** درجة معيار (1–5) وتعليق المقيّم عليه */
export interface CriterionScore {
  key: string;
  score: number;
  comment?: string | null;
}

/** دورة تقييم: فترتها ومعاييرها بأوزانها، تُفتح لموظفين فتنشأ تقييماتهم */
@Entity('review_cycles')
@Index(['tenantId', 'status'])
export class ReviewCycle extends TenantOwnedEntity {
  @Column({ type: 'varchar', length: 120 })
  name!: string;

  @Column({ name: 'period_start', type: 'date' })
  periodStart!: string;

  @Column({ name: 'period_end', type: 'date' })
  periodEnd!: string;

  /** آخر موعد مخطط لتسليم التقييمات */
  @Column({ name: 'due_on', type: 'date', nullable: true })
  dueOn?: string | null;

  @Column({ type: 'varchar', length: 10, default: 'draft' })
  status!: CycleStatus;

  @Column({ type: 'jsonb' })
  criteria!: ReviewCriterion[];

  @Column({ name: 'opened_at', type: 'timestamptz', nullable: true })
  openedAt?: Date | null;

  @Column({ name: 'closed_at', type: 'timestamptz', nullable: true })
  closedAt?: Date | null;

  @Column({ name: 'created_by_id', type: 'uuid', nullable: true })
  createdById?: string | null;
}

/** تقييم موظف في دورة: يملؤه مديره المباشر (يوم فتح الدورة) أو صاحب الصلاحية */
@Entity('performance_reviews')
@Index(['tenantId', 'cycleId', 'employeeId'], { unique: true })
@Index(['tenantId', 'reviewerEmployeeId'])
export class PerformanceReview extends TenantOwnedEntity {
  @Column({ name: 'cycle_id', type: 'uuid' })
  cycleId!: string;

  @ManyToOne(() => ReviewCycle, { onDelete: 'CASCADE' })
  @JoinColumn({ name: 'cycle_id' })
  cycle?: ReviewCycle;

  @Column({ name: 'employee_id', type: 'uuid' })
  employeeId!: string;

  @ManyToOne(() => Employee, { onDelete: 'CASCADE' })
  @JoinColumn({ name: 'employee_id' })
  employee?: Employee;

  /** المدير المباشر يوم فتح الدورة (منسوخ: تغيّر الهيكل بعده لا يغيّره) */
  @Column({ name: 'reviewer_employee_id', type: 'uuid', nullable: true })
  reviewerEmployeeId?: string | null;

  @ManyToOne(() => Employee, { onDelete: 'SET NULL' })
  @JoinColumn({ name: 'reviewer_employee_id' })
  reviewer?: Employee | null;

  @Column({ type: 'varchar', length: 15, default: 'pending' })
  status!: ReviewStatus;

  @Column({ type: 'jsonb', default: () => "'[]'" })
  scores!: CriterionScore[];

  /** الدرجة الموزونة (1–5) عند التسليم */
  @Column({
    name: 'overall_score',
    type: 'decimal',
    precision: 4,
    scale: 2,
    nullable: true,
    transformer: decimalTransformer,
  })
  overallScore?: number | null;

  @Column({ type: 'varchar', length: 15, nullable: true })
  rating?: Rating | null;

  @Column({ type: 'text', nullable: true })
  strengths?: string | null;

  @Column({ type: 'text', nullable: true })
  improvements?: string | null;

  /** تعليق الموظف عند إقراره بالاطلاع */
  @Column({ name: 'employee_comment', type: 'text', nullable: true })
  employeeComment?: string | null;

  @Column({ name: 'submitted_at', type: 'timestamptz', nullable: true })
  submittedAt?: Date | null;

  @Column({ name: 'submitted_by_id', type: 'uuid', nullable: true })
  submittedById?: string | null;

  @Column({ name: 'acknowledged_at', type: 'timestamptz', nullable: true })
  acknowledgedAt?: Date | null;
}
