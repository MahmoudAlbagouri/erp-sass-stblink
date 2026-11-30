// أسماء ما يسجّله التدقيق: الجدول ← نوعه واسمه بالعربي، والحقل ← اسمه. الجدول
// غير المذكور هنا يُسجَّل باسم كيانه، فموديول جديد يُدقَّق من يومه بلا تعديل
// هنا — والسطر هنا لتحسين عرضه فقط.

export interface AuditEntityDef {
  type: string;
  label: string;
}

const def = (type: string, label: string): AuditEntityDef => ({ type, label });

/** tableName ← تعريفه */
export const AUDIT_ENTITIES: Record<string, AuditEntityDef> = {
  employees: def('employee', 'موظف'),
  employee_educations: def('education', 'مؤهل'),
  employee_contracts: def('contract', 'عقد'),
  departments: def('department', 'قسم'),
  shifts: def('shift', 'وقت دوام'),
  salaries: def('salary', 'راتب'),
  leave_requests: def('leave', 'إجازة'),
  leave_balances: def('leave_balance', 'رصيد إجازات'),
  advances: def('advance', 'سلفة'),
  loans: def('loan', 'قرض'),
  bonuses: def('bonus', 'مكافأة'),
  deductions: def('deduction', 'خصم'),
  resignation_requests: def('resignation', 'استقالة'),
  end_of_service: def('eos', 'نهاية خدمة'),
  settlements: def('settlement', 'تسوية إجازة'),
  payrolls: def('payroll', 'مسير رواتب'),
  request_approvals: def('approval', 'خطوة اعتماد'),
  permission_delegations: def('delegation', 'تفويض صلاحيات'),
  hr_settings: def('hr_settings', 'إعدادات الموارد البشرية'),
  attendance_logs: def('attendance_log', 'بصمة'),
  attendance_settings: def('attendance_settings', 'إعدادات الحضور'),
  public_holidays: def('holiday', 'عطلة رسمية'),
  biometric_devices: def('biometric_device', 'جهاز بصمة'),
  users: def('user', 'مستخدم'),
  roles: def('role', 'مسمى وظيفي (دور)'),
  branches: def('branch', 'فرع'),
  tenants: def('tenant', 'شركة'),
  subscriptions: def('subscription', 'اشتراك'),
  plans: def('plan', 'خطة'),
  products: def('product', 'صنف'),
  product_categories: def('category', 'تصنيف'),
  units: def('unit', 'وحدة'),
  tax_rates: def('tax', 'ضريبة'),
  sales_settings: def('sales_settings', 'إعدادات المبيعات'),
  accounting_settings: def('accounting_settings', 'إعدادات المحاسبة'),
  restaurant_settings: def('restaurant_settings', 'إعدادات المطعم'),
  dining_tables: def('dining_table', 'طاولة'),
  kitchen_stations: def('kitchen_station', 'محطة مطبخ'),
  modifier_groups: def('modifier_group', 'مجموعة إضافات'),
  reservations: def('reservation', 'حجز'),
  delivery_zones: def('delivery_zone', 'منطقة توصيل'),
  delivery_settlements: def('delivery_settlement', 'تسوية توصيل'),
  pos_cash_movements: def('pos_cash_movement', 'حركة درج'),
  stock_lots: def('stock_lot', 'تشغيلة'),
  crops: def('crop', 'محصول'),
  crop_varieties: def('crop_variety', 'صنف محصول'),
  farm_units: def('farm_unit', 'وحدة زراعية'),
  farm_plants: def('farm_plant', 'شجرة'),
  farm_inspections: def('farm_inspection', 'كشف آفات'),
  farm_weather_logs: def('farm_weather', 'قراءة طقس'),
  farm_transactions: def('farm_transaction', 'حركة مزرعة'),
  permissions: def('permission', 'صلاحية'),
  support_sessions: def('support_session', 'جلسة دعم'),
  warehouses: def('warehouse', 'مخزن'),
  stock_transfers: def('transfer', 'تحويل مخزني'),
  stocktakes: def('stocktake', 'جرد'),
  suppliers: def('supplier', 'مورد'),
  purchase_invoices: def('purchase_invoice', 'فاتورة شراء'),
  purchase_returns: def('purchase_return', 'مرتجع شراء'),
  supplier_payments: def('supplier_payment', 'سداد مورد'),
  customers: def('customer', 'عميل'),
  sales_invoices: def('sales_invoice', 'فاتورة بيع'),
  sales_returns: def('sales_return', 'مرتجع بيع'),
  sales_quotes: def('sales_quote', 'عرض سعر'),
  customer_payments: def('customer_payment', 'سند قبض'),
  accounts: def('account', 'حساب'),
  journal_entries: def('journal_entry', 'قيد'),
  expense_vouchers: def('expense_voucher', 'سند صرف'),
  quotations: def('quotation', 'عرض سعر'),
  pos_devices: def('pos_device', 'جهاز كاشير'),
  pos_cashiers: def('cashier', 'كاشير'),
  pos_shifts: def('pos_shift', 'وردية كاشير'),
  pos_promotions: def('promotion', 'عرض كاشير'),
  delivery_orders: def('delivery_order', 'أوردر توصيل'),
  delivery_agents: def('delivery_agent', 'جهة توصيل'),
  production_orders: def('production_order', 'أمر إنتاج'),
  boms: def('bom', 'قائمة مكوّنات'),
  work_centers: def('work_center', 'مركز عمل'),
  farms: def('farm', 'مزرعة'),
  farm_operations: def('farm_operation', 'عملية زراعية'),
  farm_harvests: def('farm_harvest', 'حصاد'),
  plantings: def('planting', 'زراعة'),
};

