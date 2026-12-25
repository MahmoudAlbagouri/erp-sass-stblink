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

/**
 * دوام موظف من تاريخ: وردية ثابتة، أو تناوب، أو لا شيء (كلاهما فارغ = بلا
 * دوام يُقاس عليه). كل يوم يُقيَّم بالسطر الساري فيه، فتغيير الوردية لا يعيد
 * حساب ما قبله. السجل لا يُعدَّل: التغيير سطر جديد بتاريخ سريانه.
 */
@Entity('shift_assignments')
@Index(['tenantId', 'employeeId', 'effectiveFrom'], { unique: true })
export class ShiftAssignment {
  @PrimaryGeneratedColumn('uuid')
  id!: string;

  @Column({ name: 'tenant_id', type: 'uuid' })
  tenantId!: string;

  @ManyToOne(() => Tenant, { onDelete: 'CASCADE' })
  @JoinColumn({ name: 'tenant_id' })
  tenant?: Tenant;

  @Column({ name: 'employee_id', type: 'uuid' })
  employeeId!: string;

  @Column({ name: 'shift_id', type: 'uuid', nullable: true })
  shiftId?: string | null;

  @Column({ name: 'rotation_id', type: 'uuid', nullable: true })
  rotationId?: string | null;

  /** أول يوم يسري فيه (YYYY-MM-DD بتقويم الشركة) */
  @Column({ name: 'effective_from', type: 'date' })
  effectiveFrom!: string;

  @Column({ type: 'varchar', length: 300, nullable: true })
  note?: string | null;

  /** من سجّله (null = ترحيل الوردية القديمة) */
  @Column({ name: 'created_by_id', type: 'uuid', nullable: true })
  createdById?: string | null;

  @Column({
    name: 'created_by_name',
    type: 'varchar',
    length: 150,
    nullable: true,
  })
  createdByName?: string | null;

  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' })
  createdAt!: Date;
}
