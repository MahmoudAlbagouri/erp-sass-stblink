// مسار اعتماد الطلبات حسب الهيكل التنظيمي: من عليه أن يقرر، ومن قرر فعلاً وبأي
// صفة. لا يعرف شيئاً عن الطلب نفسه (إجازة، قرض…): موديوله ينفّذ أثر القرار.
import { ForbiddenException, Injectable } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import { DataSource, EntityManager } from 'typeorm';
import type { CurrentUserData } from '../../common/types/auth.types';
import { tenantCalendarOf } from '../../common/utils/timezone.util';
import { HrSettingsService } from '../hr-settings/hr-settings.service';
import {
  type ApprovalCapacity,
  RequestApproval,
  type RequestType,
} from './entities/request-approval.entity';
import { managerChain, substitutedBy } from './org.util';
import type { RejectReason } from './reject-reasons';

export interface RequestRef {
  tenantId: string;
  type: RequestType;
  requestId: string;
  /** صاحب الطلب */
  employeeId: string;
}

/** من يقرر: المستخدم وصلاحية الاعتماد لهذا النوع */
export interface DecisionActor {
  id: string;
  employeeId?: string | null;
  isSuperAdmin: boolean;
  isSystemAdmin?: boolean;
  permissions?: string[];
}

export interface DecisionCapacity {
  capacity: ApprovalCapacity;
  onBehalfOf: string | null;
}

export const actorOf = (user: CurrentUserData): DecisionActor => ({
  id: user.id,
  employeeId: user.employeeId ?? null,
  isSuperAdmin: user.isSuperAdmin,
  isSystemAdmin: user.isSystemAdmin,
  permissions: user.permissions,
});

@Injectable()
export class ApprovalsService {
  constructor(
    @InjectDataSource() private readonly dataSource: DataSource,
    private readonly settings: HrSettingsService,
  ) {}

  /**
   * يفتح مسار طلب جديد: سطر التقديم، ثم المديرون المنتظَر قرارهم (حسب دورة
   * الشركة)، ثم صاحب الصلاحية. مدير بلا حساب دخول يُتخطّى لمن فوقه.
   *
   * `managers: false`: طلب إداري (مكافأة، خصم) يقرره صاحب الصلاحية وحده.
   */
  async open(
    ref: RequestRef,
    actorUserId: string | null | undefined,
    options: { managers?: boolean; manager?: EntityManager } = {},
  ): Promise<void> {
    const manager = options.manager ?? this.dataSource.manager;
    const { tenantId, employeeId } = ref;
    const policy = await this.settings.get(tenantId, manager);
    const base = {
      tenantId,
      requestType: ref.type,
      requestId: ref.requestId,
      employeeId,
    };
    const rows: Partial<RequestApproval>[] = [
      {
        ...base,
        step: 0,
        kind: 'submitted',
        status: 'done',
        decidedById: actorUserId ?? null,
        decidedByName: await this.userName(manager, actorUserId),
        decidedAt: new Date(),
      },
    ];

    if (options.managers !== false) {
      const levels =
        policy.approvalMode === 'sequential' ? policy.approvalLevels : 1;
      const approvers = (await managerChain(manager, tenantId, employeeId))
        .filter((m) => m.userId)
        .slice(0, levels);
      for (const approver of approvers) {
        rows.push({
          ...base,
          step: rows.length,
          kind: 'manager',
          level: approver.level,
          approverEmployeeId: approver.employeeId,
          approverName: approver.fullName,
        });
      }
    }
    // قرار واحد يكفي: المدير أو صاحب الصلاحية، فالخطوة واحدة إن كان له مدير
    if (policy.approvalMode === 'sequential' || rows.length === 1) {
      rows.push({ ...base, step: rows.length, kind: 'final' });
    }
    const repo = manager.getRepository(RequestApproval);
    await repo.save(rows.map((row) => repo.create(row)));
  }

  steps(
    ref: Pick<RequestRef, 'tenantId' | 'type' | 'requestId'>,
    manager: EntityManager = this.dataSource.manager,
  ): Promise<RequestApproval[]> {
    return manager.find(RequestApproval, {
      where: {
        tenantId: ref.tenantId,
        requestType: ref.type,
        requestId: ref.requestId,
      },
      order: { step: 'ASC' },
    });
  }

