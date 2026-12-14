import Decimal from 'decimal.js';
import {
  getLabor,
  type NationalityGroup,
} from '../../../common/constants/labor';
import { EOSReason } from '../entities/eos.entity';
import { type EosInput, eosOf, serviceYearsBetween } from './eos-calculator';

const { RESIGNATION, CONTRACT_END, RETIREMENT, OTHER } = EOSReason;

interface Case {
  years?: number;
  months?: number;
  reason?: EOSReason;
  group?: NationalityGroup | null;
  insured?: boolean;
  start?: string;
  /** صُرفت له نهاية خدمة عن أول كذا سنة */
  paidYears?: number;
}

/** أساسي 4000، سكن 1000، إجمالي 6000 — وافد غير مؤمَّن فُسخ عقده ما لم يُذكر */
const eos = (country: string, c: Case = {}) => {
  const start = new Date(`${c.start ?? '2010-01-01'}T00:00:00`);
  const end = new Date(start);
  end.setFullYear(end.getFullYear() + (c.years ?? 0));
  end.setMonth(end.getMonth() + (c.months ?? 0));
  const paidUntil = new Date(start);
  paidUntil.setFullYear(paidUntil.getFullYear() + (c.paidYears ?? 0));
  const input: EosInput = {
    startDate: start,
    endDate: end,
    reason: c.reason ?? EOSReason.TERMINATION,
    basicSalary: 4000,
    housingAllowance: 1000,
    totalSalary: 6000,
    group: c.group === undefined ? 'expat' : c.group,
    insured: c.insured ?? false,
    paidUntil: c.paidYears ? paidUntil : null,
  };
  const result = eosOf(getLabor(country).eos, input);
  return { ...result, value: result.amount.toDecimalPlaces(2).toNumber() };
};

const value = (country: string, c: Case = {}) => eos(country, c).value;

