// src/modules/purchasing/entities/supplier-payment.entity.ts
import {
  Column,
  Entity,
  Index,
  JoinColumn,
  ManyToOne,
  OneToMany,
} from 'typeorm';
import type { PaymentCancelReason } from '../../../common/constants/payment-cancel-reasons';
import { TenantOwnedEntity } from '../../../common/entities/tenant-owned.entity';
import { decimalTransformer } from '../../../common/utils/decimal.transformer';
import { PurchaseInvoice } from './purchase-invoice.entity';
import type { SupplierPaymentAllocation } from './supplier-payment-allocation.entity';
import { Supplier } from './supplier.entity';

export enum PaymentMethod {
  CASH = 'cash',
  BANK_TRANSFER = 'bank_transfer',
  CARD = 'card',
  CHEQUE = 'cheque',
}

export enum SupplierPaymentStatus {
  POSTED = 'posted',
  /** أُلغي السداد: يعود المبلغ مستحقاً للمورد، ويبقى السجل للمراجعة */
  CANCELLED = 'cancelled',
}

/** سداد لمورد: على فاتورة محددة، أو دفعة على الحساب */
@Entity('supplier_payments')
@Index(['tenantId', 'number'], { unique: true })
@Index(['tenantId', 'supplierId'])
@Index(['tenantId', 'invoiceId'])
export class SupplierPayment extends TenantOwnedEntity {
  /** SP-000001 */
  @Column({ type: 'varchar', length: 20 })
  number!: string;

  @Column({ type: 'uuid' })
  supplierId!: string;

  @ManyToOne(() => Supplier, { onDelete: 'RESTRICT' })
  @JoinColumn({ name: 'supplierId' })
  supplier?: Supplier;

  /** null = دفعة على الحساب غير مرتبطة بفاتورة */
  @Column({ type: 'uuid', nullable: true })
  invoiceId?: string | null;

  @ManyToOne(() => PurchaseInvoice, { nullable: true, onDelete: 'RESTRICT' })
  @JoinColumn({ name: 'invoiceId' })
  invoice?: PurchaseInvoice | null;

  @Column({ type: 'date' })
  paymentDate!: string;

  @Column({
    type: 'numeric',
    precision: 15,
    scale: 3,
    transformer: decimalTransformer,
  })
  amount!: number;

  @Column({ type: 'enum', enum: PaymentMethod, default: PaymentMethod.CASH })
  method!: PaymentMethod;

  /** رقم الحوالة / الشيك */
  @Column({ type: 'varchar', length: 80, nullable: true })
  reference?: string | null;

  @Column({ type: 'varchar', length: 500, nullable: true })
  note?: string | null;

  @Column({
    type: 'enum',
    enum: SupplierPaymentStatus,
    default: SupplierPaymentStatus.POSTED,
  })
  status!: SupplierPaymentStatus;

  @Column({ type: 'uuid', nullable: true })
  createdById?: string | null;

  /**
   * الفرع الذي دفع: فرع جهاز الكاشير لسداد من الدرج (null = من لوحة التحكم؛
   * الموردون وأرصدتهم للشركة كلها).
   */
  @Column({ type: 'uuid', nullable: true })
  branchId?: string | null;

  /**
   * وردية الكاشير التي خرج المبلغ من درجها (مندوب المورد أخذ من الدرج) —
   * يُطرح من المفترض في الدرج. null = من الخزنة أو البنك.
   */
  @Index()
  @Column({ type: 'uuid', nullable: true })
  shiftId?: string | null;

  // ─── الإلغاء والتصحيح: السداد لا يُعدَّل، يُلغى (بسببه) ويحل محله غيره ───
  /** سبب الإلغاء من قائمة ثابتة (`PAYMENT_CANCEL_REASONS`) */
  @Column({ type: 'varchar', length: 30, nullable: true })
  cancelReason?: PaymentCancelReason | null;

  @Column({ type: 'varchar', length: 300, nullable: true })
  cancelNote?: string | null;

  @Column({ type: 'timestamptz', nullable: true })
  cancelledAt?: Date | null;

  @Column({ type: 'uuid', nullable: true })
  cancelledById?: string | null;

  /** السداد الذي صحّحه هذا السداد */
  @Column({ type: 'uuid', nullable: true })
  replacesPaymentId?: string | null;

  @ManyToOne(() => SupplierPayment, { nullable: true, onDelete: 'SET NULL' })
  @JoinColumn({ name: 'replacesPaymentId' })
  replacesPayment?: SupplierPayment | null;

  /** السداد الذي حل محل هذا عند تصحيحه */
  @Column({ type: 'uuid', nullable: true })
  replacedById?: string | null;

  @ManyToOne(() => SupplierPayment, { nullable: true, onDelete: 'SET NULL' })
  @JoinColumn({ name: 'replacedById' })
  replacedBy?: SupplierPayment | null;

  /** توزيع السداد على الحساب على فواتير الشراء */
  @OneToMany('SupplierPaymentAllocation', 'payment')
  allocations?: SupplierPaymentAllocation[];

  // ─── قيمة محسوبة (ليست عموداً) ───
  /** ما لم يُوزَّع من سداد على الحساب: رصيد لنا عند المورد */
  unallocated?: number;
}
