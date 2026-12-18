// src/modules/sales/entities/customer-payment-allocation.entity.ts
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
import { Customer } from './customer.entity';
import { CustomerPayment } from './customer-payment.entity';
import { SalesInvoice } from './sales-invoice.entity';

/**
 * ما دفعته دفعة على الحساب من كل فاتورة (`settlement-allocation.util.ts`).
 * السند المرتبط بفاتورة لا يحتاج سطراً هنا: يُحسب عليها مباشرة.
 *
 * - `paymentId` null = من رصيد افتتاحي للعميل (كان دائناً قبل النظام).
 * - `invoiceId` null = سدّد الرصيد الافتتاحي (دين قبل النظام).
 * - `manual`: اختاره المستخدم فيبقى، والتلقائي يُعاد حسابه عند كل تغيير.
 *
 * متى سُدّدت الفاتورة فعلاً = تاريخ آخر سند غطّاها (لا يقل عن تاريخها): أساس
 * «متوسط أيام السداد» لكل عميل في بحوث العمليات.
 */
@Entity('customer_payment_allocations')
@Index(['tenantId', 'customerId'])
@Index(['paymentId'])
@Index(['invoiceId'])
@Check(`"paymentId" IS NOT NULL OR "invoiceId" IS NOT NULL`)
export class CustomerPaymentAllocation {
  @PrimaryGeneratedColumn('uuid')
  id!: string;

  @Column({ type: 'uuid' })
  tenantId!: string;

  @ManyToOne(() => Tenant, { onDelete: 'CASCADE' })
  @JoinColumn({ name: 'tenantId' })
  tenant?: Tenant;

  @Column({ type: 'uuid' })
  customerId!: string;

  @ManyToOne(() => Customer, { onDelete: 'CASCADE' })
  @JoinColumn({ name: 'customerId' })
  customer?: Customer;

  @Column({ type: 'uuid', nullable: true })
  paymentId?: string | null;

  @ManyToOne(() => CustomerPayment, (payment) => payment.allocations, {
    nullable: true,
    onDelete: 'CASCADE',
  })
  @JoinColumn({ name: 'paymentId' })
  payment?: CustomerPayment | null;

  @Column({ type: 'uuid', nullable: true })
  invoiceId?: string | null;

  @ManyToOne(() => SalesInvoice, { nullable: true, onDelete: 'CASCADE' })
  @JoinColumn({ name: 'invoiceId' })
  invoice?: SalesInvoice | null;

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
