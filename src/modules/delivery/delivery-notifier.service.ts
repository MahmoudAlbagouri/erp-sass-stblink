// src/modules/delivery/delivery-notifier.service.ts
import { BadRequestException, Injectable, Logger } from '@nestjs/common';
import { OnEvent } from '@nestjs/event-emitter';
import { InjectRepository } from '@nestjs/typeorm';
import { DataSource, Repository } from 'typeorm';
import {
  type CountryConfig,
  getCountry,
} from '../../common/constants/countries';
import type { DomainEventMap } from '../../common/events/domain-events';
import { messagingPhone } from '../../common/utils/phone.util';
import { trackingUrl } from '../../common/utils/web-url.util';
import { newTrackingToken } from './delivery-codes';
import {
  DeliverySettingsService,
  type WhatsAppConfig,
} from './delivery-settings.service';
import { TestWhatsAppDto } from './dto/delivery.dto';
import {
  DeliveryNotification,
  type DeliveryNotificationEvent,
  DeliveryOrder,
} from './entities/delivery.entity';
import { WhatsAppCloudClient } from './whatsapp-cloud.client';

type StatusEvent = Exclude<DeliveryNotificationEvent, 'test'>;

const EVENT_OF: Record<
  DomainEventMap['delivery.status_changed']['status'],
  StatusEvent
> = {
  out_for_delivery: 'dispatched',
  delivered: 'delivered',
  failed: 'failed',
};

interface OrderFacts {
  id: string;
  number: string;
  recipientName: string;
  phone: string;
  trackingToken: string | null;
  deliveryCode: string | null;
}

/**
 * رسائل العميل عند تغيّر حالة أوردره: تُرسل بعد الحدث (لا تؤخر الخروج أو
 * التسليم ولا يفشلان بفشلها)، مرة واحدة لكل أوردر وحدث، وكل محاولة تُسجَّل
 * بنتيجتها. شركة بلا ربط واتساب أو بلا قالب للحدث: لا شيء يحدث.
 */
@Injectable()
export class DeliveryNotifierService {
  private readonly logger = new Logger(DeliveryNotifierService.name);

  constructor(
    @InjectRepository(DeliveryNotification)
    private readonly log: Repository<DeliveryNotification>,
    private readonly settings: DeliverySettingsService,
    private readonly whatsapp: WhatsAppCloudClient,
    private readonly dataSource: DataSource,
  ) {}

  @OnEvent('delivery.status_changed', { async: true })
  async onStatusChanged(
    event: DomainEventMap['delivery.status_changed'],
  ): Promise<void> {
    try {
      await this.notify(event.tenantId, event.orderId, EVENT_OF[event.status]);
    } catch (error) {
      this.logger.error(
        `delivery notification failed (${event.orderId}): ${(error as Error).message}`,
      );
    }
  }

  /** يرسل رسالة حدث لأوردر إن كان الربط والقالب جاهزين ولم تُرسل قبل */
  async notify(
    tenantId: string,
    orderId: string,
    event: StatusEvent,
  ): Promise<DeliveryNotification | null> {
    const config = await this.settings.whatsapp(tenantId);
    const template = config?.templates[event];
    if (!config || !template) return null;

    const sent = await this.log.exists({
      where: { tenantId, orderId, event, status: 'sent' },
    });
    if (sent) return null;

    const order = await this.orderFacts(tenantId, orderId);
    if (!order) return null;
    const company = await this.company(tenantId);
    const link = trackingUrl(order.trackingToken!);
    const params: Record<StatusEvent, string[]> = {
      dispatched: [
        order.recipientName,
        company.name,
        order.number,
        order.deliveryCode ?? '-',
        link,
      ],
      delivered: [order.recipientName, company.name, order.number],
      failed: [order.recipientName, company.name, order.number, link],
    };
    return this.send(tenantId, config, {
      orderId,
      event,
      template,
      phone: order.phone,
      country: company.country,
      params: params[event],
    });
  }

