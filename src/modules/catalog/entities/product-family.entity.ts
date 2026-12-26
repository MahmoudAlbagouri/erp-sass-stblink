// src/modules/catalog/entities/product-family.entity.ts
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
import {
  ProductAttribute,
  ProductAttributeValue,
} from './product-attribute.entity';
import { Product } from './product.entity';

/**
 * عائلة أصناف بمتغيرات (قميص: المقاس × اللون). العائلة تجميع فقط: كل متغير
 * صنف كامل (products) بكوده وباركوده ورصيده وسعره، فالمخزون والمبيعات والكاشير
 * والتقارير تعمل عليه بلا أي تغيير. خصائص العائلة تُحدَّد عند إنشائها ولا تتغير
 * (تُضاف قيم جديدة فقط)، فلكل متغير قيمة واحدة من كل خاصية.
 */
@Entity('product_families')
@Index(['tenantId', 'name'])
export class ProductFamily extends TenantOwnedEntity {
  @Column({ length: 200 })
  name!: string;

  /** أساس أكواد المتغيرات: `${skuBase}-M-RED` */
  @Column({ length: 30 })
  skuBase!: string;

  /** خصائص العائلة بترتيب عرضها في اسم المتغير */
  @Column({ type: 'uuid', array: true })
  attributeIds!: string[];

  @OneToMany(() => Product, (product) => product.family)
  variants?: Product[];
}

/** قيمة خاصية لمتغير: سطر لكل خاصية من خصائص عائلته */
@Entity('product_variant_values')
@Index(['productId', 'attributeId'], { unique: true })
@Index(['valueId'])
export class ProductVariantValue {
  @PrimaryGeneratedColumn('uuid')
  id!: string;

  @Column({ type: 'uuid' })
  tenantId!: string;

  @Column({ type: 'uuid' })
  productId!: string;

  @ManyToOne(() => Product, (product) => product.variantValues, {
    onDelete: 'CASCADE',
  })
  @JoinColumn({ name: 'productId' })
  product?: Product;

  @Column({ type: 'uuid' })
  attributeId!: string;

  @ManyToOne(() => ProductAttribute, { onDelete: 'RESTRICT' })
  @JoinColumn({ name: 'attributeId' })
  attribute?: ProductAttribute;

  @Column({ type: 'uuid' })
  valueId!: string;

  @ManyToOne(() => ProductAttributeValue, { onDelete: 'RESTRICT' })
  @JoinColumn({ name: 'valueId' })
  value?: ProductAttributeValue;
}
