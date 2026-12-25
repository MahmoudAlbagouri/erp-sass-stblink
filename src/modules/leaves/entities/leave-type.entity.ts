// src/modules/leaves/entities/leave-type.entity.ts
import { Column, Entity, Index } from 'typeorm';
import { TenantOwnedEntity } from '../../../common/entities/tenant-owned.entity';
import type {
  LeaveCountMode,
  LeaveKind,
  LeavePayTier,
  LeaveTierScope,
} from '../../../common/constants/labor';

/**
 * نوع إجازة تعرّفه الشركة فوق نوع ثابت (`kind`): اسمه، أجره بشرائح، حدوده،
 * وطريقة عدّ أيامه. الطلب ينسخ ما يلزمه منه وقت تقديمه، فتعديل النوع لا يغيّر
 * طلباً قُدّم.
 */
@Entity('leave_types')
@Index(['tenantId', 'code'], { unique: true, where: '"deletedAt" IS NULL' })
export class CompanyLeaveType extends TenantOwnedEntity {
  /** مفتاح ثابت: annual و unpaid و other للأنواع الثابتة، وما تختاره الشركة لغيرها */
  @Column({ type: 'varchar', length: 30 })
  code!: string;

  @Column({ type: 'varchar', length: 60 })
  name!: string;

  @Column({ type: 'varchar', length: 20 })
  kind!: LeaveKind;

  /** السنوية وبدون راتب وأخرى: لا تُحذف ولا يتغير نوعها */
  @Column({ type: 'boolean', default: false })
  system!: boolean;

  /** شرائح الأجر بالترتيب؛ فارغة = بأجر كامل بلا حد */
  @Column({ name: 'pay_tiers', type: 'jsonb', default: () => "'[]'" })
  payTiers!: LeavePayTier[];

  @Column({ name: 'tier_scope', type: 'varchar', length: 10, default: 'year' })
  tierScope!: LeaveTierScope;

  @Column({ name: 'max_days_per_year', type: 'int', nullable: true })
  maxDaysPerYear!: number | null;

  @Column({ name: 'max_days_per_request', type: 'int', nullable: true })
  maxDaysPerRequest!: number | null;

  @Column({ name: 'max_times_per_service', type: 'int', nullable: true })
  maxTimesPerService!: number | null;

  @Column({ name: 'min_service_months', type: 'int', default: 0 })
  minServiceMonths!: number;

  @Column({
    name: 'count_mode',
    type: 'varchar',
    length: 10,
    default: 'calendar',
  })
  countMode!: LeaveCountMode;

  @Column({ name: 'allow_half_day', type: 'boolean', default: false })
  allowHalfDay!: boolean;

  @Column({ name: 'allow_hours', type: 'boolean', default: false })
  allowHours!: boolean;

  /** طلب الموظف لنفسه يحتاج مرفقاً (تقرير طبي…) */
  @Column({ name: 'requires_attachment', type: 'boolean', default: false })
  requiresAttachment!: boolean;

  /** يطلبها الموظف لنفسه من التطبيق والملف الشخصي؛ وإلا تسجلها الإدارة */
  @Column({ name: 'self_service', type: 'boolean', default: true })
  selfService!: boolean;

  @Column({ type: 'boolean', default: true })
  active!: boolean;

  @Column({ name: 'sort_order', type: 'int', default: 0 })
  sortOrder!: number;

  /** سندها من القانون كما نُسخت من القالب */
  @Column({ name: 'law_ref', type: 'text', nullable: true })
  lawRef!: string | null;
}
