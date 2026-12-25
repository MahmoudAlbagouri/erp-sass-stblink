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
import { Tenant } from '../../tenants/entities/tenant.entity';

/**
 * تناوب ورديات: دورة أيام تتكرر من يوم بدايتها، كل يوم فيها وردية أو راحة
 * (null). مثل: صباحي ×4 ثم راحة ×2 ثم مسائي ×4 ثم راحة ×2. أيام الراحة هنا
 * تحل محل أيام راحة الشركة لمن على التناوب، والعطلات الرسمية تبقى عطلات.
 */
@Entity('shift_rotations')
@Index(['tenantId'])
export class ShiftRotation {
  @PrimaryGeneratedColumn('uuid')
  id!: string;

  @Column({ name: 'tenant_id', type: 'uuid' })
  tenantId!: string;

  @ManyToOne(() => Tenant, { onDelete: 'CASCADE' })
  @JoinColumn({ name: 'tenant_id' })
  tenant?: Tenant;

  @Column({ length: 100 })
  name!: string;

  /** أيام الدورة بالترتيب: معرّف وردية أو null للراحة */
  @Column({ type: 'jsonb' })
  cycle!: (string | null)[];

  /** يوم الدورة الأول (YYYY-MM-DD): منه يُعدّ موضع كل يوم */
  @Column({ name: 'anchor_date', type: 'date' })
  anchorDate!: string;

  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' })
  createdAt!: Date;

  @UpdateDateColumn({ name: 'updated_at', type: 'timestamptz' })
  updatedAt!: Date;
}
