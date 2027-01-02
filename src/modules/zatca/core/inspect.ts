// src/modules/zatca/core/inspect.ts
// قراءة مستند موقَّع: التحقق مما وقّعه جهاز الكاشير، وقراءة رمز QR من نسخة
// الهيئة المعتمدة.
import { sha256 } from '@noble/hashes/sha2';
import { verifyBytes } from './csr';
import { fromBase64, toBase64, utf8 } from './encoding';

const QR_BLOCK =
  /<cac:AdditionalDocumentReference>\s*<cbc:ID>QR<\/cbc:ID>[\s\S]*?<\/cac:AdditionalDocumentReference>/;

const UUID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
const MAX_COUNTER = 2_147_483_647;

/** النص الذي تُحسب عليه البصمة: المستند بلا توقيعه ولا رمز QR */
const unsigned = (xml: string): string =>
  xml
    .replace(/^<\?xml[^>]*\?>\s*/, '')
    .replace(/<ext:UBLExtensions>[\s\S]*?<\/ext:UBLExtensions>/, '')
    .replace(QR_BLOCK, '')
    .replace(/<cac:Signature>[\s\S]*?<\/cac:Signature>/, '');

export interface InspectedDocument {
  uuid: string;
  number: string;
  typeCode: string;
  standard: boolean;
  counter: number;
  previousHash: string;
  hash: string;
  payable: number;
  qr: string;
}

/** يقرأ مستنداً كتبه signDocument ويتحقق من توقيعه. null = لا يصلح */
export function inspectDocument(
  xml: string,
  publicKey: Uint8Array,
): InspectedDocument | null {
  const pick = (pattern: RegExp): string => pattern.exec(xml)?.[1] ?? '';
  const digest = sha256(utf8(unsigned(xml)));
  let signature: Uint8Array;
  try {
    signature = fromBase64(
      pick(/<ds:SignatureValue>([^<]+)<\/ds:SignatureValue>/),
    );
  } catch {
    return null;
  }
  if (!verifyBytes(digest, signature, publicKey)) return null;
  const counter = Number(pick(/<cbc:ID>ICV<\/cbc:ID><cbc:UUID>(\d+)</));
  if (!Number.isInteger(counter) || counter < 1 || counter > MAX_COUNTER) {
    return null;
  }
  const uuid = pick(/<cbc:UUID>([^<]+)</);
  const qr = qrOfXml(xml);
  if (!UUID.test(uuid) || !qr) return null;
  return {
    uuid,
    number: pick(/<cbc:ProfileID>[^<]*<\/cbc:ProfileID><cbc:ID>([^<]+)</),
    typeCode: pick(/<cbc:InvoiceTypeCode[^>]*>(\d+)</),
    standard: pick(/<cbc:InvoiceTypeCode name="(\d\d)/) === '01',
    counter,
    previousHash: pick(
      /<cbc:ID>PIH<\/cbc:ID><cac:Attachment><cbc:EmbeddedDocumentBinaryObject[^>]*>([^<]+)</,
    ),
    hash: toBase64(digest),
    payable: Number(pick(/<cbc:PayableAmount[^>]*>([^<]+)</)),
    qr,
  };
}

export function qrOfXml(xml: string): string | null {
  const block = QR_BLOCK.exec(xml)?.[0];
  if (!block) return null;
  const match = /<cbc:EmbeddedDocumentBinaryObject[^>]*>\s*([^<\s]+)/.exec(
    block,
  );
  return match?.[1] ?? null;
}
