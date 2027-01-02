// src/modules/auth/dto/access-snapshot.dto.ts
// شكل رد GET /auth/me — لقطة الوصول التي تبني عليها الواجهة والتطبيق الإظهار
// والإخفاء. السيرفر يبقى الحاكم في كل طلب؛ هذه للعرض فقط.

export class AccessRoleDto {
  id!: string;
  /** اسم الدور كما سمّته الشركة ("بديل" لمن بلا دور يعمل بتفويض اليوم) */
  name!: string;
}

export class AccessUserDto {
  id!: string;
  /** null لمالك النظام (بلا شركة) */
  tenantId!: string | null;
  /** ملف الموظف المرتبط بالمستخدم، إن وُجد */
  employeeId!: string | null;
  /** مدير الشركة: كل الصلاحيات عدا صلاحيات النظام (system:) */
  isSuperAdmin!: boolean;
  /** مالك النظام */
  isSystemAdmin!: boolean;
  /** وافق على الإقرار؛ قبله لا يدخل إلا صفحة الإقرار */
  isDisclaimerAccepted!: boolean;
  role!: AccessRoleDto | null;
}

export class SupportTargetDto {
  tenantId!: string;
  companyName!: string;
}

export class TaxNumberViewDto {
  label!: string;
  minLength!: number;
  maxLength!: number;
  /** أرقام فقط */
  digitsOnly!: boolean;
  hint!: string;
}

export class InvoiceTitlesViewDto {
  /** لعميل له رقم ضريبي */
  standard!: string;
  /** لعميل فرد */
  simplified!: string;
}

export class TaxViewDto {
  taxNumber!: TaxNumberViewDto;
  invoiceTitles!: InvoiceTitlesViewDto;
  /** الربط الحكومي المدعوم في الدولة، أو null (لا رمز QR ولا صفحة ربط) */
  eInvoicing!: 'zatca' | null;
  /** هل يُقبل ربط جديد الآن */
  eInvoicingOpen!: boolean;
}

export class TenantLocaleDto {
  /** ISO 3166-1 alpha-2 */
  country!: string;
  /** ISO 4217 */
  currency!: string;
  /** IANA */
  timezone!: string;
  /** الملف الضريبي للدولة: شكل الرقم الضريبي ومسميات الفاتورة والربط */
  tax!: TaxViewDto;
}

export class PlanAccessDto {
  /** مالك النظام: بلا قيود خطة */
  unrestricted!: boolean;
  status!: string;
  /** مفاتيح المميزات المفعّلة في خطة الشركة */
  features!: string[];
  /** حدود الاستخدام (المستخدم/الحد/المسموح) لكل مفتاح */
  quotas!: Record<string, unknown>;
}

export class AccessSnapshotDto {
  /**
   * بصمة الصلاحيات والفروع والدور. تُرسل أيضاً مع كل رد في X-Access-Version:
   * حين تختلف عما عند العميل يعيد طلب هذه اللقطة. الرد نفسه يحمل ETag
   * (If-None-Match ← 304 بلا جسم).
   */
  version!: string;
  user!: AccessUserDto;
  /** وضع الدعم: الشركة التي يعمل مالك النظام داخلها، أو null */
  support!: SupportTargetDto | null;
  /** دولة الشركة وعملتها ومنطقتها الزمنية (null لمالك النظام) */
  locale!: TenantLocaleDto | null;
  /** أسماء الصلاحيات: صلاحيات الدور + ما فُوِّض له اليوم */
  permissions!: string[];
  /** الفروع المقيَّد بها؛ فارغة = كل الفروع */
  branchIds!: string[];
  /**
   * نطاق رؤية الموظفين من دوره: `all` كل الموظفين، `team` فريقه فقط (هو ومن تحته
   * في الهيكل). لمن نطاقه team تُخفى الإجراءات على مستوى الشركة (المسير،
   * الإعدادات، الأدوار…) والسيرفر يرفضها.
   */
  dataScope!: 'all' | 'team';
  plan!: PlanAccessDto;
}