  /**
   * بأي صفة يقرر هذا المستخدم في الطلب الآن؟ null = لا يحق له (أو ليس دوره).
   * صاحب الطلب لا يقرر في طلبه ولو ملك الصلاحية — إلا مدير الشركة.
   */
  async capacityOf(
    ref: RequestRef,
    actor: DecisionActor,
    permission: string,
    manager: EntityManager = this.dataSource.manager,
  ): Promise<DecisionCapacity | null> {
    if (actor.isSuperAdmin || actor.isSystemAdmin) {
      const own = await this.managerCapacity(ref, actor, manager);
      return own ?? { capacity: 'admin', onBehalfOf: null };
    }
    if (actor.employeeId && actor.employeeId === ref.employeeId) return null;

    const policy = await this.settings.get(ref.tenantId, manager);
    const current = (await this.steps(ref, manager)).find(
      (s) => s.status === 'pending',
    );
    const asManager = await this.managerCapacity(ref, actor, manager);
    const byPermission: DecisionCapacity | null = actor.permissions?.includes(
      permission,
    )
      ? { capacity: 'permission', onBehalfOf: null }
      : null;

    if (policy.approvalMode === 'sequential' && current) {
      return current.kind === 'manager' ? asManager : byPermission;
    }
    return asManager ?? byPermission;
  }

  /** صفته في الهيكل: المدير المنتظَر، أو من فوقه، أو بديل عن أحدهم في إجازته */
  private async managerCapacity(
    ref: RequestRef,
    actor: DecisionActor,
    manager: EntityManager,
  ): Promise<DecisionCapacity | null> {
    if (!actor.employeeId) return null;
    const chain = await managerChain(manager, ref.tenantId, ref.employeeId);
    const expected = new Set(
      (await this.steps(ref, manager))
        .filter((s) => s.kind === 'manager' && s.status === 'pending')
        .map((s) => s.approverEmployeeId),
    );
    if (expected.has(actor.employeeId)) {
      return { capacity: 'manager', onBehalfOf: null };
    }
    const own = chain.find((m) => m.employeeId === actor.employeeId);
    if (own) {
      return {
        capacity: own.level === 1 ? 'manager' : 'upper_manager',
        onBehalfOf: null,
      };
    }
    const { today } = await tenantCalendarOf(manager, ref.tenantId);
    const absent = (
      await substitutedBy(manager, ref.tenantId, actor.employeeId, today)
    ).find(
      (a) =>
        expected.has(a.employeeId) ||
        chain.some((m) => m.employeeId === a.employeeId),
    );
    return absent
      ? { capacity: 'substitute', onBehalfOf: absent.fullName }
      : null;
  }

  /** صفة من يقرر، أو رفض يقول لماذا: طلبه هو، أو دور مديره أولاً، أو ليس له */
  async assertMayDecide(
    ref: RequestRef,
    actor: DecisionActor,
    permission: string,
    manager: EntityManager = this.dataSource.manager,
  ): Promise<DecisionCapacity> {
    const capacity = await this.capacityOf(ref, actor, permission, manager);
    if (capacity) return capacity;
    if (actor.employeeId === ref.employeeId) {
      throw new ForbiddenException('لا يمكنك البتّ في طلبك أنت');
    }
    const current = (await this.steps(ref, manager)).find(
      (s) => s.status === 'pending',
    );
    if (current?.kind === 'manager' && current.approverName) {
      throw new ForbiddenException(
        `الطلب بانتظار موافقة المدير ${current.approverName} أولاً`,
      );
    }
    throw new ForbiddenException('البتّ في هذا الطلب ليس من صلاحيتك');
  }

  /**
   * يسجّل قرار المستخدم في مسار الطلب ويقول هل حُسم (`final`): في الدورة
   * المتتابعة اعتماد المدير خطوة يبقى بعدها صاحب الصلاحية، والرفض يحسم دائماً.
   *
   * `reopen`: قرار بعد حسم (إلغاء اعتماد) — يُضاف سطراً جديداً.
   *
   * يُستدعى داخل معاملة قُفل فيها صف الطلب (`lockRequest`): قراران معاً لا يُسجَّلان.
   */
  async decide(
    ref: RequestRef,
    actor: DecisionActor,
    permission: string,
    decision: {
      status: 'approved' | 'rejected';
      notes?: string | null;
      reasonCode?: RejectReason | null;
      reopen?: boolean;
    },
    manager: EntityManager,
  ): Promise<{ final: boolean; capacity: DecisionCapacity }> {
    const capacity = await this.assertMayDecide(
      ref,
      actor,
      permission,
      manager,
    );
    const steps = await this.steps(ref, manager);
    const current = steps.find((s) => s.status === 'pending');

    const repo = manager.getRepository(RequestApproval);
    const stamp = {
      status: decision.status,
      decidedById: actor.id,
      decidedByName: await this.userName(manager, actor.id),
      capacity: capacity.capacity,
      onBehalfOf: capacity.onBehalfOf,
      decidedAt: new Date(),
      notes: decision.notes?.trim() || null,
      reasonCode:
        decision.status === 'rejected' ? (decision.reasonCode ?? null) : null,
    };

    if (!current || decision.reopen) {
      // طلب قُدِّم قبل مسارات الاعتماد، أو تراجع عن قرار سابق
      await repo.save(
        repo.create({
          ...stamp,
          tenantId: ref.tenantId,
          requestType: ref.type,
          requestId: ref.requestId,
          employeeId: ref.employeeId,
          step: (steps.at(-1)?.step ?? 0) + 1,
          kind: 'final',
        }),
      );
      return { final: true, capacity };
    }

    await repo.save({ ...current, ...stamp });
    const rest = steps.filter(
      (s) => s.status === 'pending' && s.id !== current.id,
    );
    // مدير الشركة أو مدير أعلى قرر: مديرو المستويات الأدنى منه لا يُنتظرون
    const policy = await this.settings.get(ref.tenantId, manager);
    const final =
      decision.status === 'rejected' ||
      capacity.capacity === 'admin' ||
      policy.approvalMode === 'single' ||
      rest.length === 0;
    if (final) {
      for (const step of rest) {
        await repo.save({ ...step, status: 'skipped' as const });
      }
      return { final: true, capacity };
    }
    if (capacity.capacity === 'upper_manager' && actor.employeeId) {
      const chain = await managerChain(manager, ref.tenantId, ref.employeeId);
      const level =
        chain.find((m) => m.employeeId === actor.employeeId)?.level ?? 0;
      const passed = rest.filter(
        (s) => s.kind === 'manager' && (s.level ?? 0) <= level,
      );
      for (const step of passed) {
        await repo.save({ ...step, status: 'skipped' as const });
      }
      if (passed.length === rest.length) return { final: true, capacity };
    }
    return { final: false, capacity };
  }

