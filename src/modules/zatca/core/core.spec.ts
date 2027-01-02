import { randomUUID } from 'crypto';
import { existsSync, readdirSync, readFileSync } from 'fs';
import { join } from 'path';
import { documentTotals, settleTax } from './amounts';
import { FakeCertificate } from './testing/fake-certificate';
import { zatcaGolden } from './testing/golden';
import { inspectDocument } from './inspect';
import {
  FIRST_PREVIOUS_HASH,
  signDocument,
  type ZatcaDocument,
} from './invoice';

const party = {
  name: 'مؤسسة <الأفق> & شركاه',
  taxNumber: '300000000000003',
  idScheme: 'CRN',
  idNumber: '1010101010',
  address: {
    street: 'طريق الملك',
    buildingNumber: '1234',
    district: 'العليا',
    city: 'الرياض',
    postalCode: '12345',
    country: 'SA',
  },
};

const line = (total: number, rate = 15) => {
  const subtotal = Math.round((total / (1 + rate / 100)) * 100) / 100;
  return {
    name: 'قهوة',
    quantity: 1,
    taxCategory: rate ? 'S' : 'Z',
    taxRate: rate,
    exemptionCode: rate ? null : 'VATEX-SA-35',
    exemptionReason: rate ? undefined : 'Medicines and medical equipment',
    subtotal,
    taxAmount: Math.round((total - subtotal) * 100) / 100,
    total,
  };
};

const document = (extra: Partial<ZatcaDocument> = {}): ZatcaDocument => ({
  kind: 'invoice',
  standard: false,
  uuid: randomUUID(),
  number: 'INV-000001',
  issuedAt: new Date('2026-12-20T21:30:00Z'),
  counter: 1,
  previousHash: FIRST_PREVIOUS_HASH,
  seller: party,
  buyer: null,
  pricesIncludeTax: true,
  paymentCode: '10',
  lines: settleTax([line(23), line(9.99), line(5, 0)], true),
  ...extra,
});

describe('zatca core', () => {
  describe('settleTax', () => {
    const sum = (rows: { [k: string]: unknown }[], key: string) =>
      Math.round(rows.reduce((s, r) => s + Number(r[key]) * 100, 0)) / 100;

    it('never changes what the customer paid when prices include tax', () => {
      for (let cents = 1; cents < 400; cents += 7) {
        const before = Array.from({ length: 9 }, () => line(cents / 100));
        const after = settleTax(before, true);
        expect(after.map((l) => l.total)).toEqual(before.map((l) => l.total));
        const totals = documentTotals(after);
        expect(totals.payable).toBe(sum(before, 'total'));
        // فرق لا يمكن ردّه: هللة واحدة على الأكثر، وتُكتب تقريباً
        expect(Math.abs(totals.rounding)).toBeLessThanOrEqual(0.01);
        for (const one of after) {
          expect(one.subtotal + one.taxAmount).toBeCloseTo(one.total, 6);
        }
      }
    });

    it('keeps the net and fixes the tax when prices exclude tax', () => {
      const before = Array.from({ length: 10 }, () => ({
        taxCategory: 'S',
        taxRate: 15,
        subtotal: 0.33,
        taxAmount: 0.05,
        total: 0.38,
      }));
      const after = settleTax(before, false);
      expect(sum(after, 'subtotal')).toBe(3.3);
      expect(sum(after, 'taxAmount')).toBe(0.5);
      expect(documentTotals(after).rounding).toBe(0);
    });

    it('is idempotent: a settled document is never touched again', () => {
      const once = settleTax([line(1.09), line(1.09), line(7.77)], true);
      expect(settleTax(once, true)).toEqual(once);
    });
  });

  describe('signDocument', () => {
    const signer = FakeCertificate.signer();

    it('round-trips through inspection with its own signature', () => {
      const draft = document();
      const signed = signDocument(draft, signer);
      expect(
        inspectDocument(signed.xml, signer.certificate.publicKey),
      ).toMatchObject({
        uuid: draft.uuid,
        number: 'INV-000001',
        typeCode: '388',
        standard: false,
        counter: 1,
        previousHash: FIRST_PREVIOUS_HASH,
        hash: signed.hash,
        qr: signed.qr,
        payable: 37.99,
      });
      // التاريخ بتوقيت السعودية، والرموز الخاصة لا تكسر الملف
      expect(signed.xml).toContain('<cbc:IssueDate>2026-12-21<');
      expect(signed.xml).toContain('&lt;الأفق&gt; &amp; شركاه');
    });

    it('rejects a document changed after signing, or signed by another key', () => {
      const { xml } = signDocument(document(), signer);
      const key = signer.certificate.publicKey;
      expect(
        inspectDocument(xml.replace('INV-000001', 'INV-000002'), key),
      ).toBeNull();
      expect(
        inspectDocument(xml, FakeCertificate.signer().certificate.publicKey),
      ).toBeNull();
      expect(inspectDocument('<Invoice/>', key)).toBeNull();
      expect(inspectDocument('', key)).toBeNull();
    });
  });

  // كاشير الويب يوقّع بالنواة نفسها: نسخته يجب أن تطابق (npm run zatca:sync-web)
  const web = join(
    __dirname,
    '../../../../../../fornt-end/stb-erp/app/zatca/core',
  );
  (existsSync(web) ? it : it.skip)(
    'matches the copy in the web cashier',
    () => {
      const read = (folder: string, file: string) =>
        readFileSync(join(folder, file), 'utf8').replace(/\r\n/g, '\n');
      const files = readdirSync(__dirname).filter(
        (f) => f.endsWith('.ts') && !f.endsWith('.spec.ts'),
      );
      expect(readdirSync(web).sort()).toEqual(files.sort());
      for (const file of files) {
        // السطر الأول في نسخة الويب تنبيه «لا تعدّله هنا»
        expect(read(web, file).split('\n').slice(1).join('\n')).toBe(
          read(__dirname, file),
        );
      }
    },
  );

  // تطبيق الكاشير (Dart) يقارن توقيعه بهذه العيّنات (npm run zatca:golden)
  const golden = join(
    __dirname,
    '../../../../../../mobile-developer/stb_pos/test/zatca/golden.json',
  );
  (existsSync(golden) ? it : it.skip)(
    'matches the samples the Flutter cashier is tested with',
    () => {
      expect(JSON.parse(readFileSync(golden, 'utf8'))).toEqual(
        JSON.parse(JSON.stringify(zatcaGolden())),
      );
    },
  );
});
