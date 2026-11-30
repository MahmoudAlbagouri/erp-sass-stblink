import Decimal from 'decimal.js';
import { EOSReason } from '../entities/eos.entity';
import { eosAmountOf, serviceYearsBetween } from './eos-calculator';

const years = (n: number) => new Decimal(n);
const amount = (n: number, reason: EOSReason) =>
  eosAmountOf(years(n), 6000, reason).toDecimalPlaces(2).toNumber();

describe('مكافأة نهاية الخدمة (المادتان 84 و85)', () => {
  it('نصف راتب لكل سنة من الخمس الأولى، ثم راتب كامل', () => {
    expect(amount(1, EOSReason.CONTRACT_END)).toBe(3000);
    expect(amount(5, EOSReason.CONTRACT_END)).toBe(15000);
    expect(amount(8, EOSReason.CONTRACT_END)).toBe(33000);
  });

  it('الاستقالة: لا شيء، ثلث، ثلثان، ثم كاملة', () => {
    expect(amount(1.99, EOSReason.RESIGNATION)).toBe(0);
    expect(amount(2, EOSReason.RESIGNATION)).toBe(2000);
    expect(amount(5, EOSReason.RESIGNATION)).toBe(10000);
    expect(amount(10, EOSReason.RESIGNATION)).toBe(45000);
  });

  it('المدة تقويمية لا قسمة على 365', () => {
    const at = (day: string) => new Date(`${day}T00:00:00`);
    expect(serviceYearsBetween(at('2020-02-29'), at('2025-02-28')).lt(5)).toBe(
      true,
    );
    expect(
      serviceYearsBetween(at('2020-03-01'), at('2025-03-01')).toNumber(),
    ).toBe(5);
  });
});
