// src/modules/branches/branch-scope.interceptor.ts
import {
  CallHandler,
  ExecutionContext,
  ForbiddenException,
  Injectable,
  NestInterceptor,
  NotFoundException,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { InjectDataSource } from '@nestjs/typeorm';
import { from, Observable, switchMap } from 'rxjs';
import { DataSource } from 'typeorm';
import { COMPANY_WIDE_MESSAGE } from '../../common/constants/data-scope';
import {
  ANY_EMPLOYEE_KEY,
  COMPANY_WIDE_KEY,
} from '../../common/decorators/data-scope.decorator';
import type { AuthenticatedRequest } from '../../common/types/auth.types';
import { BranchScope, runInBranchScope, runInTeamScope } from './branch-scope';

interface ScopeRow {
  branchId: string;
  warehouseId: string | null;
}

/**
 * يحسب نطاق فروع صاحب الطلب ويجعله نافذاً على كل ما ينفّذه الطلب، ومعه فريقه
 * إن كان نطاق دوره «فريقه فقط» (authz حسبه). ولمن نطاقه فريقه: يمنع المسارات
 * المعلّمة `@CompanyWide()`، ويعامل أي `employeeId` خارج فريقه في المسار أو
 * الاستعلام أو الجسم كغير موجود — شبكة أمان فوق تقييد كل خدمة.
 *
 * الفروع نفسها تأتي من التوكن (تتغيّر مع أول تجديد له، أي خلال دقائق من تعديل
 * فروع المستخدم)، أما مخازنها فتُقرأ الآن: مخزن أُضيف للفرع قبل لحظة يظهر
 * فوراً. المستخدم غير المقيَّد لا يكلّف استعلاماً.
 */
@Injectable()
export class BranchScopeInterceptor implements NestInterceptor {
  constructor(
    @InjectDataSource() private readonly dataSource: DataSource,
    private readonly reflector: Reflector,
  ) {}

  intercept(context: ExecutionContext, next: CallHandler): Observable<unknown> {
    if (context.getType() !== 'http') return next.handle();

    const request = context
      .switchToHttp()
      .getRequest<Partial<AuthenticatedRequest>>();
    const { user } = request;
    const team = teamOf(user);
    if (team) this.guardTeam(context, request, team);

    return from(this.resolve(user)).pipe(
      switchMap(
        (scope) =>
          new Observable<unknown>((subscriber) =>
            runInBranchScope(scope, () =>
              runInTeamScope(team, () => next.handle().subscribe(subscriber)),
            ),
          ),
      ),
    );
  }

  private guardTeam(
    context: ExecutionContext,
    request: Partial<AuthenticatedRequest>,
    team: readonly string[],
  ): void {
    const targets = [context.getHandler(), context.getClass()];
    if (this.reflector.getAllAndOverride<boolean>(COMPANY_WIDE_KEY, targets)) {
      throw new ForbiddenException(COMPANY_WIDE_MESSAGE);
    }
    if (this.reflector.getAllAndOverride<boolean>(ANY_EMPLOYEE_KEY, targets)) {
      return;
    }
    const allowed = new Set(team);
    const outside = targetEmployees(request).some((id) => !allowed.has(id));
    if (outside) throw new NotFoundException('الموظف غير موجود');
  }

  private async resolve(
    user: AuthenticatedRequest['user'] | undefined,
  ): Promise<BranchScope | null> {
    const branchIds = user?.branchIds ?? [];
    if (!user?.tenantId || user.isSuperAdmin || user.isSystemAdmin) return null;
    if (!branchIds.length) return null;

    // tenantId في الشرط: توكن لا يستطيع أن يفتح فرع شركة أخرى
    const rows = await this.dataSource.query<ScopeRow[]>(
      `SELECT b.id AS "branchId", w.id AS "warehouseId"
         FROM branches b
         LEFT JOIN warehouses w
           ON w."branchId" = b.id AND w."deletedAt" IS NULL
        WHERE b."tenantId" = $1 AND b.id = ANY($2::uuid[])
          AND b."deletedAt" IS NULL`,
      [user.tenantId, branchIds],
    );

    return {
      branchIds: [...new Set(rows.map((row) => row.branchId))],
      warehouseIds: rows.flatMap((row) =>
        row.warehouseId ? [row.warehouseId] : [],
      ),
    };
  }
}

/** فريق صاحب الطلب إن كان نطاق دوره team (مدير الشركة لا يُقيَّد) */
function teamOf(
  user: AuthenticatedRequest['user'] | undefined,
): readonly string[] | null {
  if (!user?.tenantId || user.isSuperAdmin || user.isSystemAdmin) return null;
  return user.dataScope === 'team' ? (user.teamEmployeeIds ?? []) : null;
}

/** الموظفون المقصودون بالطلب: `employeeId`/`employeeIds` في المسار والاستعلام والجسم */
function targetEmployees(request: Partial<AuthenticatedRequest>): string[] {
  const ids: unknown[] = [];
  const read = (source: unknown) => {
    if (!source || typeof source !== 'object') return;
    const record = source as Record<string, unknown>;
    ids.push(record.employeeId);
    const many = record.employeeIds;
    if (Array.isArray(many)) ids.push(...(many as unknown[]));
  };
  read(request.params);
  read(request.query);
  read(request.body);
  return ids.filter(
    (id): id is string => typeof id === 'string' && id.length > 0,
  );
}
