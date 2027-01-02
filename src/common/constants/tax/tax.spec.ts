import { existsSync, readFileSync } from 'fs';
import { join } from 'path';
import { COUNTRIES } from '../countries';
import {
  isValidTaxNumber,
  normalizeTaxNumber,
} from '../../utils/tax-number.util';
import {
  getTaxProfile,
  isEInvoicingOpen,
  rateOn,
  setCountryOverrides,
  TAX_NUMBER_MAX,
  taxViewOf,
  vatRateOf,
} from './index';

describe('country tax profiles', () => {
  afterEach(() => setCountryOverrides(new Map()));

  it('covers every country, and today’s rate matches the country list', () => {
    for (const country of COUNTRIES) {
      const profile = getTaxProfile(country.code);
      expect(profile.code).toBe(country.code);
      expect(vatRateOf(country.code)).toBe(country.vatRate);
      expect(profile.taxNumber.maxLength).toBeLessThanOrEqual(TAX_NUMBER_MAX);
      expect(profile.weeklyOffDays.length).toBeGreaterThan(0);
    }
  });

  it('links only Saudi Arabia to ZATCA', () => {
    const linked = COUNTRIES.filter((c) => getTaxProfile(c.code).eInvoicing);
    expect(linked.map((c) => c.code)).toEqual(['SA']);
    expect(isEInvoicingOpen('SA')).toBe(true);
    expect(isEInvoicingOpen('EG')).toBe(false);
  });

  it('reads the rate that was in force on a day', () => {
    expect(vatRateOf('SA', '2017-12-31')).toBe(0);
    expect(vatRateOf('SA', '2020-06-30')).toBe(5);
    expect(vatRateOf('SA', '2020-07-01')).toBe(15);
    expect(vatRateOf('BH', '2021-12-31')).toBe(5);
    expect(vatRateOf('BH', '2022-01-01')).toBe(10);
    expect(rateOn([], '2026-01-01')).toBe(0);
  });

  it.each([
    ['EG', '123456789', true],
    ['EG', '123-456-789', true],
    ['EG', '١٢٣٤٥٦٧٨٩', true],
    ['EG', '300000000000003', false],
    ['SA', '300000000000003', true],
    ['SA', '123456789', false],
    ['AE', '100000000000003', true],
    ['OM', 'OM1100000000', true],
    ['TN', '1234567A/A/M/000', true],
    ['MA', 'رقم', false],
  ])('%s tax number %s → %s', (code, raw, valid) => {
    const rule = getTaxProfile(code).taxNumber;
    expect(isValidTaxNumber(normalizeTaxNumber(raw, rule), rule)).toBe(valid);
  });

  it('applies the platform owner’s changes over the defaults', () => {
    setCountryOverrides(
      new Map([
        [
          'EG',
          {
            isOpen: true,
            eInvoicingOpen: true,
            vatRates: [
              { from: '2000-01-01', rate: 14 },
              { from: '2026-01-01', rate: 15 },
            ],
            weeklyOffDays: [5, 6],
          },
        ],
        ['SA', { isOpen: true, eInvoicingOpen: false }],
      ]),
    );
    expect(vatRateOf('EG', '2025-12-31')).toBe(14);
    expect(vatRateOf('EG', '2026-01-01')).toBe(15);
    expect(getTaxProfile('EG').weeklyOffDays).toEqual([5, 6]);
    // ما لم يُعدَّل يبقى على أصله
    expect(getTaxProfile('EG').taxNumber.minLength).toBe(9);
    // الربط أُغلق للجديد، والرمز على الفاتورة باقٍ
    expect(taxViewOf('SA')).toMatchObject({
      eInvoicing: 'zatca',
      eInvoicingOpen: false,
    });
  });

  // الويب يحمل نسخة من قائمة الدول لصفحة التسجيل والهاتف: لا تختلف عن السيرفر
  const web = join(
    __dirname,
    '../../../../../../fornt-end/stb-erp/app/utils/countries.ts',
  );
  (existsSync(web) ? it : it.skip)('web copy lists the same countries', () => {
    const source = readFileSync(web, 'utf8');
    const rows = [
      ...source.matchAll(
        /country\("(\w\w)", "([^"]+)", "(\d+)", "(\w{3})", "([^"]+)", "([^"]+)", (\d), "([^"]+)", \[(\d+), (\d+)\]\)/g,
      ),
    ].map((m) => m.slice(1));
    expect(rows).toEqual(
      COUNTRIES.map((c) => [
        c.code,
        c.nameAr,
        c.dialCode,
        c.currency,
        c.currencySymbol,
        c.currencyNameAr,
        String(c.currencyDecimals),
        c.timezone,
        String(c.phoneLength[0]),
        String(c.phoneLength[1]),
      ]),
    );
  });
});
