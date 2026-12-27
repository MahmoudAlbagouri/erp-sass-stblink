// src/modules/delivery/entities/delivery.entity.ts
//
// التوصيل والشحن: نظام واحد لجهتي توصيل — طيار المحل وشركة الشحن. كلتاهما
// تأخذ الأوردر، تحصّل ثمنه من العميل عند التسليم (أو توصّل مدفوعاً مقدماً)، ثم
// تُسوّى: تسلّم ما حصّلته بعد خصم أجرتها/رسومها.
//
// الأوردر لا يملك مبالغه: خلفه فاتورة بيع عادية (مسودة عند الإنشاء، تصدر عند
// خروجه مع الجهة) فتمرّ بنفس مسار المخزون والترقيم والضريبة. التحصيل عند
// التسليم يُسجَّل على الفاتورة بطريقة "courier": العميل غير مدين، والمبلغ على
// الجهة حتى تسويتها.
import {
  Column,
  CreateDateColumn,
  Entity,
  Index,
  JoinColumn,
  ManyToOne,
  PrimaryColumn,
  PrimaryGeneratedColumn,
  UpdateDateColumn,
} from 'typeorm';
import type {
  DeliveryCancelReason,
  DeliveryFailReason,
  SettlementCancelReason,
} from '../../../common/constants/commerce-reasons';
import { TenantOwnedEntity } from '../../../common/entities/tenant-owned.entity';
import { decimalTransformer } from '../../../common/utils/decimal.transformer';
import { SalesInvoice } from '../../sales/entities/sales-invoice.entity';
import { Tenant } from '../../tenants/entities/tenant.entity';

const money = {
  type: 'numeric' as const,
  precision: 15,
  scale: 3,
  default: 0,
  transformer: decimalTransformer,
};

export enum DeliveryAgentType {
  /** طيار المحل: يقفّل حسابه مع المحل (غالباً آخر كل مشوار أو يوم) */
  DRIVER = 'driver',
  /** شركة شحن: تحوّل ما حصّلته بكشف دوري بعد خصم رسومها */
  CARRIER = 'carrier',
}

/** جهة توصيل: طيار أو شركة شحن */
@Entity('delivery_agents')
@Index(['tenantId', 'name'], { unique: true, where: '"deletedAt" IS NULL' })
export class DeliveryAgent extends TenantOwnedEntity {
  @Column({ type: 'enum', enum: DeliveryAgentType })
  type!: DeliveryAgentType;

  @Column({ type: 'varchar', length: 150 })
  name!: string;

  @Column({ type: 'varchar', length: 30, nullable: true })
  phone?: string | null;

  /**
   * تكلفة التوصيل علينا لكل أوردر: أجرة الطيار أو رسوم شركة الشحن. تُقترح على
   * الأوردر عند إسناده، والمعتمد ما يُسجَّل في التسوية.
   */
  @Column(money)
  defaultFee!: number;

  /** رسوم التحصيل % من المبلغ المحصّل (تفرضها شركات الشحن غالباً) */
  @Column({
    type: 'numeric',
    precision: 5,
    scale: 2,
    default: 0,
    transformer: decimalTransformer,
  })
  codFeePercent!: number;

  @Column({ default: true })
  isActive!: boolean;

  @Column({ type: 'varchar', length: 300, nullable: true })
  note?: string | null;

  /**
   * بصمة مفتاح رابط الطيار (شاشة الجوال). المفتاح نفسه يُعرض مرة عند إصداره
   * ولا يُحفظ؛ إصدار رابط جديد يُبطل القديم. null = لا رابط.
   */
  @Column({ type: 'varchar', length: 64, nullable: true, select: false })
  accessKeyHash?: string | null;

  /** متى صدر رابط الطيار الحالي (null = لا رابط) */
  @Column({ type: 'timestamptz', nullable: true })
  accessIssuedAt?: Date | null;

  /** آخر مرة فتح الطيار شاشته */
  @Column({ type: 'timestamptz', nullable: true })
  lastSeenAt?: Date | null;

  /** ليس عموداً: ما معها الآن من مال المحل (أوردرات مسلّمة لم تُسوَّ) */
  heldAmount?: number;
  /** ليس عموداً: أوردرات معها في الطريق */
  outCount?: number;
  /** ليس عموداً: أوردرات انتهت (سُلّمت أو رجعت) ولم تُسوَّ */
  unsettledCount?: number;
  /** ليس عموداً: أوردرات لم تُسلَّم وبضاعتها ما زالت معها */
  pendingReturnCount?: number;
  /** ليس عموداً: قيمة تلك البضاعة بسعر فواتيرها */
  pendingReturnValue?: number;
  /** ليس عموداً: عجز مرحّل عليها من آخر تسوية (يُضاف لمتوقع القادمة) */
  carriedDue?: number;
}

