import { COUNTRIES } from '../countries';
import {
  cohortOf,
  findLabor,
  getLabor,
  nationalityLabels,
  residencyNoun,
} from '.';

describe('قوانين العمل حسب الدولة', () => {
  it('لكل دولة مدعومة قانون عملها', () => {
    const missing = COUNTRIES.filter((c) => !findLabor(c.code)).map(
      (c) => c.code,
    );
    expect(missing).toEqual([]);
  });

  describe.each(COUNTRIES.map((c) => c.code))('%s', (code) => {
    const labor = getLabor(code);
    const cohorts = [
      ...(labor.insurance?.citizen ?? []),
      ...(labor.insurance?.expat ?? []),
    ];

    it('نسب مرتبة بتواريخها، ومعقولة، وأدناها لا يتجاوز أقصاها', () => {
      for (const branch of cohorts.flatMap((c) => c.branches)) {
        const months = branch.rates.map((r) => r.from);
        expect(months.length).toBeGreaterThan(0);
        expect([...months].sort()).toEqual(months);
        expect(new Set(months).size).toBe(months.length);
        for (const rate of branch.rates) {
          expect(rate.from).toMatch(/^\d{4}-(0[1-9]|1[0-2])$/);
          expect(rate.employee).toBeGreaterThanOrEqual(0);
          expect(rate.employee).toBeLessThanOrEqual(20);
          expect(rate.employer).toBeGreaterThanOrEqual(0);
          expect(rate.employer).toBeLessThanOrEqual(30);
          if (rate.floor !== undefined && rate.ceiling !== undefined) {
            expect(rate.floor).toBeLessThan(rate.ceiling);
          }
        }
      }
    });

    it('مفاتيح الأنظمة والفروع لا تتكرر', () => {
      for (const group of ['citizen', 'expat'] as const) {
        const list = labor.insurance?.[group] ?? [];
        expect(new Set(list.map((c) => c.key)).size).toBe(list.length);
        for (const cohort of list) {
          expect(new Set(cohort.branches.map((b) => b.key)).size).toBe(
            cohort.branches.length,
          );
          expect(cohort.key.length).toBeLessThanOrEqual(20);
        }
      }
    });

    it('شرائح نهاية الخدمة متصاعدة وآخرها مفتوحة', () => {
      const { eos } = labor;
      if (!eos) return;
      const all = [
        eos.tiers,
        ...Object.values(eos.byReason ?? {}).map((r) => r.tiers),
      ];
      for (const tiers of all) {
        expect(tiers.at(-1)!.toYears).toBeUndefined();
        const ends = tiers.slice(0, -1).map((t) => t.toYears!);
        expect([...ends].sort((a, b) => a - b)).toEqual(ends);
      }
      if (eos.resignation) {
        expect(eos.resignation.at(-1)!.belowYears).toBeUndefined();
      }
    });

    it('مسميات وإجازة وإضافي', () => {
      expect(nationalityLabels(labor).saudi).toBe(labor.citizen);
      expect(labor.annualLeave.days).toBeGreaterThanOrEqual(10);
      expect(labor.overtimePercent).toBeGreaterThanOrEqual(125);
    });
  });

  it('دولة غير معروفة تأخذ الافتراضية كبقية إعداداتها', () => {
    expect(getLabor('ZZ').code).toBe('SA');
    expect(getLabor(null).code).toBe('SA');
  });

  it.each([
    ['SA', 'إقامتك تنتهي', 'إقامة أحمد انتهت'],
    ['OM', 'بطاقة إقامتك تنتهي', 'بطاقة إقامة أحمد انتهت'],
    ['EG', 'تصريح عملك ينتهي', 'تصريح عمل أحمد انتهى'],
    ['LB', 'إجازة عملك تنتهي', 'إجازة عمل أحمد انتهت'],
    ['DZ', 'رخصة عملك تنتهي', 'رخصة عمل أحمد انتهت'],
  ])('وثيقة الوافد في جملة: %s', (code, own, other) => {
    const noun = residencyNoun(getLabor(code));
    expect(`${noun.own} ${noun.verb.future}`).toBe(own);
    expect(`${noun.of('أحمد')} ${noun.verb.past}`).toBe(other);
  });

  it('النظام المختار، وإلا الافتراضي', () => {
    const scheme = getLabor('SA').insurance!;
    expect(cohortOf(scheme, 'citizen')?.key).toBe('legacy');
    expect(cohortOf(scheme, 'citizen', 'new_2024')?.key).toBe('new_2024');
    // نظام دولة سابقة لا يُعرف هنا
    expect(cohortOf(scheme, 'citizen', 'law_57_2023')?.key).toBe('legacy');
    expect(cohortOf(getLabor('KW').insurance!, 'expat')).toBeNull();
  });

  it('غير المؤكد لا يُفعَّل وحده', () => {
    const unverified = COUNTRIES.map((c) => getLabor(c.code))
      .filter((l) => l.insurance && !l.insurance.verified)
      .map((l) => l.code);
    expect(unverified.sort()).toEqual(['SD', 'SY', 'YE']);
    expect(getLabor('PS').insurance).toBeNull();
  });
});
