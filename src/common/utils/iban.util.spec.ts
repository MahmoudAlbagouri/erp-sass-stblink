import { assertBankAccount, isValidIban, normalizeIban } from './iban.util';

describe('normalizeIban', () => {
  it('removes spaces and upper-cases', () => {
    expect(normalizeIban(' sa03 8000 0000 6080 1016 7519 ')).toBe(
      'SA0380000000608010167519',
    );
  });

  it('returns null for empty values', () => {
    expect(normalizeIban('')).toBeNull();
    expect(normalizeIban('   ')).toBeNull();
    expect(normalizeIban(null)).toBeNull();
    expect(normalizeIban(undefined)).toBeNull();
  });
});

// الأمثلة الرسمية في سجل SWIFT
const OFFICIAL: [string, string][] = [
  ['SA', 'SA0380000000608010167519'],
  ['EG', 'EG380019000500000000263180002'],
  ['AE', 'AE070331234567890123456'],
  ['KW', 'KW81CBKU0000000000001234560101'],
  ['QA', 'QA58DOHB00001234567890ABCDEFG'],
  ['BH', 'BH67BMAG00001299123456'],
  ['OM', 'OM810180000001299123456'],
  ['JO', 'JO94CBJO0010000000000131000302'],
  ['IQ', 'IQ98NBIQ850123456789012'],
  ['LB', 'LB62099900000001001901229114'],
  ['YE', 'YE15CBYE0001018861234567891234'],
  ['PS', 'PS92PALS000000000400123456702'],
  ['LY', 'LY83002048000020100120361'],
  ['TN', 'TN5910006035183598478831'],
  ['SD', 'SD2129010501234001'],
];

describe('الآيبان', () => {
  it.each(OFFICIAL)('%s: المثال الرسمي مقبول', (country, iban) => {
    expect(isValidIban(iban)).toBe(true);
    expect(assertBankAccount(iban, country)).toBe(iban);
  });

  it.each(OFFICIAL)('%s: خانة واحدة خطأ تُرفض', (_country, iban) => {
    const wrong = iban.slice(0, -1) + (iban.endsWith('1') ? '2' : '1');
    expect(isValidIban(wrong)).toBe(false);
  });

  it('طول غير طول دولته، وشكل غير صحيح', () => {
    expect(isValidIban('SA038000000060801016751')).toBe(false);
    expect(isValidIban('123456789')).toBe(false);
  });
});

describe('حساب الراتب حسب دولة الشركة', () => {
  it('دول بلا آيبان تقبل رقم الحساب المحلي', () => {
    expect(assertBankAccount('0079 9900 0123 4567 8901', 'DZ')).toBe(
      '00799900012345678901',
    );
    expect(assertBankAccount('011519000001205000534921', 'MA')).toHaveLength(
      24,
    );
    expect(assertBankAccount('1234567', 'SY')).toBe('1234567');
    expect(() => assertBankAccount('12', 'MA')).toThrow('غير صالح');
  });

  it('دول الآيبان ترفض غيره، والفارغ مرفوض برسالة دولته', () => {
    expect(() => assertBankAccount('1234567890', 'SA')).toThrow(
      'رقم الآيبان غير صالح',
    );
    expect(() => assertBankAccount('', 'SA')).toThrow('رقم الآيبان مطلوب');
    expect(() => assertBankAccount(null, 'MA')).toThrow('RIB');
  });

  it('حساب الموظف في دولة أخرى مقبول', () => {
    expect(assertBankAccount('EG380019000500000000263180002', 'SA')).toMatch(
      /^EG/,
    );
  });
});
