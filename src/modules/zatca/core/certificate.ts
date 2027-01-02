// src/modules/zatca/core/certificate.ts
// ما يلزم التوقيع من شهادة الهيئة (CSID): مُصدرها ورقمها وتوقيعها وصلاحيتها.
import { children, readNode, readOid } from './der';
import { fromBase64, toHex } from './encoding';

export interface CertificateInfo {
  /** الشهادة Base64 بلا ترويسة PEM */
  base64: string;
  issuer: string;
  /** رقمها التسلسلي عشرياً */
  serial: string;
  /** توقيع الهيئة على الشهادة (الحقل 9 في رمز QR) */
  signature: Uint8Array;
  publicKey: Uint8Array;
  notAfter: string;
}

const RDN_NAMES: Record<string, string> = {
  '2.5.4.3': 'CN',
  '2.5.4.6': 'C',
  '2.5.4.10': 'O',
  '2.5.4.11': 'OU',
  '0.9.2342.19200300.100.1.25': 'DC',
};

/** الرمز binarySecurityToken هو الشهادة Base64 مرمَّزة مرة أخرى */
export const certificateOfToken = (token: string): string =>
  new TextDecoder().decode(fromBase64(token));

export function readCertificate(base64: string): CertificateInfo {
  const clean = base64.replace(/-----[^-]+-----|\s+/g, '');
  const [tbs, , signature] = children(readNode(fromBase64(clean)));
  const fields = children(tbs);
  // [0] version اختياري يسبق الرقم التسلسلي
  const at = fields[0].tag === 0xa0 ? 1 : 0;
  const text = new TextDecoder();
  const issuer = children(fields[at + 2])
    .map((rdn) => {
      const [id, value] = children(children(rdn)[0]);
      const name = readOid(id.body);
      return `${RDN_NAMES[name] ?? name}=${text.decode(value.body)}`;
    })
    .reverse()
    .join(', ');
  const end = children(fields[at + 3])[1];
  const raw = text.decode(end.body);
  // UTCTime بسنة من خانتين، وGeneralizedTime بأربع
  const stamp = end.tag === 0x17 ? `20${raw}` : raw;
  return {
    base64: clean,
    issuer,
    serial: BigInt(`0x${toHex(fields[at].body)}`).toString(),
    signature: signature.body.subarray(1),
    publicKey: fields[at + 5].raw,
    notAfter: stamp.replace(
      /^(\d{4})(\d\d)(\d\d)(\d\d)(\d\d)(\d\d)Z$/,
      '$1-$2-$3T$4:$5:$6Z',
    ),
  };
}
