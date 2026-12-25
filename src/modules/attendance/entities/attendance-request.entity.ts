// src/modules/attendance/entities/attendance-request.entity.ts
import {
  Column,
  CreateDateColumn,
  Entity,
  Index,
  JoinColumn,
  ManyToOne,
  PrimaryGeneratedColumn,
  UpdateDateColumn,
} from 'typeorm';
import { Employee } from '../../employees/entities/employee.entity';
import { Tenant } from '../../tenants/entities/tenant.entity';

/**
 * correction تصحيح بصمة منسية · permission إذن بالساعات · mission مأمورية
 * (بالساعات أو أيام كاملة) · overtime إضافي يطلب اعتماده.
 */
export const ATTENDANCE_REQUEST_TYPES = [
  'correction',
  'permission',
  'mission',
  'overtime',
] as const;
export type AttendanceRequestType = (typeof ATTENDANCE_REQUEST_TYPES)[number];

export const ATTENDANCE_REQUEST_TYPE_LABELS: Record<
  AttendanceRequestType,
  string
> = {
  correction: 'تصحيح بصمة',
  permission: 'إذن',
  mission: 'مأمورية',
  overtime: 'إضافي',
};

export const ATTENDANCE_REQUEST_STATUSES = [
  'pending',
  'approved',
  'rejected',
  'cancelled',
] as const;
export type AttendanceRequestStatus =
  (typeof ATTENDANCE_REQUEST_STATUSES)[number];

/** أسباب ثابتة لكل نوع: تُحفظ كما هي لتحليلها لاحقاً (بحوث العمليات) */
export const ATTENDANCE_REQUEST_REASONS = {
  correction: {
    forgot: 'نسي البصمة',
    device_down: 'الجهاز معطل',
    no_signal: 'لا شبكة على الجوال',
    field_work: 'عمل خارج المقر',
    other: 'سبب آخر',
  },
  permission: {
    personal: 'ظرف شخصي',
    medical: 'مراجعة طبية',
    official: 'مراجعة جهة رسمية',
    family: 'ظرف عائلي',
    other: 'سبب آخر',
  },
  mission: {
    client_visit: 'زيارة عميل',
    training: 'تدريب',
    government: 'جهة حكومية',
    other_branch: 'فرع آخر',
    other: 'سبب آخر',
  },
  overtime: {
    workload: 'ضغط عمل',
    deadline: 'موعد تسليم',
    coverage: 'تغطية زميل',
    inventory: 'جرد',
    other: 'سبب آخر',
  },
} as const satisfies Record<AttendanceRequestType, Record<string, string>>;

export type AttendanceRequestReason =
  keyof (typeof ATTENDANCE_REQUEST_REASONS)[AttendanceRequestType];

/** طلب حضور من الموظف: يمر بمسار الاعتماد، وأثره في التقييم بعد اعتماده */
@Entity('attendance_requests')
@Index(['tenantId', 'employeeId', 'date'])
@Index(['tenantId', 'status'])
export class AttendanceRequest {
  @PrimaryGeneratedColumn('uuid')
  id!: string;

  @Column({ name: 'tenant_id', type: 'uuid' })
  tenantId!: string;

  @ManyToOne(() => Tenant, { onDelete: 'CASCADE' })
  @JoinColumn({ name: 'tenant_id' })
  tenant?: Tenant;

  @Column({ name: 'employee_id', type: 'uuid' })
  employeeId!: string;

  @ManyToOne(() => Employee, { onDelete: 'CASCADE' })
  @JoinColumn({ name: 'employee_id' })
  employee?: Employee;

  @Column({ type: 'varchar', length: 12 })
  type!: AttendanceRequestType;

  @Column({ type: 'varchar', length: 12, default: 'pending' })
  status!: AttendanceRequestStatus;

  /** يوم الوردية الذي يخصه الطلب (أول أيام المأمورية) */
  @Column({ type: 'date' })
  date!: string;

  /** آخر يوم لمأمورية أيام كاملة (شاملاً) */
  @Column({ name: 'end_date', type: 'date', nullable: true })
  endDate?: string | null;

  /** وقت البصمة المنسية (تصحيح) */
  @Column({ name: 'punch_time', type: 'timestamptz', nullable: true })
  punchTime?: Date | null;

  /** حضور أو انصراف (للعرض: اليوم يُقاس بأول بصمة وآخرها) */
  @Column({ name: 'punch_type', type: 'varchar', length: 12, nullable: true })
  punchType?: 'check_in' | 'check_out' | null;

  /** بداية الإذن أو المأمورية بالساعات */
  @Column({ name: 'from_time', type: 'timestamptz', nullable: true })
  fromTime?: Date | null;

  @Column({ name: 'to_time', type: 'timestamptz', nullable: true })
  toTime?: Date | null;

  /** دقائق الإضافي المطلوبة */
  @Column({ type: 'int', nullable: true })
  minutes?: number | null;

  /** دقائق الإضافي المعتمدة (قد يعتمد أقل مما طُلب) */
  @Column({ name: 'approved_minutes', type: 'int', nullable: true })
  approvedMinutes?: number | null;

  @Column({ name: 'reason_code', type: 'varchar', length: 20 })
  reasonCode!: string;

  @Column({ type: 'varchar', length: 500, nullable: true })
  note?: string | null;

  @Column({ name: 'decided_at', type: 'timestamptz', nullable: true })
  decidedAt?: Date | null;

  @Column({ name: 'decided_by_id', type: 'uuid', nullable: true })
  decidedById?: string | null;

  @Column({
    name: 'decided_by_name',
    type: 'varchar',
    length: 150,
    nullable: true,
  })
  decidedByName?: string | null;

  @Column({
    name: 'decision_note',
    type: 'varchar',
    length: 500,
    nullable: true,
  })
  decisionNote?: string | null;

  /** البصمة التي أنشأها اعتماد التصحيح */
  @Column({ name: 'log_id', type: 'uuid', nullable: true })
  logId?: string | null;

  @Column({ name: 'created_by_id', type: 'uuid', nullable: true })
  createdById?: string | null;

  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' })
  createdAt!: Date;

  @UpdateDateColumn({ name: 'updated_at', type: 'timestamptz' })
  updatedAt!: Date;
}
