// src/modules/sales/entities/sales-order.entity.ts
import {
  Column,
  Entity,
  Index,
  JoinColumn,
  ManyToOne,
  OneToMany,
  PrimaryGeneratedColumn,
} from 'typeorm';
import type {
  SalesOrderCancelReason,
  SalesOrderCloseReason,
} from '../../../common/constants/commerce-reasons';
import { TenantOwnedEntity } from '../../../common/entities/tenant-owned.entity';
import { decimalTransformer } from '../../../common/utils/decimal.transformer';
import { Product } from '../../catalog/entities/product.entity';
import { Unit } from '../../catalog/entities/unit.entity';
import { Warehouse } from '../../inventory/entities/warehouse.entity';
import { Customer } from './customer.entity';

export enum SalesOrderStatus {
  /** مسودة: تُعدَّل بحرية، بلا رقم ولا حجز */
  DRAFT = 'draft',
  /** مؤكد: أخذ رقمه وحجز كمياته في المخزن حتى تصدر فواتيرها */
  CONFIRMED = 'confirmed',
  /** انتهى: فُوتر كله، أو أُغلق الباقي بسبب (closeReason) */
  COMPLETED = 'completed',
  /** أُلغي قبل أي فاتورة صادرة عليه */
  CANCELLED = 'cancelled',
}

const money = {
  type: 'numeric' as const,
  precision: 15,
  scale: 3,
  default: 0,
  transformer: decimalTransformer,
};

const quantity = {
  type: 'numeric' as const,
  precision: 14,
  scale: 4,
  transformer: decimalTransformer,
};

/**
 * أمر بيع لعميل (B2B): يلتزم بكميات وأسعار قبل التسليم، ويحجز البضاعة حتى
 * تخرج بفواتير (كاملة أو على دفعات). الأمر نفسه بلا أثر مالي ولا مخزني: الأثر
 * للفاتورة الصادرة وحدها، والحجز يقلّل "المتاح" لغيره فقط.
 */
@Entity('sales_orders')
@Index(['tenantId', 'number'], { unique: true, where: '"number" IS NOT NULL' })
@Index(['tenantId', 'customerId'])
@Index(['tenantId', 'status', 'orderDate'])
export class SalesOrder extends TenantOwnedEntity {
  /** SO-000001 — يُعطى عند التأكيد. null = مسودة */
  @Column({ type: 'varchar', length: 20, nullable: true })
  number!: string | null;

  @Column({
    type: 'enum',
    enum: SalesOrderStatus,
    default: SalesOrderStatus.DRAFT,
  })
  status!: SalesOrderStatus;

  @Column({ type: 'uuid' })
  customerId!: string;

  @ManyToOne(() => Customer, { onDelete: 'RESTRICT' })
  @JoinColumn({ name: 'customerId' })
  customer?: Customer;

  /** المخزن الذي تُحجز منه البضاعة وتخرج فواتيره منه */
  @Column({ type: 'uuid' })
  warehouseId!: string;

  @ManyToOne(() => Warehouse, { onDelete: 'RESTRICT' })
  @JoinColumn({ name: 'warehouseId' })
  warehouse?: Warehouse;

  @Column({ type: 'date' })
  orderDate!: string;

  /**
   * موعد التسليم الموعود للعميل. مقابل تاريخ أول/آخر فاتورة = هل نفي بوعودنا
   * (المخطط مقابل الفعلي) — لا يُسترجع إن لم يُسجَّل.
   */
  @Column({ type: 'date', nullable: true })
  expectedDate?: string | null;

  /** رقم أمر الشراء عند العميل (يطلبه على الفاتورة) */
  @Column({ type: 'varchar', length: 60, nullable: true })
  customerReference?: string | null;

  @Column({ default: true })
  pricesIncludeTax!: boolean;

  @Column(money)
  subtotal!: number;

  @Column(money)
  discountTotal!: number;

  @Column(money)
  taxTotal!: number;

  @Column(money)
  total!: number;

  @Column({ type: 'varchar', length: 500, nullable: true })
  note?: string | null;

  /** عرض السعر الذي تحوّل لهذا الأمر */
  @Column({ type: 'uuid', nullable: true })
  quoteId?: string | null;

  /** قائمة الأسعار التي سُعّر بها (سجل: السعر المكتوب قد يختلف عنها) */
  @Column({ type: 'uuid', nullable: true })
  priceListId?: string | null;

  @Column({ type: 'uuid', nullable: true })
  createdById?: string | null;