describe('نهاية الخدمة بقانون الدولة', () => {
  describe('السعودية (84 و85): الإجمالي، وللكل', () => {
    it('نصف شهر لكل سنة من الخمس الأولى، ثم شهر', () => {
      expect(value('SA', { years: 1 })).toBe(3000);
      expect(value('SA', { years: 5 })).toBe(15_000);
      expect(value('SA', { years: 8, group: 'citizen' })).toBe(33_000);
      expect(value('SA', { years: 8, insured: true })).toBe(33_000);
      expect(value('SA', { years: 8, group: null })).toBe(33_000);
    });

    it.each([
      [1, 0],
      [2, 2000],
      [4, 4000],
      [5, 10_000],
      [9, 26_000],
      [10, 45_000],
    ])('الاستقالة بعد %i سنوات', (years, amount) => {
      expect(value('SA', { years, reason: RESIGNATION })).toBe(amount);
    });
  });

  it('الإمارات: 21 يوماً أساسي ثم 30، سنة على الأقل، وسقف سنتين، والمواطن معاشه', () => {
    expect(value('AE', { months: 11 })).toBe(0);
    expect(value('AE', { years: 1 })).toBe(2800);
    expect(value('AE', { years: 10 })).toBe(34_000);
    expect(value('AE', { years: 10, reason: RESIGNATION })).toBe(34_000);
    expect(eos('AE', { years: 40 })).toMatchObject({
      value: 96_000,
      note: 'بلغت سقفها 24 شهراً',
    });
    expect(value('AE', { years: 10, group: 'citizen' })).toBe(0);
  });

  it('الكويت: 15 يوماً من 26 بالإجمالي ثم شهر، سقف سنة ونصف، والاستقالة', () => {
    expect(value('KW', { years: 5 })).toBe(17_307.69);
    expect(value('KW', { years: 7 })).toBe(29_307.69);
    expect(value('KW', { years: 40, group: 'citizen' })).toBe(108_000);
    const resigned = (years: number) =>
      value('KW', { years, reason: RESIGNATION });
    expect(resigned(2)).toBe(0);
    expect(resigned(4)).toBe(6923.08);
    expect(resigned(5)).toBe(11_538.46);
    expect(resigned(10)).toBe(47_307.69);
  });

  it('قطر: ثلاثة أسابيع أساسي بعد سنة', () => {
    expect(value('QA', { months: 11 })).toBe(0);
    expect(value('QA', { years: 4 })).toBe(11_200);
  });

  it('البحرين: على المنشأة ما قبل مارس 2024 وحده', () => {
    // 2020-03 حتى 2024-03 أربع سنوات: 3×½ + 1
    expect(value('BH', { start: '2020-03-01', years: 6 })).toBe(10_000);
    expect(value('BH', { start: '2025-01-01', years: 2 })).toBe(0);
  });

  it('عُمان: شهر أساسي لكل سنة، حتى نظام الادخار', () => {
    expect(value('OM', { years: 6 })).toBe(24_000);
    expect(value('OM', { years: 6, group: 'citizen' })).toBe(0);
    const late = eos('OM', { start: '2024-07-19', years: 5 });
    expect(late.countedYears.toNumber()).toBe(3);
    expect(late.value).toBe(12_000);
  });

  it.each(['JO', 'YE', 'SY', 'LB'])(
    '%s: شهر لكل سنة لغير المشمول بالضمان فقط',
    (code) => {
      expect(value(code, { years: 3 })).toBe(18_000);
      expect(value(code, { years: 3, insured: true })).toBe(0);
    },
  );

  it('العراق: أسبوعان لكل سنة', () => {
    expect(value('IQ', { years: 3 })).toBe(8400);
  });

  it('فلسطين: شهر بعد سنة، والاستقالة ثلث فثلثان فكاملة', () => {
    expect(value('PS', { months: 11 })).toBe(0);
    expect(value('PS', { years: 3, group: 'citizen' })).toBe(18_000);
    expect(value('PS', { years: 3, reason: RESIGNATION })).toBe(6000);
    expect(value('PS', { years: 6, reason: RESIGNATION })).toBe(24_000);
    expect(value('PS', { years: 10, reason: RESIGNATION })).toBe(60_000);
  });

  it('مصر: بالسبب، والمؤمَّن عليه معاشه من التأمينات', () => {
    const insured = { group: 'citizen' as const, insured: true };
    expect(value('EG', { ...insured, years: 4 })).toBe(48_000);
    const ended = { ...insured, reason: CONTRACT_END };
    expect(value('EG', { ...ended, years: 4 })).toBe(0);
    expect(value('EG', { ...ended, years: 6 })).toBe(36_000);
    for (const reason of [RESIGNATION, OTHER]) {
      expect(value('EG', { ...insured, years: 6, reason })).toBe(0);
    }
    const retired = { ...insured, years: 8, reason: RETIREMENT };
    expect(value('EG', retired)).toBe(0);
    expect(value('EG', { ...retired, insured: false })).toBe(33_000);
  });

  it('المغرب: ساعات من 191 بالفصل وحده، بعد ستة أشهر', () => {
    expect(value('MA', { months: 5 })).toBe(0);
    // 5×96 + 5×144 + 2×192 = 1584 ساعة
    expect(value('MA', { years: 12 })).toBe(49_759.16);
    expect(value('MA', { years: 12, reason: RESIGNATION })).toBe(0);
  });

  it('تونس: يوم عن كل شهر بالفصل وحده، وسقف ثلاثة أشهر', () => {
    expect(value('TN', { years: 5 })).toBe(12_000);
    expect(value('TN', { years: 20 })).toBe(18_000);
    expect(value('TN', { years: 5, reason: CONTRACT_END })).toBe(0);
  });

  it('السودان: شرائح الأساسي، وسقف 36 شهراً، والاستقالة', () => {
    expect(value('SD', { years: 2 })).toBe(0);
    expect(value('SD', { years: 10 })).toBe(40_000);
    // 10 + 5×1.5 + 1×1.75
    expect(value('SD', { years: 16 })).toBe(77_000);
    expect(value('SD', { years: 40 })).toBe(144_000);
    expect(value('SD', { years: 4, reason: RESIGNATION })).toBe(4000);
    expect(value('SD', { years: 10, reason: RESIGNATION })).toBe(20_000);
  });

  it('ليبيا: الوافد غير المشمول بالضمان', () => {
    expect(value('LY', { years: 7 })).toBe(27_000);
    expect(value('LY', { years: 7, insured: true })).toBe(0);
    expect(value('LY', { years: 7, group: 'citizen' })).toBe(0);
  });

  it('الجزائر: لا صيغة نظامية، ويُقال لماذا', () => {
    const none = eos('DZ', { years: 7 });
    expect(none.value).toBe(0);
    expect(none.note).toContain('لا يفرض');
  });

  describe('نهاية خدمة ثانية بعد التجديد', () => {
    it('عن المدة بعد الأولى، بشريحة الخدمة الكاملة', () => {
      const first = value('SA', { years: 5 });
      const second = eos('SA', { years: 8, paidYears: 5 });
      expect(first + second.value).toBe(value('SA', { years: 8 }));
      expect(second.value).toBe(18_000); // 3 أشهر كاملة لا نصفها
      expect(second.periodYears.toNumber()).toBe(3);
      expect(second.serviceYears.toNumber()).toBe(8);
      // الاستقالة بخدمته كلها (8 سنوات = الثلثان) لا بمدة العقد الجديد
      expect(value('SA', { years: 8, paidYears: 5, reason: RESIGNATION })).toBe(
        12_000,
      );
    });

    it('الشرائح تُشرح سطراً سطراً، ومجموعها أشهر الأجر', () => {
      const line = (l: ReturnType<typeof eos>['lines'][number]) => [
        l.fromYear,
        l.toYear,
        l.years.toNumber(),
        l.months.toNumber(),
      ];
      const whole = eos('SA', { years: 8, months: 6 });
      expect(whole.lines.map(line)).toEqual([
        [0, 5, 5, 2.5],
        [5, null, 3.5, 3.5],
      ]);
      expect(whole.months.toNumber()).toBe(6);
      expect(whole.period).toEqual({ years: 8, months: 6, days: 0 });
      // ثانية من سنته الرابعة: بقية الشريحة الأولى ثم الثانية
      const second = eos('SA', { years: 8, months: 6, paidYears: 4 });
      expect(second.lines.map(line)).toEqual([
        [0, 5, 1, 0.5],
        [5, null, 3.5, 3.5],
      ]);
      expect(second.period).toEqual({ years: 4, months: 6, days: 0 });
      expect(eos('SA', { years: 1, reason: RESIGNATION }).lines).toHaveLength(
        1,
      );
      expect(eos('DZ', { years: 7 }).lines).toEqual([]);
    });

    it('السقف للخدمة كلها لا لكل عقد', () => {
      const whole = eos('AE', { years: 40 });
      const second = eos('AE', { years: 40, paidYears: 10 });
      expect(value('AE', { years: 10 }) + second.value).toBeCloseTo(
        whole.value,
        1,
      );
      expect(second.note).toContain('مع ما صُرف من قبل');
      expect(eos('AE', { years: 45, paidYears: 40 }).value).toBe(0);
    });
  });

  it('المدة تقويمية لا قسمة على 365', () => {
    const at = (day: string) => new Date(`${day}T00:00:00`);
    const almost = serviceYearsBetween(at('2020-02-29'), at('2025-02-28'));
    expect(almost.lt(new Decimal(5))).toBe(true);
    const exact = serviceYearsBetween(at('2020-03-01'), at('2025-03-01'));
    expect(exact.toNumber()).toBe(5);
  });
});
