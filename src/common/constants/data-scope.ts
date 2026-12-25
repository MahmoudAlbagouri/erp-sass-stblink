// src/common/constants/data-scope.ts
// نطاق رؤية الموظفين على الدور: سؤال «على مين؟» بجانب سؤال الصلاحيات «يقدر يعمل
// إيه؟». الفروع تقسيم جغرافي (على المستخدم)، والفريق تقسيم هرمي (على الدور).

export const DATA_SCOPES = ['all', 'team'] as const;
export type DataScope = (typeof DATA_SCOPES)[number];

export const DATA_SCOPE_LABELS: Record<DataScope, string> = {
  all: 'كل الموظفين',
  team: 'فريقه فقط',
};

/** رسالة الإجراء على مستوى الشركة لمن نطاقه فريقه */
export const COMPANY_WIDE_MESSAGE =
  'هذا الإجراء على مستوى الشركة كلها، ونطاق دورك «فريقه فقط»';
