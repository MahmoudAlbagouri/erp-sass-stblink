import {
  Column,
  CreateDateColumn,
  Entity,
  Index,
  JoinColumn,
  ManyToOne,
  PrimaryGeneratedColumn,
} from 'typeorm';
import { Tenant } from '../../tenants/entities/tenant.entity';

/** تغيّر حقل واحد: قيمته قبل وبعد (نص مختصر للعرض) */
export interface AuditFieldChange {
  field: string;
  label: string;
  from: string | null;
  to: string | null;
}

/** سجل مسّه الأكشن: أُنشئ أو عُدّل أو حُذف، وما تغيّر فيه */
export interface AuditChange {
  entity: string;
  entityLabel: string;
  id: string | null;
  /** اسم السجل كما يعرفه المستخدم (اسم الموظف، رقم الفاتورة…) */
  name: string | null;
  action: 'create' | 'update' | 'delete';
  fields: AuditFieldChange[];
}

export type AuditAction =
  | 'create'
  | 'update'
  | 'delete'
  | 'approve'
  | 'reject'
  | 'export'
  | 'login'
  | 'other';

/** من نفّذ: مستخدم، مالك المنصة في وضع الدعم، شاشة كاشير، طيار، أو النظام */
export type AuditActorKind = 'user' | 'support' | 'pos' | 'driver' | 'system';

/**
 * سجل التدقيق: سطر لكل أكشن غيّر شيئاً في النظام — من، متى، ماذا، ومن أين.
 * لا مفتاح أجنبي على المستخدم ولا على السجل: السطر يبقى شاهداً بعد حذفهما.
 * لا يُعدَّل ولا يُحذف من النظام (التنظيف بمدة الاحتفاظ في إعدادات الشركة).
 */
@Entity('audit_logs')
@Index(['tenantId', 'createdAt'])
@Index(['tenantId', 'userId', 'createdAt'])
@Index(['tenantId', 'module', 'createdAt'])
// GIN (لا يولّده TypeORM): في الهجرة
@Index('IDX_audit_logs_targets', { synchronize: false })
export class AuditLog {
  @PrimaryGeneratedColumn('uuid')
  id!: string;

  /** فارغ = أكشن على مستوى المنصة */
  @Column({ type: 'uuid', nullable: true })
  tenantId!: string | null;

  @ManyToOne(() => Tenant, { onDelete: 'CASCADE' })
  @JoinColumn({ name: 'tenantId' })
  tenant?: Tenant;

  @CreateDateColumn({ type: 'timestamptz' })
  createdAt!: Date;

  @Column({ type: 'varchar', length: 10, default: 'user' })
  actorKind!: AuditActorKind;

  @Column({ type: 'uuid', nullable: true })
  userId!: string | null;

  /** اسم المنفّذ وقت الأكشن (لا يتغير بتغيّر اسمه بعدها) */
  @Column({ type: 'varchar', length: 150, nullable: true })
  userName!: string | null;

  @Column({ type: 'varchar', length: 10 })
  action!: AuditAction;

  /** أول جزء من المسار: leaves، employees، sales… */
  @Column({ type: 'varchar', length: 40 })
  module!: string;

  /** وصف الأكشن بالعربي (عنوان المسار في التوثيق أو اسم صلاحيته) */
  @Column({ type: 'varchar', length: 300 })
  label!: string;

  @Column({ type: 'varchar', length: 8, nullable: true })
  method!: string | null;

  @Column({ type: 'varchar', length: 300, nullable: true })
  path!: string | null;

  @Column({ type: 'varchar', length: 40, nullable: true })
  entityType!: string | null;

  @Column({ type: 'varchar', length: 64, nullable: true })
  entityId!: string | null;

  @Column({ type: 'varchar', length: 200, nullable: true })
  entityName!: string | null;

  @Column({ type: 'jsonb', default: () => "'[]'" })
  changes!: AuditChange[];

  /**
   * كل ما يخصه الأكشن بصيغة النوع:المعرّف (leave:…، employee:…) — به يُعرض سجل
   * أي كيان في مكانه (فهرس GIN).
   */
  @Column({ type: 'text', array: true, default: () => "'{}'" })
  targets!: string[];

  @Column({ type: 'varchar', length: 64, nullable: true })
  ip!: string | null;

  @Column({ type: 'varchar', length: 250, nullable: true })
  userAgent!: string | null;

  @Column({ type: 'int', nullable: true })
  durationMs!: number | null;
}
