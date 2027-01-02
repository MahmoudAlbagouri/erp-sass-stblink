// src/modules/zatca/core/testing/fake-certificate.ts
// شهادة للاختبارات بالحقول التي نقرؤها (توقيع الجهة المصدرة غير حقيقي).
import { readCertificate } from '../certificate';
import { newPrivateKey, publicKeyDer } from '../csr';
import { bits, der, oid, seq, set, utf8String } from '../der';
import { toBase64, utf8 } from '../encoding';
import type { Signer } from '../invoice';

export const FakeCertificate = {
  /** الشهادة Base64 لمفتاح عام */
  base64(publicKey: Uint8Array, serial = 1): string {
    const algorithm = seq(oid('1.2.840.10045.4.3.2'));
    const name = seq(set(seq(oid('2.5.4.3'), utf8String('FAKE-ZATCA-CA'))));
    const info = seq(
      der(0xa0, der(0x02, Uint8Array.of(2))),
      der(0x02, Uint8Array.of(serial)),
      algorithm,
      name,
      seq(der(0x17, utf8('270101000000Z')), der(0x17, utf8('311231000000Z'))),
      name,
      publicKey,
    );
    return toBase64(seq(info, algorithm, bits(Uint8Array.of(1, 2, 3))));
  },

  signer(): Signer {
    const privateKey = newPrivateKey();
    const publicKey = publicKeyDer(privateKey);
    return {
      privateKey,
      publicKey,
      certificate: readCertificate(FakeCertificate.base64(publicKey)),
    };
  },
};
