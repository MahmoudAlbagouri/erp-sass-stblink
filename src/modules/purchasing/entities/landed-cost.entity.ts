// src/modules/purchasing/entities/landed-cost.entity.ts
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
  LandedChargeType,
  LandedCostCancelReason,
} from '../../../common/constants/commerce-reasons';
import { TenantOwnedEntity } from '../../../common/entities/tenant-owned.entity';
import { decimalTransformer } from '../../../common/utils/decimal.transformer';
import { Product } from '../../catalog/entities/product.entity';
import { Warehouse } from '../../inventory/entities/warehouse.entity';
import {
  PurchaseInvoice,
  PurchaseInvoiceLine,
} from './purchase-invoice.entity';
import { Supplier } from './supplier.entity';

export enum LandedCostStatus {
  /** مسودة: لا أثر على التكلفة ولا على أي رصيد */
  DRAFT = 'draft',
  /** معتمدة: وُزّعت على الأصناف ودخلت متوسط التكلفة */
  POSTED = 'posted',
  CANCELLED = 'cancelled',
}

/** أساس توزيع التكاليف على أسطر الفواتير */
export enum LandedCostMethod {
  /** بنسبة قيمة السطر (قبل الضريبة) — الأشيع للشحن والتأمين والجمارك */
  VALUE = 'value',
  /** بنسبة الكمية بوحدة الأساس — لأصناف متقاربة الحجم */
  QUANTITY = 'quantity',
  /** مبلغ لكل سطر يُدخله المستخدم */
  MANUAL = 'manual',
}

const money = {
  type: 'numeric' as const,
  precision: 15,
  scale: 3,
  default: 0,
  transformer: decimalTransformer,
};
const precise = {
  type: 'numeric' as const,
  precision: 14,
  scale: 4,
  default: 0,
  transformer: decimalTransformer,
};

/**
 * تكاليف إضافية على شراء (Landed costs): شحن وجمارك وتخليص وتأمين دُفعت
 * لغير مورد البضاعة أو بعد فاتورته، تُوزَّع على أسطر فواتير شراء معتمدة
 * فتدخل تكلفة الأصناف (متوسط التكلفة). LC-000001 يُعطى عند الاعتماد.
 *
 * ما بيع من البضاعة قبل وصول التكلفة لا يمكن رفع تكلفته: نصيبه يذهب
 * لتكلفة المبيعات مباشرة (expensedTotal)، والباقي يرفع قيمة المخزون
 * (capitalizedTotal). الإلغاء يعكس الأثر بنفس القاعدة على الرصيد وقتها.
 */
@Entity('landed_costs')
@Index(['tenantId', 'number'], { unique: true })
@Index(['tenantId', 'status', 'date'])
export class LandedCost extends TenantOwnedEntity {
  @Column({ type: 'varchar', length: 20, nullable: true })
  number!: string | null;

  /** تاريخ المستند (يوم القيد) */
  @Column({ type: 'date' })
  date!: string;

  @Column({ type: 'varchar', length: 20, default: LandedCostMethod.VALUE })
  method!: LandedCostMethod;

  @Column({ type: 'varchar', length: 20, default: LandedCostStatus.DRAFT })
  status!: LandedCostStatus;

  @Column({ type: 'varchar', length: 500, nullable: true })
  note?: string | null;

  /** مجموع مبالغ التكاليف قبل الضريبة */
  @Column(money)
  chargesTotal!: number;

  @Column(money)
  taxTotal!: number;

  /**
   * ما يُوزَّع على الأصناف = المبالغ، ومعها الضريبة إن لم تكن مستردة (منشأة
   * غير مسجّلة في الضريبة)
   */
  @Column(money)
  allocatedTotal!: number;

  /** عند الاعتماد: ما دخل قيمة المخزون (رفع متوسط التكلفة) */
  @Column(money)
  capitalizedTotal!: number;

  /** عند الاعتماد: نصيب بضاعة بيعت قبل التكلفة — إلى تكلفة المبيعات */
  @Column(money)
  expensedTotal!: number;

  /** الضريبة مستردة (المنشأة مسجّلة وقت الاعتماد) — منسوخ */
  @Column({ default: true })
  taxRecoverable!: boolean;

  @Column({ type: 'uuid', nullable: true })
  createdById?: string | null;

  @Column({ type: 'timestamptz', nullable: true })
  postedAt?: Date | null;

  @Column({ type: 'uuid', nullable: true })
  postedById?: string | null;

  // ─── الإلغاء بعد الاعتماد ───
  @Column({ type: 'varchar', length: 30, nullable: true })
  cancelReason?: LandedCostCancelReason | null;

  @Column({ type: 'varchar', length: 300, nullable: true })
  cancelNote?: string | null;

  @Column({ type: 'timestamptz', nullable: true })
  cancelledAt?: Date | null;

  @Column({ type: 'uuid', nullable: true })
  cancelledById?: string | null;

  @OneToMany(() => LandedCostCharge, (charge) => charge.landedCost)
  charges?: LandedCostCharge[];

  @OneToMany(() => LandedCostInvoice, (link) => link.landedCost)
  invoices?: LandedCostInvoice[];

  @OneToMany(() => LandedCostAllocation, (a) => a.landedCost)
  allocations?: LandedCostAllocation[];
}

