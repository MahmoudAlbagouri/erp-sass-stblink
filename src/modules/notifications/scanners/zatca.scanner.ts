// src/modules/notifications/scanners/zatca.scanner.ts
import { Injectable, Logger } from '@nestjs/common';
import { Cron } from '@nestjs/schedule';
import { InjectDataSource } from '@nestjs/typeorm';
import { DataSource } from 'typeorm';
import { PERMS } from '../../../common/constants/permissions';
import { Audience } from '../notification-audience.service';
import { NotifierService } from '../notifier.service';
import { AlertStatesService } from './alert-states.service';
import { type NotificationScanner, scanAllTenants } from './scanner.util';

const REJECTED = 'zatca_rejected:';
const LATE = 'zatca_late:';
const EXPIRY = 'zatca_expiry:';
/** قبل مهلة الـ 24 ساعة بوقت يكفي للتصرف */
const LATE_HOURS = 12;
const EXPIRY_DAYS = 30;
const LISTED = 5;

interface Row {
  id: string;
  number: string;
  message: string | null;
}

/**
 * الربط مع هيئة الزكاة: مستند رُفض أو ينقصه بيان، وفواتير لم تصل الهيئة
 * ومهلتها تقترب (منها ما هو على كاشير غير متصل)، وشهادة تقترب من نهايتها.
 */
@Injectable()
export class ZatcaScanner implements NotificationScanner {
  readonly label = 'تنبيهات هيئة الزكاة والضريبة';
  private readonly logger = new Logger(ZatcaScanner.name);

  constructor(
    @InjectDataSource() private readonly dataSource: DataSource,
    private readonly notifier: NotifierService,
    private readonly alerts: AlertStatesService,
  ) {}

  @Cron('0 */15 * * * *')
  run(): Promise<void> {
    return scanAllTenants(this.dataSource, this, this.logger);
  }

  async scanTenant(tenantId: string): Promise<void> {
    const rejected = await this.dataSource.query<Row[]>(
      `SELECT "id", "number", "messages"->0->>'message' AS "message"
         FROM zatca_documents
        WHERE "tenantId" = $1 AND "status" IN ('rejected', 'blocked')
        ORDER BY "issuedAt" DESC LIMIT 200`,
      [tenantId],
    );
    await this.raise(tenantId, REJECTED, rejected, {
      severity: 'danger',
      title: (n) => `${n} مستند لم تقبله هيئة الزكاة والضريبة`,
      body: 'صحّح البيان المذكور ثم أعد الإرسال من صفحة الربط مع الهيئة',
    });

    const late = await this.dataSource.query<Row[]>(
      `SELECT "id", "number", "messages"->0->>'message' AS "message"
         FROM zatca_documents
        WHERE "tenantId" = $1 AND "status" = 'pending'
          AND "issuedAt" < now() - interval '${LATE_HOURS} hours'
       UNION ALL
       SELECT d."id", d."name", 'الكاشير غير متصل وورديته مفتوحة'
         FROM pos_devices d
         JOIN zatca_units u ON u."deviceId" = d."id" AND u."status" = 'active'
        WHERE d."tenantId" = $1 AND d."deletedAt" IS NULL AND d."isActive"
          AND d."lastSeenAt" < now() - interval '${LATE_HOURS} hours'
          AND EXISTS (SELECT 1 FROM pos_shifts s
                       WHERE s."deviceId" = d."id" AND s."status" = 'open')
        LIMIT 200`,
      [tenantId],
    );
    await this.raise(tenantId, LATE, late, {
      severity: 'warning',
      title: () => 'فواتير تقترب من مهلة الإبلاغ (24 ساعة)',
      body: 'لم تصل هيئة الزكاة والضريبة بعد — تأكد من اتصال الأجهزة بالإنترنت',
    });

    const expiring = await this.dataSource.query<Row[]>(
      `SELECT "id", "name" AS "number", to_char("expiresAt", 'YYYY-MM-DD') AS "message"
         FROM zatca_units
        WHERE "tenantId" = $1 AND "status" = 'active'
          AND "expiresAt" < now() + interval '${EXPIRY_DAYS} days'`,
      [tenantId],
    );
    await this.raise(tenantId, EXPIRY, expiring, {
      severity: 'warning',
      title: () => 'شهادة الربط مع هيئة الزكاة تقترب من نهايتها',
      body: 'جدّدها برمز تفعيل جديد من بوابة فاتورة قبل تاريخها',
    });
  }

  private async raise(
    tenantId: string,
    prefix: string,
    rows: Row[],
    text: {
      severity: 'danger' | 'warning';
      title: (count: number) => string;
      body: string;
    },
  ): Promise<void> {
    const keys = new Map(rows.map((row) => [`${prefix}${row.id}`, row]));
    const raised = await this.alerts.sync(tenantId, prefix, [...keys.keys()]);
    if (!raised.length) return;
    const fresh = raised.map((key) => keys.get(key)!).filter(Boolean);
    const result = await this.notifier.notifySafe({
      tenantId,
      type: 'zatca_alerts',
      severity: text.severity,
      title: text.title(fresh.length),
      body: text.body,
      details: fresh.slice(0, LISTED).map((row) => ({
        label: row.number,
        value: row.message ?? '',
      })),
      link: '/dashboard/sales/zatca',
      to: [Audience.can(PERMS.SALES_SETTINGS_MANAGE.name)],
    });
    if (!result) await this.alerts.release(raised);
  }
}
