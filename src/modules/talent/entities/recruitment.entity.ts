// src/modules/talent/entities/recruitment.entity.ts
import { Column, Entity, Index, JoinColumn, ManyToOne } from 'typeorm';
import { TenantOwnedEntity } from '../../../common/entities/tenant-owned.entity';
import { decimalTransformer } from '../../../common/utils/decimal.transformer';
import { Branch } from '../../branches/entities/branch.entity';
import { Department } from '../../departments/entities/department.entity';
import { Employee } from '../../employees/entities/employee.entity';
import type {
  CandidateSource,
  CandidateStage,
  EmploymentType,
  OpeningCloseReason,
  OpeningStatus,
  RejectReason,
} from '../talent.constants';

/** وظيفة شاغرة: عددها وموعد شغلها المخطط، ومتى فُتحت وأُغلقت ولماذا */
@Entity('job_openings')
@Index(['tenantId', 'status'])
export class JobOpening extends TenantOwnedEntity {
  @Column({ type: 'varchar', length: 150 })
  title!: string;

  @Column({ name: 'department_id', type: 'uuid', nullable: true })
  departmentId?: string | null;

  @ManyToOne(() => Department, { onDelete: 'SET NULL' })
  @JoinColumn({ name: 'department_id' })
  department?: Department | null;

  @Column({ name: 'branch_id', type: 'uuid', nullable: true })
  branchId?: string | null;

  @ManyToOne(() => Branch, { onDelete: 'SET NULL' })
  @JoinColumn({ name: 'branch_id' })
  branch?: Branch | null;

  @Column({ type: 'int', default: 1 })
  headcount!: number;

  @Column({
    name: 'employment_type',
    type: 'varchar',
    length: 12,
    default: 'full_time',
  })
  employmentType!: EmploymentType;

  @Column({ type: 'varchar', length: 10, default: 'draft' })
  status!: OpeningStatus;

  @Column({ type: 'text', nullable: true })
  description?: string | null;

  /** موعد شغلها المخطط */
  @Column({ name: 'target_date', type: 'date', nullable: true })
  targetDate?: string | null;

  @Column({ name: 'opened_at', type: 'timestamptz', nullable: true })
  openedAt?: Date | null;

  @Column({ name: 'closed_at', type: 'timestamptz', nullable: true })
  closedAt?: Date | null;

  @Column({ name: 'close_reason', type: 'varchar', length: 12, nullable: true })
  closeReason?: OpeningCloseReason | null;

  @Column({ name: 'created_by_id', type: 'uuid', nullable: true })
  createdById?: string | null;
}

/** انتقال مرشح بين المراحل: متى ومن نقله ولماذا */
export interface StageEvent {
  stage: CandidateStage;
  at: string;
  byId: string | null;
  reason?: RejectReason | null;
  note?: string | null;
}

/** مرشح لوظيفة: مصدره ومرحلته وتاريخ مراحله، وسبب رفضه إن رُفض */
@Entity('job_candidates')
@Index(['tenantId', 'openingId', 'stage'])
export class JobCandidate extends TenantOwnedEntity {
  @Column({ name: 'opening_id', type: 'uuid' })
  openingId!: string;

  @ManyToOne(() => JobOpening, { onDelete: 'CASCADE' })
  @JoinColumn({ name: 'opening_id' })
  opening?: JobOpening;

  @Column({ name: 'full_name', type: 'varchar', length: 150 })
  fullName!: string;

  @Column({ type: 'varchar', length: 30, nullable: true })
  phone?: string | null;

  @Column({ type: 'varchar', length: 150, nullable: true })
  email?: string | null;

  @Column({ type: 'varchar', length: 12, default: 'other' })
  source!: CandidateSource;

  @Column({ type: 'varchar', length: 12, default: 'applied' })
  stage!: CandidateStage;

  @Column({ name: 'stage_changed_at', type: 'timestamptz' })
  stageChangedAt!: Date;

  @Column({ type: 'jsonb', default: () => "'[]'" })
  history!: StageEvent[];

  @Column({
    name: 'reject_reason',
    type: 'varchar',
    length: 20,
    nullable: true,
  })
  rejectReason?: RejectReason | null;

  @Column({
    name: 'expected_salary',
    type: 'decimal',
    precision: 15,
    scale: 3,
    nullable: true,
    transformer: decimalTransformer,
  })
  expectedSalary?: number | null;

  /** تقدير المقابلات (1–5) */
  @Column({ type: 'smallint', nullable: true })
  rating?: number | null;

  @Column({ type: 'text', nullable: true })
  notes?: string | null;

  /** ملف الموظف بعد تعيينه (يُربط لاحقاً) */
  @Column({ name: 'hired_employee_id', type: 'uuid', nullable: true })
  hiredEmployeeId?: string | null;

  @ManyToOne(() => Employee, { onDelete: 'SET NULL' })
  @JoinColumn({ name: 'hired_employee_id' })
  hiredEmployee?: Employee | null;
}
