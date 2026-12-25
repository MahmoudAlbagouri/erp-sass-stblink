// src/modules/hr-letters/letter-content.ts
// نص خطابات الموارد البشرية: دوال نقية من «حقائق» محفوظة يوم الإصدار إلى مستند
// تطبعه الواجهة (نفس أقسام PrintDoc: نص، حقول، توقيعات). الخطاب الصادر يُرسم من
// حقائقه المحفوظة لا من بيانات اليوم: تغيّر الراتب بعده لا يغيّره.

export const LETTER_TYPES = [
  'salary_certificate',
  'employment_certificate',
  'experience_certificate',
  'warning',
] as const;
export type LetterType = (typeof LETTER_TYPES)[number];

export const LETTER_TYPE_LABELS: Record<LetterType, string> = {
  salary_certificate: 'تعريف بالراتب',
  employment_certificate: 'خطاب تعريف',
  experience_certificate: 'شهادة خبرة',
  warning: 'إنذار',
};

export const WARNING_REASONS = [
  'lateness',
  'absence',
  'misconduct',
  'performance',
  'policy_violation',
  'safety',
  'other',
] as const;
export type WarningReason = (typeof WARNING_REASONS)[number];

/** نص السبب داخل الإنذار */
export const WARNING_REASON_TEXT: Record<WarningReason, string> = {
  lateness: 'التأخر المتكرر عن مواعيد العمل',
  absence: 'الغياب عن العمل دون إذن أو عذر مقبول',
  misconduct: 'مخالفة قواعد السلوك في العمل',
  performance: 'تدني مستوى الأداء عن المطلوب',
  policy_violation: 'مخالفة تعليمات العمل ولوائحه',
  safety: 'مخالفة تعليمات السلامة',
  other: 'مخالفة موضحة أدناه',
};

export const WARNING_LEVELS = ['first', 'second', 'final'] as const;
export type WarningLevel = (typeof WARNING_LEVELS)[number];

export const WARNING_LEVEL_LABELS: Record<WarningLevel, string> = {
  first: 'إنذار أول',
  second: 'إنذار ثانٍ',
  final: 'إنذار نهائي',
};

export const LETTER_CANCEL_REASONS = [
  'wrong_data',
  'duplicate',
  'withdrawn',
  'other',
] as const;
export type LetterCancelReason = (typeof LETTER_CANCEL_REASONS)[number];

export const LETTER_CANCEL_LABELS: Record<LetterCancelReason, string> = {
  wrong_data: 'بيانات خاطئة',
  duplicate: 'مكرر',
  withdrawn: 'سُحب القرار',
  other: 'سبب آخر',
};

/** ما يُحفظ يوم الإصدار ويُرسم منه الخطاب دائماً */
export interface LetterFacts {
  companyName: string;
  employeeName: string;
  employeeCode: string;
  nationalIdLabel: string;
  nationalId: string | null;
  /** «سعودي»: للمواطن وحده (الوافد لا تُحفظ جنسيته) */
  citizenship: string | null;
  jobTitle: string | null;
  departmentName: string | null;
  /** يوم الالتحاق: أول عقد، وإلا تسجيله */
  hireDate: string | null;
  /** آخر يوم عمل (منتهي الخدمة أو مجدول) */
  lastDay: string | null;
  /** ما زال على رأس العمل يوم الإصدار */
  active: boolean;
  /** الراتب الساري يوم الإصدار (تعريف بالراتب) */
  salary?: {
    basicSalary: number;
    housingAllowance: number;
    transportAllowance: number;
    otherAllowances: number;
    total: number;
  } | null;
  warning?: {
    reason: WarningReason;
    level: WarningLevel;
    incidentOn: string;
    details: string | null;
  } | null;
}

export type LetterFieldType = 'text' | 'money' | 'date' | 'code';

export interface LetterField {
  label: string;
  value: string | number | null;
  type?: LetterFieldType;
  strong?: boolean;
}

export type LetterSection =
  | { kind: 'text'; text: string; tone?: 'normal' | 'warning' }
  | { kind: 'fields'; title?: string; items: LetterField[] }
  | { kind: 'signatures'; labels: string[] };

/** الخطاب كما تطبعه الواجهة (يطابق أقسام PrintDoc) */
export interface LetterContent {
  title: string;
  number: string;
  stamp: string | null;
  meta: LetterField[];
  sections: LetterSection[];
  footer: string | null;
}

export interface LetterHead {
  type: LetterType;
  number: string;
  issuedOn: string;
  addressee: string | null;
  cancelled: boolean;
}

const slashDay = (day: string | null) => (day ? day.replace(/-/g, '/') : '—');

const DEFAULT_ADDRESSEE = 'إلى من يهمه الأمر';

/** بيانات الموظف المشتركة بين الخطابات */
function identity(facts: LetterFacts, withDates: boolean): LetterField[] {
  return [
    { label: 'الاسم', value: facts.employeeName },
    { label: 'الرقم الوظيفي', value: facts.employeeCode, type: 'code' },
    ...(facts.nationalId
      ? [
          {
            label: facts.nationalIdLabel,
            value: facts.nationalId,
            type: 'code' as const,
          },
        ]
      : []),
    ...(facts.citizenship
      ? [{ label: 'الجنسية', value: facts.citizenship }]
      : []),
    { label: 'المسمى الوظيفي', value: facts.jobTitle ?? '—' },
    ...(facts.departmentName
      ? [{ label: 'القسم', value: facts.departmentName }]
      : []),
    ...(withDates
      ? [
          {
            label: 'تاريخ الالتحاق',
            value: facts.hireDate,
            type: 'date' as const,
          },
        ]
      : []),
  ];
}

