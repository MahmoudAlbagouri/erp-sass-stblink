import { COUNTRIES } from '../../common/constants/countries';
import { getLabor } from '../../common/constants/labor';
import {
  annualTax,
  incomeTaxOf,
  leviesOf,
  NO_YTD,
  type TaxInput,
  type TaxYearToDate,
  taxDaysIn,
  taxRateIn,
} from './income-tax.util';

const EG = getLabor('EG').incomeTax!;
const rate = taxRateIn(EG, '2026-11')!;
const yearly = (net: number) => annualTax(rate, net).toNumber();

const month = (fields: Partial<TaxInput>) =>
  incomeTaxOf(
    'EG',
    {
      category: 'main',
      month: '2026-03',
      days: 30,
      taxable: 0,
      insurance: 0,
      ...fields,
    },
    2,
  )!;

/** سنة كاملة: كل شهر بما سبقه، كما يفعل المسير */
const year = (
  months: { taxable: number; insurance?: number; days?: number }[],
  from = 1,
) => {
  let ytd: TaxYearToDate = { ...NO_YTD };
  return months.map((m, index) => {
    const calc = month({
      month: `2026-${String(from + index).padStart(2, '0')}`,
      taxable: m.taxable,
      insurance: m.insurance ?? 0,
      days: m.days ?? 30,
      ytd,
    });
    ytd = {
      days: ytd.days + calc.days,
      base: Number(ytd.base) + calc.base,
      privateInsurance: 0,
      tax: Number(ytd.tax) + calc.tax,
    };
    return calc;
  });
};
const total = (calcs: { tax: number }[]) =>
  Number(calcs.reduce((sum, c) => sum + c.tax, 0).toFixed(2));

