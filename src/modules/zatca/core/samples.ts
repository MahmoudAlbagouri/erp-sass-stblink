// src/modules/zatca/core/samples.ts
// مستندات الاختبار التي تطلبها الهيئة قبل إصدار شهادة الوحدة: فاتورة وإشعار
// دائن وإشعار مدين من كل نوع ستصدره.
import {
  FIRST_PREVIOUS_HASH,
  signDocument,
  type DocumentKind,
  type Signer,
  type ZatcaParty,
} from './invoice';

export interface ComplianceSample {
  uuid: string;
  hash: string;
  xml: string;
  standard: boolean;
}

export function complianceSamples(
  seller: ZatcaParty,
  signer: Signer,
  newUuid: () => string,
  simplifiedOnly: boolean,
  now: Date = new Date(),
): ComplianceSample[] {
  const kinds: DocumentKind[] = ['invoice', 'credit', 'debit'];
  let previousHash = FIRST_PREVIOUS_HASH;
  let counter = 0;
  return (simplifiedOnly ? [false] : [false, true]).flatMap((standard) =>
    kinds.map((kind) => {
      counter += 1;
      const uuid = newUuid();
      const signed = signDocument(
        {
          kind,
          standard,
          uuid,
          number: `TEST-${counter}`,
          issuedAt: now,
          counter,
          previousHash,
          seller,
          buyer: standard
            ? { ...seller, name: 'عميل اختبار', taxNumber: '399999999800003' }
            : null,
          pricesIncludeTax: true,
          paymentCode: '10',
          reference: kind === 'invoice' ? null : 'TEST-1',
          reason: kind === 'invoice' ? null : 'اختبار الربط',
          lines: [
            {
              name: 'صنف اختبار',
              quantity: 1,
              taxCategory: 'S',
              taxRate: 15,
              subtotal: 10,
              taxAmount: 1.5,
              total: 11.5,
            },
          ],
        },
        signer,
        now,
      );
      previousHash = signed.hash;
      return { uuid, hash: signed.hash, xml: signed.xml, standard };
    }),
  );
}
