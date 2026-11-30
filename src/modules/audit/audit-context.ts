// سياق التدقيق للطلب الحالي: ما تغيّر من سجلات أثناء تنفيذه. يملؤه مراقب
// TypeORM (audit.subscriber) تلقائياً، وأي خدمة تريد إضافة ما لا يراه المراقب
// (تحديث بـ query builder، صلاحيات دور…) تستدعي auditNote.
//
// نفس أسلوب نطاق الفروع (branches/branch-scope): AsyncLocalStorage بلا تمرير
// معامل عبر كل دالة في المشروع.
import { AsyncLocalStorage } from 'async_hooks';
import type { AuditChange } from './entities/audit-log.entity';

export interface AuditStore {
  changes: AuditChange[];
  targets: Set<string>;
  /** وصف أو كيان رئيسي حدّدته الخدمة بنفسها (يغلب المستنتج) */
  label?: string;
  entity?: { type: string; id: string; name?: string | null };
}

const storage = new AsyncLocalStorage<AuditStore>();

export const newAuditStore = (): AuditStore => ({
  changes: [],
  targets: new Set(),
});

export function runInAuditContext<T>(store: AuditStore, work: () => T): T {
  return storage.run(store, work);
}

export const currentAudit = (): AuditStore | undefined => storage.getStore();

/** أقصى سجلات تُفصَّل في الأكشن الواحد (فاتورة بمئة سطر لا تكتب مئة تفصيل) */
export const MAX_CHANGES = 40;

/** يضيف سجلاً مسّه الأكشن؛ بلا سياق (مهمة مجدولة، اختبار) لا شيء */
export function auditNote(change: AuditChange, related: string[] = []): void {
  const store = currentAudit();
  if (!store) return;
  if (store.changes.length < MAX_CHANGES) store.changes.push(change);
  if (change.id) store.targets.add(`${change.entity}:${change.id}`);
  for (const target of related) store.targets.add(target);
}

/** الكيان الرئيسي للأكشن ووصفه، حين لا يدل عليهما المسار */
export function auditSubject(
  entity: { type: string; id: string; name?: string | null },
  label?: string,
): void {
  const store = currentAudit();
  if (!store) return;
  store.entity = entity;
  if (label) store.label = label;
  store.targets.add(`${entity.type}:${entity.id}`);
}

/** سجل آخر يخصه الأكشن، فيظهر في سجل تدقيقه هو أيضاً (الموظف صاحب الطلب) */
export function auditTarget(type: string, id: string | null | undefined): void {
  if (id) currentAudit()?.targets.add(`${type}:${id}`);
}
