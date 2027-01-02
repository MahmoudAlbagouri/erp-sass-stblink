// src/modules/zatca/core/testing/golden.ts
// عيّنات ثابتة تقارن بها نواة تطبيق الكاشير (Dart) نفسها بهذه النواة حرفاً
// بحرف: التوقيع حتمي (RFC 6979)، فالمدخلات نفسها تعطي المستند نفسه.
// تُكتب في stb_pos بـ `npm run zatca:golden`، ويتحقق منها core.spec.
import { settleTax } from '../amounts';
import { readCertificate } from '../certificate';
import { TAX_EXEMPTIONS } from '../codes';
import { buildCsr, publicKeyDer, type CsrInput } from '../csr';
import { toBase64 } from '../encoding';
import {
  FIRST_PREVIOUS_HASH,
  signDocument,
  type DocumentKind,
  type ZatcaLine,
  type ZatcaParty,
} from '../invoice';
import { FakeCertificate } from './fake-certificate';

const PRIVATE_KEY = Uint8Array.from({ length: 32 }, (_, i) => i * 7 + 3);
const KINDS: DocumentKind[] = ['invoice', 'credit', 'debit'];
const SELLER: ZatcaParty = {
  name: 'مؤسسة "الريف" & أبناؤه',
  taxNumber: '300000000000003',
  idScheme: 'CRN',
  idNumber: '1010010000',
  address: {
    street: 'طريق الملك فهد',
    buildingNumber: '1234',
    district: 'العليا',
    city: 'الرياض',
    postalCode: '12211',
    country: 'SA',
  },
};
const CSR: CsrInput = {
  environment: 'simulation',
  commonName: 'POS1-300000000000003',
  serialNumber: '1-STB|2-POS|3-8a6f1c1e-0d5b-4e38-9a57-1f4f9f0f7a11',
  taxNumber: '300000000000003',
  organizationUnit: 'الفرع الرئيسي',
  organizationName: 'مؤسسة الريف',
  location: 'RRRD2929',
  industry: 'تجارة',
  simplifiedOnly: true,
};

/** مولّد أرقام ثابت البذرة: العيّنات لا تتغير بين تشغيل وآخر */
function random(seed: number): (max: number) => number {
  let state = seed;
  return (max) => {
    state = (state * 48271) % 2147483647;
    return state % max;
  };
}

function randomLines(
  next: (max: number) => number,
  pricesIncludeTax: boolean,
): ZatcaLine[] {
  return Array.from({ length: 1 + next(6) }, (_, i) => {
    const exempt = next(5) === 0;
    const rate = exempt ? 0 : 15;
    const cents = 1 + next(30_000);
    const tax = pricesIncludeTax
      ? cents - Math.round((cents * 100) / (100 + rate))
      : Math.round((cents * rate) / 100);
    const net = pricesIncludeTax ? cents - tax : cents;
    return {
      name: ['ماء', 'شاي  <أخضر> & نعناع', 'لـ', 'Coffee 250g'][next(4)] + i,
      quantity: [1, 3, 0.125, 2.5, 7][next(5)],
      discount: next(3) === 0 ? next(500) / 100 : 0,
      taxCategory: exempt ? 'Z' : 'S',
      taxRate: rate,
      exemptionCode: exempt ? 'VATEX-SA-35' : null,
      exemptionReason: exempt ? TAX_EXEMPTIONS['VATEX-SA-35'].en : null,
      subtotal: net / 100,
      taxAmount: tax / 100,
      total: (net + tax) / 100,
    };
  });
}

export function zatcaGolden() {
  const next = random(20270102);
  const publicKey = publicKeyDer(PRIVATE_KEY);
  const certificate = FakeCertificate.base64(publicKey, 77);
  const signer = {
    privateKey: PRIVATE_KEY,
    publicKey,
    certificate: readCertificate(certificate),
  };
  const signedAt = '2027-01-02T21:30:05.000Z';
  let previousHash = FIRST_PREVIOUS_HASH;
  const documents = Array.from({ length: 24 }, (_, i) => {
    const pricesIncludeTax = i % 3 !== 2;
    const raw = randomLines(next, pricesIncludeTax);
    const lines = settleTax(raw, pricesIncludeTax);
    const kind = KINDS[i % 3];
    const note = kind !== 'invoice';
    const input = {
      kind,
      uuid: `00000000-0000-4000-8000-${String(i).padStart(12, '0')}`,
      number: `POS1-${String(i + 1).padStart(6, '0')}`,
      issuedAt: new Date(
        Date.parse('2027-01-01T20:59:58.123Z') + i * 3_601_000,
      ).toISOString(),
      counter: i + 1,
      previousHash,
      pricesIncludeTax,
      paymentCode: ['10', '48', '1'][i % 3],
      reference: note ? 'POS1-000001' : null,
      reason: note ? ['عيب <مصنعي>', null][i % 2] : null,
    };
    const signed = signDocument(
      {
        ...input,
        issuedAt: new Date(input.issuedAt),
        standard: false,
        seller: SELLER,
        buyer: null,
        lines,
      },
      signer,
      new Date(signedAt),
    );
    previousHash = signed.hash;
    return {
      input,
      raw,
      settled: lines.map(({ subtotal, taxAmount, total }) => ({
        subtotal,
        taxAmount,
        total,
      })),
      xml: signed.xml,
      hash: signed.hash,
      qr: signed.qr,
    };
  });
  return {
    privateKey: toBase64(PRIVATE_KEY),
    certificate,
    seller: SELLER,
    signedAt,
    documents,
    csr: { input: CSR, output: buildCsr(CSR, PRIVATE_KEY) },
    exemptions: Object.fromEntries(
      Object.entries(TAX_EXEMPTIONS).map(([code, { en }]) => [code, en]),
    ),
  };
}
