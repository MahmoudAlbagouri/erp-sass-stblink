import {
  allocateDebt,
  allocateMonth,
  debtCapOf,
  monthsToRepay,
} from './debt-cap.util';

describe('حد خصم السلف والقروض', () => {
  it('ربع إجمالي الراتب', () => {
    expect(debtCapOf(7000, 25, 2)).toBe(1750);
    expect(debtCapOf('3333.33', 25, 2)).toBe(833.33);
    expect(debtCapOf(0, 25, 2)).toBe(0);
  });

  it('بالترتيب: الأول يأخذ ما يتسع له، والباقي يُرحَّل', () => {
    const { lines, total, deferred } = allocateDebt(
      [
        { kind: 'loan', id: 'l1', due: 1000 },
        { kind: 'advance', id: 'a1', due: 1200 },
        { kind: 'advance', id: 'a2', due: 300 },
      ],
      1750,
      2,
    );
    expect(lines).toEqual([
      { kind: 'loan', id: 'l1', amount: 1000, deferred: 0 },
      { kind: 'advance', id: 'a1', amount: 750, deferred: 450 },
      { kind: 'advance', id: 'a2', amount: 0, deferred: 300 },
    ]);
    expect({ total, deferred }).toEqual({ total: 1750, deferred: 750 });
  });

  it('ما خُصم وما رُحّل يساويان المستحق بلا فروق كسور', () => {
    const { total, deferred } = allocateDebt(
      [
        { kind: 'loan', id: 'a', due: '0.1' },
        { kind: 'loan', id: 'b', due: '0.2' },
      ],
      '0.25',
      2,
    );
    expect(total).toBe(0.25);
    expect(deferred).toBe(0.05);
  });

  it('لا حد (راتب صفر): كله يُرحَّل، والمستحق الصفري لا سطر له', () => {
    const { lines, total } = allocateDebt(
      [
        { kind: 'loan', id: 'a', due: 100 },
        { kind: 'loan', id: 'b', due: 0 },
      ],
      0,
      2,
    );
    expect(total).toBe(0);
    expect(lines).toEqual([
      { kind: 'loan', id: 'a', amount: 0, deferred: 100 },
    ]);
  });

  it('كم شهراً يلزم', () => {
    expect(monthsToRepay(6000, 600)).toBe(10);
    expect(monthsToRepay(6001, 600)).toBe(11);
    expect(monthsToRepay(6000, 0)).toBe(0);
  });
});

describe('خصم الشهر في حدود الراتب', () => {
  const dues = {
    debts: [{ kind: 'loan' as const, id: 'l1', due: 3000 }],
    deductions: [{ kind: 'deduction' as const, id: 'd1', due: 1500 }],
  };
  const month = (excess: 'defer' | 'deduct', available: number) => {
    const { debts, deductions, overLimit } = allocateMonth(
      dues,
      { cap: 2500, available, excess },
      2,
    );
    return [debts.total, debts.deferred, deductions.total, overLimit];
  };

  it('يُرحَّل ما فوق الحد، أو يُخصم كاملاً ويُحفظ كم زاد', () => {
    expect(month('defer', 9000)).toEqual([2500, 500, 1500, 0]);
    expect(month('deduct', 9000)).toEqual([3000, 0, 1500, 500]);
  });

  it('لا يُخصم فوق المتاح في الحالتين', () => {
    expect(month('defer', 2000)).toEqual([2000, 1000, 0, 0]);
    expect(month('deduct', 2700)).toEqual([2700, 300, 0, 200]);
    expect(month('deduct', 3400)).toEqual([3000, 0, 400, 500]);
    expect(month('deduct', -50)).toEqual([0, 3000, 0, 0]);
  });
});
