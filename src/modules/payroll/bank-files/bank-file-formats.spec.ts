import Decimal from 'decimal.js';
import {
  type BankFileRow,
  buildBankFile,
  employerIssues,
  rowIssues,
  saudiBankCode,
  saudiPay,
  sifIncome,
} from './bank-file-formats';

const d = (value: number | string) => new Decimal(value);

const row = (over: Partial<BankFileRow> = {}): BankFileRow => ({
  employeeId: 'e1',
  code: 'E001',
  name: 'أحمد علي',
  nationalId: '2123456789',
  laborPersonId: '12345678901234',
  iban: 'AE070331234567890123456',
  routingCode: '803320101',
  basic: d(5000),
  housing: d(1500),
  transport: d(500),
  other: d(0),
  overtime: d(750),
  extras: d(0),
  net: d(7250),
  paidFrom: '2026-11-01',
  paidTo: '2026-11-30',
  paidDays: 30,
  unpaidLeaveDays: 0,
  ...over,
});

const employer = {
  employerId: '445776',
  routingCode: '803320101',
  reference: null,
};
// 25 نوفمبر 2026 الساعة 11:30 في دبي (07:30 UTC)
const createdAt = new Date('2026-11-25T07:30:15Z');

describe('bank file formats', () => {
  it('UAE SIF: an EDR per employee, the SCR totals them, CRLF and the employer-time name', () => {
    const file = buildBankFile('uae_sif', {
      employer,
      rows: [row(), row({ employeeId: 'e2', overtime: d(0), net: d(1700.5) })],
      month: 11,
      year: 2026,
      createdAt,
      zone: 'Asia/Dubai',
    });
    expect(file.fileName).toBe('0000000445776261125113015.SIF');
    expect(file.content.split('\r\n')).toEqual([
      'EDR,12345678901234,803320101,AE070331234567890123456,2026-11-01,2026-11-30,30,6500.00,750.00,0',
      'EDR,12345678901234,803320101,AE070331234567890123456,2026-11-01,2026-11-30,30,1700.50,0.00,0',
      'SCR,0000000445776,803320101,2026-11-25,1130,112026,2,8950.50,AED,',
      '',
    ]);
    expect(file.total.toNumber()).toBe(8950.5);
  });

  it('SIF income: variable never exceeds the net, fixed takes the rest', () => {
    expect(sifIncome(row({ overtime: d(900), net: d(600) }))).toEqual({
      fixed: d(0),
      variable: d(600),
    });
    expect(
      sifIncome(row({ extras: d(-100), overtime: d(50) })).variable,
    ).toEqual(d(0));
  });

  it('Saudi WPS: ID, bank code from the IBAN, and pay that adds up to the net', () => {
    const saudi = row({
      iban: 'SA0380000000608010167519',
      basic: d(6000),
      housing: d(1500),
      transport: d(500),
      overtime: d(0),
      net: d(7350),
    });
    expect(saudiBankCode(saudi.iban)).toBe('80');
    expect(saudiPay(saudi)).toEqual({ other: d(500), deductions: d(650) });
    const file = buildBankFile('sa_wps', {
      employer,
      rows: [saudi],
      month: 11,
      year: 2026,
      createdAt,
      zone: 'Asia/Riyadh',
    });
    expect(file.fileName).toBe('WPS_202611.csv');
    expect(file.content.split('\r\n')[1]).toBe(
      '2123456789,أحمد علي,80,SA0380000000608010167519,6000.00,1500.00,500.00,650.00,7350.00',
    );
  });

  it('generic CSV opens in Excel (BOM) and quotes names with commas', () => {
    const file = buildBankFile('csv', {
      employer,
      rows: [row({ name: 'علي, محمد' })],
      month: 1,
      year: 2027,
      createdAt,
      zone: 'Asia/Riyadh',
    });
    expect(file.content.startsWith('\uFEFF')).toBe(true);
    expect(file.content).toContain('"علي, محمد"');
    expect(file.fileName).toBe('salaries_2027-01.csv');
  });

  it('says what is missing, per format', () => {
    expect(
      employerIssues('uae_sif', { ...employer, routingCode: '12' }),
    ).toHaveLength(1);
    expect(
      employerIssues('sa_wps', {
        employerId: null,
        routingCode: null,
        reference: null,
      }),
    ).toEqual([]);
    expect(
      rowIssues('uae_sif', row({ laborPersonId: null, routingCode: null })),
    ).toHaveLength(2);
    expect(rowIssues('sa_wps', row())).toEqual(['آيبان سعودي صحيح (24 خانة)']);
    expect(
      rowIssues(
        'sa_wps',
        row({ iban: 'SA0380000000608010167519', nationalId: '123' }),
      ),
    ).toEqual(['رقم الهوية أو الإقامة (10 أرقام)']);
    expect(rowIssues('csv', row({ iban: null }))).toEqual(['الآيبان']);
  });
});
