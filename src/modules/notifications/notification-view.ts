// src/modules/notifications/notification-view.ts
// شكل الإشعار كما يصل للواجهة (القائمة، التفاصيل، والبث اللحظي) — مكان واحد.
import type { DataSource } from 'typeorm';
import { In } from 'typeorm';
import { StoredFile } from '../files/entities/stored-file.entity';
import type {
  Notification,
  NotificationDetail,
} from './entities/notification.entity';
import {
  isNotificationType,
  NOTIFICATION_TYPES,
  type NotificationGroup,
  type NotificationSeverity,
} from './notification-types';

export interface InboxItem {
  id: string;
  type: string;
  group: NotificationGroup;
  severity: NotificationSeverity;
  title: string;
  body: string;
  details: NotificationDetail[];
  data: Record<string, unknown>;
  entityType: string | null;
  entityId: string | null;
  link: string | null;
  requiresAck: boolean;
  createdAt: Date;
  readAt: Date | null;
  acknowledgedAt: Date | null;
  sender: { id: string; name: string } | null;
  /** مرفقات الرسالة: برابط موقَّع في الردود، وبلا رابط في البث اللحظي */
  attachments: (StoredFile | NotificationFileRef)[];
}

/** مرفق في البث اللحظي: بلا رابط (تطلبه الواجهة عند الفتح) */
export interface NotificationFileRef {
  id: string;
  name: string;
  mimeType: string;
  size: number | null;
  url: null;
}

export const fileRef = (file: StoredFile): NotificationFileRef => ({
  id: file.id,
  name: file.originalName,
  mimeType: file.mimeType,
  size: file.size,
  url: null,
});

/** مرفقات إشعارات بمعرّفاتها، في استعلام واحد */
export async function attachmentsOf(
  dataSource: DataSource,
  notificationIds: string[],
): Promise<Map<string, StoredFile[]>> {
  const result = new Map<string, StoredFile[]>();
  if (!notificationIds.length) return result;
  const links = await dataSource.query<
    { notificationId: string; fileId: string }[]
  >(
    `SELECT "notificationId", "fileId" FROM notification_attachments
      WHERE "notificationId" = ANY($1::uuid[])`,
    [notificationIds],
  );
  if (!links.length) return result;
  const files = await dataSource
    .getRepository(StoredFile)
    .findBy({ id: In(links.map((l) => l.fileId)) });
  const byId = new Map(files.map((f) => [f.id, f]));
  for (const { notificationId, fileId } of links) {
    const file = byId.get(fileId);
    if (!file) continue;
    result.set(notificationId, [...(result.get(notificationId) ?? []), file]);
  }
  return result;
}

export const groupOf = (type: string): NotificationGroup =>
  isNotificationType(type) ? NOTIFICATION_TYPES[type].group : 'system';

/** أعمدة الإشعار + حالته عند المستلم + اسم المرسل (انظر INBOX_SELECT) */
export interface InboxRow {
  id: string;
  type: string;
  severity: NotificationSeverity;
  title: string;
  body: string;
  details: NotificationDetail[];
  data: Record<string, unknown>;
  entityType: string | null;
  entityId: string | null;
  link: string | null;
  requiresAck: boolean;
  createdAt: Date;
  readAt: Date | null;
  acknowledgedAt: Date | null;
  senderId: string | null;
  senderName: string | null;
}

/** SELECT لصف InboxRow: n = notifications، r = notification_recipients */
export const INBOX_SELECT = `
  n.id, n.type, n.severity, n.title, n.body, n.details, n.data,
  n."entityType", n."entityId", n.link, n."requiresAck", n."createdAt",
  r."readAt", r."acknowledgedAt", n."senderId",
  COALESCE(se."fullName", su.username) AS "senderName"`;

/** JOIN اسم المرسل (موظف إن كان له ملف، وإلا اسم المستخدم) */
export const SENDER_JOIN = `
  LEFT JOIN users su ON su.id = n."senderId"
  LEFT JOIN employees se ON se.user_id = su.id AND se."deletedAt" IS NULL`;

export const toInboxItem = (
  row: InboxRow,
  attachments: InboxItem['attachments'] = [],
): InboxItem => ({
  id: row.id,
  type: row.type,
  group: groupOf(row.type),
  severity: row.severity,
  title: row.title,
  body: row.body,
  details: row.details ?? [],
  data: row.data ?? {},
  entityType: row.entityType,
  entityId: row.entityId,
  link: row.link,
  requiresAck: row.requiresAck,
  createdAt: row.createdAt,
  readAt: row.readAt,
  acknowledgedAt: row.acknowledgedAt,
  sender:
    row.senderId && row.senderName
      ? { id: row.senderId, name: row.senderName }
      : null,
  attachments,
});

/** إشعار جديد كما يُبث لمستلميه (لم يُقرأ بعد) */
export const freshInboxItem = (
  notification: Pick<
    Notification,
    | 'id'
    | 'type'
    | 'severity'
    | 'title'
    | 'body'
    | 'details'
    | 'data'
    | 'entityType'
    | 'entityId'
    | 'link'
    | 'requiresAck'
    | 'createdAt'
    | 'senderId'
  >,
  senderName: string | null,
  attachments: NotificationFileRef[] = [],
): InboxItem =>
  toInboxItem(
    {
      ...notification,
      readAt: null,
      acknowledgedAt: null,
      senderName,
    },
    attachments,
  );
