// شكل ردّ GET /departments/overview: الأقسام ورؤساؤها وهل يستطيع كل رئيس أن
// يعتمد فعلاً. للعرض في Swagger فقط (لا تحقق عليها).

/**
 * لماذا لا يستطيع رئيس القسم أن يعتمد:
 * - `no_account`: الموظف بلا حساب دخول مربوط به.
 * - `account_inactive`: حسابه موقوف أو معطّل.
 * - `employee_inactive`: الموظف نفسه غير نشط (موقوف، منتهية خدمته، محذوف).
 */
export type DepartmentHeadIssue =
  | 'no_account'
  | 'account_inactive'
  | 'employee_inactive';

export class DepartmentHeadDto {
  employeeId!: string;
  fullName!: string;
  jobTitle!: string | null;
  /**
   * يستطيع أن يقرر في الطلبات: موظف نشط وله حساب دخول نشط. هو نفس شرط
   * `departmentHeadOf` في الاعتمادات.
   */
  canDecide!: boolean;
  /** سبب عدم القدرة على القرار؛ null إن كان يستطيع */
  issue!: DepartmentHeadIssue | null;
}

export class DepartmentOverviewItemDto {
  id!: string;
  name!: string;
  /** لون القسم في الهيكل (#RRGGBB)؛ null = تلقائي */
  color!: string | null;
  /** موظفو القسم غير المنتهية خدمتهم (ضمن فروع المستخدم إن كان مقيّداً) */
  employeesCount!: number;
  /**
   * من في القسم بلا مدير مباشر (عدا الرئيس نفسه): طلباتهم تذهب لرئيس القسم إن
   * فُعّل خيار اعتماد رئيس القسم، وإلا لأصحاب صلاحية الاعتماد. التوزيع التلقائي
   * يجعل الرئيس مديرهم المباشر.
   */
  withoutManagerCount!: number;
  /** كل موظفي القسم بأي حالة: القسم لا يُحذف وفيه أحد */
  linkedCount!: number;
  /** رئيس القسم؛ null = بلا رئيس */
  head!: DepartmentHeadDto | null;
}

export class DepartmentsOverviewDto {
  /** خيار الشركة في إعدادات الموارد البشرية: رئيس القسم يعتمد طلبات قسمه */
  departmentHeadApproves!: boolean;
  departments!: DepartmentOverviewItemDto[];
}