  /** رسالة تجريبية بقالب حدث وبيانات مثال — لفحص الربط من الإعدادات */
  async sendTest(
    tenantId: string,
    dto: TestWhatsAppDto,
  ): Promise<DeliveryNotification> {
    const config = await this.settings.whatsapp(tenantId);
    if (!config) {
      throw new BadRequestException(
        'فعّل واتساب وأدخل Phone number ID ومفتاح الوصول أولاً',
      );
    }
    const event = dto.event ?? 'dispatched';
    const template = config.templates[event];
    if (!template) {
      throw new BadRequestException('اكتب اسم قالب هذا الحدث أولاً');
    }
    const company = await this.company(tenantId);
    const sample = `${trackingUrl('example')}`;
    const params: Record<StatusEvent, string[]> = {
      dispatched: ['عميل تجريبي', company.name, 'DLV-000000', '1234', sample],
      delivered: ['عميل تجريبي', company.name, 'DLV-000000'],
      failed: ['عميل تجريبي', company.name, 'DLV-000000', sample],
    };
    const result = await this.send(tenantId, config, {
      orderId: null,
      event: 'test',
      template,
      phone: dto.phone,
      country: company.country,
      params: params[event],
    });
    return result;
  }

  /** سجل رسائل أوردر (الأحدث أولاً) */
  history(tenantId: string, orderId: string): Promise<DeliveryNotification[]> {
    return this.log.find({
      where: { tenantId, orderId },
      order: { createdAt: 'DESC' },
      take: 20,
    });
  }

  private async send(
    tenantId: string,
    config: WhatsAppConfig,
    msg: {
      orderId: string | null;
      event: DeliveryNotificationEvent;
      template: string;
      phone: string;
      country: CountryConfig;
      params: string[];
    },
  ): Promise<DeliveryNotification> {
    const to = messagingPhone(msg.phone, msg.country);
    const result = to
      ? await this.whatsapp.sendTemplate({
          phoneNumberId: config.phoneNumberId,
          token: config.token,
          to,
          template: msg.template,
          language: config.language,
          params: msg.params,
        })
      : { ok: false, error: `رقم الجوال غير صالح: ${msg.phone}` };
    const row = this.log.create({
      tenantId,
      orderId: msg.orderId,
      event: msg.event,
      channel: 'whatsapp',
      phone: (to ?? msg.phone).slice(0, 30),
      status: result.ok ? 'sent' : 'failed',
      providerMessageId: result.messageId ?? null,
      error: result.ok ? null : (result.error ?? null),
    });
    try {
      return await this.log.save(row);
    } catch (error) {
      // حدثان متزامنان أرسلا نفس الرسالة: الفهرس الفريد يحفظ الأولى فقط
      this.logger.warn(`notification log skipped: ${(error as Error).message}`);
      return row;
    }
  }

  private async orderFacts(
    tenantId: string,
    orderId: string,
  ): Promise<OrderFacts | null> {
    const order = await this.dataSource.manager
      .createQueryBuilder(DeliveryOrder, 'o')
      .select([
        'o.id',
        'o.number',
        'o.recipientName',
        'o.phone',
        'o.trackingToken',
        'o.deliveryCode',
      ])
      .where('o.id = :orderId AND o.tenantId = :tenantId', {
        orderId,
        tenantId,
      })
      .getOne();
    if (!order) return null;
    let token = order.trackingToken ?? null;
    if (!token) {
      token = newTrackingToken();
      await this.dataSource.manager.update(
        DeliveryOrder,
        { id: orderId, tenantId },
        { trackingToken: token },
      );
    }
    return {
      id: order.id,
      number: order.number,
      recipientName: order.recipientName,
      phone: order.phone,
      trackingToken: token,
      deliveryCode: order.deliveryCode ?? null,
    };
  }

  private async company(
    tenantId: string,
  ): Promise<{ name: string; country: CountryConfig }> {
    const [row] = await this.dataSource.query<
      { name: string; country: string | null }[]
    >(`SELECT "companyName" AS "name", "country" FROM tenants WHERE "id" = $1`, [
      tenantId,
    ]);
    return {
      name: row?.name ?? '',
      country: getCountry(row?.country),
    };
  }
}
