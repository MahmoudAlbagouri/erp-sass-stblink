// src/modules/inventory/entities/product-serial.entity.ts
import {
  Column,
  CreateDateColumn,
  Entity,
  Index,
  JoinColumn,
  ManyToOne,
  PrimaryGeneratedColumn,
} from 'typeorm';
import { TenantOwnedEntity } from '../../../common/entities/tenant-owned.entity';
import { decimalTransformer } from '../../../common/utils/decimal.transformer';
import { Product } from '../../catalog/entities/product.entity';
import { Tenant } from '../../tenants/entities/tenant.entity';
import { StockAdjustmentReason } from './stock-movement.entity';
import { Warehouse } from './warehouse.entity';

export enum SerialStatus {
  /** في مخازننا */
  IN_STOCK = 'in_stock',
  /** بيع لعميل (ضمانه يبدأ من يوم البيع) */
  SOLD = 'sold',
  /** أُرجع للمورد */
  SUPPLIER_RETURNED = 'supplier_returned',
  /** في الطريق بين مخزنين (تحويل أُرسل ولم يُستلم) — warehouseId = المرسِل */
  IN_TRANSIT = 'in_transit',
  /** مفقود: لم يصل في تحويل، أو لم يُعثر عليه في جرد — warehouseId = آخر مخزن */
  MISSING = 'missing',
  /**
   * مشطوب: خرج من الرصيد بلا بيع — تالف أو منتهي أو استهلاك داخلي أو عينة
   * (مرتجع عميل تالف، أو تسوية). السبب على الحدث. warehouseId = مخزنه
   */
  WRITTEN_OFF = 'written_off',
}

/** ما حدث للرقم — دفتر لا يُعدَّل */
export enum SerialEventType {
  RECEIVED = 'received',
  REGISTERED = 'registered',
  SOLD = 'sold',
  CUSTOMER_RETURNED = 'customer_returned',
  SUPPLIER_RETURNED = 'supplier_returned',
  PURCHASE_CANCELLED = 'purchase_cancelled',
  /** خرج في تحويل من المخزن المرسِل */
  TRANSFER_SENT = 'transfer_sent',
  /** وصل المخزن المستلِم */
  TRANSFER_RECEIVED = 'transfer_received',
  /** أُلغي التحويل وهو في الطريق: عاد للمرسِل */
  TRANSFER_CANCELLED = 'transfer_cancelled',
  /** أُرسل في تحويل ولم يكن بين ما استُلم */
  TRANSFER_MISSING = 'transfer_missing',
  /** وُجد في الجرد وهو ليس مسجّلاً في هذا المخزن */
  STOCKTAKE_FOUND = 'stocktake_found',
  /** مسجّل في المخزن ولم يُعثر عليه في الجرد */
  STOCKTAKE_MISSING = 'stocktake_missing',
  /** شُطب تالفاً (مرتجع عميل رجع تالفاً) */
  WRITTEN_OFF = 'written_off',
  /** دخل المخزن رصيداً افتتاحياً */
  OPENING = 'opening',
  /** دخل المخزن بتسوية (زيادة وُجدت، تصحيح) */
  ADJUSTED_IN = 'adjusted_in',
  /** خرج بتسوية: شُطب (تالف، منتهي، استهلاك…) أو فُقد (سرقة) — السبب على الحدث */
  ADJUSTED_OUT = 'adjusted_out',
}

/**
 * ما خالف ولم يُرفض به المستند (بيع طُبع أو تحويل أو جرد وقع) — قائمة ثابتة
 * للمراجعة والتحليل:
 *   not_received     لم يدخل المخزن قط (غير مسجّل)
 *   already_sold     بيع أو أُرجع للمورد قبل ذلك
 *   other_warehouse  مسجّل في مخزن آخر
 *   in_transit       مسجّل في الطريق (تحويل لم يُستلم)
 *   was_missing      كان مسجّلاً مفقوداً (فوُجد)
 *   not_sent         استُلم في تحويل وليس بين أرقامه المرسلة
 *   unconfirmed      استُلم التحويل ناقصاً بلا تحديد ما وصل من الأرقام
 *   not_on_invoice   أُرجع من عميل وليس مبيعاً على فاتورة المرتجع
 *   written_off      كان مشطوباً
 *   already_in_stock دخل بتسوية وهو مسجّل في هذا المخزن من قبل
 */
export const SERIAL_ISSUES = [
  'not_received',
  'already_sold',
  'other_warehouse',
  'in_transit',
  'was_missing',
  'not_sent',
  'unconfirmed',
  'not_on_invoice',
  'written_off',
  'already_in_stock',
] as const;
export type SerialIssue = (typeof SERIAL_ISSUES)[number];

