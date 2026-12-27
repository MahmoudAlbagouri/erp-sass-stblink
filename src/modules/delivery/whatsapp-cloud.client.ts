// src/modules/delivery/whatsapp-cloud.client.ts
//
// WhatsApp Business Cloud API من Meta: رسالة قالب (Template) — الشكل الوحيد
// المسموح لرسالة تبدأها الشركة للعميل. القالب يُنشأ ويُعتمد في لوحة Meta
// باسمه ولغته، ومتغيراته {{1}} {{2}}… تُملأ هنا بالترتيب.
import { Injectable, Logger } from '@nestjs/common';

export const WHATSAPP_GRAPH_VERSION = 'v21.0';
/** مهلة الطلب: الرسالة لا تؤخر شيئاً (تُرسل بعد الحدث)، لكن لا تعلق للأبد */
const TIMEOUT_MS = 10_000;

export interface WhatsAppTemplateMessage {
  phoneNumberId: string;
  token: string;
  /** الرقم دولياً بأرقام فقط */
  to: string;
  template: string;
  language: string;
  /** متغيرات نص القالب بالترتيب */
  params: string[];
}

export interface WhatsAppSendResult {
  ok: boolean;
  messageId?: string;
  error?: string;
}

interface GraphResponse {
  messages?: { id: string }[];
  error?: { message?: string; code?: number; error_data?: { details?: string } };
}

@Injectable()
export class WhatsAppCloudClient {
  private readonly logger = new Logger(WhatsAppCloudClient.name);

  async sendTemplate(msg: WhatsAppTemplateMessage): Promise<WhatsAppSendResult> {
    const base = (
      process.env.WHATSAPP_API_BASE || 'https://graph.facebook.com'
    ).replace(/\/+$/, '');
    const url = `${base}/${WHATSAPP_GRAPH_VERSION}/${encodeURIComponent(msg.phoneNumberId)}/messages`;
    try {
      const response = await fetch(url, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${msg.token}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          messaging_product: 'whatsapp',
          to: msg.to,
          type: 'template',
          template: {
            name: msg.template,
            language: { code: msg.language },
            components: msg.params.length
              ? [
                  {
                    type: 'body',
                    parameters: msg.params.map((text) => ({
                      type: 'text',
                      // واتساب يرفض متغيراً فارغاً
                      text: text || '-',
                    })),
                  },
                ]
              : [],
          },
        }),
        signal: AbortSignal.timeout(TIMEOUT_MS),
      });
      const body = (await response.json().catch(() => ({}))) as GraphResponse;
      const id = body.messages?.[0]?.id;
      if (response.ok && id) return { ok: true, messageId: id };
      const detail =
        body.error?.error_data?.details || body.error?.message || '';
      return {
        ok: false,
        error: `واتساب رفض الرسالة (${response.status}${
          body.error?.code ? ` / ${body.error.code}` : ''
        })${detail ? `: ${detail}` : ''}`.slice(0, 500),
      };
    } catch (error) {
      this.logger.warn(`whatsapp send failed: ${(error as Error).message}`);
      return {
        ok: false,
        error: `تعذّر الاتصال بواتساب: ${(error as Error).message}`.slice(
          0,
          500,
        ),
      };
    }
  }
}