/** منطقة توصيل: رسومها على العميل والوقت المتوقع */
@Entity('delivery_zones')
@Index(['tenantId', 'name'], { unique: true, where: '"deletedAt" IS NULL' })
export class DeliveryZone extends TenantOwnedEntity {
  @Column({ type: 'varchar', length: 120 })
  name!: string;

  /** رسوم التوصيل على العميل (سطر في فاتورته) */
  @Column(money)
  fee!: number;

  /** الوقت المتوقع للتوصيل بالدقائق: بعده يظهر الأوردر متأخراً */
  @Column({ type: 'int', nullable: true })
  estimatedMinutes?: number | null;

  @Column({ default: true })
  isActive!: boolean;
}

export enum DeliveryOrderStatus {
  /** جديد: الفاتورة مسودة، لم يُسند لجهة */
  NEW = 'new',
  /** أُسند لطيار أو شركة شحن، ولم يخرج بعد */
  ASSIGNED = 'assigned',
  /** خرج مع الجهة: الفاتورة صدرت والبضاعة خرجت من المخزن */
  OUT = 'out_for_delivery',
  /** سُلّم للعميل (وحُصّل ثمنه إن كان عند الاستلام) */
  DELIVERED = 'delivered',
  /**
   * لم يُسلَّم (رفض العميل، عنوان خطأ…). البضاعة تبقى مع الجهة (مرتجع في
   * الطريق) حتى تُستلم في المخزن: عندها مرتجع كامل (returnId) يعيدها.
   */
  FAILED = 'failed',
  /** أُلغي قبل خروجه: أُلغيت مسودة فاتورته */
  CANCELLED = 'cancelled',
}

export enum DeliveryOrderSource {
  /** من لوحة التوصيل: فاتورته مسودة حتى يخرج */
  DASHBOARD = 'dashboard',
  /** من شاشة الكاشير: فاتورته صدرت وطُبعت عند البيع (ربما بلا إنترنت) */
  POS = 'pos',
}

/**
 * كيف ثبت التسليم — يُسجَّل لحظة التسليم ولا يُسترجع بعده (تحليل نزاعات
 * "لم أستلم" وجودة الطيارين لاحقاً).
 */
export enum DeliveryProof {
  /** الطيار أدخل كود التسليم الصحيح من العميل */
  CODE = 'code',
  /**
   * كود خطأ سُجّل بلا إنترنت: التسليم وقع على الأرض فلا يُرفض، ويظهر للمراجعة
   */
  CODE_MISMATCH = 'code_mismatch',
  /** بلا كود (الكود غير مطلوب، أو شاشة طيار قديمة) */
  NO_CODE = 'no_code',
  /** أكّده موظف من لوحة التوصيل */
  OFFICE = 'office',
  /** من كشف شركة الشحن المستورد */
  STATEMENT = 'statement',
}

export enum DeliveryPaymentMode {
  /** تحصيل عند الاستلام: الجهة تحصّل وتسلّم المحل عند التسوية */
  COD = 'cod',
  /** مدفوع مقدماً (أونلاين، تحويل، بطاقة): الجهة توصّل فقط */
  PREPAID = 'prepaid',
}

@Entity('delivery_orders')
@Index(['tenantId', 'number'], { unique: true })
@Index(['tenantId', 'status'])
@Index(['tenantId', 'agentId', 'settlementId'])
export class DeliveryOrder extends TenantOwnedEntity {
  /** DLV-000001 */
  @Column({ type: 'varchar', length: 30 })
  number!: string;

  /** فاتورة البيع خلف الأوردر: مسودة حتى خروجه، ثم صادرة */
  @Index({ unique: true })
  @Column({ type: 'uuid' })
  invoiceId!: string;

  @ManyToOne(() => SalesInvoice, { onDelete: 'RESTRICT' })
  @JoinColumn({ name: 'invoiceId' })
  invoice?: SalesInvoice;

  /** المخزن الذي تخرج منه البضاعة (وبه يُقيَّد بالفروع) */
  @Column({ type: 'uuid' })
  warehouseId!: string;

