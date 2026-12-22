// src/modules/reports/report-aging.ts
// أعمار الديون (العملاء) والمستحقات (الموردين) بنفس القاعدة: المتبقي على كل
// فاتورة مفتوحة يُوزَّع على أيام تأخره عن تاريخ استحقاقها (أو تاريخها إن لم
// يكن لها استحقاق) حتى اليوم بتوقيت الشركة.
import { minus, money } from './report-context';
import type { ReportCell, ReportColumn } from './report.types';

/**
 * أعمدة الأعمار في SELECT لفاتورة بالاسم المستعار `alias`، و`today` رمز معامل
 * اليوم. المتبقي = الإجمالي − المرتجع − المدفوع (كقاعدة التسويات).
 */
export const agingBuckets = (today: string, alias: string): string => {
  const remaining = `(${alias}."total" - ${alias}."returnedAmount" - ${alias}."paidAmount")`;
  const late = `(${today}::date - COALESCE(${alias}."dueDate", ${alias}."invoiceDate"))`;
  return `SUM(CASE WHEN ${late} <= 0 THEN ${remaining} END) AS "current",
          SUM(CASE WHEN ${late} BETWEEN 1 AND 30 THEN ${remaining} END) AS "d30",
          SUM(CASE WHEN ${late} BETWEEN 31 AND 60 THEN ${remaining} END) AS "d60",
          SUM(CASE WHEN ${late} BETWEEN 61 AND 90 THEN ${remaining} END) AS "d90",
          SUM(CASE WHEN ${late} > 90 THEN ${remaining} END) AS "older",
          SUM(${remaining}) AS "open"`;
};

/**
 * `whole`: التقرير للشركة كلها، فيُضاف رصيد الطرف كاملاً وما فيه خارج الفواتير
 * (رصيد افتتاحي باقٍ أو دفعات على الحساب لم تُوزَّع).
 */
export const agingColumns = (party: string, whole: boolean): ReportColumn[] => [
  { key: 'code', label: 'الكود', type: 'code', thermal: 'hidden' },
  { key: 'name', label: party, type: 'text', thermal: 'primary' },
  { key: 'phone', label: 'الجوال', type: 'code', thermal: 'hidden' },
  { key: 'current', label: 'لم يستحق', type: 'money' },
  { key: 'd30', label: '1–30 يوماً', type: 'money' },
  { key: 'd60', label: '31–60 يوماً', type: 'money' },
  { key: 'd90', label: '61–90 يوماً', type: 'money' },
  { key: 'older', label: 'أكثر من 90 يوماً', type: 'money' },
  { key: 'open', label: 'الفواتير المفتوحة', type: 'money' },
  ...(whole
    ? ([
        {
          key: 'other',
          label: 'افتتاحي ودفعات غير موزعة',
          type: 'money',
          thermal: 'hidden',
        },
        { key: 'balance', label: 'الرصيد', type: 'money' },
      ] as ReportColumn[])
    : []),
];

export const agingRow = (
  row: Record<string, string | null>,
  whole: boolean,
): Record<string, ReportCell> => ({
  code: row.code,
  name: row.name,
  phone: row.phone,
  current: money(row.current),
  d30: money(row.d30),
  d60: money(row.d60),
  d90: money(row.d90),
  older: money(row.older),
  open: money(row.open),
  ...(whole
    ? { other: minus(row.balance, row.open), balance: money(row.balance) }
    : {}),
});
