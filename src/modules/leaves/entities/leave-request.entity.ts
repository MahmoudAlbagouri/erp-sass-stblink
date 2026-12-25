// src/modules/leaves/entities/leave-request.entity.ts
import {
  Entity,
  PrimaryGeneratedColumn,
  Column,
  ManyToOne,
  JoinColumn,
  CreateDateColumn,
  ManyToMany,
  JoinTable,
} from 'typeorm';
import { Employee } from '../../employees/entities/employee.entity';
import { StoredFile } from '../../files/entities/stored-file.entity';
import type { SubstituteMode } from '../../approvals/substitute.types';
import type { LeaveKind } from '../../../common/constants/labor';
import { decimalTransformer } from '../../../common/utils/decimal.transformer';
import type { LeaveSegment } from '../leave-plan';
import { CompanyLeaveType } from './leave-type.entity';

export enum LeaveStatus {
  PENDING = 'pending',
  APPROVED = 'approved',
  REJECTED = 'rejected',
}

/**
 * الأنواع الثابتة الثلاثة بأسمائها في الكود. `type` على الطلب هو نوع الإجازة
 * الثابت (`LeaveKind`) منسوخاً من نوع الشركة وقت التقديم.
 */
export const LeaveType = {
  ANNUAL: 'annual',
  UNPAID: 'unpaid',
  OTHER: 'other',
} as const satisfies Record<string, LeaveKind>;
export type LeaveType = LeaveKind;

/** نصف يوم: الأول من الوردية أو الثاني */
export type LeaveHalf = 'first' | 'second';

@Entity('leave_requests')
export class LeaveRequest {
  @PrimaryGeneratedColumn('uuid')
  id!: string;

  @Column()
  employeeId!: string;

  // ✅ التصحيح: استخدام نفس اسم العمود الموجود في قاعدة البيانات
  @ManyToOne(() => Employee, { onDelete: 'CASCADE' })
  @JoinColumn({ name: 'employeeId' })
  employee!: Employee;

  @Column({ type: 'date' })
  startDate!: Date;

  @Column({ type: 'date' })
  endDate!: Date;

  @Column({ type: 'varchar', length: 20, default: 'annual' })
  type!: LeaveKind;

  /** نوع الشركة (اسمه وحدوده)؛ فارغ لطلبات ما قبل الأنواع لم تُربط */
  @Column({ name: 'leave_type_id', type: 'uuid', nullable: true })
  leaveTypeId!: string | null;

  @ManyToOne(() => CompanyLeaveType, { nullable: true, onDelete: 'SET NULL' })
  @JoinColumn({ name: 'leave_type_id' })
  leaveType?: CompanyLeaveType | null;

  /** أيامه المعدودة وقت تقديمه (أيام العمل، نصف يوم، كسر الساعات) */
  @Column({
    type: 'decimal',
    precision: 7,
    scale: 2,
    default: 0,
    transformer: decimalTransformer,
  })
  days!: number;

  /** أيامه بنسبة أجر كل منها كما حُسبت عند اعتماده — بها يخصم المسير */
  @Column({ name: 'pay_plan', type: 'jsonb', default: () => "'[]'" })
  payPlan!: LeaveSegment[];

  @Column({ name: 'half_day', type: 'varchar', length: 6, nullable: true })
  halfDay!: LeaveHalf | null;

  /** إجازة بالساعات: من وإلى في يوم واحد */
  @Column({ name: 'from_time', type: 'timestamptz', nullable: true })
  fromTime!: Date | null;

  @Column({ name: 'to_time', type: 'timestamptz', nullable: true })
  toTime!: Date | null;

  @Column({ type: 'int', nullable: true })
  minutes!: number | null;

  @Column({ type: 'enum', enum: LeaveStatus, default: LeaveStatus.PENDING })
  status!: LeaveStatus;

  @Column({ type: 'text', nullable: true })
  reason?: string;

  // مرفقات الطلب (تقرير طبي، تذكرة…): صور أو PDF في جدول files
  @ManyToMany(() => StoredFile)
  @JoinTable({
    name: 'leave_request_attachments',
    joinColumn: { name: 'leave_request_id', referencedColumnName: 'id' },
    inverseJoinColumn: { name: 'file_id', referencedColumnName: 'id' },
  })
  attachments?: StoredFile[];

  /** من يقوم بعمله أثناء الإجازة: يختاره من يعتمد الطلب */
  @Column({ name: 'substitute_employee_id', type: 'uuid', nullable: true })
  substituteEmployeeId?: string | null;

  @ManyToOne(() => Employee, { nullable: true, onDelete: 'SET NULL' })
  @JoinColumn({ name: 'substitute_employee_id' })
  substitute?: Employee | null;

  /** صلاحيات البديل خلال الإجازة: بلا صلاحيات، نفس صلاحياته، أو قائمة محددة */
  @Column({
    name: 'substitute_mode',
    type: 'varchar',
    length: 10,
    nullable: true,
  })
  substituteMode?: SubstituteMode | null;

  /** أسماء الصلاحيات المحددة (حين تكون قائمة) */
  @Column({
    name: 'substitute_permissions',
    type: 'text',
    array: true,
    nullable: true,
  })
  substitutePermissions?: string[] | null;

  @Column({ name: 'tenant_id' })
  tenantId!: string;

  @CreateDateColumn()
  createdAt!: Date;
}
