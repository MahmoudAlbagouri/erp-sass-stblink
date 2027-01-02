// src/modules/zatca/entities/zatca.entity.ts
import { Column, Entity, Index, JoinColumn, ManyToOne } from 'typeorm';
import { TenantOwnedEntity } from '../../../common/entities/tenant-owned.entity';
import type { ZatcaEnvironment } from '../core';

export type ZatcaUnitStatus = 'pending' | 'active' | 'revoked';

/**
 * وحدة إصدار (EGS) مسجّلة لدى الهيئة: سيرفر الشركة (فواتير المكتب والتوصيل
 * والفواتير الضريبية كلها)، أو جهاز كاشير يوقّع فواتيره المبسطة بنفسه بلا
 * إنترنت. لكل وحدة شهادتها وعدّادها وسلسلة بصماتها المستقلة.
 */
@Entity('zatca_units')
@Index(['tenantId', 'deviceId'])
// وحدة سيرفر عاملة واحدة للشركة، ووحدة عاملة واحدة لكل جهاز
@Index('UQ_zatca_units_server', ['tenantId'], {
  unique: true,
  where: `"deviceId" IS NULL AND "status" = 'active'`,
})
@Index('UQ_zatca_units_device', ['deviceId'], {
  unique: true,
  where: `"deviceId" IS NOT NULL AND "status" = 'active'`,
})
export class ZatcaUnit extends TenantOwnedEntity {
  /** جهاز الكاشير. null = وحدة السيرفر */
  @Column({ type: 'uuid', nullable: true })
  deviceId?: string | null;

  @Column({ type: 'varchar', length: 120 })
  name!: string;

  /** 1-المزوّد|2-الإصدار|3-المعرّف — كما يظهر في بوابة فاتورة */
  @Column({ type: 'varchar', length: 120 })
  serialNumber!: string;

  @Column({ type: 'varchar', length: 12 })
  environment!: ZatcaEnvironment;

  /** الرقم الضريبي الذي صدرت به الشهادة: تغييره يستلزم ربطاً جديداً */
  @Column({ type: 'varchar', length: 20 })
  taxNumber!: string;

  @Column({ type: 'varchar', length: 10, default: 'pending' })
  status!: ZatcaUnitStatus;

  /** المفتاح الخاص مشفّراً — لوحدة السيرفر وحدها (مفتاح الجهاز لا يغادره) */
  @Column({ type: 'text', nullable: true, select: false })
  privateKeyEnc?: string | null;

  /** binarySecurityToken: الشهادة، واسم المستخدم في واجهة الهيئة */
  @Column({ type: 'text', nullable: true, select: false })
  token?: string | null;

  @Column({ type: 'text', nullable: true, select: false })
  secretEnc?: string | null;

  /** رقم طلب شهادة الاختبار: به تُطلب الشهادة الفعلية */
  @Column({ type: 'varchar', length: 60, nullable: true })
  requestId?: string | null;

  @Column({ type: 'timestamptz', nullable: true })
  activatedAt?: Date | null;

  @Column({ type: 'timestamptz', nullable: true })
  expiresAt?: Date | null;

  /** آخر عدّاد (ICV) وبصمة في سلسلة الوحدة */
  @Column({ type: 'int', default: 0 })
  lastCounter!: number;

  @Column({ type: 'varchar', length: 100 })
  lastHash!: string;
}

export type ZatcaDocumentStatus =
  /** ينتظر الإرسال (أو إعادة المحاولة بعد انقطاع) */
  | 'pending'
  /** ينقصه بيان إلزامي: لم يُوقَّع بعد، ويكمل وحده حين يُستكمل */
  | 'blocked'
  | 'accepted'
  /** مقبول مع ملاحظات تُصحَّح لاحقاً */
  | 'warning'
  | 'rejected'
  /** رُفض ثم حلّ محله مستند مصحَّح */
  | 'superseded';

export type ZatcaSource = 'invoice' | 'return';

export interface ZatcaMessage {
  type: 'error' | 'warning' | 'info';
  code: string;
  message: string;
}

/**
 * مستند أُرسل للهيئة (أو ينتظر): لا يُعدَّل بعد توقيعه. المرفوض يبقى في سلسلته
 * وتُعاد كتابته في مستند جديد بعدّاد ومعرّف جديدين — الفاتورة نفسها لا تُمس.
 */
@Entity('zatca_documents')
@Index(['tenantId', 'sourceType', 'sourceId'])
@Index(['tenantId', 'status'])
@Index(['status', 'nextAttemptAt'])
@Index(['unitId', 'counter'], {
  unique: true,
  where: '"counter" IS NOT NULL',
})
// مستند قائم واحد لكل فاتورة أو مرتجع
@Index('UQ_zatca_documents_source', ['sourceType', 'sourceId'], {
  unique: true,
  where: `"status" <> 'superseded'`,
})
export class ZatcaDocument extends TenantOwnedEntity {
  @Column({ type: 'uuid' })
  unitId!: string;

  @ManyToOne(() => ZatcaUnit)
  @JoinColumn({ name: 'unitId' })
  unit?: ZatcaUnit;

  @Column({ type: 'varchar', length: 10 })
  sourceType!: ZatcaSource;

  @Column({ type: 'uuid' })
  sourceId!: string;

  /** رقم الفاتورة أو المرتجع */
  @Column({ type: 'varchar', length: 30 })
  number!: string;

  /** ضريبية (تُعتمد قبل تسليمها) أو مبسطة (تُبلَّغ خلال 24 ساعة) */
  @Column({ default: false })
  standard!: boolean;

  /** معرّفه لدى الهيئة — غير معرّف الفاتورة: يتغير مع كل إعادة إصدار */
  @Column({ type: 'uuid' })
  uuid!: string;

  /** null لمستند ينقصه بيان: لا يأخذ عدّاداً قبل توقيعه فلا يترك فجوة */
  @Column({ type: 'int', nullable: true })
  counter?: number | null;

  @Column({ type: 'varchar', length: 100, nullable: true })
  previousHash?: string | null;

  @Column({ type: 'varchar', length: 100, nullable: true })
  hash?: string | null;

  @Column({ type: 'text', nullable: true, select: false })
  xml?: string | null;

  /** نسخة الهيئة المختومة للفاتورة الضريبية */
  @Column({ type: 'text', nullable: true, select: false })
  clearedXml?: string | null;

  @Column({ type: 'text', nullable: true })
  qrCode?: string | null;

  @Column({ type: 'varchar', length: 12, default: 'pending' })
  status!: ZatcaDocumentStatus;

  @Column({ type: 'jsonb', default: () => `'[]'` })
  messages!: ZatcaMessage[];

  @Column({ type: 'int', default: 0 })
  attempts!: number;

  @Column({ type: 'timestamptz', nullable: true })
  nextAttemptAt?: Date | null;

  /** وقت الفاتورة: منه تُحسب مهلة الإبلاغ */
  @Column({ type: 'timestamptz' })
  issuedAt!: Date;

  /** متى ردّت الهيئة رداً نهائياً */
  @Column({ type: 'timestamptz', nullable: true })
  decidedAt?: Date | null;
}
