// src/modules/sales/entities/customer.entity.ts
import { Column, Entity, Index, JoinColumn, ManyToOne } from 'typeorm';
import type { NationalAddress } from '../../../common/entities/national-address';
import { TenantOwnedEntity } from '../../../common/entities/tenant-owned.entity';
import { PriceList } from '../../catalog/entities/price-list.entity';
import { decimalTransformer } from '../../../common/utils/decimal.transformer';

/**
 * عميل له حساب (بيع آجل، فاتورة ضريبية باسمه). البيع النقدي العابر لا يحتاج
 * عميلاً: فاتورته بلا customerId.
 */
@Entity('customers')
@Index(['tenantId', 'code'], { unique: true })
@Index(['tenantId', 'name'])
// مزامنة نقاط البيع تسحب "ما تغيّر منذ وقت معيّن"
@Index(['tenantId', 'updatedAt'])
export class Customer extends TenantOwnedEntity {
  /** CUS-000001 — تسلسلي داخل الشركة */
  @Column({ type: 'varchar', length: 20 })
  code!: string;

  @Column()
  name!: string;

  @Column({ type: 'varchar', length: 30, nullable: true })
  phone?: string | null;

  @Column({ type: 'varchar', length: 150, nullable: true })
  email?: string | null;

  /** الرقم الضريبي: وجوده يجعل فاتورته "فاتورة ضريبية" لا "مبسطة" */
  @Column({ type: 'varchar', length: 20, nullable: true })
  taxNumber?: string | null;

  @Column({ type: 'varchar', length: 20, nullable: true })
  commercialRegister?: string | null;

  @Column({ type: 'varchar', length: 300, nullable: true })
  address?: string | null;

  /** العنوان الوطني مفصّلاً — مطلوب للربط مع هيئة الزكاة والضريبة */
  @Column({ type: 'jsonb', nullable: true })
  nationalAddress?: NationalAddress | null;

  /**
   * هوية المشتري حين لا رقم ضريبياً له (BUYER_ID_SCHEMES: سجل تجاري، 700،
   * هوية وطنية…). هوية منشأة تجعل فاتورته ضريبية لا مبسطة
   */
  @Column({ type: 'varchar', length: 3, nullable: true })
  idScheme?: string | null;

  @Column({ type: 'varchar', length: 30, nullable: true })
  idNumber?: string | null;

  /** مهلة السداد بالأيام (0 = نقدي) */
  @Column({ type: 'int', default: 0 })
  paymentTermsDays!: number;

  /** أقصى مديونية مسموحة. null = بلا حد */
  @Column({
    type: 'numeric',
    precision: 15,
    scale: 3,
    nullable: true,
    transformer: decimalTransformer,
  })
  creditLimit?: number | null;

  /** قائمة أسعاره (جملة، موزع): تملأ أسعار مستندات المكتب له. null = سعر الصنف */
  @Column({ type: 'uuid', nullable: true })
  priceListId?: string | null;

  @ManyToOne(() => PriceList, { nullable: true, onDelete: 'SET NULL' })
  @JoinColumn({ name: 'priceListId' })
  priceList?: PriceList | null;

  /** ما كان على العميل قبل بدء استخدام النظام */
  @Column({
    type: 'numeric',
    precision: 15,
    scale: 3,
    default: 0,
    transformer: decimalTransformer,
  })
  openingBalance!: number;

  @Column({ type: 'varchar', length: 500, nullable: true })
  notes?: string | null;

  @Column({ default: true })
  isActive!: boolean;

  /**
   * ليس عموداً: ما على العميل الآن =
   * الافتتاحي + الفواتير الصادرة − المرتجعات − المقبوضات + المردود له.
   * (سالب = للعميل رصيد عندنا)
   */
  balance?: number;
}