describe('ضريبة كسب العمل — مصر (قانون 7 لسنة 2024)', () => {
  describe('الشرائح السنوية', () => {
    it.each([
      [0, 0],
      [40_000, 0],
      [55_000, 1500],
      [70_000, 3750],
      [200_000, 29_750],
      [400_000, 74_750],
      [600_000, 124_750],
    ])('صافٍ %d ← %d', (net, tax) => expect(yearly(net)).toBe(tax));

    // الأعلى دخلاً تسقط شرائحه الأدنى على كل دخله
    it.each([
      [600_010, 128_752.5],
      [700_000, 153_750],
      [700_010, 156_502.5],
      [800_000, 181_500],
      [800_010, 185_002.5],
      [900_000, 210_000],
      [900_010, 215_002.5],
      [1_000_000, 240_000],
      [1_200_000, 290_000],
      [1_200_010, 300_002.75],
      [1_397_950, 354_436.25],
    ])('صافٍ أعلى %d ← %d', (net, tax) => expect(yearly(net)).toBe(tax));
  });

  describe('الشهر', () => {
    it.each([
      // [الإجمالي، حصة التأمين، الصافي السنوي، ضريبة الشهر]
      [10_000, 1100, 86_800, 592.5],
      [18_000, 1837, 173_950, 2045],
      [20_000, 1837, 197_950, 2445],
      [2000, 297, 430, 0],
      [120_000, 1837, 1_397_950, 29_536.35],
    ])('إجمالي %d', (taxable, insurance, net, tax) => {
      const calc = month({ taxable, insurance });
      expect(calc.annualNet).toBe(net);
      expect(calc.tax).toBe(tax);
      expect(calc.exemption).toBe(20_000);
    });

    it('حد الإعفاء: 60 ألفاً سنوياً لا ضريبة عليها', () => {
      expect(month({ taxable: 5000 }).tax).toBe(0);
      expect(month({ taxable: 5100 }).tax).toBeGreaterThan(0);
    });

    it('الوعاء يُقرَّب لأقرب عشرة أقل', () => {
      // 8,950.70 × 12 − 20,000 = 87,408.40
      expect(month({ taxable: 8950.7 }).annualNet).toBe(87_400);
    });

    it('ذو الإعاقة إعفاؤه 30 ألفاً', () => {
      const calc = month({
        taxable: 10_000,
        insurance: 1100,
        category: 'disabled',
      });
      expect(calc.annualNet).toBe(76_800);
      expect(calc.tax).toBe(425.83);
    });

    it('جهة غير أصلية: 10% من الإجمالي بلا إعفاء ولا تأمينات', () => {
      const calc = month({
        taxable: 3000,
        insurance: 330,
        category: 'secondary',
      });
      expect(calc.tax).toBe(300);
      expect(calc.exemption).toBe(0);
    });

    it('معفى لا يُخصم منه', () => {
      expect(month({ taxable: 50_000, category: 'exempt' }).tax).toBe(0);
    });

    it('التأمين الخاص: 15% من الصافي أو 10 آلاف سنوياً، أيهما أقل', () => {
      // 1,500 شهرياً = 18 ألفاً ← تُقبل 10 آلاف
      expect(month({ taxable: 10_000, privateInsurance: 1500 }).annualNet).toBe(
        90_000,
      );
      // 15% من 60 ألفاً = 9 آلاف
      expect(month({ taxable: 5000, privateInsurance: 1500 }).annualNet).toBe(
        31_000,
      );
      expect(month({ taxable: 10_000, privateInsurance: 500 }).annualNet).toBe(
        94_000,
      );
    });

    it('قبل القانون أو في دولة بلا ضريبة: لا شيء', () => {
      const input = {
        category: 'main' as const,
        month: '2023-01',
        days: 30,
        taxable: 10_000,
        insurance: 0,
      };
      expect(incomeTaxOf('EG', input, 2)).toBeNull();
      expect(incomeTaxOf('SA', { ...input, month: '2026-01' }, 2)).toBeNull();
    });
  });

  describe('السنة (المجمّعة)', () => {
    it('راتب ثابت: كل شهر مثل الآخر، والمجموع ضريبة السنة', () => {
      const calcs = year(
        Array.from({ length: 12 }, () => ({
          taxable: 10_000,
          insurance: 1100,
        })),
      );
      expect(new Set(calcs.map((c) => c.tax))).toEqual(new Set([592.5]));
      expect(total(calcs)).toBe(7110);
    });

    it('زيادة الراتب في منتصف السنة: المجموع ضريبة ما تقاضاه فعلاً', () => {
      const calcs = year([
        ...Array.from({ length: 6 }, () => ({ taxable: 10_000 })),
        ...Array.from({ length: 6 }, () => ({ taxable: 15_000 })),
      ]);
      // 150 ألفاً − 20 ألفاً = 130 ألفاً
      expect(total(calcs)).toBe(yearly(130_000));
    });

    it('مكافأة في يناير: زيادتها تُستنفد من الأشهر بعدها ولا تُرد كل شهر', () => {
      const calcs = year([
        { taxable: 110_000 },
        ...Array.from({ length: 11 }, () => ({ taxable: 10_000 })),
      ]);
      expect(calcs[0].tax).toBeGreaterThan(calcs[2].tax);
      expect(calcs.every((c) => c.tax >= 0)).toBe(true);
      expect(calcs.some((c) => c.carried > 0)).toBe(true);
      expect(total(calcs)).toBe(yearly(200_000));
    });

    it('ديسمبر يرد ما زاد: راتب انخفض', () => {
      const calcs = year([
        ...Array.from({ length: 6 }, () => ({ taxable: 40_000 })),
        ...Array.from({ length: 6 }, () => ({ taxable: 1000 })),
      ]);
      expect(calcs.slice(6, 11).every((c) => c.tax === 0)).toBe(true);
      expect(calcs[11].tax).toBeLessThan(0);
      expect(total(calcs)).toBe(yearly(226_000));
    });

    it('شهر انتهاء الخدمة يسوّي السنة ولا ينتظر ديسمبر', () => {
      const ytd = {
        days: 150,
        base: 200_000,
        privateInsurance: 0,
        tax: 40_000,
      };
      const input = { month: '2026-06', taxable: 1000, ytd };
      expect(month(input).tax).toBe(0);
      expect(month(input).carried).toBeGreaterThan(0);
      const last = month({ ...input, final: true });
      expect(last.tax).toBeLessThan(0);
      expect(last.carried).toBe(0);
    });

    it('التحق في يوليو: ضريبة نصف سنة بنصف إعفائها', () => {
      const calcs = year(
        Array.from({ length: 6 }, () => ({ taxable: 10_000 })),
        7,
      );
      // 120 ألفاً سنوياً − 20 ألفاً ← نصف ضريبتها
      expect(total(calcs)).toBe(yearly(100_000) / 2);
    });

    it('التحق في منتصف شهر: أيامه فقط', () => {
      const calc = month({ taxable: 5000, days: 15 });
      // 5,000 في 15 يوماً = 120 ألفاً سنوياً
      expect(calc.annualNet).toBe(100_000);
      expect(calc.tax).toBe(Number((9750 / 24).toFixed(2)));
    });
  });

  it('أيام الشهر', () => {
    expect(taxDaysIn(3, 2026)).toBe(30);
    expect(taxDaysIn(3, 2026, '2020-01-15')).toBe(30);
    expect(taxDaysIn(3, 2026, '2026-03-01')).toBe(30);
    expect(taxDaysIn(3, 2026, '2026-03-16')).toBe(15);
    expect(taxDaysIn(3, 2026, '2026-03-31')).toBe(1);
  });

  it('صندوق الشهداء خمسة من كل عشرة آلاف', () => {
    expect(leviesOf('EG', 10_000, '2026-11', 2)).toEqual([
      {
        key: 'martyrs_fund',
        name: 'صندوق تكريم الشهداء',
        percent: 0.05,
        base: 10_000,
        amount: 5,
      },
    ]);
    expect(leviesOf('EG', 10_000, '2021-01', 2)).toEqual([]);
    expect(leviesOf('SA', 10_000, '2026-11', 2)).toEqual([]);
  });
});

describe('القوانين المكتوبة', () => {
  const taxed = COUNTRIES.map((c) => getLabor(c.code)).filter(
    (l) => l.incomeTax,
  );

  it('لا تُكتب ضريبة لدولة رواتبها بلا ضريبة', () => {
    expect(taxed.map((l) => l.code)).toEqual(['EG']);
    expect(taxed.every((l) => l.salaryTax)).toBe(true);
    const free = COUNTRIES.map((c) => getLabor(c.code))
      .filter((l) => !l.salaryTax)
      .map((l) => l.code);
    expect(free.sort()).toEqual(['AE', 'BH', 'KW', 'OM', 'QA', 'SA']);
  });

  it('شرائح متصاعدة آخرها مفتوح، وجداول متصاعدة آخرها مفتوح', () => {
    for (const labor of taxed) {
      for (const { tables } of labor.incomeTax!.rates) {
        expect(tables.at(-1)!.upTo).toBeUndefined();
        const tops = tables.slice(0, -1).map((t) => t.upTo!);
        expect([...tops].sort((a, b) => a - b)).toEqual(tops);
        for (const { slabs } of tables) {
          expect(slabs.at(-1)!.upTo).toBeUndefined();
          const rates = slabs.map((s) => s.rate);
          expect([...rates].sort((a, b) => a - b)).toEqual(rates);
        }
      }
    }
  });
});
