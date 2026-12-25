// src/modules/payroll/bank-files/bank-file-formats.ts
// صيغ ملفات رواتب البنوك: دوال نقية تأخذ صفوف المسير وتعيد نص الملف.
//
// - uae_sif: ملف معلومات الرواتب لنظام حماية الأجور الإماراتي (SIF): سطر EDR لكل
//   موظف وسطر SCR في الآخر، مفصولة بفواصل، أسطر CRLF، بلا ترويسة. التخطيط من أدلة
//   البنوك المنشورة (لم يُقرأ الدليل الرسمي للوزارة): يُراجع مع وكيل حماية الأجور.
// - sa_wps: ملف حماية الأجور السعودي (مُدد): هوية الموظف وآيبانه وأجره مفصّلاً.
//   الأعمدة المتفق عليها في الأدلة المنشورة؛ قالب مُدد الرسمي خلف تسجيل الدخول ولم
//   يُطابَق بعد.
// - csv: كشف عام لأي بنك (ترويسة عربية، UTF-8 بعلامة BOM ليفتحه Excel).
import Decimal from 'decimal.js';
import { DateTime } from 'luxon';
import { isValidIban } from '../../../common/utils/iban.util';

export const BANK_FILE_FORMATS = ['uae_sif', 'sa_wps', 'csv'] as const;
export type BankFileFormat = (typeof BANK_FILE_FORMATS)[number];

export const BANK_FILE_LABELS: Record<BankFileFormat, string> = {
  uae_sif: 'حماية الأجور — الإمارات (SIF)',
  sa_wps: 'حماية الأجور — السعودية (مُدد)',
  csv: 'كشف بنكي عام (CSV)',
};

/** موظف في ملف البنك: بنده في المسير وحسابه البنكي اليوم */
export interface BankFileRow {
  employeeId: string;
  code: string;
  name: string;
  /** هوية وطنية أو إقامة */
  nationalId: string | null;
  /** الرقم الشخصي في وزارة الموارد البشرية (الإمارات، 14 رقماً) */
  laborPersonId: string | null;
  iban: string | null;
  /** رمز توجيه بنك الموظف أو وكيله (الإمارات، 9 أرقام) */
  routingCode: string | null;
  basic: Decimal;
  housing: Decimal;
  transport: Decimal;
  other: Decimal;
  overtime: Decimal;
  /** المكافآت والتسويات ونهاية الخدمة بعد ما صُرف منها مسبقاً */
  extras: Decimal;
  net: Decimal;
  paidFrom: string;
  paidTo: string;
  paidDays: number;
  /** أيام الإجازة بدون راتب في الفترة */
  unpaidLeaveDays: number;
}

/** المنشأة كما تعرّفها حماية الأجور */
export interface BankFileEmployer {
  /** رقم المنشأة (الإمارات: 13 رقماً من الوزارة) */
  employerId: string | null;
  /** رمز توجيه بنك المنشأة (9 أرقام) */
  routingCode: string | null;
  /** مرجع المنشأة (اختياري، 35 حرفاً) */
  reference: string | null;
}

export interface BankFileInput {
  employer: BankFileEmployer;
  rows: BankFileRow[];
  month: number;
  year: number;
  /** وقت الإنشاء ومنطقة الشركة: منهما تاريخ الملف ووقته واسمه */
  createdAt: Date;
  zone: string;
}

export interface BuiltBankFile {
  fileName: string;
  content: string;
  contentType: string;
  count: number;
  total: Decimal;
}

const CRLF = '\r\n';
const money = (value: Decimal) => value.toFixed(2);
const digits = (value: string | null | undefined) =>
  (value ?? '').replace(/\s+/g, '');
const padded = (value: string | null, length: number) =>
  digits(value).padStart(length, '0');

/** ثابت الأجر ومتغيّره في SIF: المتغير الإضافي والإضافات، ومجموعهما الصافي */
export function sifIncome(row: BankFileRow): {
  fixed: Decimal;
  variable: Decimal;
} {
  const variable = Decimal.min(
    Decimal.max(row.overtime.plus(row.extras), 0),
    Decimal.max(row.net, 0),
  );
  return { fixed: row.net.minus(variable), variable };
}

/** الأجر في ملف السعودية: الأساسي والسكن وما سواهما، والخصومات حتى الصافي */
export function saudiPay(row: BankFileRow): {
  other: Decimal;
  deductions: Decimal;
} {
  let other = row.transport.plus(row.other).plus(row.overtime).plus(row.extras);
  let deductions = row.basic.plus(row.housing).plus(other).minus(row.net);
  if (deductions.isNegative()) {
    // صافٍ فوق المفصَّل (تقريب): الفرق في «أخرى» حتى يتطابق المجموع
    other = other.minus(deductions);
    deductions = new Decimal(0);
  }
  return { other, deductions };
}

/** رمز البنك السعودي من الآيبان (الخانتان بعد رقمي التحقق) */
export const saudiBankCode = (iban: string | null) =>
  iban && iban.startsWith('SA') ? iban.slice(4, 6) : '';

/** ما ينقص المنشأة لتصدر هذه الصيغة */
export function employerIssues(
  format: BankFileFormat,
  employer: BankFileEmployer,
): string[] {
  if (format !== 'uae_sif') return [];
  const issues: string[] = [];
  if (!/^\d{1,13}$/.test(digits(employer.employerId))) {
    issues.push(
      'رقم المنشأة في وزارة الموارد البشرية (حتى 13 رقماً) — من إعدادات الموارد البشرية',
    );
  }
  if (!/^\d{9}$/.test(digits(employer.routingCode))) {
    issues.push('رمز توجيه بنك المنشأة (9 أرقام) — من إعدادات الموارد البشرية');
  }
  return issues;
}

