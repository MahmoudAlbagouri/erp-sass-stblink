// src/modules/inventory/entities/stock-cost-adjustment.entity.ts
import {
  Column,
  CreateDateColumn,
  Entity,
  Index,
  JoinColumn,
  ManyToOne,
  PrimaryGeneratedColumn,
} from 'typeorm';
import { decimalTransformer } from '../../../common/utils/decimal.transformer';
import { Product } from '../../catalog/entities/product.entity';
import { Tenant } from '../../tenants/entities/tenant.entity';

const precise = {
  type: 'numeric' as const,
  precision: 16,
  scale: 4,
  default: 0,
  transformer: decimalTransformer,
};

/**
 * دفتر تعديلات قيمة المخزون بلا كمية (لا يُعدَّل ولا يُحذف): تكلفة وصلت
 * بعد البضاعة (شحن، جمارك) فرفعت متوسط تكلفة صنف، أو إلغاؤها. يكتبه
 * StockService.revalue وحده، ويشرح أي تغيّر في المتوسط لم تصنعه حركة.
 */
@Entity('stock_cost_adjustments')
@Index(['tenantId', 'productId', 'occurredAt'])
@Index(['tenantId', 'referenceType', 'referenceId'])
export class StockCostAdjustment {
  @PrimaryGeneratedColumn('uuid')
  id!: string;

  @Column({ type: 'uuid' })
  tenantId!: string;

  @ManyToOne(() => Tenant, { onDelete: 'CASCADE' })
  @JoinColumn({ name: 'tenantId' })
  tenant?: Tenant;

  @Column({ type: 'uuid' })
  productId!: string;

  @ManyToOne(() => Product, { onDelete: 'RESTRICT' })
  @JoinColumn({ name: 'productId' })
  product?: Product;

  /** landed_cost (اعتماد) أو landed_cost_cancel (إلغاء) */
  @Column({ type: 'varchar', length: 40 })
  referenceType!: string;

  @Column({ type: 'uuid' })
  referenceId!: string;

  /** الكمية التي تخصها التكلفة (المستلمة بالفواتير) */
  @Column(precise)
  quantity!: number;

  /** الرصيد في الشركة كلها وقتها (مع ما في الطريق) */
  @Column(precise)
  onHand!: number;

  /** المبلغ المطلوب تحميله (سالب في الإلغاء) */
  @Column(precise)
  amount!: number;

  /** ما دخل قيمة المخزون فعلاً */
  @Column(precise)
  capitalized!: number;

  /** الباقي: نصيب ما بيع (إلى تكلفة المبيعات) */
  @Column(precise)
  expensed!: number;

  @Column({
    type: 'numeric',
    precision: 14,
    scale: 4,
    transformer: decimalTransformer,
  })
  avgCostBefore!: number;

  @Column({
    type: 'numeric',
    precision: 14,
    scale: 4,
    transformer: decimalTransformer,
  })
  avgCostAfter!: number;

  @Column({ type: 'timestamptz' })
  occurredAt!: Date;

  @Column({ type: 'uuid', nullable: true })
  createdById?: string | null;

  @CreateDateColumn({ type: 'timestamptz' })
  createdAt!: Date;
}
