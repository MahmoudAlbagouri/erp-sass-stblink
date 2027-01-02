// src/modules/zatca/core/der.ts
// أقل ما يلزم من ASN.1 DER: كتابة طلب الشهادة، وقراءة شهادة الهيئة.
import { concatBytes, utf8 } from './encoding';

export function der(tag: number, ...content: Uint8Array[]): Uint8Array {
  const body = concatBytes(...content);
  const size: number[] = [];
  if (body.length < 0x80) size.push(body.length);
  else {
    for (let n = body.length; n > 0; n = Math.floor(n / 256)) {
      size.unshift(n % 256);
    }
    size.unshift(0x80 | size.length);
  }
  return concatBytes(Uint8Array.from([tag, ...size]), body);
}

export const seq = (...content: Uint8Array[]): Uint8Array =>
  der(0x30, ...content);
export const set = (...content: Uint8Array[]): Uint8Array =>
  der(0x31, ...content);
export const utf8String = (text: string): Uint8Array => der(0x0c, utf8(text));
export const printable = (text: string): Uint8Array => der(0x13, utf8(text));
export const octets = (bytes: Uint8Array): Uint8Array => der(0x04, bytes);
export const bits = (bytes: Uint8Array): Uint8Array =>
  der(0x03, Uint8Array.of(0), bytes);

export function oid(dotted: string): Uint8Array {
  const [first, second, ...rest] = dotted.split('.').map(Number);
  const out: number[] = [first * 40 + second];
  for (const arc of rest) {
    const chunk = [arc % 128];
    for (let n = Math.floor(arc / 128); n > 0; n = Math.floor(n / 128)) {
      chunk.unshift((n % 128) | 0x80);
    }
    out.push(...chunk);
  }
  return der(0x06, Uint8Array.from(out));
}

export interface DerNode {
  tag: number;
  /** المحتوى بلا الترويسة */
  body: Uint8Array;
  /** العنصر كاملاً بترويسته */
  raw: Uint8Array;
}

export function readNode(bytes: Uint8Array, offset = 0): DerNode {
  const tag = bytes[offset];
  let length = bytes[offset + 1];
  let start = offset + 2;
  if (length & 0x80) {
    const count = length & 0x7f;
    length = 0;
    for (let i = 0; i < count; i++) length = length * 256 + bytes[start++];
  }
  const end = start + length;
  if (tag === undefined || end > bytes.length) throw new Error('Invalid DER');
  return {
    tag,
    body: bytes.subarray(start, end),
    raw: bytes.subarray(offset, end),
  };
}

export function children(node: DerNode): DerNode[] {
  const out: DerNode[] = [];
  let offset = 0;
  while (offset < node.body.length) {
    const child = readNode(node.body, offset);
    out.push(child);
    offset += child.raw.length;
  }
  return out;
}

export function readOid(body: Uint8Array): string {
  const arcs = [Math.floor(body[0] / 40), body[0] % 40];
  let value = 0;
  for (const byte of body.subarray(1)) {
    value = value * 128 + (byte & 0x7f);
    if (!(byte & 0x80)) {
      arcs.push(value);
      value = 0;
    }
  }
  return arcs.join('.');
}