  /** عميل مسجّل (اختياري: قد يكون عميلاً عابراً) */
  @Column({ type: 'uuid', nullable: true })
  customerId?: string | null;

  /** المستلم وهاتفه وعنوانه كما على الأوردر (قد يختلف عن العميل) */
  @Column({ type: 'varchar', length: 150 })
  recipientName!: string;

  @Column({ type: 'varchar', length: 30 })
  phone!: string;

  @Column({ type: 'varchar', length: 500 })
  address!: string;

  /**
   * موقع المستلم على الخريطة (اختياري، يأتي الاثنان معاً). لا يُستعمل في
   * الحساب اليوم: يُجمع لأن تخطيط مسارات الطيارين وتقسيم المناطق لاحقاً يحتاج
   * مواقع الطلبات الفعلية عبر الزمن. انظر docs/operations-research.md.
   */
  @Column({
    type: 'decimal',
    precision: 9,
    scale: 6,
    nullable: true,
    transformer: decimalTransformer,
  })
  latitude?: number | null;

  @Column({
    type: 'decimal',
    precision: 9,
    scale: 6,
    nullable: true,
    transformer: decimalTransformer,
  })
  longitude?: number | null;

  @Column({ type: 'uuid', nullable: true })
  zoneId?: string | null;

  @ManyToOne(() => DeliveryZone, { onDelete: 'SET NULL' })
  @JoinColumn({ name: 'zoneId' })
  zone?: DeliveryZone | null;

  @Column({ type: 'uuid', nullable: true })
  agentId?: string | null;

  @ManyToOne(() => DeliveryAgent, { onDelete: 'RESTRICT' })
  @JoinColumn({ name: 'agentId' })
  agent?: DeliveryAgent | null;

  @Column({
    type: 'enum',
    enum: DeliveryOrderStatus,
    default: DeliveryOrderStatus.NEW,
  })
  status!: DeliveryOrderStatus;

  @Column({ type: 'enum', enum: DeliveryPaymentMode })
  paymentMode!: DeliveryPaymentMode;

  /** طريقة الدفع المقدّم (للمدفوع مقدماً): تُسجَّل على الفاتورة عند إصدارها */
  @Column({ type: 'varchar', length: 20, nullable: true })
  prepaidMethod?: string | null;

  /** ما تحصّله الجهة من العميل عند التسليم (= إجمالي الفاتورة)؛ 0 للمدفوع */
  @Column(money)
  codAmount!: number;

  /** رسوم التوصيل على العميل (سطر في الفاتورة) */
  @Column(money)
  deliveryFee!: number;

  /** تكلفة التوصيل علينا (أجرة الطيار / رسوم الشركة) — تقدير حتى التسوية */
  @Column(money)
  agentFee!: number;

  /** رقم البوليصة لدى شركة الشحن */
  @Column({ type: 'varchar', length: 80, nullable: true })
  trackingNumber?: string | null;

  /**
   * مفتاح رابط التتبع العام للعميل (128 بت عشوائي). لا يُرسل لشاشة الطيار:
   * صفحة التتبع تعرض كود التسليم. null لأوردر قديم حتى يُطلب رابطه.
   */
  @Index({ unique: true, where: '"trackingToken" IS NOT NULL' })
  @Column({ type: 'varchar', length: 32, nullable: true, select: false })
  trackingToken?: string | null;

  /**
   * كود التسليم (4 أرقام) يعطيه العميل للطيار عند الاستلام. لا يصل شاشة
   * الطيار أبداً — يراه العميل في رابط التتبع ورسالته، والمكتب في اللوحة.
   */
  @Column({ type: 'varchar', length: 6, nullable: true, select: false })
  deliveryCode?: string | null;

  /** محاولات كود خطأ من الطيار وهو متصل (بعد 5 يُقفل الإدخال) */
  @Column({ type: 'int', default: 0 })
  codeAttempts!: number;

  /** كيف ثبت التسليم (DeliveryProof) */
  @Column({ type: 'varchar', length: 20, nullable: true })
  proof?: DeliveryProof | null;

  /** من أكّد التسليم من اللوحة (التسليم من الطيار: الجهة نفسها) */
  @Column({ type: 'uuid', nullable: true })
  deliveredById?: string | null;

  /**
   * موعد التسليم المتفق عليه مع العميل (اختياري). مع expectedMinutes هو
   * "المخطط" الذي يُقاس عليه التسليم في الموعد.
   */
  @Column({ type: 'timestamptz', nullable: true })
  promisedAt?: Date | null;

