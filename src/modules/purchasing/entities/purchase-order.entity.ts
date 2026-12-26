// src/modules/purchasing/entities/purchase-order.entity.ts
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
  PurchaseOrderCancelReason,
  PurchaseOrderCloseReason,
} from '../../../common/constants/commerce-reasons';
import { TenantOwnedEntity } from '../../../common/entities/tenant-owned.entity';
import { decimalTransformer } from '../../../common/utils/decimal.transformer';
import { Product } from '../../catalog/entities/product.entity';
import { Unit } from '../../catalog/entities/unit.entity';
import { Warehouse } from '../../inventory/entities/warehouse.entity';
import { Supplier } from './supplier.entity';

export enum PurchaseOrderStatus {
  /** مسودة: تُعدَّل بحرية، بلا رقم */
  DRAFT = 'draft',
  /** معتمد (أُرسل للمورد): يُستلم عليه بفواتير شراء، كاملاً أو على دفعات */
  APPROVED = 'approved',
  /** انتهى: استُلم كله، أو أُغلق الباقي بسبب (closeReason) */
  CLOSED = 'closed',
  /** أُلغي قبل أي استلام عليه */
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
 * أمر شراء لمورد: ما طلبناه وبكم ومتى نتوقعه. بلا أثر مخزني ولا مالي — البضاعة
 * تدخل والمبلغ يُستحق بفاتورة الشراء المعتمدة عليه (الاستلام). يحفظ المطلوب
 * مقابل المستلَم، والسعر المتفق مقابل الفعلي، والموعد المتوقع مقابل الفعلي:
 * أساس نسبة تلبية المورد ومدة توريده.
 */
@Entity('purchase_orders')
@Index(['tenantId', 'number'], { unique: true, where: '"number" IS NOT NULL' })
@Index(['tenantId', 'supplierId'])
@Index(['tenantId', 'status', 'orderDate'])
export class PurchaseOrder extends TenantOwnedEntity {
  /** PO-000001 — يُعطى عند الاعتماد. null = مسودة */
  @Column({ type: 'varchar', length: 20, nullable: true })
  number!: string | null;

  @Column({
    type: 'enum',
    enum: PurchaseOrderStatus,
    default: PurchaseOrderStatus.DRAFT,
  })
  status!: PurchaseOrderStatus;

  @Column({ type: 'uuid' })
  supplierId!: string;

  @ManyToOne(() => Supplier, { onDelete: 'RESTRICT' })
  @JoinColumn({ name: 'supplierId' })
  supplier?: Supplier;

  /** المخزن الذي تُستلم فيه البضاعة */
  @Column({ type: 'uuid' })
  warehouseId!: string;

  @ManyToOne(() => Warehouse, { onDelete: 'RESTRICT' })
  @JoinColumn({ name: 'warehouseId' })
  warehouse?: Warehouse;

  /** تاريخ الطلب من المورد: يُنسخ على فواتير الاستلام (مدة التوريد الفعلية) */
  @Column({ type: 'date' })
  orderDate!: string;

  /**
   * موعد الوصول المتوقع (يُقترح من مدة توريد المورد). مقابل تاريخ الاستلام =
   * التزام المورد بمواعيده — والتخطيط يرى الكمية "قادمة" في هذا اليوم.
   */
  @Column({ type: 'date', nullable: true })
  expectedDate?: string | null;

  @Column({ default: false })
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

  @Column({ type: 'uuid', nullable: true })
  createdById?: string | null;

  @Column({ type: 'timestamptz', nullable: true })
  approvedAt?: Date | null;

  @Column({ type: 'uuid', nullable: true })
  approvedById?: string | null;

  /** استُلم كله أو أُغلق — وقت انتهاء الأمر */
  @Column({ type: 'timestamptz', nullable: true })
  closedAt?: Date | null;

  // ─── الإلغاء (قبل أي استلام) ───
  @Column({ type: 'varchar', length: 30, nullable: true })
  cancelReason?: PurchaseOrderCancelReason | null;

  @Column({ type: 'varchar', length: 300, nullable: true })
  cancelNote?: string | null;

  @Column({ type: 'timestamptz', nullable: true })
  cancelledAt?: Date | null;

  @Column({ type: 'uuid', nullable: true })
  cancelledById?: string | null;

  // ─── إغلاق الباقي (استُلم جزء ولن يصل الباقي) ───
  @Column({ type: 'varchar', length: 30, nullable: true })
  closeReason?: PurchaseOrderCloseReason | null;

  @Column({ type: 'varchar', length: 300, nullable: true })
  closeNote?: string | null;

  @Column({ type: 'uuid', nullable: true })
  closedById?: string | null;

  @OneToMany(() => PurchaseOrderLine, (line) => line.order)
  lines?: PurchaseOrderLine[];

  // ─── قيم محسوبة (ليست أعمدة) ───
  /** نسبة ما استُلم من الكميات (0–100) */
  receivedPercent?: number;
  /** فواتير الاستلام (في عرض الأمر الواحد) */
  invoices?: {
    id: string;
    number: string | null;
    status: string;
    invoiceDate: string;
    total: number;
  }[];
  /** تجاوز موعد وصوله وما زال مفتوحاً */
  overdue?: boolean;
}

@Entity('purchase_order_lines')
@Index(['orderId'])
@Index(['tenantId', 'productId'])
export class PurchaseOrderLine {
  @PrimaryGeneratedColumn('uuid')
  id!: string;

  @Column({ type: 'uuid' })
  tenantId!: string;

  @Column({ type: 'uuid' })
  orderId!: string;

  @ManyToOne(() => PurchaseOrder, (order) => order.lines, {
    onDelete: 'CASCADE',
  })
  @JoinColumn({ name: 'orderId' })
  order?: PurchaseOrder;

  @Column({ type: 'int', default: 0 })
  sortOrder!: number;

  @Column({ type: 'uuid' })
  productId!: string;

  @ManyToOne(() => Product, { onDelete: 'RESTRICT' })
  @JoinColumn({ name: 'productId' })
  product?: Product;

  /** وحدة الشراء */
  @Column({ type: 'uuid' })
  unitId!: string;

  @ManyToOne(() => Unit, { onDelete: 'RESTRICT' })
  @JoinColumn({ name: 'unitId' })
  unit?: Unit;

  @Column({
    type: 'numeric',
    precision: 12,
    scale: 4,
    default: 1,
    transformer: decimalTransformer,
  })
  factor!: number;

  /** المطلوب بوحدة الشراء */
  @Column(quantity)
  quantity!: number;

  /** السعر المتفق عليه (شامل أو قبل الضريبة حسب الأمر) */
  @Column(quantity)
  unitPrice!: number;

  @Column(money)
  discount!: number;

  /** ضريبة اختيرت يدوياً للسطر. null = ضريبة الصنف */
  @Column({ type: 'uuid', nullable: true })
  taxRateId?: string | null;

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

  /** ما دخل المخزن بفواتير معتمدة (بوحدة الشراء) */
  @Column({ ...quantity, default: 0 })
  receivedQuantity!: number;

  // ─── قيم محسوبة (ليست أعمدة) ───
  /** في مسودات فواتير لم تُعتمد بعد (بوحدة الشراء) */
  pendingQuantity?: number;
  /** المتبقي = المطلوب − المستلَم */
  remainingQuantity?: number;
}
