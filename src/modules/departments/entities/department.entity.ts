import {
  Entity,
  PrimaryGeneratedColumn,
  Column,
  CreateDateColumn,
  JoinColumn,
  ManyToOne,
  OneToMany,
} from 'typeorm';
import { Employee } from '../../employees/entities/employee.entity';

@Entity('departments')
export class Department {
  @PrimaryGeneratedColumn('uuid')
  id!: string;

  @Column()
  name!: string;

  @Column({ name: 'tenant_id' })
  tenantId!: string;

  /**
   * رئيس القسم: يعتمد طلبات قسمه إن فعّلت الشركة departmentHeadApproves، ويُقترح
   * مديراً مباشراً لموظفيه عند التوزيع التلقائي للهيكل
   */
  @Column({ name: 'manager_id', type: 'uuid', nullable: true })
  managerId?: string | null;

  @ManyToOne(() => Employee, { nullable: true, onDelete: 'SET NULL' })
  @JoinColumn({ name: 'manager_id' })
  manager?: Employee | null;

  /** لون القسم في الهيكل التنظيمي (#RRGGBB)؛ فارغ = لون تلقائي */
  @Column({ type: 'varchar', length: 7, nullable: true })
  color?: string | null;

  @OneToMany(() => Employee, (employee) => employee.department)
  employees?: Employee[];

  @CreateDateColumn()
  createdAt!: Date;
}