  /**
   * الوقت المتوقع للمنطقة منسوخاً عند الإنشاء: تغيير المنطقة لاحقاً لا يغيّر
   * ما وُعد به هذا الأوردر.
   */
  @Column({ type: 'int', nullable: true })
  expectedMinutes?: number | null;

  @Column({ type: 'varchar', length: 500, nullable: true })
  note?: string | null;

  /** سبب عدم التسليم (نصاً: ما كتبه المستخدم أو تسمية السبب) */
  @Column({ type: 'varchar', length: 300, nullable: true })
  failReason?: string | null;

  /** سبب عدم التسليم من القائمة الثابتة (DELIVERY_FAIL_REASONS) */
  @Column({ type: 'varchar', length: 30, nullable: true })
  failReasonCode?: DeliveryFailReason | null;

  /**
   * مرتجع البيع الذي أعاد بضاعة الأوردر: لأوردر لم يُسلَّم يُنشأ عند استلام
   * البضاعة في المخزن (null مع failed = البضاعة ما زالت مع الجهة)
   */
  @Column({ type: 'uuid', nullable: true })
  returnId?: string | null;

  /** متى استُلمت بضاعة الأوردر الراجع في المخزن */
  @Column({ type: 'timestamptz', nullable: true })
  returnReceivedAt?: Date | null;

  /** سبب إلغاء الأوردر من القائمة الثابتة (DELIVERY_CANCEL_REASONS) */
  @Column({ type: 'varchar', length: 30, nullable: true })
  cancelReason?: DeliveryCancelReason | null;

  @Column({ type: 'varchar', length: 300, nullable: true })
  cancelNote?: string | null;

  @Column({ type: 'timestamptz', nullable: true })
  assignedAt?: Date | null;

  @Column({ type: 'timestamptz', nullable: true })
  dispatchedAt?: Date | null;

  @Column({ type: 'timestamptz', nullable: true })
  deliveredAt?: Date | null;

  @Column({ type: 'timestamptz', nullable: true })
  failedAt?: Date | null;

  @Column({ type: 'timestamptz', nullable: true })
  cancelledAt?: Date | null;

  /** التسوية التي دخل فيها (null = لم يُسوَّ بعد) */
  @Column({ type: 'uuid', nullable: true })
  settlementId?: string | null;

  /** من أين أُنشئ: لوحة التوصيل أو شاشة الكاشير */
  @Column({
    type: 'varchar',
    length: 20,
    default: DeliveryOrderSource.DASHBOARD,
  })
  source!: DeliveryOrderSource;

  /** جهاز الكاشير الذي باعه (للأوردر من الكاشير) */
  @Column({ type: 'uuid', nullable: true })
  deviceId?: string | null;

  @Column({ type: 'uuid', nullable: true })
  createdById?: string | null;
}

export enum DeliverySettlementStatus {
  POSTED = 'posted',
  /** أُلغيت: أوردراتها عادت غير مسوّاة وقيدها عُكس */
  CANCELLED = 'cancelled',
}

/** ماذا يحدث لعجز التسوية: يُرحَّل على الجهة للتسوية القادمة أو يُشطب */
export const SHORTAGE_ACTIONS = ['carry', 'write_off'] as const;
export type ShortageAction = (typeof SHORTAGE_ACTIONS)[number];

/**
 * تسوية جهة توصيل: الطيار يسلّم ما حصّله، أو شركة الشحن تحوّل كشفها. لكل
 * تسوية أوردرات انتهت (سُلّمت أو رجعت): المحصّل منها − رسوم الجهة + المرحّل
 * من تسويتها السابقة = المتوقع، والفرق عن المستلم فعلاً عجز أو زيادة. العجز
 * إما يُرحَّل على الجهة للتسوية القادمة أو يُشطب إلى فروقات التسويات.
 */
@Entity('delivery_settlements')
@Index(['tenantId', 'number'], { unique: true })
@Index(['tenantId', 'agentId'])
export class DeliverySettlement extends TenantOwnedEntity {
  /** DST-000001 */
  @Column({ type: 'varchar', length: 30 })
  number!: string;

  @Column({ type: 'uuid' })
  agentId!: string;

  @ManyToOne(() => DeliveryAgent, { onDelete: 'RESTRICT' })
  @JoinColumn({ name: 'agentId' })
  agent?: DeliveryAgent;

  @Column({ type: 'timestamptz' })
  settledAt!: Date;