  /**
   * يسجّل قرار صاحب الصلاحية بلا فحص صفته: للطلبات الإدارية (مكافأة، خصم)
   * التي تحرس صلاحيةُ مسارها القرارَ نفسه.
   */
  async record(
    ref: RequestRef,
    actorUserId: string | null | undefined,
    status: 'approved' | 'rejected',
    notes?: string | null,
  ): Promise<void> {
    const manager = this.dataSource.manager;
    const repo = manager.getRepository(RequestApproval);
    const steps = await this.steps(ref, manager);
    const current = steps.find((s) => s.status === 'pending');
    await repo.save(
      repo.create({
        ...(current ?? {
          tenantId: ref.tenantId,
          requestType: ref.type,
          requestId: ref.requestId,
          employeeId: ref.employeeId,
          step: (steps.at(-1)?.step ?? 0) + 1,
          kind: 'final' as const,
        }),
        status,
        decidedById: actorUserId ?? null,
        decidedByName: await this.userName(manager, actorUserId),
        capacity: 'permission' as const,
        decidedAt: new Date(),
        notes: notes?.trim() || null,
      }),
    );
  }

  /** الطلب سُحب من صاحبه: ما بقي من مساره لا يُنتظر */
  async withdraw(
    ref: Pick<RequestRef, 'tenantId' | 'type' | 'requestId'>,
    manager: EntityManager = this.dataSource.manager,
  ): Promise<void> {
    await manager.update(
      RequestApproval,
      {
        tenantId: ref.tenantId,
        requestType: ref.type,
        requestId: ref.requestId,
        status: 'pending',
      },
      { status: 'skipped' },
    );
  }

  /** حسابات من عليهم القرار الآن في الهيكل (المدير، أو بديله إن كان في إجازة) */
  async currentApproverUserIds(
    ref: Pick<RequestRef, 'tenantId' | 'type' | 'requestId'>,
  ): Promise<string[]> {
    const manager = this.dataSource.manager;
    const current = (await this.steps(ref, manager)).find(
      (s) => s.status === 'pending',
    );
    if (!current?.approverEmployeeId) return [];
    const { today } = await tenantCalendarOf(manager, ref.tenantId);
    const rows = await manager.query<{ id: string }[]>(
      `SELECT u.id FROM employees e JOIN users u ON u.id = e.user_id
        WHERE e.tenant_id = $1::uuid AND u.deleted_at IS NULL AND u.status = 'active'
          AND (e.id = $2 OR e.id IN (
            SELECT l.substitute_employee_id FROM leave_requests l
             WHERE l.tenant_id = ($1::uuid)::text AND l."employeeId" = $2
               AND l.status = 'approved' AND l.substitute_employee_id IS NOT NULL
               AND l."startDate" <= $3::date AND l."endDate" >= $3::date))`,
      [ref.tenantId, current.approverEmployeeId, today],
    );
    return rows.map((r) => r.id);
  }

  private async userName(
    manager: EntityManager,
    userId: string | null | undefined,
  ): Promise<string | null> {
    if (!userId) return null;
    const rows = await manager.query<{ name: string }[]>(
      `SELECT COALESCE(e."fullName", u.username) AS name
         FROM users u
         LEFT JOIN employees e ON e.user_id = u.id AND e."deletedAt" IS NULL
        WHERE u.id = $1`,
      [userId],
    );
    return rows[0]?.name ?? null;
  }
}
