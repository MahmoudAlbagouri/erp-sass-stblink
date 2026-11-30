import {
  CallHandler,
  ExecutionContext,
  Injectable,
  NestInterceptor,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import type { Request, Response } from 'express';
import { mergeMap, Observable } from 'rxjs';
import {
  PERMISSIONS_KEY,
  type PermissionMetadata,
} from '../../common/decorators/permissions.decorator';
import type { CurrentUserData } from '../../common/types/auth.types';
import { AUDIT_MODULE_LABELS, MODULE_ENTITY } from './audit-catalog';
import {
  type AuditStore,
  newAuditStore,
  runInAuditContext,
} from './audit-context';
import { AUDIT_OPTIONS, type AuditOptions } from './audit.decorator';
import { AuditService } from './audit.service';
import type {
  AuditAction,
  AuditActorKind,
  AuditChange,
} from './entities/audit-log.entity';

const MUTATING = new Set(['POST', 'PUT', 'PATCH', 'DELETE']);
/** عنوان المسار في التوثيق (يكتبه مترجم Swagger من تعليق الدالة) */
const API_OPERATION = 'swagger/apiOperation';

/**
 * لا تُسجَّل: حركة أجهزة (بصمة، قراءة إشعارات)، تجديد جلسة، ورفع ملف قبل أن
 * يُربط بسجله، ومعاينات لا تحفظ شيئاً.
 */
const IGNORED_PATHS = [
  /^\/iclock/,
  /^\/attendance-push/,
  /^\/auth\/(?!support)/,
  /^\/notifications\/(read|read-all|hide-read|preferences|[^/]+\/ack)/,
  /^\/files\//,
  /\/preview$/,
  /\/calculate(\/|$)/,
  /^\/pos\/device\/(display|heartbeat|sync-state)/,
];

type AuditRequest = Request & {
  user?: CurrentUserData;
  posContext?: {
    device: { id: string; name: string; tenantId: string };
    userId?: string;
  };
  driver?: { id: string; name: string; tenantId: string };
};

interface Actor {
  kind: AuditActorKind;
  tenantId: string | null;
  userId: string | null;
  name?: string | null;
}

/**
 * عام على كل المسارات: أي طلب غيّر شيئاً (POST/PUT/PATCH/DELETE) ونجح، وأي
 * تصدير، يُكتب في سجل التدقيق بمنفّذه — بلا سطر في الموديولات. ما تغيّر من
 * سجلات يجمعه AuditSubscriber أثناء التنفيذ. طلب فشل لا يُسجَّل (لم يحدث شيء)،
 * وإعادة إرسال عملية أوفلاين نُفّذت من قبل لا تُسجَّل مرتين.
 */
/** وصف المسار جملة شارحة أحياناً: يُسجَّل أولها (قبل النقطتين أو الشرطة) */
const shortLabel = (summary: string): string =>
  summary.length > 45 ? summary.split(/:|\.\s|\s—\s|؛/)[0].trim() : summary;

@Injectable()
export class AuditInterceptor implements NestInterceptor {
  constructor(
    private readonly audit: AuditService,
    private readonly reflector: Reflector,
  ) {}

  intercept(context: ExecutionContext, next: CallHandler): Observable<unknown> {
    if (context.getType() !== 'http') return next.handle();
    const request = context.switchToHttp().getRequest<AuditRequest>();
    const path = request.path;
    const isExport = request.method === 'GET' && /\/export(\/|-|$)/.test(path);
    if (!MUTATING.has(request.method) && !isExport) return next.handle();

    const options = this.reflector.getAllAndOverride<AuditOptions | undefined>(
      AUDIT_OPTIONS,
      [context.getHandler(), context.getClass()],
    );
    if (
      options?.enabled === false ||
      IGNORED_PATHS.some((pattern) => pattern.test(path))
    ) {
      return next.handle();
    }

    const store = newAuditStore();
    const startedAt = Date.now();
    return new Observable<unknown>((subscriber) =>
      runInAuditContext(store, () =>
        next
          .handle()
          .pipe(
            mergeMap(async (data: unknown) => {
              await this.write(context, store, data, startedAt, options);
              return data;
            }),
          )
          .subscribe(subscriber),
      ),
    );
  }

  private async write(
    context: ExecutionContext,
    store: AuditStore,
    data: unknown,
    startedAt: number,
    options: AuditOptions | undefined,
  ): Promise<void> {
    const http = context.switchToHttp();
    const request = http.getRequest<AuditRequest>();
    const response = http.getResponse<Response>();
    if (response.getHeader('Idempotent-Replayed')) return;

    const actor = actorOf(request);
    if (!actor) return;

    const module = request.path.split('/')[1] || 'other';
    const entity = this.entityOf(request, store, data, module, options);
    const targets = new Set(store.targets);
    if (entity.type && entity.id) targets.add(`${entity.type}:${entity.id}`);

    await this.audit.record({
      tenantId: actor.tenantId,
      actorKind: actor.kind,
      userId: actor.userId,
      userName: actor.name ?? null,
      action: actionOf(request, store.changes),
      module,
      label: store.label ?? options?.label ?? this.labelOf(context, request),
      method: request.method,
      path: request.originalUrl.split('?')[0],
      entityType: entity.type,
      entityId: entity.id,
      entityName: entity.name,
      changes: store.changes,
      targets: [...targets],
      ip: request.ip ?? null,
      userAgent: request.headers['user-agent'] ?? null,
      durationMs: Date.now() - startedAt,
    });
  }

  /** الكيان الرئيسي: ما حدّدته الخدمة، وإلا معرّف المسار، وإلا أول ما تغيّر */
  private entityOf(
    request: AuditRequest,
    store: AuditStore,
    data: unknown,
    module: string,
    options: AuditOptions | undefined,
  ): { type: string | null; id: string | null; name: string | null } {
    if (store.entity) {
      const { type, id, name } = store.entity;
      const change = store.changes.find((c) => c.id === id);
      return { type, id, name: name ?? change?.name ?? null };
    }
    const params = request.params as Record<string, string | undefined>;
    const type = options?.entity ?? MODULE_ENTITY[module] ?? null;
    const ofType = store.changes.find((c) => c.entity === type);
    const created =
      data && typeof data === 'object'
        ? (data as { id?: unknown }).id
        : undefined;
    const id =
      params.id ??
      ofType?.id ??
      (typeof created === 'string' ? created : null) ??
      store.changes[0]?.id ??
      null;
    const change = store.changes.find((c) => c.id === id);
    return {
      type: change?.entity ?? type,
      id,
      name: change?.name ?? ofType?.name ?? store.changes[0]?.name ?? null,
    };
  }

  /** وصف الأكشن: عنوان المسار في Swagger، ثم اسم صلاحيته، ثم الموديول */
  private labelOf(context: ExecutionContext, request: AuditRequest): string {
    const operation = this.reflector.get<{ summary?: string } | undefined>(
      API_OPERATION,
      context.getHandler(),
    );
    if (operation?.summary) return shortLabel(operation.summary);
    const permissions = this.reflector.getAllAndOverride<
      (string | PermissionMetadata)[] | undefined
    >(PERMISSIONS_KEY, [context.getHandler(), context.getClass()]);
    const first = permissions?.[0];
    if (first && typeof first !== 'string') return first.labelAr;
    const module = request.path.split('/')[1] ?? '';
    return `${METHOD_LABEL[request.method] ?? request.method} — ${
      AUDIT_MODULE_LABELS[module] ?? module
    }`;
  }
}

const METHOD_LABEL: Record<string, string> = {
  POST: 'إضافة أو تنفيذ',
  PUT: 'تعديل',
  PATCH: 'تعديل',
  DELETE: 'حذف',
  GET: 'تصدير',
};

function actorOf(request: AuditRequest): Actor | null {
  const { user, posContext, driver } = request;
  if (user) {
    return {
      kind: user.supportBy ? 'support' : 'user',
      tenantId: user.tenantId ?? null,
      userId: user.supportBy ?? user.id,
    };
  }
  if (posContext) {
    return {
      kind: 'pos',
      tenantId: posContext.device.tenantId,
      userId: posContext.userId ?? null,
      name: posContext.userId ? null : `كاشير: ${posContext.device.name}`,
    };
  }
  if (driver) {
    return {
      kind: 'driver',
      tenantId: driver.tenantId,
      userId: null,
      name: `طيار: ${driver.name}`,
    };
  }
  return null;
}

/** نوع الأكشن: القرار من الجسم (اعتماد/رفض)، وإلا من الطريقة وما تغيّر */
function actionOf(request: AuditRequest, changes: AuditChange[]): AuditAction {
  if (request.method === 'GET') return 'export';
  if (request.method === 'DELETE') return 'delete';
  const body = (request.body ?? {}) as Record<string, unknown>;
  const decision = body.status ?? body.newStatus ?? body.decision;
  if (decision === 'approved') return 'approve';
  if (decision === 'rejected' || decision === 'cancelled') return 'reject';
  if (request.method === 'PATCH' || request.method === 'PUT') return 'update';
  if (/\/(approve|post|issue|confirm)$/.test(request.path)) return 'approve';
  if (changes.some((c) => c.action === 'create')) return 'create';
  if (changes.some((c) => c.action === 'update')) return 'update';
  if (changes.some((c) => c.action === 'delete')) return 'delete';
  return 'other';
}
