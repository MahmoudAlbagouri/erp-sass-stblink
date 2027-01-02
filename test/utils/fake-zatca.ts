// test/utils/fake-zatca.ts
// منصة «فاتورة» وهمية للاختبارات: تُصدر شهادة لمفتاح الطلب نفسه، وتتحقق من
// توقيع كل مستند يصلها ومن أن الوحدة التي وقّعته هي التي أرسلته. لا شبكة.
import {
  certificateOfToken,
  fromBase64,
  inspectDocument,
  readCertificate,
  toBase64,
  utf8,
  type InspectedDocument,
} from '../../src/modules/zatca/core';
import { children, readNode } from '../../src/modules/zatca/core/der';
import { FakeCertificate } from '../../src/modules/zatca/core/testing/fake-certificate';
import { ZatcaApiService } from '../../src/modules/zatca/zatca-api.service';

interface Reply {
  status: number;
  body: Record<string, unknown>;
}

const text = (bytes: Uint8Array) => new TextDecoder().decode(bytes);

export class FakeZatcaApi extends ZatcaApiService {
  static readonly GOOD_OTP = '123456';
  /** ما وصل المنصة فعلاً بعد الاختبار */
  submitted: { path: string; document: InspectedDocument; xml: string }[] = [];
  samples: InspectedDocument[] = [];
  /** ردود مفروضة لما يُرسل تالياً (بعد الاختبار) */
  replies: Reply[] = [];
  private readonly keys = new Map<string, Uint8Array>();
  private serial = 0;

  reset(): void {
    this.submitted = [];
    this.samples = [];
    this.replies = [];
  }

  protected override call(
    _environment: string,
    path: string,
    body: Record<string, string>,
    headers: Record<string, string>,
  ): Promise<Reply> {
    return Promise.resolve(this.answer(path, body, headers));
  }

  private issue(publicKey: Uint8Array): Reply {
    this.serial += 1;
    const requestId = `${1000 + this.serial}`;
    this.keys.set(requestId, publicKey);
    return {
      status: 200,
      body: {
        requestID: Number(requestId),
        binarySecurityToken: toBase64(
          utf8(FakeCertificate.base64(publicKey, this.serial)),
        ),
        secret: `secret-${requestId}`,
      },
    };
  }

  private answer(
    path: string,
    body: Record<string, string>,
    headers: Record<string, string>,
  ): Reply {
    if (path === '/compliance') {
      if (headers.OTP !== FakeZatcaApi.GOOD_OTP) {
        return { status: 400, body: { errors: [{ message: 'Invalid-OTP' }] } };
      }
      const pem = text(fromBase64(body.csr)).replace(/-----[^-]+-----|\s/g, '');
      const [info] = children(readNode(fromBase64(pem)));
      return this.issue(children(info)[2].raw);
    }
    if (path === '/production/csids') {
      const key = this.keys.get(body.compliance_request_id);
      return key ? this.issue(key) : { status: 400, body: {} };
    }

    const [token] = text(
      fromBase64(headers.Authorization.replace('Basic ', '')),
    ).split(':');
    const xml = text(fromBase64(body.invoice));
    const document = inspectDocument(
      xml,
      readCertificate(certificateOfToken(token)).publicKey,
    );
    if (
      !document ||
      document.hash !== body.invoiceHash ||
      document.uuid !== body.uuid
    ) {
      return { status: 400, body: { message: 'signature or hash mismatch' } };
    }
    if (path === '/compliance/invoices') {
      this.samples.push(document);
      return { status: 200, body: { validationResults: {} } };
    }
    const forced = this.replies.shift();
    if (forced) return forced;
    this.submitted.push({ path, document, xml });
    if (path === '/invoices/clearance/single') {
      // نسخة الهيئة: رمز QR مختوم منها
      const cleared = xml.replace(document.qr, toBase64(utf8('cleared-qr')));
      return {
        status: 200,
        body: { clearedInvoice: toBase64(utf8(cleared)) },
      };
    }
    return { status: 200, body: { reportingStatus: 'REPORTED' } };
  }
}
