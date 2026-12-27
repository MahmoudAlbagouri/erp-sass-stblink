// src/modules/reports/report.types.ts
// شكل موحّد لكل تقرير تجاري: أعمدته (بعناوينها العربية ونوع كل قيمة) وأسطره
// وإجمالياته — فتعرضه الواجهة وتطبعه وتصدّره بلا قالب خاص لكل تقرير، ويصدّره
// السيرفر Excel من نفس النتيجة.
import type { ReportContext } from './report-context';

export type ReportArea = 'sales' | 'purchasing' | 'inventory' | 'delivery';

/** نوع القيمة: به تُنسَّق (المبالغ بخانات العملة، الكميات، النسب، التواريخ) */
export type ReportColumnType =
  | 'text'
  | 'money'
  | 'number'
  | 'percent'
  | 'date'
  | 'code';

export interface ReportColumn {
  key: string;
  label: string;
  type: ReportColumnType;
  /**
   * على الورق الحراري الضيق: primary عنوان بطاقة السطر، hidden لا يُطبع
   * (الافتراضي: سطر «اسم: قيمة» تحت العنوان)
   */
  thermal?: 'primary' | 'hidden';
}

export type ReportCell = string | number | null;

/** الفلاتر التي يقبلها التقرير (تبني الواجهة منها شريط الفلترة) */
export type ReportFilter =
  | 'period'
  | 'branch'
  | 'warehouse'
  | 'category'
  | 'customer'
  | 'supplier'
  | 'groupBy'
  | 'days';

export interface ReportResult {
  /** "sales.by-product" */
  key: string;
  title: string;
  /** الفترة كما طُبّقت (الافتراضي الشهر الحالي) — null لتقرير لحظي */
  period: { from: string; to: string } | null;
  /** تقرير لحظي (الأرصدة، الأعمار، الصلاحية): اليوم الذي حُسب فيه؛ null للفترات */
  asOf: string | null;
  columns: ReportColumn[];
  rows: Record<string, ReportCell>[];
  /** إجماليات الأعمدة القابلة للجمع (مفاتيحها مفاتيح الأعمدة) */
  totals: Record<string, number> | null;
}

/** وصف تقرير في قائمة تقارير الموديول */
export interface ReportCatalogItem {
  key: string;
  title: string;
  description: string;
  filters: ReportFilter[];
  /** period: لفترة (من/إلى)؛ snapshot: لحظي حتى اليوم */
  kind: 'period' | 'snapshot';
  /** معنى فلتر الأيام في هذا التقرير وقيمته الافتراضية */
  days?: ReportDaysFilter;
}

/** فلتر «عدد الأيام»: معناه يختلف من تقرير لآخر (راكد منذ، ينتهي خلال) */
export interface ReportDaysFilter {
  label: string;
  default: number;
}

/** أعمدة التقرير وأسطره وإجمالياته كما تحسبها خدمة موديوله */
export interface ReportBody {
  columns: ReportColumn[];
  rows: Record<string, ReportCell>[];
  totals: Record<string, number> | null;
}

/** تعريف تقرير في سجل موديوله: وصفه وفلاتره ودالة حسابه */
export interface ReportDefinition {
  key: string;
  title: string;
  description: string;
  filters: ReportFilter[];
  /** period: لفترة (من/إلى)؛ snapshot: لحظي يُحسب اليوم */
  kind: 'period' | 'snapshot';
  days?: ReportDaysFilter;
  run(ctx: ReportContext): Promise<ReportBody>;
}