/**
 * رقم تسلسلي لوحدة واحدة من صنف (IMEI، رقم المحرك، السيريال): من أين جاء،
 * وأين هو، ولمن بيع، ومتى ينتهي ضمانه. فريد للصنف داخل الشركة.
 */
@Entity('product_serials')
@Index(['tenantId', 'productId', 'serial'], { unique: true })
@Index(['tenantId', 'serial'])
@Index(['tenantId', 'status'])
export class ProductSerial extends TenantOwnedEntity {
  @Column({ type: 'uuid' })
  productId!: string;

  @ManyToOne(() => Product, { onDelete: 'RESTRICT' })
  @JoinColumn({ name: 'productId' })
  product?: Product;

  /** كما على الجهاز (بلا مسافات، بالحروف الكبيرة) */
  @Column({ type: 'varchar', length: 100 })
  serial!: string;

  @Column({ type: 'varchar', length: 30, default: SerialStatus.IN_STOCK })
  status!: SerialStatus;

  /** آخر مخزن معروف (الاستلام، التحويل، الجرد، مرتجع العميل) */
  @Column({ type: 'uuid', nullable: true })
  warehouseId?: string | null;

  @ManyToOne(() => Warehouse, { onDelete: 'SET NULL' })
  @JoinColumn({ name: 'warehouseId' })
  warehouse?: Warehouse | null;

  // ─── الشراء ───
  @Column({ type: 'uuid', nullable: true })
  purchaseInvoiceId?: string | null;

  @Column({ type: 'uuid', nullable: true })
  supplierId?: string | null;

  @Column({ type: 'timestamptz', nullable: true })
  receivedAt?: Date | null;

  /** تكلفة الوحدة عند الاستلام (منسوخة) */
  @Column({
    type: 'numeric',
    precision: 14,
    scale: 4,
    nullable: true,
    transformer: decimalTransformer,
  })
  unitCost?: number | null;

  // ─── البيع والضمان ───
  @Column({ type: 'uuid', nullable: true })
  salesInvoiceId?: string | null;

  @Column({ type: 'uuid', nullable: true })
  customerId?: string | null;

  @Column({ type: 'timestamptz', nullable: true })
  soldAt?: Date | null;

  /** مدة الضمان بالأشهر وقت البيع (منسوخة من الصنف) */
  @Column({ type: 'int', nullable: true })
  warrantyMonths?: number | null;

  /** آخر يوم في الضمان (بتقويم الشركة) */
  @Column({ type: 'date', nullable: true })
  warrantyEndsAt?: string | null;

  @Column({ type: 'varchar', length: 300, nullable: true })
  note?: string | null;
}

@Entity('serial_events')
@Index(['serialId', 'occurredAt'])
@Index(['tenantId', 'referenceType', 'referenceId'])
export class SerialEvent {
  @PrimaryGeneratedColumn('uuid')
  id!: string;

  @Column({ type: 'uuid' })
  tenantId!: string;

  @ManyToOne(() => Tenant, { onDelete: 'CASCADE' })
  @JoinColumn({ name: 'tenantId' })
  tenant?: Tenant;

  @Column({ type: 'uuid' })
  serialId!: string;

  @ManyToOne(() => ProductSerial, { onDelete: 'CASCADE' })
  @JoinColumn({ name: 'serialId' })
  productSerial?: ProductSerial;

  @Column({ type: 'varchar', length: 30 })
  event!: SerialEventType;

  /** purchase_invoice / sales_invoice / sales_return / purchase_return / transfer / stocktake / manual */
  @Column({ type: 'varchar', length: 40, nullable: true })
  referenceType?: string | null;

  @Column({ type: 'uuid', nullable: true })
  referenceId?: string | null;

  /** رقم المستند للعرض (PI-…، INV-…) */
  @Column({ type: 'varchar', length: 40, nullable: true })
  referenceNumber?: string | null;

  @Column({ type: 'uuid', nullable: true })
  warehouseId?: string | null;

  /** خالف ولم يُرفض: إحدى SERIAL_ISSUES */
  @Column({ type: 'varchar', length: 30, nullable: true })
  issue?: SerialIssue | null;

  /**
   * لماذا دخلت الوحدة أو خرجت (سبب التسوية، أو سبب فرق الجرد، أو damage
   * للمرتجع التالف) — منسوخ من المستند وقت الحدث. null لما سواها
   */
  @Column({ type: 'varchar', length: 30, nullable: true })
  reason?: StockAdjustmentReason | null;

  @Column({ type: 'varchar', length: 300, nullable: true })
  note?: string | null;

  @Column({ type: 'timestamptz' })
  occurredAt!: Date;

  @Column({ type: 'uuid', nullable: true })
  createdById?: string | null;

  @CreateDateColumn({ type: 'timestamptz' })
  createdAt!: Date;
}
