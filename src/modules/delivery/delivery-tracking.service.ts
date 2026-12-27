// src/modules/delivery/delivery-tracking.service.ts
import { Injectable, NotFoundException } from '@nestjs/common';
import { DataSource } from 'typeorm';
import { getCountry } from '../../common/constants/countries';
import {
  DELIVERY_FAIL_REASON_LABELS,
  type DeliveryFailReason,
} from '../../common/constants/commerce-reasons';
import { newTrackingToken } from './delivery-codes';
import { DeliveryOrder, DeliveryOrderStatus } from './entities/delivery.entity';

/** ما يراه العميل في رابط التتبع — بلا عنوانه ولا جواله ولا أسعار الأصناف */
export interface PublicTracking {
  company: { name: string; phone: string | null; logoUrl: string | null };
  /** دولة الشركة (لتنسيق المبالغ والأرقام في الصفحة) */
  country: string;
  currency: string;
  timezone: string;
  number: string;
  status: DeliveryOrderStatus;
  /** الاسم الأول فقط */
  recipientName: string;
  zone: string | null;
  agent: { type: string; name: string } | null;
  /** رقم البوليصة لدى شركة الشحن (يتتبع به عندها) */
  trackingNumber: string | null;
  createdAt: string;
  assignedAt: string | null;
  dispatchedAt: string | null;
  deliveredAt: string | null;
  failedAt: string | null;
  cancelledAt: string | null;
  /** الموعد المتفق عليه */
  promisedAt: string | null;
  /** متوقع الوصول: الخروج + وقت المنطقة (لأوردر في الطريق) */
  expectedBy: string | null;
  /** المطلوب دفعه عند الاستلام (0 للمدفوع أو بعد انتهاء الأوردر) */
  amountDue: number;
  /** كود التسليم: يظهر والأوردر لم يُسلَّم بعد (يعطيه العميل للطيار) */
  deliveryCode: string | null;
  /** سبب عدم التسليم من القائمة الثابتة (لا نص الطيار الحر) */
  failReason: string | null;
}

interface TrackingRow {
  number: string;
  status: DeliveryOrderStatus;
  recipientName: string;
  trackingNumber: string | null;
  paymentMode: string;
  codAmount: string;
  deliveryCode: string | null;
  failReasonCode: string | null;
  createdAt: Date;
  assignedAt: Date | null;
  dispatchedAt: Date | null;
  deliveredAt: Date | null;
  failedAt: Date | null;
  cancelledAt: Date | null;
  promisedAt: Date | null;
  expectedMinutes: number | null;
  zoneName: string | null;
  agentType: string | null;
  agentName: string | null;
  companyName: string;
  companyPhone: string | null;
  logoUrl: string | null;
  country: string | null;
  currency: string | null;
  timezone: string | null;
}

/** حالات يظهر فيها كود التسليم والمبلغ المطلوب */
const OPEN: DeliveryOrderStatus[] = [
  DeliveryOrderStatus.NEW,
  DeliveryOrderStatus.ASSIGNED,
  DeliveryOrderStatus.OUT,
];

/**
 * رابط تتبع العميل: صفحة عامة بلا تسجيل دخول بمفتاح عشوائي لكل أوردر. تعرض
 * الحالة والخط الزمني ومتى يصل، وكود التسليم — لا عنوان ولا جوال ولا تفاصيل
 * فاتورة (من يملك الرابط قد لا يكون العميل).
 */
@Injectable()
export class DeliveryTrackingService {
  constructor(private readonly dataSource: DataSource) {}

  async track(token: string): Promise<PublicTracking> {
    if (!/^[A-Za-z0-9_-]{16,32}$/.test(token)) {
      throw new NotFoundException('رابط التتبع غير صالح');
    }
    const [row] = await this.dataSource.query<TrackingRow[]>(
      `SELECT o."number", o."status", o."recipientName", o."trackingNumber",
              o."paymentMode", o."codAmount", o."deliveryCode", o."failReasonCode",
              o."createdAt", o."assignedAt", o."dispatchedAt", o."deliveredAt",
              o."failedAt", o."cancelledAt", o."promisedAt", o."expectedMinutes",
              z."name" AS "zoneName", a."type" AS "agentType", a."name" AS "agentName",
              t."companyName", t."phone" AS "companyPhone", t."logo_url" AS "logoUrl",
              t."country", t."currency", t."timezone"
         FROM delivery_orders o
         JOIN tenants t ON t."id" = o."tenantId"
         LEFT JOIN delivery_zones z ON z."id" = o."zoneId"
         LEFT JOIN delivery_agents a ON a."id" = o."agentId"
        WHERE o."trackingToken" = $1 AND o."deletedAt" IS NULL`,
      [token],
    );
    if (!row) throw new NotFoundException('رابط التتبع غير صالح');

    const country = getCountry(row.country);
    const open = OPEN.includes(row.status);
    const expectedBy =
      row.status === DeliveryOrderStatus.OUT &&
      row.dispatchedAt &&
      row.expectedMinutes
        ? new Date(
            new Date(row.dispatchedAt).getTime() +
              row.expectedMinutes * 60_000,
          ).toISOString()
        : null;
    const iso = (value: Date | null) =>
      value ? new Date(value).toISOString() : null;

    return {
      company: {
        name: row.companyName,
        phone: row.companyPhone ?? null,
        logoUrl: row.logoUrl ?? null,
      },
      country: country.code,
      currency: row.currency ?? country.currency,
      timezone: row.timezone ?? country.timezone,
      number: row.number,
      status: row.status,
      recipientName: row.recipientName.trim().split(/\s+/)[0] ?? '',
      zone: row.zoneName,
      agent: row.agentName
        ? { type: row.agentType ?? 'driver', name: row.agentName }
        : null,
      trackingNumber: row.trackingNumber,
      createdAt: new Date(row.createdAt).toISOString(),
      assignedAt: iso(row.assignedAt),
      dispatchedAt: iso(row.dispatchedAt),
      deliveredAt: iso(row.deliveredAt),
      failedAt: iso(row.failedAt),
      cancelledAt: iso(row.cancelledAt),
      promisedAt: iso(row.promisedAt),
      expectedBy,
      amountDue:
        open && row.paymentMode === 'cod' ? Number(row.codAmount) : 0,
      deliveryCode: open ? row.deliveryCode : null,
      failReason: row.failReasonCode
        ? (DELIVERY_FAIL_REASON_LABELS[
            row.failReasonCode as DeliveryFailReason
          ] ?? null)
        : null,
    };
  }

  /** مفتاح رابط تتبع الأوردر (يُنشأ لأوردر قديم بلا رابط) */
  async ensureToken(orderId: string, tenantId: string): Promise<string> {
    const order = await this.dataSource.manager
      .createQueryBuilder(DeliveryOrder, 'o')
      .select(['o.id', 'o.trackingToken'])
      .where('o.id = :orderId AND o.tenantId = :tenantId', {
        orderId,
        tenantId,
      })
      .getOne();
    if (!order) throw new NotFoundException('أوردر التوصيل غير موجود');
    if (order.trackingToken) return order.trackingToken;
    const token = newTrackingToken();
    await this.dataSource.manager.update(
      DeliveryOrder,
      { id: orderId, tenantId },
      { trackingToken: token },
    );
    return token;
  }
}