/** جداول آلية أو ضخمة: لا تُفصَّل داخل الأكشن (الأكشن نفسه يُسجَّل دائماً) */
export const AUDIT_IGNORED_TABLES = new Set([
  'audit_logs',
  'notifications',
  'notification_recipients',
  'notification_preferences',
  'notification_alert_states',
  'idempotency_records',
  'auth_sessions',
  'files',
  'journal_lines',
  'stock_movements',
  'stock_levels',
  'payroll_items',
  'device_commands',
  'biometric_templates',
  'pos_audit_logs',
  'leave_balance_history',
  'leave_audit_logs',
  'inventory_items',
  'stock_lot_levels',
  'stock_movement_lots',
  'accounting_posting_errors',
  'accounting_skipped_sources',
]);

/** المسار (أول جزء) ← نوع كيانه الرئيسي */
export const MODULE_ENTITY: Record<string, string> = {
  employees: 'employee',
  departments: 'department',
  contracts: 'contract',
  salaries: 'salary',
  shifts: 'shift',
  leaves: 'leave',
  advances: 'advance',
  loans: 'loan',
  bonuses: 'bonus',
  deductions: 'deduction',
  resignations: 'resignation',
  eos: 'eos',
  settlements: 'settlement',
  payroll: 'payroll',
  users: 'user',
  roles: 'role',
  branches: 'branch',
  plans: 'plan',
  subscriptions: 'subscription',
  tenants: 'tenant',
  quotations: 'quotation',
  notifications: 'notification',
};

/** أسماء الموديولات في صفحة التدقيق */
export const AUDIT_MODULE_LABELS: Record<string, string> = {
  auth: 'الدخول',
  employees: 'الموظفون',
  'org-chart': 'الهيكل التنظيمي',
  departments: 'الأقسام',
  contracts: 'العقود',
  salaries: 'الرواتب',
  shifts: 'أوقات العمل',
  leaves: 'الإجازات',
  advances: 'السلف',
  loans: 'القروض',
  bonuses: 'المكافآت',
  deductions: 'الخصومات',
  resignations: 'الاستقالات',
  eos: 'نهاية الخدمة',
  settlements: 'تسويات الإجازات',
  payroll: 'مسير الرواتب',
  requests: 'مركز الطلبات',
  delegations: 'تفويض الصلاحيات',
  'hr-settings': 'إعدادات الموارد البشرية',
  attendance: 'الحضور',
  users: 'المستخدمون',
  roles: 'المسمى الوظيفي',
  permissions: 'الصلاحيات',
  branches: 'الفروع',
  tenants: 'الشركة',
  subscriptions: 'الاشتراك',
  plans: 'الخطط',
  notifications: 'الإشعارات',
  quotations: 'عروض الأسعار',
  catalog: 'الأصناف',
  inventory: 'المخزون',
  purchasing: 'المشتريات',
  sales: 'المبيعات',
  pos: 'نقاط البيع',
  restaurant: 'المطعم',
  delivery: 'التوصيل',
  accounting: 'المحاسبة',
  manufacturing: 'المصنع',
  farms: 'المزارع',
  plantings: 'الزراعات',
  'farm-crops': 'المحاصيل',
  'farm-field': 'الشاشة الميدانية',
  'farm-harvests': 'الحصاد',
  'farm-inspections': 'الآفات',
  'farm-operations': 'العمليات الزراعية',
  'farm-plants': 'سجل الأشجار',
  files: 'الملفات',
  profile: 'الملف الشخصي',
};

