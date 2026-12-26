// src/modules/catalog/entities/product-attribute.entity.ts
import {
  Column,
  Entity,
  Index,
  JoinColumn,
  ManyToOne,
  OneToMany,
  PrimaryGeneratedColumn,
} from 'typeorm';
import { TenantOwnedEntity } from '../../../common/entities/tenant-owned.entity';

/**
 * خاصية تتغير بها أصناف العائلة الواحدة (المقاس، اللون، السعة). على مستوى
 * الشركة لا العائلة: "أحمر" في القمصان هو "أحمر" في البناطيل، فتُجمع المبيعات
 * بالخاصية عبر العائلات (منحنى المقاسات، الألوان الرائجة).
 */
@Entity('product_attributes')
@Index(['tenantId', 'name'], { unique: true, where: '"deletedAt" IS NULL' })
export class ProductAttribute extends TenantOwnedEntity {
  @Column({ length: 60 })
  name!: string;

  @Column({ type: 'int', default: 0 })
  sortOrder!: number;

  @OneToMany(() => ProductAttributeValue, (value) => value.attribute)
  values?: ProductAttributeValue[];
}

/**
 * قيمة خاصية (M، أحمر). لا تُحذف وهي مستخدمة في متغير (FK RESTRICT من
 * product_variant_values)، وإعادة تسميتها تبقى على نفس المعرّف.
 */
@Entity('product_attribute_values')
@Index(['attributeId', 'value'], { unique: true })
export class ProductAttributeValue {
  @PrimaryGeneratedColumn('uuid')
  id!: string;

  @Column({ type: 'uuid' })
  tenantId!: string;

  @Column({ type: 'uuid' })
  attributeId!: string;

  @ManyToOne(() => ProductAttribute, (attribute) => attribute.values, {
    onDelete: 'CASCADE',
  })
  @JoinColumn({ name: 'attributeId' })
  attribute?: ProductAttribute;

  @Column({ length: 60 })
  value!: string;

  /** رمز قصير يُلحق بكود المتغير (RED، XL). فارغ = ترتيب القيمة */
  @Column({ type: 'varchar', length: 12, nullable: true })
  code?: string | null;

  @Column({ type: 'int', default: 0 })
  sortOrder!: number;
}
