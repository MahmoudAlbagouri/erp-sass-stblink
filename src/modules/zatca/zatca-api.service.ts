// src/modules/zatca/zatca-api.service.ts
// واجهة منصة «فاتورة»: الشهادات، والإبلاغ، والاعتماد. لا تعرف شيئاً عن فواتيرنا.
import { Injectable } from '@nestjs/common';
import { toBase64, utf8, type ZatcaEnvironment } from './core';
import type { ZatcaMessage } from './entities/zatca.entity';

const ROOT = 'https://gw-fatoora.zatca.gov.sa/e-invoicing';
const PATHS: Record<ZatcaEnvironment, string> = {
  sandbox: 'developer-portal',
  simulation: 'simulation',
  production: 'core',
};
const TIMEOUT_MS = 20_000;

export interface ZatcaCredentials {
  environment: ZatcaEnvironment;
  token: string;
  secret: string;
}

export interface IssuedCertificate {
  token: string;
  secret: string;
  requestId: string;
}

export interface SubmittedDocument {
  uuid: string;
  hash: string;
  xml: string;
  standard: boolean;
}

/** الرد النهائي، أو `retry` لعطل مؤقت لا يقول شيئاً عن المستند */
export interface SubmissionResult {
  outcome: 'accepted' | 'warning' | 'rejected' | 'retry';
  messages: ZatcaMessage[];
  clearedXml?: string;
}

interface ApiResponse {
  status: number;
  body: Record<string, unknown>;
}

interface RawMessage {
  code?: string;
  message?: string;
}

@Injectable()
export class ZatcaApiService {
  /** شهادة الاختبار برمز التفعيل (OTP) */
  async complianceCertificate(
    environment: ZatcaEnvironment,
    csr: string,
    otp: string,
  ): Promise<IssuedCertificate> {
    const res = await this.call(
      environment,
      '/compliance',
      { csr },
      { OTP: otp },
    );
    return certificateOf(
      res,
      'رمز التفعيل غير صحيح أو انتهت صلاحيته (ساعة واحدة)',
    );
  }

  /** الشهادة الفعلية بعد اجتياز مستندات الاختبار */
  async productionCertificate(
    credentials: ZatcaCredentials,
    requestId: string,
  ): Promise<IssuedCertificate> {
    const res = await this.call(
      credentials.environment,
      '/production/csids',
      { compliance_request_id: requestId },
      authorization(credentials),
    );
    return certificateOf(res, 'لم تُصدر الهيئة شهادة الوحدة');
  }

  /** مستند اختبار قبل إصدار الشهادة */
  async checkCompliance(
    credentials: ZatcaCredentials,
    document: SubmittedDocument,
  ): Promise<SubmissionResult> {
    return resultOf(
      await this.call(
        credentials.environment,
        '/compliance/invoices',
        payloadOf(document),
        authorization(credentials),
      ),
    );
  }

  /** إبلاغ المبسطة، أو اعتماد الضريبية (والإبلاغ عنها إن أوقفت الهيئة الاعتماد) */
  async submit(
    credentials: ZatcaCredentials,
    document: SubmittedDocument,
  ): Promise<SubmissionResult> {
    const send = (path: string): Promise<ApiResponse> =>
      this.call(credentials.environment, path, payloadOf(document), {
        ...authorization(credentials),
        'Clearance-Status': '1',
      });
    if (!document.standard)
      return resultOf(await send('/invoices/reporting/single'));
    const res = await send('/invoices/clearance/single');
    return resultOf(
      res.status === 303 ? await send('/invoices/reporting/single') : res,
    );
  }

  protected async call(
    environment: ZatcaEnvironment,
    path: string,
    body: object,
    headers: Record<string, string>,
  ): Promise<ApiResponse> {
    try {
      const res = await fetch(`${ROOT}/${PATHS[environment]}${path}`, {
        method: 'POST',
        redirect: 'manual',
        signal: AbortSignal.timeout(TIMEOUT_MS),
        headers: {
          'Content-Type': 'application/json',
          Accept: 'application/json',
          'Accept-Language': 'ar',
          'Accept-Version': 'V2',
          ...headers,
        },
        body: JSON.stringify(body),
      });
      const text = await res.text();
      let parsed: unknown;
      try {
        parsed = JSON.parse(text);
      } catch {
        parsed = { message: text.slice(0, 300) };
      }
      return {
        status: res.status,
        body: (parsed ?? {}) as Record<string, unknown>,
      };
    } catch {
      return { status: 0, body: { message: 'تعذّر الاتصال بمنصة فاتورة' } };
    }
  }
}

const authorization = (c: ZatcaCredentials): Record<string, string> => ({
  Authorization: `Basic ${toBase64(utf8(`${c.token}:${c.secret}`))}`,
});

const payloadOf = (document: SubmittedDocument): object => ({
  invoiceHash: document.hash,
  uuid: document.uuid,
  invoice: toBase64(utf8(document.xml)),
});

function textOf(body: Record<string, unknown>): string {
  const errors = body.errors as (RawMessage | string)[] | undefined;
  const first = Array.isArray(errors) ? errors[0] : undefined;
  const text =
    typeof first === 'string' ? first : (first?.message ?? body.message);
  return typeof text === 'string' ? text : '';
}

export class ZatcaOnboardingError extends Error {}

function certificateOf(res: ApiResponse, failure: string): IssuedCertificate {
  const { binarySecurityToken, secret, requestID } = res.body;
  if (
    res.status === 200 &&
    typeof binarySecurityToken === 'string' &&
    typeof secret === 'string'
  ) {
    return {
      token: binarySecurityToken,
      secret,
      requestId: String(requestID),
    };
  }
  const detail = textOf(res.body);
  throw new ZatcaOnboardingError(
    res.status === 0 || res.status >= 500
      ? 'منصة فاتورة لا ترد الآن — حاول بعد قليل'
      : detail
        ? `${failure} — رد الهيئة: ${detail}`
        : failure,
  );
}

export function resultOf(res: ApiResponse): SubmissionResult {
  const validation = res.body.validationResults as
    | { errorMessages?: RawMessage[]; warningMessages?: RawMessage[] }
    | undefined;
  const list = (
    type: ZatcaMessage['type'],
    items?: RawMessage[],
  ): ZatcaMessage[] =>
    (items ?? []).map((item) => ({
      type,
      code: item.code ?? '',
      message: item.message ?? '',
    }));
  const messages = [
    ...list('error', validation?.errorMessages),
    ...list('warning', validation?.warningMessages),
  ];
  if (res.status === 200 || res.status === 202) {
    const cleared = res.body.clearedInvoice;
    return {
      outcome: messages.length ? 'warning' : 'accepted',
      messages,
      ...(typeof cleared === 'string' ? { clearedXml: cleared } : {}),
    };
  }
  // 409: وصل المستند نفسه من قبل (ضاع الرد الأول)
  if (res.status === 409) return { outcome: 'accepted', messages };
  if (res.status === 400) {
    return {
      outcome: 'rejected',
      messages: messages.length
        ? messages
        : [{ type: 'error', code: '400', message: textOf(res.body) }],
    };
  }
  // انقطاع، ازدحام، عطل، أو شهادة لا تُقبل: المستند نفسه يُعاد إرساله
  return {
    outcome: 'retry',
    messages: [
      {
        type: 'info',
        code: String(res.status),
        message:
          res.status === 401 || res.status === 403
            ? 'الهيئة لم تقبل شهادة الوحدة — قد تكون ملغاة أو منتهية، أعد ربطها'
            : textOf(res.body) || 'منصة فاتورة لا ترد الآن',
      },
    ],
  };
}