  @Column({ type: 'int', default: 0 })
  ordersCount!: number;

  /** ما حصّلته الجهة من العملاء (أوردرات التحصيل عند الاستلام المسلّمة) */
  @Column(money)
  collectedTotal!: number;

  /** أجرة الطيار أو رسوم شركة الشحن (تُخصم من المحصّل) */
  @Column(money)
  feesTotal!: number;

  /** عجز مرحّل من تسوية الجهة السابقة (يُضاف للمتوقع) */
  @Column(money)
  previousDue!: number;

  /** المتوقع استلامه = المحصّل − الرسوم + المرحّل السابق */
  @Column(money)
  expectedAmount!: number;

  /** ما استُلم فعلاً */
  @Column(money)
  receivedAmount!: number;

  /** المستلم − المتوقع (سالب = عجز على الجهة) */
  @Column(money)
  difference!: number;

  /** العجز المرحّل على الجهة للتسوية القادمة (0 = شُطب أو لا عجز) */
  @Column(money)
  carriedDue!: number;

  @Column({
    type: 'varchar',
    length: 20,
    default: DeliverySettlementStatus.POSTED,
  })
  status!: DeliverySettlementStatus;

  @Column({ type: 'timestamptz', nullable: true })
  cancelledAt?: Date | null;

  @Column({ type: 'uuid', nullable: true })
  cancelledById?: string | null;

  /** سبب الإلغاء من القائمة الثابتة (SETTLEMENT_CANCEL_REASONS) */
  @Column({ type: 'varchar', length: 30, nullable: true })
  cancelReason?: SettlementCancelReason | null;

  @Column({ type: 'varchar', length: 300, nullable: true })
  cancelNote?: string | null;

  /** كيف استُلم: نقداً، تحويلاً… */
  @Column({ type: 'varchar', length: 20 })
  method!: string;

  @Column({ type: 'varchar', length: 500, nullable: true })
  note?: string | null;

  @Column({ type: 'uuid', nullable: true })
  createdById?: string | null;
}

/** قوالب رسائل واتساب لكل حدث (اسم القالب المعتمد في Meta؛ فارغ = لا رسالة) */
export interface WhatsAppTemplates {
  dispatched?: string | null;
  delivered?: string | null;
  failed?: string | null;
}

/**
 * إعدادات التوصيل للشركة (سجل واحد): إلزام كود التسليم، وربط واتساب
 * (WhatsApp Business Cloud API من Meta) لإرسال الحالة للعميل تلقائياً.
 */
@Entity('delivery_settings')
export class DeliverySettings {
  @PrimaryColumn({ type: 'uuid' })
  tenantId!: string;

  @ManyToOne(() => Tenant, { onDelete: 'CASCADE' })
  @JoinColumn({ name: 'tenantId' })
  tenant?: Tenant;

  /**
   * التسليم بكود العميل إلزامي على شاشة الطيار: بلا كود صحيح وهو متصل لا
   * يُسجَّل التسليم. بلا إنترنت يُقبل ويُعلَّم (التسليم وقع فعلاً).
   */
  @Column({ default: false })
  requireDeliveryCode!: boolean;

  /** إرسال واتساب تلقائي مفعّل */
  @Column({ default: false })
  whatsappEnabled!: boolean;

  /** Phone number ID من لوحة Meta (ليس رقم الجوال) */
  @Column({ type: 'varchar', length: 40, nullable: true })
  whatsappPhoneNumberId?: string | null;

  /** مفتاح الوصول (Access Token) مشفّراً — لا يخرج في أي رد */
  @Column({ type: 'text', nullable: true, select: false })
  whatsappToken?: string | null;

  /** لغة القوالب كما اعتُمدت في Meta (ar، en…) */
  @Column({ type: 'varchar', length: 10, default: 'ar' })
  whatsappLanguage!: string;

  @Column({ type: 'jsonb', default: () => "'{}'" })
  whatsappTemplates!: WhatsAppTemplates;

  @UpdateDateColumn({ type: 'timestamptz' })
  updatedAt!: Date;
}

export const NOTIFICATION_EVENTS = [
  'dispatched',
  'delivered',
  'failed',
  'test',
] as const;
export type DeliveryNotificationEvent = (typeof NOTIFICATION_EVENTS)[number];

/**
 * سجل رسائل العميل: ما أُرسل (أو فشل) لكل أوردر وحدث — لا يُرسل الحدث نفسه
 * مرتين، ويرى المكتب لماذا لم تصل رسالة.
 */
