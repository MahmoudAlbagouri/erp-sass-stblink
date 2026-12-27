// src/common/utils/secret-cipher.util.ts
//
// أسرار ربط الشركات بخدمات خارجية (مفتاح واتساب، وما يأتي بعده) لا تُخزَّن
// نصاً مقروءاً: AES-256-GCM يضمن السرية وأن القيمة لم يُعبث بها (التعديل يُفشل
// فك التشفير). السرّ لا يخرج في أي رد — يُفك عند الاستعمال فقط.
import {
  createCipheriv,
  createDecipheriv,
  createHash,
  randomBytes,
} from 'crypto';
import { getJwtAccessSecret } from '../../config/jwt.config';

const VERSION = 's1';
const IV_BYTES = 12;
const TAG_BYTES = 16;

/**
 * المفتاح: INTEGRATION_SECRET إن وُجد، وإلا يُشتق من مفتاح الـ JWT بفصل مجال.
 * تغيير أيٍّ منهما يُبطل الأسرار المحفوظة (تُدخَل من الإعدادات مرة أخرى).
 */
function key(): Buffer {
  const secret =
    process.env.INTEGRATION_SECRET ||
    `integration-secrets:${getJwtAccessSecret()}`;
  return createHash('sha256').update(secret).digest();
}

export function encryptSecret(plain: string): string {
  const iv = randomBytes(IV_BYTES);
  const cipher = createCipheriv('aes-256-gcm', key(), iv);
  const body = Buffer.concat([cipher.update(plain, 'utf8'), cipher.final()]);
  const packed = Buffer.concat([iv, cipher.getAuthTag(), body]);
  return `${VERSION}:${packed.toString('base64')}`;
}

/** null لسرّ لا يُفك (المفتاح تغيّر أو القيمة تالفة) */
export function decryptSecret(stored?: string | null): string | null {
  if (!stored) return null;
  const [version, payload] = stored.split(':', 2);
  if (version !== VERSION || !payload) return null;
  try {
    const packed = Buffer.from(payload, 'base64');
    const iv = packed.subarray(0, IV_BYTES);
    const tag = packed.subarray(IV_BYTES, IV_BYTES + TAG_BYTES);
    const decipher = createDecipheriv('aes-256-gcm', key(), iv);
    decipher.setAuthTag(tag);
    return Buffer.concat([
      decipher.update(packed.subarray(IV_BYTES + TAG_BYTES)),
      decipher.final(),
    ]).toString('utf8');
  } catch {
    return null;
  }
}