/** بند تكلفة: نوعه ومبلغه ومن يُدفع له */
@Entity('landed_cost_charges')
@Index(['landedCostId'])
@Index(['tenantId', 'supplierId'])
export class LandedCostCharge {
  @PrimaryGeneratedColumn('uuid')
  id!: string;

  @Column({ type: 'uuid' })
  tenantId!: string;

  @Column({ type: 'uuid' })
  landedCostId!: string;

  @ManyToOne(() => LandedCost, (lc) => lc.charges, { onDelete: 'CASCADE' })
  @JoinColumn({ name: 'landedCostId' })
  landedCost?: LandedCost;

  @Column({ type: 'int', default: 0 })
  sortOrder!: number;

  @Column({ type: 'varchar', length: 30 })
  type!: LandedChargeType;

  @Column({ type: 'varchar', length: 200, nullable: true })
  description?: string | null;

  /** قبل الضريبة */
  @Column(money)
  amount!: number;

  @Column({
    type: 'numeric',
    precision: 5,
    scale: 2,
    default: 0,
    transformer: decimalTransformer,
  })
  taxRate!: number;

  @Column(money)
  taxAmount!: number;

  /**
   * على الحساب لمورد الخدمة (شركة الشحن، المخلّص): يزيد المستحق له ويظهر في
   * كشفه ويُسدَّد كأي مستحق. null = دُفعت فوراً بطريقة الدفع
   */
  @Column({ type: 'uuid', nullable: true })
  supplierId?: string | null;

  @ManyToOne(() => Supplier, { onDelete: 'RESTRICT' })
  @JoinColumn({ name: 'supplierId' })
  supplier?: Supplier;

  /** دُفعت فوراً: cash / bank_transfer / card / cheque */
  @Column({ type: 'varchar', length: 20, nullable: true })
  paymentMethod?: string | null;

  /** رقم فاتورة شركة الشحن أو البيان الجمركي */
  @Column({ type: 'varchar', length: 80, nullable: true })
  reference?: string | null;
}

/** فاتورة شراء معتمدة تُحمَّل عليها التكاليف */
@Entity('landed_cost_invoices')
@Index(['landedCostId', 'invoiceId'], { unique: true })
@Index(['invoiceId'])
export class LandedCostInvoice {
  @PrimaryGeneratedColumn('uuid')
  id!: string;

  @Column({ type: 'uuid' })
  tenantId!: string;

  @Column({ type: 'uuid' })
  landedCostId!: string;

  @ManyToOne(() => LandedCost, (lc) => lc.invoices, { onDelete: 'CASCADE' })
  @JoinColumn({ name: 'landedCostId' })
  landedCost?: LandedCost;

  @Column({ type: 'uuid' })
  invoiceId!: string;

  @ManyToOne(() => PurchaseInvoice, { onDelete: 'RESTRICT' })
  @JoinColumn({ name: 'invoiceId' })
  invoice?: PurchaseInvoice;
}

/**
 * نصيب سطر فاتورة من التكاليف. في التوزيع اليدوي amount يُدخل، وغيره يُحسب
 * عند الحفظ. عند الاعتماد يُحفظ معه ما دخل المخزون وما ذهب لتكلفة المبيعات،
 * وعند الإلغاء ما عُكس منهما — تاريخ لا يُعاد حسابه.
 */
@Entity('landed_cost_allocations')
@Index(['landedCostId'])
@Index(['invoiceLineId'])
export class LandedCostAllocation {
  @PrimaryGeneratedColumn('uuid')
  id!: string;

  @Column({ type: 'uuid' })
  tenantId!: string;

  @Column({ type: 'uuid' })
  landedCostId!: string;

  @ManyToOne(() => LandedCost, (lc) => lc.allocations, { onDelete: 'CASCADE' })
  @JoinColumn({ name: 'landedCostId' })
  landedCost?: LandedCost;

  @Column({ type: 'uuid' })
  invoiceId!: string;

  @Column({ type: 'uuid' })
  invoiceLineId!: string;

  @ManyToOne(() => PurchaseInvoiceLine, { onDelete: 'RESTRICT' })
  @JoinColumn({ name: 'invoiceLineId' })
  invoiceLine?: PurchaseInvoiceLine;

  @Column({ type: 'uuid' })
  productId!: string;

  @ManyToOne(() => Product, { onDelete: 'RESTRICT' })
  @JoinColumn({ name: 'productId' })
  product?: Product;

  /** مخزن الفاتورة: به يُنسب القيد لفرعه */
  @Column({ type: 'uuid' })
  warehouseId!: string;

  @ManyToOne(() => Warehouse, { onDelete: 'RESTRICT' })
  @JoinColumn({ name: 'warehouseId' })
  warehouse?: Warehouse;

  /** كمية السطر بوحدة الأساس (منسوخة) */
  @Column(precise)
  quantity!: number;

  /** قيمة السطر قبل الضريبة (منسوخة) — أساس التوزيع بالقيمة */
  @Column(money)
  lineValue!: number;

  /** نصيب السطر */
  @Column(money)
  amount!: number;

  /** نصيب وحدة الأساس = النصيب ÷ الكمية (يُضاف لتكلفة السطر عند الاعتماد) */
  @Column(precise)
  unitAmount!: number;

  @Column(money)
  capitalized!: number;

  @Column(money)
  expensed!: number;

  @Column(money)
  reversedCapitalized!: number;

  @Column(money)
  reversedExpensed!: number;
}