/** ما ينقص الموظف ليدخل الملف بهذه الصيغة */
export function rowIssues(format: BankFileFormat, row: BankFileRow): string[] {
  const issues: string[] = [];
  const iban = row.iban ?? '';
  if (format === 'uae_sif') {
    if (!/^\d{1,14}$/.test(digits(row.laborPersonId))) {
      issues.push('الرقم الشخصي في الوزارة (14 رقماً)');
    }
    if (!/^\d{9}$/.test(digits(row.routingCode))) {
      issues.push('رمز توجيه بنكه (9 أرقام)');
    }
    // حساب الموظف: آيبان إماراتي، أو رقم بطاقة الرواتب عند الوكيل
    if (
      !iban ||
      iban.length > 23 ||
      (iban.startsWith('AE') && !isValidIban(iban))
    ) {
      issues.push('آيبان إماراتي صحيح أو رقم بطاقة الرواتب');
    }
  } else if (format === 'sa_wps') {
    if (!/^[12]\d{9}$/.test(digits(row.nationalId))) {
      issues.push('رقم الهوية أو الإقامة (10 أرقام)');
    }
    if (!iban.startsWith('SA') || !isValidIban(iban)) {
      issues.push('آيبان سعودي صحيح (24 خانة)');
    }
  } else if (!iban) {
    issues.push('الآيبان');
  }
  return issues;
}

const csvCell = (value: string | number) => {
  const text = String(value);
  return /[",\r\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
};
const csvLine = (cells: (string | number)[]) => cells.map(csvCell).join(',');

function buildSif(input: BankFileInput): BuiltBankFile {
  const { employer, rows } = input;
  const at = DateTime.fromJSDate(input.createdAt, { zone: input.zone });
  const employerId = padded(employer.employerId, 13);
  const total = rows.reduce((sum, row) => sum.plus(row.net), new Decimal(0));
  const lines = rows.map((row) => {
    const { fixed, variable } = sifIncome(row);
    return [
      'EDR',
      padded(row.laborPersonId, 14),
      digits(row.routingCode),
      row.iban ?? '',
      row.paidFrom,
      row.paidTo,
      row.paidDays,
      money(fixed),
      money(variable),
      row.unpaidLeaveDays,
    ].join(',');
  });
  lines.push(
    [
      'SCR',
      employerId,
      digits(employer.routingCode),
      at.toFormat('yyyy-MM-dd'),
      at.toFormat('HHmm'),
      `${String(input.month).padStart(2, '0')}${input.year}`,
      rows.length,
      money(total),
      'AED',
      (employer.reference ?? '').replace(/,/g, ' ').slice(0, 35),
    ].join(','),
  );
  return {
    fileName: `${employerId}${at.toFormat('yyMMddHHmmss')}.SIF`,
    content: lines.join(CRLF) + CRLF,
    contentType: 'text/plain; charset=utf-8',
    count: rows.length,
    total,
  };
}

function buildSaudi(input: BankFileInput): BuiltBankFile {
  const total = input.rows.reduce(
    (sum, row) => sum.plus(row.net),
    new Decimal(0),
  );
  const lines = [
    csvLine([
      'Employee ID',
      'Employee Name',
      'Bank Code',
      'IBAN',
      'Basic Salary',
      'Housing Allowance',
      'Other Earnings',
      'Deductions',
      'Net Salary',
    ]),
    ...input.rows.map((row) => {
      const { other, deductions } = saudiPay(row);
      return csvLine([
        digits(row.nationalId),
        row.name,
        saudiBankCode(row.iban),
        row.iban ?? '',
        money(row.basic),
        money(row.housing),
        money(other),
        money(deductions),
        money(row.net),
      ]);
    }),
  ];
  const period = `${input.year}${String(input.month).padStart(2, '0')}`;
  return {
    fileName: `WPS_${period}.csv`,
    content: lines.join(CRLF) + CRLF,
    contentType: 'text/csv; charset=utf-8',
    count: input.rows.length,
    total,
  };
}

function buildCsv(input: BankFileInput): BuiltBankFile {
  const total = input.rows.reduce(
    (sum, row) => sum.plus(row.net),
    new Decimal(0),
  );
  const lines = [
    csvLine([
      'الرقم الوظيفي',
      'الاسم',
      'الهوية',
      'الآيبان',
      'من',
      'إلى',
      'الأيام',
      'الأساسي',
      'السكن',
      'النقل',
      'بدلات أخرى',
      'الإضافي',
      'إضافات أخرى',
      'الصافي',
    ]),
    ...input.rows.map((row) =>
      csvLine([
        row.code,
        row.name,
        digits(row.nationalId),
        row.iban ?? '',
        row.paidFrom,
        row.paidTo,
        row.paidDays,
        money(row.basic),
        money(row.housing),
        money(row.transport),
        money(row.other),
        money(row.overtime),
        money(row.extras),
        money(row.net),
      ]),
    ),
  ];
  const period = `${input.year}-${String(input.month).padStart(2, '0')}`;
  return {
    fileName: `salaries_${period}.csv`,
    content: '\uFEFF' + lines.join(CRLF) + CRLF,
    contentType: 'text/csv; charset=utf-8',
    count: input.rows.length,
    total,
  };
}

export function buildBankFile(
  format: BankFileFormat,
  input: BankFileInput,
): BuiltBankFile {
  switch (format) {
    case 'uae_sif':
      return buildSif(input);
    case 'sa_wps':
      return buildSaudi(input);
    case 'csv':
      return buildCsv(input);
  }
}