  @Column({ type: 'timestamptz', nullable: true })
  confirmedAt?: Date | null;

  @Column({ type: 'uuid', nullable: true })
  confirmedById?: string | null;

  /** فُوتر كله أو أُغلق — وقت انتهاء الأمر */
  @Column({ type: 'timestamptz', nullable: true })
  completedAt?: Date | null;

  // ─── الإلغاء (قبل أي فاتورة صادرة) ───
  @Column({ type: 'varchar', length: 30, nullable: true })
  cancelReason?: SalesOrderCancelReason | null;

  @Column({ type: 'varchar', length: 300, nullable: true })
  cancelNote?: string | null;

  @Column({ type: 'timestamptz', nullable: true })
  cancelledAt?: Date | null;

  @Column({ type: 'uuid', nullable: true })
  cancelledById?: string | null;

  // ─── إغلاق الباقي (فُوتر جزء ولن يُسلَّم الباقي) ───
  @Column({ type: 'varchar', length: 30, nullable: true })
  closeReason?: SalesOrderCloseReason | null;

  @Column({ type: 'varchar', length: 300, nullable: true })
  closeNote?: string | null;

  @Column({ type: 'uuid', nullable: true })
  closedById?: string | null;

  @OneToMany(() => SalesOrderLine, (line) => line.order)
  lines?: SalesOrderLine[];

  // ─── قيم محسوبة (ليست أعمدة) ───
  /** نسبة ما فُوتر من الكميات (0–100) */
  fulfilledPercent?: number;
  /** فواتير الأمر (في عرض الأمر الواحد) */
  invoices?: {
    id: string;
    number: string | null;
    status: string;
    invoiceDate: string;
    total: number;
  }[];
  /** تأخر عن موعد التسليم وما زال مفتوحاً */
  overdue?: boolean;
}

@Entity('sales_order_lines')
@Index(['orderId'])
@Index(['tenantId', 'productId'])
export class SalesOrderLine {
  @PrimaryGeneratedColumn('uuid')
  id!: string;

  @Column({ type: 'uuid' })
  tenantId!: string;

  @Column({ type: 'uuid' })
  orderId!: string;

  @ManyToOne(() => SalesOrder, (order) => order.lines, { onDelete: 'CASCADE' })
  @JoinColumn({ name: 'orderId' })
  order?: SalesOrder;

  @Column({ type: 'int', default: 0 })
  sortOrder!: number;

  @Column({ type: 'uuid' })
  productId!: string;

  @ManyToOne(() => Product, { onDelete: 'RESTRICT' })
  @JoinColumn({ name: 'productId' })
  product?: Product;

  /** اسم الصنف وكوده وقت الأمر */
  @Column()
  productName!: string;

  @Column({ type: 'varchar', length: 60 })
  sku!: string;

  /** صنف مخزني: يُحجز. الخدمة لا تُحجز */
  @Column({ default: true })
  isStocked!: boolean;

  @Column({ type: 'uuid' })
  unitId!: string;

  @ManyToOne(() => Unit, { onDelete: 'RESTRICT' })
  @JoinColumn({ name: 'unitId' })
  unit?: Unit;

  @Column({ type: 'varchar', length: 60 })
  unitName!: string;

  @Column({
    type: 'numeric',
    precision: 12,
    scale: 4,
    default: 1,
    transformer: decimalTransformer,
  })
  factor!: number;

  /** المطلوب بوحدة السطر */
  @Column(quantity)
  quantity!: number;

  @Column(quantity)
  unitPrice!: number;

  @Column(money)
  discount!: number;

  @Column({
    type: 'numeric',
    precision: 5,
    scale: 2,
    default: 0,
    transformer: decimalTransformer,
  })
  taxRate!: number;

  @Column(money)
  subtotal!: number;

  @Column(money)
  taxAmount!: number;

  @Column(money)
  total!: number;

  /** المطلوب بوحدة الأساس */
  @Column(quantity)
  baseQuantity!: number;

  /** ما صدرت فاتورته (بوحدة السطر). الباقي محجوز ما دام الأمر مؤكداً */
  @Column({ ...quantity, default: 0 })
  invoicedQuantity!: number;

  // ─── قيم محسوبة (ليست أعمدة) ───
  /** في مسودات فواتير لم تصدر بعد (بوحدة السطر) */
  pendingQuantity?: number;
  /** المتبقي = المطلوب − المفوتر */
  remainingQuantity?: number;
}
