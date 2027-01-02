// src/common/constants/permissions.ts
import { PermissionMetadata } from '../decorators/permissions.decorator';

export const PERMS = {
  // ─── Users ─────────────────────────────────────────
  USER_CREATE: { name: 'create_user', labelAr: 'إضافة مستخدم' },
  USER_VIEW: { name: 'view_users', labelAr: 'عرض المستخدمين' },
  USER_UPDATE: { name: 'update_user', labelAr: 'تعديل بيانات المستخدم' },
  USER_DELETE: { name: 'delete_user', labelAr: 'حذف مستخدم' },

  // ─── Branches (الفروع) ──────────────────────────────
  BRANCH_VIEW: { name: 'view_branches', labelAr: 'عرض الفروع' },
  BRANCH_MANAGE: { name: 'manage_branches', labelAr: 'إدارة الفروع' },

  // ─── Departments (الأقسام) ────────────────────────── ✅ جديد
  DEPARTMENT_CREATE: {
    name: 'create_department',
    labelAr: 'إضافة قسم',
  },
  DEPARTMENT_VIEW: {
    name: 'view_departments',
    labelAr: 'عرض الأقسام',
  },
  DEPARTMENT_UPDATE: {
    name: 'update_department',
    labelAr: 'تعديل قسم',
  },
  DEPARTMENT_DELETE: {
    name: 'delete_department',
    labelAr: 'حذف قسم',
  },

  // ─── Quotations (عروض الأسعار) ─────────────────────
  QUOTATION_CREATE: {
    name: 'system:create_quotation',
    labelAr: 'إنشاء عرض سعر',
  },
  QUOTATION_VIEW: {
    name: 'system:view_quotations',
    labelAr: 'عرض عروض الأسعار',
  },
  QUOTATION_UPDATE: {
    name: 'system:update_quotation',
    labelAr: 'تعديل عرض السعر',
  },
  QUOTATION_DELETE: {
    name: 'system:delete_quotation',
    labelAr: 'حذف عرض السعر',
  },
  QUOTATION_EXPORT_PDF: {
    name: 'system:export_quotation_pdf',
    labelAr: 'تصدير عرض السعر PDF',
  },
  QUOTATION_APPROVE: {
    name: 'system:approve_quotation',
    labelAr: 'الموافقة على عرض السعر',
  },

  // ─── Salaries (الرواتب) ───────────────────────────
  SALARY_CREATE: { name: 'create_salary', labelAr: 'إضافة راتب' },
  SALARY_VIEW: { name: 'view_salaries', labelAr: 'عرض الرواتب' },
  SALARY_MANAGE: { name: 'manage_salary', labelAr: 'إدارة الرواتب' },

  // ─── Payroll (مسير الرواتب) ────────────────────────
  PAYROLL_GENERATE: {
    name: 'generate_payroll',
    labelAr: 'إعداد مسير الرواتب',
  },
  PAYROLL_VIEW: {
    name: 'view_payroll',
    labelAr: 'عرض مسيرات الرواتب',
  },
  PAYROLL_EXPORT: {
    name: 'export_payroll',
    labelAr: 'تصدير مسير الرواتب',
  },
  PAYROLL_DELETE: {
    name: 'delete_payroll',
    labelAr: 'حذف مسير راتب',
  },
  PAYROLL_BANK_FILE: {
    name: 'export_payroll_bank_file',
    labelAr: 'إصدار ملف رواتب البنك (حماية الأجور) — فيه الآيبان والرواتب',
  },

  // ─── Advances (السلف) ───────────────────────────────
  ADVANCE_REQUEST_SELF: {
    name: 'request_advance_self',
    labelAr: 'طلب سلفة ذاتية',
  },
  ADVANCE_CREATE_ADMIN: {
    name: 'create_advance_admin',
    labelAr: 'إنشاء سلفة (إداري)',
  },
  ADVANCE_VIEW: { name: 'view_advances', labelAr: 'عرض السلف' },
  ADVANCE_APPROVE: { name: 'approve_advance', labelAr: 'اعتماد السلف' },

  // ─── Attendance & Biometric Devices (الحضور والبصمة) ─
  BIOMETRIC_DEVICE_CREATE: {
    name: 'create_biometric_device',
    labelAr: 'إضافة جهاز بصمة',
  },
  BIOMETRIC_DEVICE_VIEW: {
    name: 'view_biometric_devices',
    labelAr: 'عرض أجهزة البصمة',
  },
  BIOMETRIC_DEVICE_UPDATE: {
    name: 'update_biometric_device',
    labelAr: 'تعديل جهاز بصمة',
  },
  BIOMETRIC_DEVICE_DELETE: {
    name: 'delete_biometric_device',
    labelAr: 'حذف جهاز بصمة',
  },
  BIOMETRIC_DEVICE_SYNC: {
    name: 'sync_biometric_device',
    labelAr: 'مزامنة جهاز البصمة',
  },
  ATTENDANCE_LOGS_VIEW: {
    name: 'view_attendance_logs',
    labelAr: 'عرض سجلات الحضور',
  },
  ATTENDANCE_LOGS_CREATE: {
    name: 'create_attendance_log',
    labelAr: 'إضافة سجل حضور يدوي',
  },
  ATTENDANCE_LOGS_UPDATE: {
    name: 'update_attendance_log',
    labelAr: 'تعديل سجل الحضور',
  },
  ATTENDANCE_SUMMARY_VIEW: {
    name: 'view_attendance_summary',
    labelAr: 'عرض ملخص الحضور اليومي',
  },
  ATTENDANCE_REPORTS_VIEW: {
    name: 'view_attendance_reports',
    labelAr: 'عرض تقارير الحضور الشهرية',
  },
  ATTENDANCE_LOGS_IMPORT: {
    name: 'import_attendance_logs',
    labelAr: 'استيراد بصمات من ملف Excel أو CSV',
  },
  ATTENDANCE_SETTINGS_MANAGE: {
    name: 'manage_attendance_settings',
    labelAr:
      'إعدادات الحضور: أيام الراحة والعطلات الرسمية وربط الحضور بالرواتب ونسخ البصمات',
  },
  ATTENDANCE_REQUEST_VIEW: {
    name: 'view_attendance_requests',
    labelAr: 'عرض طلبات الحضور (تصحيح بصمة، إذن، مأمورية، إضافي)',
  },
  ATTENDANCE_REQUEST_APPROVE: {
    name: 'approve_attendance_requests',
    labelAr: 'اعتماد طلبات الحضور ورفضها',
  },

  // ─── Contracts (العقود) ─────────────────────────────
  CONTRACT_CREATE: { name: 'create_contract', labelAr: 'إنشاء عقد' },
  CONTRACT_VIEW: { name: 'view_contracts', labelAr: 'عرض العقود' },
  CONTRACT_UPDATE: { name: 'update_contract', labelAr: 'تعديل عقد' },
  CONTRACT_DELETE: { name: 'delete_contract', labelAr: 'حذف عقد' },
  CONTRACT_EXPORT: { name: 'export_contracts', labelAr: 'تصدير تقرير العقود' },

  // ─── Employees (الموظفين) ───────────────────────────
  EMPLOYEE_CREATE: { name: 'create_employee', labelAr: 'إضافة موظف' },
  EMPLOYEE_VIEW: { name: 'view_employees', labelAr: 'عرض الموظفين' },
  EMPLOYEE_UPDATE: { name: 'update_employee', labelAr: 'تعديل بيانات الموظف' },
  EMPLOYEE_DELETE: { name: 'delete_employee', labelAr: 'حذف موظف' },
  EMPLOYEE_ONBOARD: {
    name: 'onboard_employee',
    labelAr: 'تشغيل موظف جديد (Onboarding)',
  },
  EMPLOYEE_EXPORT: {
    name: 'export_employees',
    labelAr: 'تصدير تقرير الموظفين',
  },
  EMPLOYEE_TERMINATE: {
    name: 'terminate_employee',
    labelAr: 'إنهاء خدمة موظف (آخر يوم عمل وإيقاف حسابه وحذفه من أجهزة البصمة)',
  },

  // ─── HR letters (خطابات الموارد البشرية) ─────────────
  HR_LETTER_VIEW: {
    name: 'view_hr_letters',
    labelAr: 'عرض خطابات الموارد البشرية وطباعتها',
  },
  HR_LETTER_ISSUE: {
    name: 'issue_hr_letters',
    labelAr: 'إصدار خطابات الموارد البشرية وإلغاؤها (تعريف، شهادة خبرة، إنذار)',
  },

  // ─── Talent (إدارة المواهب) ──────────────────────────
  PERFORMANCE_VIEW: {
    name: 'view_performance',
    labelAr: 'عرض تقييمات الأداء',
  },
  PERFORMANCE_MANAGE: {
    name: 'manage_performance',
    labelAr:
      'إدارة دورات التقييم وتقييم أي موظف (المدير المباشر يقيّم فريقه بلا صلاحية)',
  },
  TRAINING_VIEW: { name: 'view_training', labelAr: 'عرض الدورات التدريبية' },
  TRAINING_MANAGE: {
    name: 'manage_training',
    labelAr: 'إدارة الدورات التدريبية وتسجيل الموظفين ونتائجهم',
  },
  RECRUITMENT_VIEW: {
    name: 'view_recruitment',
    labelAr: 'عرض الوظائف الشاغرة والمرشحين',
  },
  RECRUITMENT_MANAGE: {
    name: 'manage_recruitment',
    labelAr: 'إدارة الوظائف الشاغرة والمرشحين ومراحلهم',
  },

  // ─── Custody (عهد الموظفين) ──────────────────────────
  CUSTODY_VIEW: { name: 'view_custody', labelAr: 'عرض عهد الموظفين' },
  CUSTODY_MANAGE: {
    name: 'manage_custody',
    labelAr:
      'تسليم العهد واسترجاعها وتسجيل فقدها (والتحميل خصم ينتظر الاعتماد)',
  },

  // ─── Org chart (الهيكل التنظيمي) ─────────────────────
  ORG_CHART_VIEW: {
    name: 'view_org_chart',
    labelAr: 'عرض الهيكل التنظيمي',
  },
  ORG_CHART_MANAGE: {
    name: 'manage_org_chart',
    labelAr: 'تعديل الهيكل التنظيمي (المدير المباشر ورؤساء الأقسام)',
  },

  // ─── HR settings (إعدادات الموارد البشرية) ───────────
  HR_SETTINGS_MANAGE: {
    name: 'manage_hr_settings',
    labelAr:
      'إعدادات الموارد البشرية: التأمينات ونسبة الخصم ومهلة الطلبات ودورة الاعتماد',
  },

  // ─── Leaves (الإجازات) ──────────────────────────────
  LEAVE_REQUEST_SELF: {
    name: 'request_leave_self',
    labelAr: 'طلب إجازة ذاتية',
  },
  LEAVE_CREATE_ADMIN: {
    name: 'create_leave_admin',
    labelAr: 'إنشاء إجازة (إداري)',
  },
  LEAVE_VIEW: { name: 'view_leaves', labelAr: 'عرض الإجازات' },
  LEAVE_APPROVE: { name: 'approve_leave', labelAr: 'اعتماد الإجازات' },
  LEAVE_BALANCE_MANAGE: {
    name: 'manage_leave_balance',
    labelAr: 'إدارة رصيد الإجازات',
  },
  LEAVE_TYPES_MANAGE: {
    name: 'manage_leave_types',
    labelAr: 'إدارة أنواع الإجازات وحدودها وأجرها',
  },

  // ─── كشف الحساب وتأجيل الأقساط ───────────────────────
  INSTALLMENT_DEFER: {
    name: 'defer_installments',
    labelAr: 'تأجيل أقساط القروض والسلف والخصومات',
  },
  EMPLOYEE_STATEMENT_VIEW: {
    name: 'view_employee_statement',
    labelAr: 'عرض كشف حساب الموظف',
  },

  // ─── Loans (القروض) ─────────────────────────────────
  LOAN_REQUEST_SELF: { name: 'request_loan_self', labelAr: 'طلب قرض ذاتي' },
  LOAN_VIEW: { name: 'view_loans', labelAr: 'عرض القروض' },
  LOAN_APPROVE: { name: 'approve_loan', labelAr: 'اعتماد القروض' },
  LOAN_CREATE_ADMIN: {
    name: 'create_loan_admin',
    labelAr: 'إنشاء قرض (إداري)',
  },
  LOAN_EXCEED_EOS: {
    name: 'exceed_loan_eos_limit',
    labelAr: 'تجاوز سقف القرض (مكافأة نهاية الخدمة المستحقة)',
  },

  // ─── Permissions Management (إدارة الصلاحيات) ──────
  PERMISSION_CREATE: {
    name: 'create_permission',
    labelAr: 'إنشاء صلاحية جديدة',
  },
  PERMISSION_VIEW: { name: 'view_permissions', labelAr: 'عرض قائمة الصلاحيات' },
  PERMISSION_UPDATE: { name: 'update_permission', labelAr: 'تعديل صلاحية' },
  PERMISSION_DELETE: { name: 'delete_permission', labelAr: 'حذف صلاحية' },

  // ── Roles Management (إدارة الأدوار) ───────────────
  ROLE_CREATE: { name: 'create_role', labelAr: 'إنشاء دور جديد' },
  ROLE_VIEW: { name: 'view_roles', labelAr: 'عرض الأدوار' },
  ROLE_UPDATE: { name: 'update_role', labelAr: 'تعديل دور' },
  ROLE_DELETE: { name: 'delete_role', labelAr: 'حذف دور' },

  // ✅ Shifts (الورديات)
  SHIFT_CREATE: {
    name: 'create_shift',
    labelAr: 'إنشاء وردية',
  },
  SHIFT_VIEW: {
    name: 'view_shifts',
    labelAr: 'عرض الورديات',
  },
  SHIFT_UPDATE: {
    name: 'update_shift',
    labelAr: 'تعديل وردية',
  },
  SHIFT_ASSIGN: {
    name: 'assign_shifts',
    labelAr: 'تعيين ورديات الموظفين وتناوبهم من تاريخ',
  },

  // ─── End of Service (نهاية الخدمة) ──────────────────
  EOS_CREATE: {
    name: 'create_eos',
    labelAr: 'إنشاء تسوية نهاية خدمة',
  },
  EOS_VIEW: {
    name: 'view_eos',
    labelAr: 'عرض تسويات نهاية الخدمة',
  },
  EOS_UPDATE: {
    name: 'update_eos',
    labelAr: 'تعديل تسوية نهاية خدمة',
  },
  EOS_DELETE: {
    name: 'delete_eos',
    labelAr: 'حذف تسوية نهاية خدمة',
  },

  // ─── Bonuses (المكافآت) ─────────────────────────────
  BONUS_CREATE: { name: 'create_bonus', labelAr: 'إضافة مكافأة' },
  BONUS_VIEW: { name: 'view_bonuses', labelAr: 'عرض المكافآت' },
  BONUS_UPDATE: { name: 'update_bonus', labelAr: 'تعديل مكافأة' },
  BONUS_APPROVE: {
    name: 'approve_bonus',
    labelAr: 'اعتماد المكافآت وصرفها',
  },
  BONUS_DELETE: { name: 'delete_bonus', labelAr: 'حذف مكافأة' },

  // ─── Deductions (الخصومات) ──────────────────────────
  DEDUCTION_CREATE: { name: 'create_deduction', labelAr: 'إضافة خصم' },
  DEDUCTION_VIEW: { name: 'view_deductions', labelAr: 'عرض الخصومات' },
  DEDUCTION_UPDATE: { name: 'update_deduction', labelAr: 'تعديل خصم' },
  DEDUCTION_APPROVE: {
    name: 'approve_deduction',
    labelAr: 'اعتماد الخصومات وإلغاؤها',
  },
  DEDUCTION_DELETE: { name: 'delete_deduction', labelAr: 'حذف خصم' },

  // ─── Settlements (مستحقات بدل الإجازة) ──────────────
  SETTLEMENT_VIEW: {
    name: 'view_settlements',
    labelAr: 'عرض مستحقات بدل الاجازة',
  },
  SETTLEMENT_CREATE: {
    name: 'create_settlements',
    labelAr: 'انشاء مستحقات بدل الاجازة',
  },
  SETTLEMENT_EXPORT: {
    name: 'export_settlements',
    labelAr: 'تصدير مستحقات بدل الاجازة',
  },

  // ─── Resignations (الاستقالات) ──────────────────────
  RESIGNATION_REQUEST_SELF: {
    name: 'request_resignation_self',
    labelAr: 'تقديم طلب استقالة ذاتي',
  },
  RESIGNATION_APPROVE: {
    name: 'approve_resignation',
    labelAr: 'اتخاذ قرار بشأن الاستقالات (اعتماد/رفض)',
  },
  RESIGNATION_VIEW_ALL: {
    name: 'view_all_resignations',
    labelAr: 'عرض جميع طلبات الاستقالة',
  },

  // ─── Plans (الخطط - حصري لمالك النظام) ──────────────
  PLAN_CREATE: {
    name: 'system:plans:create',
    labelAr: 'إنشاء خطة اشتراك',
  },
  PLAN_VIEW: {
    name: 'system:plans:view',
    labelAr: 'عرض الخطط',
  },
  PLAN_UPDATE: {
    name: 'system:plans:update',
    labelAr: 'تعديل خطة اشتراك',
  },
  PLAN_DELETE: {
    name: 'system:plans:delete',
    labelAr: 'حذف خطة اشتراك',
  },

  // ─── Notifications (الإشعارات) ──────────────────────
  NOTIFICATION_VIEW: {
    name: 'view_notifications',
    labelAr: 'عرض الإشعارات',
  },
  NOTIFICATION_VIEW_ALL: {
    name: 'view_all_notifications',
    labelAr: 'عرض جميع إشعارات النظام (للمديرين)',
  },
  NOTIFICATION_UPDATE: {
    name: 'update_notification_status',
    labelAr: 'تحديث حالة الإشعار',
  },
  NOTIFICATION_CREATE: {
    name: 'create_notification',
    labelAr: 'إنشاء إشعار يدوي',
  },
  NOTIFICATION_DELETE: {
    name: 'delete_notification',
    labelAr: 'حذف الإشعارات',
  },
  NOTIFICATION_BROADCAST: {
    name: 'broadcast_notification',
    labelAr: 'إرسال إشعار جماعي',
  },

  // ─── Subscriptions (الاشتراكات) ─────────────────────
  SUBSCRIPTION_VIEW_OWN: {
    name: 'subscriptions:view-own',
    labelAr: 'عرض اشتراكي الحالي',
  },
  SUBSCRIPTION_VIEW_ANY: {
    name: 'system:subscriptions:view-any',
    labelAr: 'عرض جميع الاشتراكات',
  },
  SUBSCRIPTION_MANAGE: {
    name: 'system:subscriptions:manage',
    labelAr: 'إدارة الاشتراكات (ترقية/تجديد/إلغاء)',
  },

  // ─── Catalog (الأصناف) ──────────────────────────────
  PRODUCT_VIEW: { name: 'view_products', labelAr: 'عرض الأصناف' },
  PRODUCT_CREATE: { name: 'create_product', labelAr: 'إضافة صنف' },
  PRODUCT_UPDATE: { name: 'update_product', labelAr: 'تعديل صنف' },
  PRODUCT_DELETE: { name: 'delete_product', labelAr: 'حذف صنف' },
  CATALOG_SETTINGS_MANAGE: {
    name: 'manage_catalog_settings',
    labelAr: 'إدارة التصنيفات والوحدات والضرائب',
  },

  // ─── Inventory (المخزون) ────────────────────────────
  INVENTORY_VIEW: { name: 'view_inventory', labelAr: 'عرض المخزون وحركاته' },
  WAREHOUSE_MANAGE: { name: 'manage_warehouses', labelAr: 'إدارة المخازن' },
  STOCK_ADJUST: {
    name: 'adjust_stock',
    labelAr: 'تسوية المخزون والرصيد الافتتاحي',
  },
  STOCK_TRANSFER_MANAGE: {
    name: 'manage_stock_transfers',
    labelAr: 'إنشاء وإرسال التحويلات بين المخازن',
  },
  STOCK_TRANSFER_RECEIVE: {
    name: 'receive_stock_transfers',
    labelAr: 'استلام التحويلات بين المخازن',
  },
  STOCKTAKE_MANAGE: { name: 'manage_stocktakes', labelAr: 'الجرد واعتماده' },
  INVENTORY_REPORTS_VIEW: {
    name: 'view_inventory_reports',
    labelAr: 'تقارير المخزون (التقييم، الحركة، الراكد، حد الطلب، الصلاحية)',
  },

  // ─── Purchasing (المشتريات والموردون) ───────────────
  SUPPLIER_VIEW: { name: 'view_suppliers', labelAr: 'عرض الموردين' },
  SUPPLIER_MANAGE: {
    name: 'manage_suppliers',
    labelAr: 'إضافة وتعديل وحذف الموردين',
  },
  PURCHASE_VIEW: { name: 'view_purchases', labelAr: 'عرض فواتير الشراء' },
  PURCHASE_MANAGE: {
    name: 'manage_purchases',
    labelAr: 'إنشاء وتعديل فواتير وأوامر الشراء (مسودة) والاستلام عليها',
  },
  PURCHASE_POST: {
    name: 'post_purchases',
    labelAr: 'اعتماد وإلغاء فواتير وأوامر الشراء',
  },
  PURCHASE_RETURN_MANAGE: {
    name: 'manage_purchase_returns',
    labelAr: 'مرتجعات الشراء',
  },
  SUPPLIER_PAYMENT_MANAGE: {
    name: 'manage_supplier_payments',
    labelAr: 'سداد الموردين',
  },
  PURCHASE_REPORTS_VIEW: {
    name: 'view_purchase_reports',
    labelAr: 'تقارير المشتريات والموردين',
  },

  // ─── Sales (المبيعات والعملاء) ──────────────────────
  CUSTOMER_VIEW: { name: 'view_customers', labelAr: 'عرض العملاء' },
  CUSTOMER_MANAGE: {
    name: 'manage_customers',
    labelAr: 'إضافة وتعديل وحذف العملاء',
  },
  SALES_VIEW: { name: 'view_sales', labelAr: 'عرض فواتير البيع' },
  SALES_MANAGE: {
    name: 'manage_sales',
    labelAr: 'إنشاء وتعديل فواتير وأوامر البيع وعروض الأسعار (مسودة)',
  },
  SALES_ISSUE: { name: 'issue_sales', labelAr: 'إصدار فواتير البيع' },
  SALES_RETURN_MANAGE: {
    name: 'manage_sales_returns',
    labelAr: 'مرتجعات البيع (إشعارات دائنة)',
  },
  CUSTOMER_PAYMENT_MANAGE: {
    name: 'manage_customer_payments',
    labelAr: 'مقبوضات العملاء',
  },
  SALES_PROFIT_VIEW: {
    name: 'view_sales_profit',
    labelAr: 'عرض تكلفة البضاعة وأرباح المبيعات',
  },
  SALES_REPORTS_VIEW: {
    name: 'view_sales_reports',
    labelAr: 'تقارير المبيعات والعملاء',
  },
  SALES_SETTINGS_MANAGE: {
    name: 'manage_sales_settings',
    labelAr: 'إعدادات الفوترة (بيانات البائع والرقم الضريبي)',
  },

  // ─── POS (نقاط البيع) ───────────────────────────────
  POS_VIEW: { name: 'view_pos', labelAr: 'عرض أجهزة الكاشير والورديات' },
  POS_USE: { name: 'use_pos', labelAr: 'البيع من شاشة الكاشير' },
  POS_RETURN: {
    name: 'process_pos_returns',
    labelAr: 'عمل مرتجع وردّ مبلغ من شاشة الكاشير',
  },
  POS_PROMOTION_MANAGE: {
    name: 'manage_pos_promotions',
    labelAr: 'إدارة عروض وأسعار الكاشير',
  },
  POS_AUDIT_VIEW: {
    name: 'view_pos_audit',
    labelAr: 'عرض سجل تدقيق الكاشير وحركات الدرج',
  },
  POS_DEVICE_MANAGE: {
    name: 'manage_pos_devices',
    labelAr: 'إضافة وتعديل أجهزة الكاشير',
  },
  POS_SETTINGS_MANAGE: {
    name: 'manage_pos_settings',
    labelAr: 'إعدادات شاشة الكاشير: المميزات الظاهرة والقوالب',
  },
  RESTAURANT_MANAGE: {
    name: 'manage_restaurant',
    labelAr: 'إدارة الطاولات وإعدادات المطبخ',
  },
  KITCHEN_DISPLAY: {
    name: 'use_kitchen_display',
    labelAr: 'شاشة المطبخ: عرض الطلبات وتحديث حالتها',
  },
  RESERVATION_MANAGE: {
    name: 'manage_reservations',
    labelAr: 'حجوزات الطاولات',
  },
  RESTAURANT_REPORTS_VIEW: {
    name: 'view_restaurant_reports',
    labelAr: 'تقارير المطعم: هندسة المنيو والاستهلاك النظري مقابل الفعلي',
  },

  // ─── قوائم المكوّنات والوصفات (مشتركة بين المصانع والمطاعم) ───
  BOM_VIEW: { name: 'view_boms', labelAr: 'عرض قوائم المكوّنات والوصفات' },
  BOM_MANAGE: {
    name: 'manage_boms',
    labelAr: 'إدارة قوائم المكوّنات والوصفات وخطوات التصنيع',
  },

  // ─── المصانع ────────────────────────────────────────
  MANUFACTURING_VIEW: {
    name: 'view_manufacturing',
    labelAr: 'عرض أوامر الإنتاج ومراكز العمل وتقارير المصنع',
  },
  WORK_CENTER_MANAGE: {
    name: 'manage_work_centers',
    labelAr: 'إدارة مراكز العمل (الماكينات والخطوط)',
  },
  PRODUCTION_PLAN: {
    name: 'plan_production',
    labelAr: 'إنشاء أوامر الإنتاج وإطلاقها وإلغاؤها وتخطيط الاحتياجات',
  },
  PRODUCTION_EXECUTE: {
    name: 'execute_production',
    labelAr: 'تنفيذ الإنتاج: صرف الخامات وتسجيل الوقت والتوقف والاستلام',
  },
  PRODUCTION_CLOSE: {
    name: 'close_production',
    labelAr: 'إقفال أوامر الإنتاج واعتماد تكلفتها',
  },

  // ─── الدفعات وتواريخ الانتهاء ───────────────────────
  LOT_VIEW: {
    name: 'view_lots',
    labelAr: 'عرض الدفعات وتتبعها وتواريخ انتهائها',
  },
  LOT_MANAGE: {
    name: 'manage_lots',
    labelAr: 'تعديل بيانات الدفعات وتعيين الرصيد غير المعيّن لدفعة',
  },

  // ─── المزارع ────────────────────────────────────────
  FARM_VIEW: {
    name: 'view_farms',
    labelAr: 'عرض المزارع وقطاعاتها والمزروعات والعمليات والحصاد',
  },
  FARM_MANAGE: {
    name: 'manage_farms',
    labelAr:
      'إدارة المزارع: الأراضي والقطاعات والخريطة، المحاصيل وأصنافها، الزراعات وسجل النخيل والأشجار',
  },
  FARM_WORK: {
    name: 'record_farm_work',
    labelAr:
      'تسجيل العمل الميداني: العمليات الزراعية ومدخلاتها، الحصاد، فحص الآفات، والشاشة الميدانية',
  },
  FARM_REPORTS_VIEW: {
    name: 'view_farm_reports',
    labelAr: 'تقارير المزارع: الإنتاجية والتكلفة والآفات والمياه',
  },

  // ─── التوصيل والشحن ─────────────────────────────────
  DELIVERY_VIEW: {
    name: 'view_delivery',
    labelAr: 'عرض أوردرات التوصيل والطيارين والتسويات',
  },
  DELIVERY_MANAGE: {
    name: 'manage_delivery',
    labelAr: 'إنشاء أوردرات التوصيل وإسنادها وتحديث حالتها',
  },
  DELIVERY_AGENTS_MANAGE: {
    name: 'manage_delivery_agents',
    labelAr: 'إدارة الطيارين وشركات الشحن ومناطق التوصيل',
  },
  DELIVERY_SETTLE: {
    name: 'settle_delivery',
    labelAr: 'تسوية حساب الطيارين وشركات الشحن',
  },

  // ─── المحاسبة ──────────────────────────────────────
  ACCOUNTING_VIEW: {
    name: 'view_accounting',
    labelAr: 'عرض شجرة الحسابات والقيود والقوائم المالية',
  },
  ACCOUNTS_MANAGE: {
    name: 'manage_chart_of_accounts',
    labelAr: 'إضافة وتعديل حسابات الشجرة',
  },
  JOURNAL_CREATE: {
    name: 'create_journal_entries',
    labelAr: 'تسجيل القيود اليدوية وعكسها',
  },
  EXPENSE_VOUCHER_MANAGE: {
    name: 'manage_expense_vouchers',
    labelAr: 'تسجيل سندات الصرف (المصروفات) وإلغاؤها',
  },
  ACCOUNTING_SETTINGS_MANAGE: {
    name: 'manage_accounting_settings',
    labelAr: 'تفعيل المحاسبة وقفل الفترات وإقفال السنة وحسابات طرق الدفع',
  },

  // ─── التدقيق ────────────────────────────────────────
  AUDIT_VIEW: {
    name: 'view_audit_log',
    labelAr: 'عرض سجل التدقيق (من فعل ماذا ومتى)',
  },

  // ── System (system admins only) ─────────────────────
  SYSTEM_STATS: {
    name: 'system:view_platform_stats',
    labelAr: 'عرض إحصائيات النظام',
  },
} as const satisfies Record<string, PermissionMetadata>;

/**
 * صلاحيات لا يحملها مسار بعينه: تتحقق منها الخدمة داخل عملها (تجاوز حد). تُسجَّل
 * مع المكتشفة من المسارات فتظهر في شاشة الأدوار.
 */
export const SERVICE_PERMISSIONS: PermissionMetadata[] = [
  PERMS.LOAN_EXCEED_EOS,
];
