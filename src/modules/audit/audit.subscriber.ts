import { Injectable, OnModuleInit } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import {
  DataSource,
  EntityMetadata,
  EntitySubscriberInterface,
  InsertEvent,
  RemoveEvent,
  SoftRemoveEvent,
  UpdateEvent,
} from 'typeorm';
import {
  AUDIT_ENTITIES,
  AUDIT_FIELD_LABELS,
  AUDIT_IGNORED_TABLES,
  auditNameOf,
  auditValue,
  isSecretField,
  NOISE_FIELDS,
} from './audit-catalog';
import { auditNote, currentAudit } from './audit-context';
import type {
  AuditChange,
  AuditFieldChange,
} from './entities/audit-log.entity';

const MAX_FIELDS = 25;

/**
 * يراقب كل حفظ عبر TypeORM أثناء طلب المستخدم ويسجّل ما تغيّر (قبل/بعد) في
 * سياق التدقيق — لكل كيانات المشروع بلا سطر واحد في موديولاتها.
 *
 * يرى `save` و`remove` و`softRemove`؛ أما `update` بشرط وquery builder فلا
 * تحمل القيم القديمة: الأكشن نفسه يُسجَّل، ومن أراد التفصيل ينادي auditNote.
 */
@Injectable()
export class AuditSubscriber
  implements EntitySubscriberInterface, OnModuleInit
{
  constructor(@InjectDataSource() private readonly dataSource: DataSource) {}

  onModuleInit(): void {
    if (!this.dataSource.subscribers.includes(this)) {
      this.dataSource.subscribers.push(this);
    }
  }

  afterInsert(event: InsertEvent<object>): void {
    this.note(event.metadata, event.entity, 'create', []);
  }

  afterUpdate(event: UpdateEvent<object>): void {
    if (!currentAudit() || !event.entity || !event.databaseEntity) return;
    const before = event.databaseEntity as Record<string, unknown>;
    const after = event.entity as Record<string, unknown>;
    const fields: AuditFieldChange[] = [];

    for (const column of event.updatedColumns) {
      const field = column.propertyName;
      if (NOISE_FIELDS.has(field)) continue;
      const change = fieldChange(field, before[field], after[field]);
      if (change) fields.push(change);
    }
    for (const relation of event.updatedRelations) {
      const field = relation.propertyName;
      const change = fieldChange(field, before[field], after[field]);
      if (change) fields.push(change);
    }
    if (!fields.length) return;
    this.note(
      event.metadata,
      { ...before, ...after },
      'update',
      fields.slice(0, MAX_FIELDS),
    );
  }

  afterRemove(event: RemoveEvent<object>): void {
    const entity = event.databaseEntity ?? event.entity;
    this.note(event.metadata, entity, 'delete', [], event.entityId);
  }

  afterSoftRemove(event: SoftRemoveEvent<object>): void {
    const entity = event.databaseEntity ?? event.entity;
    this.note(event.metadata, entity, 'delete', [], event.entityId);
  }

  private note(
    metadata: EntityMetadata,
    entity: object | undefined,
    action: AuditChange['action'],
    fields: AuditFieldChange[],
    removedId?: unknown,
  ): void {
    if (!currentAudit() || !entity) return;
    const table = metadata.tableName;
    if (AUDIT_IGNORED_TABLES.has(table) || metadata.isJunction) return;

    const record = entity as Record<string, unknown>;
    const known = AUDIT_ENTITIES[table];
    const employeeId = idText(record.employeeId);
    auditNote(
      {
        entity: known?.type ?? table,
        entityLabel: known?.label ?? metadata.name,
        id: idText(record.id) ?? idText(removedId),
        name: auditNameOf(record),
        action,
        fields,
      },
      employeeId ? [`employee:${employeeId}`] : [],
    );
  }
}

function fieldChange(
  field: string,
  before: unknown,
  after: unknown,
): AuditFieldChange | null {
  const label = AUDIT_FIELD_LABELS[field] ?? field;
  if (isSecretField(field)) return { field, label, from: '••••', to: '••••' };
  const from = dayText(auditValue(before));
  const to = dayText(auditValue(after));
  if (from === to || sameNumber(from, to)) return null;
  return { field, label, from, to };
}

const idText = (value: unknown): string | null => {
  if (typeof value === 'string') return value;
  if (value && typeof value === 'object') {
    const id = (value as { id?: unknown }).id;
    return typeof id === 'string' ? id : null;
  }
  return null;
};

/** عمود date يعود نصاً ويُحفظ Date: يُقارنان بصيغة اليوم الواحدة */
const dayText = (value: string | null): string | null =>
  value?.endsWith('T00:00:00.000Z') ? value.slice(0, 10) : value;

const NUMERIC = /^-?\d+(\.\d+)?$/;
/** عمود numeric يعود نصاً: "500.000" و500 قيمة واحدة */
const sameNumber = (a: string | null, b: string | null): boolean =>
  !!a && !!b && NUMERIC.test(a) && NUMERIC.test(b) && Number(a) === Number(b);
