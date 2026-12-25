import {
  Column,
  CreateDateColumn,
  Entity,
  Index,
  JoinColumn,
  ManyToOne,
  PrimaryGeneratedColumn,
} from 'typeorm';
import { Tenant } from '../../tenants/entities/tenant.entity';
import type { RejectReason } from '../reject-reasons';

/** الطلبات التي لها مسار اعتماد */
export const REQUEST_TYPES = [
  'leave',
  'advance',
  'loan',
  'resignation',
  'bonus',
  'deduction',
  'attendance',
] as const;
export type RequestType = (typeof REQUEST_TYPES)[number];

/** submitted = تقديم الطلب · manager = مدير في الهيكل · final = صاحب الصلاحية */
export type ApprovalStepKind = 'submitted' | 'manager' | 'final';

export type ApprovalStepStatus =
  | 'done'
  | 'pending'
  | 'approved'
  | 'rejected'
  | 'skipped';

/**
 * بأي صفة قرّر: مديره في الهيكل، مدير أعلى منه، مدير قسمه (إن فعّلته الشركة)،
 * بديل عن المدير في إجازته، صاحب صلاحية الاعتماد، أو مدير الشركة.
 */
export type ApprovalCapacity =
  | 'manager'
  | 'upper_manager'
  | 'department_head'
  | 'substitute'
  | 'permission'
  | 'admin'
  | 'self';

/**
 * خطوات اعتماد الطلب حسب الهيكل التنظيمي: من قدّمه، من كان عليه أن يقرر، ومن
 * قرر فعلاً وبأي صفة ومتى. الأسماء منسوخة: السجل يبقى كما كان بعد تغيّر الهيكل.
 */
@Entity('request_approvals')
@Index(['tenantId', 'requestType', 'requestId', 'step'], { unique: true })
@Index(['tenantId', 'approverEmployeeId', 'status'])
export class RequestApproval {
  @PrimaryGeneratedColumn('uuid')
  id!: string;

  @Column({ type: 'uuid' })
  tenantId!: string;

  @ManyToOne(() => Tenant, { onDelete: 'CASCADE' })
  @JoinColumn({ name: 'tenantId' })
  tenant?: Tenant;

  @Column({ type: 'varchar', length: 20 })
  requestType!: RequestType;

  @Column({ type: 'uuid' })
  requestId!: string;

  /** صاحب الطلب */
  @Column({ type: 'uuid' })
  employeeId!: string;

  /** 0 = التقديم، ثم 1، 2… بالترتيب */
  @Column({ type: 'int' })
  step!: number;

  @Column({ type: 'varchar', length: 12 })
  kind!: ApprovalStepKind;

  /** مستوى المدير في الهيكل (1 = المباشر) */
  @Column({ type: 'int', nullable: true })
  level!: number | null;

  /** المدير المنتظَر قراره (فارغ = صاحب الصلاحية أياً كان) */
  @Column({ type: 'uuid', nullable: true })
  approverEmployeeId!: string | null;

  @Column({ type: 'varchar', length: 150, nullable: true })
  approverName!: string | null;

  @Column({ type: 'varchar', length: 10, default: 'pending' })
  status!: ApprovalStepStatus;

  @Column({ type: 'uuid', nullable: true })
  decidedById!: string | null;

  @Column({ type: 'varchar', length: 150, nullable: true })
  decidedByName!: string | null;

  @Column({ type: 'varchar', length: 15, nullable: true })
  capacity!: ApprovalCapacity | null;

  /** قرر نيابةً عنه (بديل عن مدير في إجازة) */
  @Column({ type: 'varchar', length: 150, nullable: true })
  onBehalfOf!: string | null;

  @Column({ type: 'timestamptz', nullable: true })
  decidedAt!: Date | null;

  @Column({ type: 'text', nullable: true })
  notes!: string | null;

  /** سبب الرفض من القائمة الثابتة (اختياري) */
  @Column({ type: 'varchar', length: 20, nullable: true })
  reasonCode!: RejectReason | null;

  @CreateDateColumn({ type: 'timestamptz' })
  createdAt!: Date;
}
