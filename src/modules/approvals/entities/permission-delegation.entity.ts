import {
  Column,
  CreateDateColumn,
  Entity,
  Index,
  JoinColumn,
  ManyToOne,
  PrimaryGeneratedColumn,
} from 'typeorm';
import { Employee } from '../../employees/entities/employee.entity';
import { Tenant } from '../../tenants/entities/tenant.entity';

/**
 * تفويض صلاحيات موظف غائب لبديله، من يوم لآخر (شاملين، بتقويم الشركة). يُقرأ عند
 * إصدار التوكن: يبدأ وينتهي وحده، وإلغاؤه يسري مع أول تجديد للجلسة (≤ 15 دقيقة).
 */
@Entity('permission_delegations')
@Index(['tenantId', 'toUserId', 'startDate', 'endDate'])
@Index(['tenantId', 'fromEmployeeId'])
export class PermissionDelegation {
  @PrimaryGeneratedColumn('uuid')
  id!: string;

  @Column({ type: 'uuid' })
  tenantId!: string;

  @ManyToOne(() => Tenant, { onDelete: 'CASCADE' })
  @JoinColumn({ name: 'tenantId' })
  tenant?: Tenant;

  /** الغائب */
  @Column({ type: 'uuid' })
  fromEmployeeId!: string;

  @ManyToOne(() => Employee, { onDelete: 'CASCADE' })
  @JoinColumn({ name: 'fromEmployeeId' })
  fromEmployee?: Employee;

  /** البديل */
  @Column({ type: 'uuid' })
  toEmployeeId!: string;

  @ManyToOne(() => Employee, { onDelete: 'CASCADE' })
  @JoinColumn({ name: 'toEmployeeId' })
  toEmployee?: Employee;

  /** حساب دخول البديل وقت التفويض */
  @Column({ type: 'uuid', nullable: true })
  toUserId!: string | null;

  /** الإجازة التي أنشأته */
  @Column({ type: 'uuid', nullable: true })
  leaveRequestId!: string | null;

  /** same: صلاحيات دور الغائب حيّة (تتبع دوره) · custom: القائمة المحفوظة هنا */
  @Column({ type: 'varchar', length: 10 })
  mode!: 'same' | 'custom';

  @Column({ type: 'text', array: true, default: () => "'{}'" })
  permissions!: string[];

  @Column({ type: 'date' })
  startDate!: string;

  @Column({ type: 'date' })
  endDate!: string;

  @Column({ type: 'uuid', nullable: true })
  grantedById!: string | null;

  @Column({ type: 'varchar', length: 150, nullable: true })
  grantedByName!: string | null;

  @Column({ type: 'timestamptz', nullable: true })
  revokedAt!: Date | null;

  @Column({ type: 'uuid', nullable: true })
  revokedById!: string | null;

  @CreateDateColumn({ type: 'timestamptz' })
  createdAt!: Date;
}