export function renderLetter(
  head: LetterHead,
  facts: LetterFacts,
): LetterContent {
  const addressee =
    head.type === 'warning'
      ? `إلى الموظف: ${facts.employeeName}`
      : head.addressee?.trim() || DEFAULT_ADDRESSEE;
  const meta: LetterField[] = [
    { label: 'التاريخ', value: head.issuedOn, type: 'date' },
    { label: 'الموجّه إليه', value: addressee },
  ];
  const disclaimer =
    'وقد أُعطي هذا الخطاب بناءً على طلبه، دون أدنى مسؤولية على الشركة تجاه الغير.';
  const sections: LetterSection[] = [];
  let title: string = LETTER_TYPE_LABELS[head.type];

  switch (head.type) {
    case 'salary_certificate':
    case 'employment_certificate': {
      sections.push({
        kind: 'text',
        text: facts.active
          ? `تشهد ${facts.companyName} بأن الموظف المبينة بياناته أدناه يعمل لديها منذ ${slashDay(facts.hireDate)}، ولا يزال على رأس العمل حتى تاريخه.`
          : `تشهد ${facts.companyName} بأن الموظف المبينة بياناته أدناه عمل لديها من ${slashDay(facts.hireDate)} حتى ${slashDay(facts.lastDay)}.`,
      });
      sections.push({ kind: 'fields', items: identity(facts, true) });
      if (head.type === 'salary_certificate' && facts.salary) {
        const s = facts.salary;
        sections.push({
          kind: 'fields',
          title: 'الراتب الشهري',
          items: [
            { label: 'الراتب الأساسي', value: s.basicSalary, type: 'money' },
            ...(s.housingAllowance
              ? [
                  {
                    label: 'بدل السكن',
                    value: s.housingAllowance,
                    type: 'money' as const,
                  },
                ]
              : []),
            ...(s.transportAllowance
              ? [
                  {
                    label: 'بدل النقل',
                    value: s.transportAllowance,
                    type: 'money' as const,
                  },
                ]
              : []),
            ...(s.otherAllowances
              ? [
                  {
                    label: 'بدلات أخرى',
                    value: s.otherAllowances,
                    type: 'money' as const,
                  },
                ]
              : []),
            {
              label: 'إجمالي الراتب الشهري',
              value: s.total,
              type: 'money',
              strong: true,
            },
          ],
        });
      }
      sections.push({ kind: 'text', text: disclaimer });
      sections.push({
        kind: 'signatures',
        labels: ['إدارة الموارد البشرية', 'الختم'],
      });
      break;
    }
    case 'experience_certificate': {
      sections.push({
        kind: 'text',
        text: facts.active
          ? `تشهد ${facts.companyName} بأن الموظف المبينة بياناته أدناه يعمل لديها منذ ${slashDay(facts.hireDate)} وحتى تاريخه، بوظيفة ${facts.jobTitle ?? '—'}.`
          : `تشهد ${facts.companyName} بأن الموظف المبينة بياناته أدناه عمل لديها في الفترة من ${slashDay(facts.hireDate)} إلى ${slashDay(facts.lastDay)}، بوظيفة ${facts.jobTitle ?? '—'}.`,
      });
      sections.push({ kind: 'fields', items: identity(facts, false) });
      sections.push({
        kind: 'text',
        text: 'وقد أُعطيت له هذه الشهادة بناءً على طلبه، دون أدنى مسؤولية على الشركة تجاه الغير.',
      });
      sections.push({
        kind: 'signatures',
        labels: ['إدارة الموارد البشرية', 'الختم'],
      });
      break;
    }
    case 'warning': {
      const w = facts.warning!;
      title = WARNING_LEVEL_LABELS[w.level];
      sections.push({ kind: 'fields', items: identity(facts, false) });
      sections.push({
        kind: 'text',
        text: `نحيطكم علماً بأنه ثبت بتاريخ ${slashDay(w.incidentOn)} ${WARNING_REASON_TEXT[w.reason]}.`,
      });
      if (w.details) sections.push({ kind: 'text', text: w.details });
      sections.push({
        kind: 'text',
        tone: w.level === 'final' ? 'warning' : 'normal',
        text:
          w.level === 'final'
            ? 'وهذا إنذار نهائي: نلفت انتباهكم إلى أن تكرار المخالفة يعرّضكم لما تقرره لائحة تنظيم العمل ونظام العمل من جزاءات.'
            : 'ونلفت انتباهكم إلى ضرورة الالتزام بأنظمة العمل وتعليماته، وأن تكرار المخالفة يعرّضكم لما تقرره لائحة تنظيم العمل.',
      });
      sections.push({
        kind: 'signatures',
        labels: ['إدارة الموارد البشرية', 'توقيع الموظف بالاستلام'],
      });
      break;
    }
  }

  return {
    title,
    number: head.number,
    stamp: head.cancelled ? 'ملغى' : null,
    meta,
    sections,
    footer: `رقم الخطاب ${head.number} — يُتحقق من صحته لدى الشركة.`,
  };
}
