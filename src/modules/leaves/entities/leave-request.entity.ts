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

export enum LeaveStatus {
  PENDING = 'pending',
  APPROVED = 'approved',
  REJECTED = 'rejected',
}

export enum LeaveType {
  ANNUAL = 'annual',
  UNPAID = 'unpaid',
  OTHER = 'other',
}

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

  @Column({ type: 'enum', enum: LeaveType, default: LeaveType.ANNUAL })
  type!: LeaveType;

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
