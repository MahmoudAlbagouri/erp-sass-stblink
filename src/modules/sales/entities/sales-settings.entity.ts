// src/modules/sales/entities/sales-settings.entity.ts
import {
  Column,
  Entity,
  Index,
  PrimaryGeneratedColumn,
  UpdateDateColumn,
} from 'typeorm';
import type { NationalAddress } from '../../../common/entities/national-address';
import {
  DEFAULT_POS_FEATURES,
  PosFeatureKey,
  PosFeatures,
  PosTemplateKey,
} from '../../../common/constants/pos-features';

/**
 * بيانات البائع التي تُطبع على الفاتورة وتدخل في رمز QR (سجل واحد لكل شركة).
 * منفصلة عن بيانات الشركة العامة لأنها بيانات ضريبية رسمية: الاسم كما في
 * شهادة التسجيل الضريبي قد يختلف عن الاسم التجاري.
 */
@Entity('sales_settings')
@Index(['tenantId'], { unique: true })
export class SalesSettings {
  @PrimaryGeneratedColumn('uuid')
  id!: string;

  @Column({ type: 'uuid' })
  tenantId!: string;

  /** اسم المنشأة كما في شهادة التسجيل الضريبي */
  @Column({ type: 'varchar', length: 200, nullable: true })
  sellerName?: string | null;

  /** الرقم الضريبي (15 رقماً). بدونه لا يُولَّد رمز QR */
  @Column({ type: 'varchar', length: 20, nullable: true })
  taxNumber?: string | null;

  @Column({ type: 'varchar', length: 20, nullable: true })
  commercialRegister?: string | null;

  @Column({ type: 'varchar', length: 300, nullable: true })
  address?: string | null;

  /** العنوان الوطني مفصّلاً — مطلوب للربط مع هيئة الزكاة والضريبة */
  @Column({ type: 'jsonb', nullable: true })
  nationalAddress?: NationalAddress | null;

  /** نشاط المنشأة كما يظهر في شهادة وحداتها لدى الهيئة */
  @Column({ type: 'varchar', length: 100, nullable: true })
  industry?: string | null;

  @Column({ type: 'varchar', length: 30, nullable: true })
  phone?: string | null;

  /**
   * مسجّلة في ضريبة القيمة المضافة. false = منشأة غير مسجّلة: الفواتير بلا
   * ضريبة مهما كانت نسبة الصنف، بعنوان "فاتورة مبيعات" بلا رقم ضريبي ولا QR،
   * وضريبة المشتريات تدخل في تكلفة البضاعة. نسب الأصناف تبقى كما هي: تعود
   * للعمل إن سُجّلت الشركة. انظر common/utils/vat.util.ts
   */
  @Column({ default: true })
  vatRegistered!: boolean;

  /**
   * أسعار البيع شاملة الضريبة (ما يراه العميل على الرف). false = قبلها
   * (البيع بالجملة): الضريبة تُضاف فوق السعر. يحكم شاشة الكاشير، وهو الافتراضي
   * لفواتير لوحة التحكم الجديدة.
   */
  @Column({ default: true })
  pricesIncludeTax!: boolean;

  /** سطر أسفل الفاتورة المطبوعة (سياسة الاسترجاع، شكر...) */
  @Column({ type: 'varchar', length: 300, nullable: true })
  invoiceFooter?: string | null;

  /** إعدادات شاشة الكاشير: باركود الميزان وما يحتاج موافقة مشرف */
  @Column({ type: 'jsonb', default: () => `'{}'` })
  posOptions!: Partial<PosOptions>;

  @UpdateDateColumn({ type: 'timestamptz' })
  updatedAt!: Date;
}

/** باركود الميزان (EAN-13 يحمل الوزن أو السعر داخله) */
export interface ScaleBarcodeOptions {
  enabled: boolean;
  /** بادئات الباركود الموزون، مثل ['20','21'] */
  prefixes: string[];
  /** عدد خانات كود الصنف بعد البادئة */
  itemDigits: number;
  /** ما تحمله الخانات الخمس الأخيرة قبل خانة التحقق */
  valueType: 'weight' | 'price';
  /** خانات الكسر في القيمة: 3 = جرامات ← كيلو، 2 = هللات ← ريال */
  valueDecimals: number;
}

export interface PosOptions {
  scale: ScaleBarcodeOptions;
  /** ما يحتاج رقم مشرف السري (لشركة عرّفت كاشيرات) */
  approvals: {
    /** حذف سطر من السلة أو إفراغها أو حذف فاتورة معلّقة */
    void: boolean;
    /** سحب نقد من الدرج */
    cashOut: boolean;
    /** فتح الدرج بلا بيع */
    manualDrawer: boolean;
    /**
     * تغيير سعر صنف في الفاتورة. بدونها يغيّره الكاشير (إن ملك صلاحيته) في حدود
     * خصمه؛ التخفيض تحت أقل سعر أو فوق حد الخصم يحتاج مشرفاً دائماً.
     */
    priceChange: boolean;
  };
  /**
   * مميزات الشاشة الظاهرة لهذه الشركة (common/constants/pos-features).
   * `scaleBarcode` مشتقة من `scale.enabled` (مصدرها الوحيد)
   */
  features: PosFeatures;
  /** القالب الذي اختارته الشركة، أو custom بعد تعديل مميزاته */
  template: PosTemplateKey | 'custom';
  /**
   * متى أُقفلت كل ميزة: عملية من جهاز تمت قبلها (بلا إنترنت) لا تُرفض بسبب
   * إقفال جاء بعدها
   */
  featureDisabledAt: Partial<Record<PosFeatureKey, string>>;
  /** مدة صلاحية عرض السعر الافتراضية بالأيام (الكاشير يغيّرها لكل عرض) */
  quoteValidityDays: number;
}

export const DEFAULT_POS_OPTIONS: PosOptions = {
  scale: {
    enabled: false,
    prefixes: ['20', '21', '22', '23', '24', '25', '26', '27', '28', '29'],
    itemDigits: 5,
    valueType: 'weight',
    valueDecimals: 3,
  },
  approvals: {
    void: false,
    cashOut: false,
    manualDrawer: false,
    priceChange: false,
  },
  features: DEFAULT_POS_FEATURES,
  template: 'all',
  featureDisabledAt: {},
  quoteValidityDays: 7,
};

/** الإعدادات المحفوظة فوق الافتراضية (شركة لم تحفظ شيئاً تأخذ الافتراضي) */
export function resolvePosOptions(
  saved?: Partial<PosOptions> | null,
): PosOptions {
  const scale = { ...DEFAULT_POS_OPTIONS.scale, ...(saved?.scale ?? {}) };
  return {
    scale,
    approvals: {
      ...DEFAULT_POS_OPTIONS.approvals,
      ...(saved?.approvals ?? {}),
    },
    // ميزة جديدة لم تعرفها الشركة بعد تأخذ الافتراضي (مفعّلة): لا يختفي زر
    // كانت تستخدمه
    features: {
      ...DEFAULT_POS_FEATURES,
      ...(saved?.features ?? {}),
      scaleBarcode: scale.enabled,
    },
    template: saved?.template ?? 'all',
    featureDisabledAt: saved?.featureDisabledAt ?? {},
    quoteValidityDays:
      saved?.quoteValidityDays ?? DEFAULT_POS_OPTIONS.quoteValidityDays,
  };
}