/** أسماء الحقول الشائعة (غير المذكور يُعرض باسمه) */
export const AUDIT_FIELD_LABELS: Record<string, string> = {
  fullName: 'الاسم',
  name: 'الاسم',
  username: 'اسم المستخدم',
  email: 'البريد',
  phone: 'الهاتف',
  status: 'الحالة',
  jobTitle: 'المسمى',
  employeeCode: 'الكود',
  employeeId: 'الموظف',
  managerId: 'المدير المباشر',
  departmentId: 'القسم',
  branchId: 'الفرع',
  shiftId: 'وقت الدوام',
  roleId: 'الدور',
  role: 'الدور',
  nationalId: 'رقم الهوية',
  nationalityType: 'الجنسية',
  iqamaExpiryDate: 'انتهاء الإقامة',
  requestEligibilityDays: 'مهلة الطلبات (يوم)',
  mobilePunchEnabled: 'بصمة الجوال',
  attendancePin: 'رقم البصمة',
  photoFileId: 'الصورة',
  startDate: 'من / البداية',
  endDate: 'إلى / النهاية',
  type: 'النوع',
  reason: 'السبب',
  notes: 'ملاحظات',
  amount: 'المبلغ',
  totalAmount: 'الإجمالي',
  repaymentDate: 'تاريخ السداد',
  installmentsCount: 'عدد الأقساط',
  monthlyInstallment: 'القسط الشهري',
  monthlyAmount: 'القسط الشهري',
  paidInstallments: 'أقساط مسددة',
  paidAmount: 'المسدَّد',
  repaidAmount: 'المسترد',
  approvedAt: 'وقت الاعتماد',
  payoutDate: 'تاريخ الصرف',
  payoutMethod: 'طريقة الصرف',
  payoutPaymentMethod: 'دُفع بـ',
  paymentMethod: 'طريقة الدفع',
  isDisbursed: 'صُرف',
  disbursedAt: 'وقت الصرف',
  disbursedById: 'صرفه',
  basicSalary: 'الراتب الأساسي',
  housingAllowance: 'بدل السكن',
  transportAllowance: 'بدل النقل',
  otherAllowances: 'بدلات أخرى',
  totalSalary: 'إجمالي الراتب',
  insuranceEnrolled: 'خاضع للتأمينات',
  insuranceEmployeeRate: 'نسبة الموظف في التأمينات',
  insuranceEmployerRate: 'نسبة المنشأة في التأمينات',
  iban: 'الآيبان',
  substituteEmployeeId: 'الموظف البديل',
  substituteMode: 'صلاحيات البديل',
  substitutePermissions: 'صلاحيات محددة',
  permissions: 'الصلاحيات',
  terminationDate: 'تاريخ الانتهاء',
  lastWorkingDay: 'آخر يوم عمل',
  managerNotes: 'ملاحظات الإدارة',
  decisionDate: 'وقت القرار',
  contractType: 'نوع العقد',
  annualLeaveDays: 'أيام الإجازة السنوية',
  isActive: 'مفعّل',
  price: 'السعر',
  salePrice: 'سعر البيع',
  costPrice: 'التكلفة',
  quantity: 'الكمية',
  total: 'الإجمالي',
  number: 'الرقم',
  customerId: 'العميل',
  supplierId: 'المورد',
  warehouseId: 'المخزن',
  invoiceDate: 'تاريخ الفاتورة',
  punchTime: 'وقت البصمة',
  punchType: 'نوع البصمة',
  color: 'اللون',
  isSuperAdmin: 'مدير شركة',
  decidedByName: 'قرّره',
  decidedAt: 'وقت القرار',
  capacity: 'بصفته',
};

/** لا تُكتب قيمها أبداً، ولو تغيّرت */
const SECRET_FIELD = /password|secret|token|apikey|pushkey|pinhash|keyhash/i;
export const isSecretField = (field: string): boolean =>
  SECRET_FIELD.test(field);

/** حقول تتغير مع كل حفظ ولا تعني المستخدم */
export const NOISE_FIELDS = new Set([
  'id',
  'tenantId',
  'createdAt',
  'updatedAt',
  'deletedAt',
  'created_at',
  'updated_at',
  'deleted_at',
  'lastUsedAt',
  'lastSeenAt',
]);

/** حقل اسم السجل للعرض، بأولويته */
const NAME_FIELDS = [
  'fullName',
  'name',
  'companyName',
  'username',
  'title',
  'number',
  'code',
];

export function auditNameOf(entity: unknown): string | null {
  if (!entity || typeof entity !== 'object') return null;
  const record = entity as Record<string, unknown>;
  for (const field of NAME_FIELDS) {
    const value = record[field];
    if (typeof value === 'string' && value.trim()) return value.slice(0, 200);
  }
  return null;
}

/** قيمة حقل كنص قصير للعرض */
export function auditValue(value: unknown): string | null {
  if (value === null || value === undefined || value === '') return null;
  if (value instanceof Date) return value.toISOString();
  if (typeof value === 'boolean') return value ? 'نعم' : 'لا';
  if (typeof value === 'object') {
    return auditNameOf(value) ?? JSON.stringify(value).slice(0, 200);
  }
  if (typeof value === 'string' || typeof value === 'number') {
    return String(value).slice(0, 200);
  }
  return null;
}
