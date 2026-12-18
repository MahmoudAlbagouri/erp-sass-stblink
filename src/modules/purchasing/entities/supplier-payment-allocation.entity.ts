// src/modules/purchasing/entities/supplier-payment-allocation.entity.ts
import {
  Check,
  Column,
  CreateDateColumn,
  Entity,
  Index,
  JoinColumn,
  ManyToOne,
  PrimaryGeneratedColumn,
} from 'typeorm';
import { decimalTransformer } from '../../../common/utils/decimal.transformer';
import { Tenant } from '../../tenants/entities/tenant.entity';
import { PurchaseInvoice } from './purchase-invoice.entity';
import { Supplier } from './supplier.entity';
import { SupplierPayment } from './supplier-payment.entity';

/**
 * ما سدّده سداد على الحساب من كل فاتورة شراء — مرآة توزيع مقبوضات العملاء
 * (`settlement-allocation.util.ts`). `paymentId` null = رصيد افتتاحي مدين على
 * المورد، `invoiceId` null = سدّد الرصيد الافتتاحي له.
 */
@Entity('supplier_payment_allocations')
@Index(['tenantId', 'supplierId'])
@Index(['paymentId'])
@Index(['invoiceId'])
@Check(`"paymentId" IS NOT NULL OR "invoiceId" IS NOT NULL`)
export class SupplierPaymentAllocation {
  @PrimaryGeneratedColumn('uuid')
  id!: string;

  @Column({ type: 'uuid' })
  tenantId!: string;

  @ManyToOne(() => Tenant, { onDelete: 'CASCADE' })
  @JoinColumn({ name: 'tenantId' })
  tenant?: Tenant;

  @Column({ type: 'uuid' })
  supplierId!: string;

  @ManyToOne(() => Supplier, { onDelete: 'CASCADE' })
  @JoinColumn({ name: 'supplierId' })
  supplier?: Supplier;

  @Column({ type: 'uuid', nullable: true })
  paymentId?: string | null;

  @ManyToOne(() => SupplierPayment, (payment) => payment.allocations, {
    nullable: true,
    onDelete: 'CASCADE',
  })
  @JoinColumn({ name: 'paymentId' })
  payment?: SupplierPayment | null;

  @Column({ type: 'uuid', nullable: true })
  invoiceId?: string | null;

  @ManyToOne(() => PurchaseInvoice, { nullable: true, onDelete: 'CASCADE' })
  @JoinColumn({ name: 'invoiceId' })
  invoice?: PurchaseInvoice | null;

  @Column({
    type: 'numeric',
    precision: 15,
    scale: 3,
    transformer: decimalTransformer,
  })
  amount!: number;

  @Column({ default: false })
  manual!: boolean;

  @CreateDateColumn({ type: 'timestamptz' })
  createdAt!: Date;
}