@Entity('delivery_notifications')
@Index(['tenantId', 'orderId'])
@Index(['orderId', 'event'], {
  unique: true,
  where: `"orderId" IS NOT NULL AND "status" = 'sent'`,
})
export class DeliveryNotification {
  @PrimaryGeneratedColumn('uuid')
  id!: string;

  @Column({ type: 'uuid' })
  tenantId!: string;

  @ManyToOne(() => Tenant, { onDelete: 'CASCADE' })
  @JoinColumn({ name: 'tenantId' })
  tenant?: Tenant;

  /** null لرسالة الاختبار من الإعدادات */
  @Column({ type: 'uuid', nullable: true })
  orderId?: string | null;

  @ManyToOne(() => DeliveryOrder, { onDelete: 'CASCADE' })
  @JoinColumn({ name: 'orderId' })
  order?: DeliveryOrder | null;

  @Column({ type: 'varchar', length: 20 })
  event!: DeliveryNotificationEvent;

  @Column({ type: 'varchar', length: 20, default: 'whatsapp' })
  channel!: string;

  /** الرقم كما أُرسل إليه (دولي بلا +) */
  @Column({ type: 'varchar', length: 30 })
  phone!: string;

  /** sent أُرسلت لـ Meta، failed رفضتها أو تعذّر الاتصال */
  @Column({ type: 'varchar', length: 10 })
  status!: 'sent' | 'failed';

  @Column({ type: 'varchar', length: 120, nullable: true })
  providerMessageId?: string | null;

  @Column({ type: 'varchar', length: 500, nullable: true })
  error?: string | null;

  @CreateDateColumn({ type: 'timestamptz' })
  createdAt!: Date;
}

/** نتيجة سطر من كشف شركة الشحن بعد مطابقته */
export interface StatementRowResult {
  /** رقم الصف في الملف (1 = أول صف بيانات) */
  row: number;
  reference: string;
  orderId: string | null;
  orderNumber: string | null;
  /** delivered / returned كما فُهمت من الكشف، أو null */
  statementStatus: 'delivered' | 'returned' | null;
  collected: number | null;
  fee: number | null;
  /** ما طُبّق: deliver / fail / fee / none */
  actions: string[];
  /** سبب عدم التطبيق أو الفرق */
  issue: string | null;
}

/**
 * كشف شركة شحن مستورد (Excel/CSV): ما طابقه وما لم يطابقه وما طُبّق منه.
 * يحفظ الفروق كما كانت يوم الاستيراد — المحصّل في الكشف مقابل المتوقع —
 * لتقييم شركات الشحن لاحقاً (بحوث العمليات).
 */
@Entity('delivery_statement_imports')
@Index(['tenantId', 'agentId'])
export class DeliveryStatementImport {
  @PrimaryGeneratedColumn('uuid')
  id!: string;

  @Column({ type: 'uuid' })
  tenantId!: string;

  @ManyToOne(() => Tenant, { onDelete: 'CASCADE' })
  @JoinColumn({ name: 'tenantId' })
  tenant?: Tenant;

  @Column({ type: 'uuid' })
  agentId!: string;

  @ManyToOne(() => DeliveryAgent, { onDelete: 'RESTRICT' })
  @JoinColumn({ name: 'agentId' })
  agent?: DeliveryAgent;

  @Column({ type: 'varchar', length: 200, nullable: true })
  fileName?: string | null;

  @Column({ type: 'int', default: 0 })
  rowsCount!: number;

  @Column({ type: 'int', default: 0 })
  matchedCount!: number;

  /** صفوف لم يُعرف أوردرها */
  @Column({ type: 'int', default: 0 })
  unmatchedCount!: number;

  /** أوردرات تغيّرت حالتها أو تكلفتها بالكشف */
  @Column({ type: 'int', default: 0 })
  appliedCount!: number;

  /** المحصّل حسب الكشف */
  @Column(money)
  collectedTotal!: number;

  /** المحصّل المتوقع لنفس الأوردرات حسب النظام */
  @Column(money)
  expectedCollected!: number;

  /** رسوم الشركة حسب الكشف */
  @Column(money)
  feesTotal!: number;

  @Column({ type: 'jsonb', default: () => "'[]'" })
  rows!: StatementRowResult[];

  @Column({ type: 'uuid', nullable: true })
  createdById?: string | null;

  @CreateDateColumn({ type: 'timestamptz' })
  createdAt!: Date;
}
