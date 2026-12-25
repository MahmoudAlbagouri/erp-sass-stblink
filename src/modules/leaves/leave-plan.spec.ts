import {
  addMonths,
  buildPlan,
  countedDays,
  daysByYear,
  planDays,
  serviceMonths,
  serviceYearOf,
  tiersError,
  tiersQuota,
  unpaidDaysIn,
} from './leave-plan';

const SA_SICK = [
  { days: 30, percent: 100 },
  { days: 60, percent: 75 },
  { days: 30, percent: 0 },
];

describe('leave plan', () => {
  it('counts working days only when asked', () => {
    // الجمعة 2026-12-04 راحة
    const working = (day: string) => day !== '2026-12-04';
    expect(countedDays('2026-12-01', '2026-12-07')).toHaveLength(7);
    expect(countedDays('2026-12-01', '2026-12-07', working)).toHaveLength(6);
  });

  it('service years run anniversary to anniversary', () => {
    expect(serviceYearOf('2024-03-15', '2025-03-14')).toBe('s0');
    expect(serviceYearOf('2024-03-15', '2025-03-15')).toBe('s1');
    expect(serviceYearOf(null, '2026-07-01')).toBe('2026');
    expect(serviceMonths('2024-01-31', '2026-01-30')).toBe(23);
    expect(serviceMonths('2024-01-31', '2026-01-31')).toBe(24);
    expect(addMonths('2024-01-31', 1)).toBe('2024-02-29');
  });

  it('splits sick leave across the Saudi pay tiers within a year', () => {
    const days = countedDays('2026-01-01', '2026-01-10');
    // 25 يوماً مرضية قبلها في السنة: 5 بأجر كامل ثم 5 بثلاثة أرباعه
    const { segments, overQuota } = buildPlan({
      days,
      share: 1,
      tiers: SA_SICK,
      scope: 'year',
      usedBefore: () => 25,
      yearOf: () => 's0',
    });
    expect(overQuota).toBe(false);
    expect(segments).toEqual([
      { from: '2026-01-01', to: '2026-01-05', share: 1, percent: 100 },
      { from: '2026-01-06', to: '2026-01-10', share: 1, percent: 75 },
    ]);
    expect(planDays(segments).toNumber()).toBe(10);
    // ربع أجر كل يوم من الخمسة الأخيرة
    expect(unpaidDaysIn(segments, '2026-01-01', '2026-01-31').toNumber()).toBe(
      1.25,
    );
    expect(unpaidDaysIn(segments, '2026-01-08', '2026-01-31').toNumber()).toBe(
      0.75,
    );
  });

  it('beyond the last limited tier is over quota', () => {
    const { overQuota } = buildPlan({
      days: countedDays('2026-05-01', '2026-05-02'),
      share: 1,
      tiers: SA_SICK,
      scope: 'year',
      usedBefore: () => 119,
      yearOf: () => 's0',
    });
    expect(overQuota).toBe(true);
  });

  it('per-request tiers restart with every request (UAE maternity)', () => {
    const { segments } = buildPlan({
      days: countedDays('2026-01-01', '2026-03-01'),
      share: 1,
      tiers: [
        { days: 45, percent: 100 },
        { days: 15, percent: 50 },
      ],
      scope: 'request',
      usedBefore: () => 999,
      yearOf: () => 's0',
    });
    expect(segments.map((s) => s.percent)).toEqual([100, 50]);
    expect(segments[0].to).toBe('2026-02-14');
  });

  it('no tiers means full pay; a half day counts half', () => {
    const { segments } = buildPlan({
      days: ['2026-02-03'],
      share: 0.5,
      tiers: [],
      scope: 'year',
      usedBefore: () => 0,
      yearOf: () => 's0',
    });
    expect(planDays(segments).toNumber()).toBe(0.5);
    expect(unpaidDaysIn(segments, '2026-02-01', '2026-02-28').toNumber()).toBe(
      0,
    );
  });

  it('a skipped rest day breaks the segment; days are grouped per year', () => {
    const { segments } = buildPlan({
      days: ['2026-03-12', '2026-03-14', '2026-03-15'],
      share: 1,
      tiers: [{ days: null, percent: 0 }],
      scope: 'year',
      usedBefore: () => 0,
      yearOf: (day) => serviceYearOf('2025-03-15', day),
    });
    expect(segments).toHaveLength(2);
    expect(daysByYear(segments, (d) => serviceYearOf('2025-03-15', d))).toEqual(
      new Map([
        ['s0', 2],
        ['s1', 1],
      ]),
    );
  });

  it('validates tiers', () => {
    expect(tiersError(SA_SICK)).toBeNull();
    expect(
      tiersError([
        { days: null, percent: 0 },
        { days: 5, percent: 100 },
      ]),
    ).toMatch('آخر');
    expect(tiersError([{ days: 0, percent: 100 }])).toMatch('موجب');
    expect(tiersError([{ days: 3, percent: 120 }])).toMatch('100');
    expect(tiersQuota(SA_SICK)).toBe(120);
    expect(tiersQuota([{ days: null, percent: 0 }])).toBeNull();
  });
});
