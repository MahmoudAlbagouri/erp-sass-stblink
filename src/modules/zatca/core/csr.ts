// src/modules/zatca/core/csr.ts
// المفتاح الخاص لوحدة الإصدار (secp256k1) وطلب شهادتها (CSR) بالحقول التي
// تحددها الهيئة في Security Features Implementation Standards، الجدول 1.
import { secp256k1 } from '@noble/curves/secp256k1';
import { sha256 } from '@noble/hashes/sha2';
import { bits, der, octets, oid, printable, seq, set, utf8String } from './der';
import { toBase64, utf8 } from './encoding';

export type ZatcaEnvironment = 'sandbox' | 'simulation' | 'production';

/** اسم قالب الشهادة لكل بيئة */
const TEMPLATE: Record<ZatcaEnvironment, string> = {
  sandbox: 'TSTZATCA-Code-Signing',
  simulation: 'PREZATCA-Code-Signing',
  production: 'ZATCA-Code-Signing',
};

export interface CsrInput {
  environment: ZatcaEnvironment;
  /** اسم الوحدة كما يظهر في بوابة فاتورة (الجهاز أو السيرفر) */
  commonName: string;
  /** الرقم التسلسلي للوحدة: 1-المزوّد|2-الإصدار|3-المعرّف */
  serialNumber: string;
  taxNumber: string;
  /** الفرع، أو الرقم المميز لعضو المجموعة الضريبية */
  organizationUnit: string;
  organizationName: string;
  /** عنوان الوحدة (يُفضَّل العنوان المختصر) */
  location: string;
  industry: string;
  /** الكاشير يوقّع المبسطة وحدها؛ السيرفر يصدر النوعين */
  simplifiedOnly?: boolean;
}

export const newPrivateKey = (): Uint8Array =>
  secp256k1.utils.randomPrivateKey();

const EC_ALGORITHM = (): Uint8Array =>
  seq(oid('1.2.840.10045.2.1'), oid('1.3.132.0.10'));

/** المفتاح العام بصيغة SubjectPublicKeyInfo (الحقل 8 في رمز QR) */
export const publicKeyDer = (privateKey: Uint8Array): Uint8Array =>
  seq(EC_ALGORITHM(), bits(secp256k1.getPublicKey(privateKey, false)));

/** توقيع ECDSA-SHA256 بصيغة DER */
export const signBytes = (
  message: Uint8Array,
  privateKey: Uint8Array,
): Uint8Array => secp256k1.sign(sha256(message), privateKey).toDERRawBytes();

/** هل وقّع صاحب الشهادة هذه البايتات؟ (التحقق مما يرفعه الجهاز) */
export function verifyBytes(
  message: Uint8Array,
  signature: Uint8Array,
  publicKeyInfo: Uint8Array,
): boolean {
  try {
    // آخر 65 بايت في SubjectPublicKeyInfo هي النقطة غير المضغوطة
    return secp256k1.verify(
      signature,
      sha256(message),
      publicKeyInfo.slice(-65),
      { lowS: false },
    );
  } catch {
    return false;
  }
}

const attribute = (id: string, value: Uint8Array): Uint8Array =>
  set(seq(oid(id), value));

/** طلب الشهادة كما ترسله الواجهة: PEM مرمَّز Base64 مرة أخرى */
export function buildCsr(input: CsrInput, privateKey: Uint8Array): string {
  const subject = seq(
    attribute('2.5.4.6', printable('SA')),
    attribute('2.5.4.11', utf8String(input.organizationUnit)),
    attribute('2.5.4.10', utf8String(input.organizationName)),
    attribute('2.5.4.3', utf8String(input.commonName)),
  );
  const unit = seq(
    attribute('2.5.4.4', utf8String(input.serialNumber)),
    attribute('0.9.2342.19200300.100.1.1', utf8String(input.taxNumber)),
    // TSCZ: ضريبية، مبسطة
    attribute('2.5.4.12', utf8String(input.simplifiedOnly ? '0100' : '1100')),
    attribute('2.5.4.26', utf8String(input.location)),
    attribute('2.5.4.15', utf8String(input.industry)),
  );
  const extensions = seq(
    seq(
      oid('1.3.6.1.4.1.311.20.2'),
      octets(printable(TEMPLATE[input.environment])),
    ),
    seq(oid('2.5.29.17'), octets(seq(der(0xa4, unit)))),
  );
  const info = seq(
    der(0x02, Uint8Array.of(0)),
    subject,
    publicKeyDer(privateKey),
    der(0xa0, seq(oid('1.2.840.113549.1.9.14'), set(extensions))),
  );
  const request = seq(
    info,
    seq(oid('1.2.840.10045.4.3.2')),
    bits(signBytes(info, privateKey)),
  );
  const body = toBase64(request)
    .match(/.{1,64}/g)!
    .join('\n');
  return toBase64(
    utf8(
      `-----BEGIN CERTIFICATE REQUEST-----\n${body}\n-----END CERTIFICATE REQUEST-----\n`,
    ),
  );
}
