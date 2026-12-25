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

/** أنواع الفترات الخاصة: رمضان تتبدل فيه مواعيد الورديات التي لها موعد رمضان */
export const SPECIAL_PERIOD_KINDS = ['ramadan'] as const;
export type SpecialPeriodKind = (typeof SPECIAL_PERIOD_KINDS)[number];

/** فترة تتبدل فيها المواعيد (تواريخها كل سنة من الشركة: التقويم الهجري يتقدم) */
@Entity('special_periods')
@Index(['tenantId', 'startDate'])
export class SpecialPeriod {
  @PrimaryGeneratedColumn('uuid')
  id!: string;

  @Column({ name: 'tenant_id', type: 'uuid' })
  tenantId!: string;

  @ManyToOne(() => Tenant, { onDelete: 'CASCADE' })
  @JoinColumn({ name: 'tenant_id' })
  tenant?: Tenant;

  @Column({ type: 'varchar', length: 16, default: 'ramadan' })
  kind!: SpecialPeriodKind;

  @Column({ length: 100 })
  name!: string;

  /** YYYY-MM-DD بتقويم الشركة */
  @Column({ name: 'start_date', type: 'date' })
  startDate!: string;

  /** آخر يوم (شاملاً) */
  @Column({ name: 'end_date', type: 'date' })
  endDate!: string;

  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' })
  createdAt!: Date;
}
