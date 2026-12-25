// src/modules/roles/entities/role.entity.ts
import {
  Entity,
  PrimaryGeneratedColumn,
  Column,
  ManyToMany,
  JoinTable,
  ManyToOne,
  JoinColumn,
} from 'typeorm';
import {
  Permission,
  PermissionScope,
} from '../../permissions/entities/permission.entity';
import { Tenant } from '../../tenants/entities/tenant.entity';
import type { DataScope } from '../../../common/constants/data-scope';

@Entity('roles')
export class Role {
  @PrimaryGeneratedColumn('uuid')
  id!: string;

  @Column()
  name!: string;

  @Column({
    type: 'enum',
    enum: PermissionScope,
    default: PermissionScope.TENANT,
  })
  scope!: PermissionScope;

  /**
   * نطاق رؤية الموظفين لأصحاب الدور: `all` كل الموظفين (الافتراضي)، `team` من
   * تحته في الهيكل فقط (انظر branches/branch-scope.ts). مالك الشركة يرى الكل دائماً.
   */
  @Column({ name: 'data_scope', type: 'varchar', length: 10, default: 'all' })
  dataScope!: DataScope;

  @ManyToMany(() => Permission)
  @JoinTable()
  permissions!: Permission[];

  @ManyToOne(() => Tenant, { nullable: true, onDelete: 'CASCADE' })
  @JoinColumn({ name: 'tenant_id' })
  tenant?: Tenant;

  // ✅ التغيير الجوهري: السماح بـ null صراحةً
  @Column({ name: 'tenant_id', nullable: true, type: 'uuid' })
  tenantId?: string | null;
}
