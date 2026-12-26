// src/modules/catalog/entities/price-list.entity.ts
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
import { decimalTransformer } from '../../../common/utils/decimal.transformer';
import { Product } from './product.entity';
import { Unit } from './unit.entity';

/**
 * قائمة أسعار (جملة، موزعين، عملاء كبار): سعر محدد لصنف ووحدة، بشرائح كمية،
 * و"تعديل بنسبة" لما لا تذكره القائمة. تُربط بالعميل وتملأ سعر مستندات المكتب
 * (فاتورة، أمر بيع، عرض سعر) — والسعر يبقى قابلاً للتعديل في المستند.
 * الأسعار على أساس الصنف نفسه: شاملة الضريبة إن كان سعر الصنف شاملاً.
 */
@Entity('price_lists')
@Index(['tenantId', 'name'], { unique: true, where: '"deletedAt" IS NULL' })
export class PriceList extends TenantOwnedEntity {
  @Column({ length: 100 })
  name!: string;

  /**
   * لما لا تذكره القائمة: سعر الصنف معدّلاً بهذه النسبة (−10 = أقل 10%).
   * null = سعر الصنف كما هو.
   */
  @Column({
    type: 'numeric',
    precision: 7,
    scale: 3,
    nullable: true,
    transformer: decimalTransformer,
  })
  adjustmentPercent?: number | null;

  /** فترة السريان بتوقيت الشركة (فارغ = مفتوحة) */
  @Column({ type: 'date', nullable: true })
  validFrom?: string | null;

  @Column({ type: 'date', nullable: true })
  validTo?: string | null;

  @Column({ default: true })
  isActive!: boolean;

  @Column({ type: 'varchar', length: 500, nullable: true })
  note?: string | null;

  @OneToMany(() => PriceListItem, (item) => item.priceList)
  items?: PriceListItem[];

  // ─── قيم محسوبة (ليست أعمدة) ───
  itemsCount?: number;
  customersCount?: number;
}

/**
 * سعر صنف بوحدة في قائمة، من كمية دنيا (شريحة). أكثر من شريحة لنفس الوحدة:
 * تُطبَّق أعلى شريحة لا تتجاوز الكمية.
 */
@Entity('price_list_items')
@Index(['priceListId', 'productId', 'unitId', 'minQuantity'], { unique: true })
@Index(['productId'])
export class PriceListItem {
  @PrimaryGeneratedColumn('uuid')
  id!: string;

  @Column({ type: 'uuid' })
  tenantId!: string;

  @Column({ type: 'uuid' })
  priceListId!: string;

  @ManyToOne(() => PriceList, (list) => list.items, { onDelete: 'CASCADE' })
  @JoinColumn({ name: 'priceListId' })
  priceList?: PriceList;

  @Column({ type: 'uuid' })
  productId!: string;

  @ManyToOne(() => Product, { onDelete: 'CASCADE' })
  @JoinColumn({ name: 'productId' })
  product?: Product;

  /** وحدة السعر (وحدة الأساس أو من وحدات الصنف) */
  @Column({ type: 'uuid' })
  unitId!: string;

  @ManyToOne(() => Unit, { onDelete: 'RESTRICT' })
  @JoinColumn({ name: 'unitId' })
  unit?: Unit;

  /** من هذه الكمية (بوحدة السطر) فأكثر */
  @Column({
    type: 'numeric',
    precision: 14,
    scale: 4,
    default: 1,
    transformer: decimalTransformer,
  })
  minQuantity!: number;

  @Column({
    type: 'numeric',
    precision: 13,
    scale: 3,
    transformer: decimalTransformer,
  })
  price!: number;
}
