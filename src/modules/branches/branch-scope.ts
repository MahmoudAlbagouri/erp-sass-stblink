// src/modules/branches/branch-scope.ts
// نطاق الفروع للطلب الحالي: أي فروع يحق لصاحب الطلب أن يرى ويعمل فيها.
//
// المستخدم المقيَّد بفروع (مدير فرع، كاشير، أمين مخزن) لا يرى بيانات غيرها.
// النطاق يُحسب مرة عند بداية الطلب (BranchScopeInterceptor) ويُحفظ في سياق
// الطلب، فتقرؤه الخدمات مباشرة — بلا تمرير معامل إضافي عبر كل دالة في المشروع.
//
// بلا سياق (مهمة مجدولة، جهاز كاشير أو بصمة يتصل بمفتاحه، اختبار يستدعي الخدمة
// مباشرة) أو لمستخدم غير مقيَّد: النطاق null = كل الفروع.
//
// ونطاق الفريق بجانبه: دور نطاقه «فريقه فقط» يرى صاحبه نفسه ومن تحته في الهيكل
// (authz يحسبهم). الاثنان يُطبَّقان معاً (AND) على بيانات الموظفين: بدوال
// «Employee» أدناه، لا بدوال الفروع وحدها.
import { AsyncLocalStorage } from 'async_hooks';
import {
  BadRequestException,
  ForbiddenException,
  NotFoundException,
} from '@nestjs/common';
import { In, type ObjectLiteral, type SelectQueryBuilder } from 'typeorm';

export interface BranchScope {
  /** الفروع المسموحة */
  branchIds: readonly string[];
  /** مخازن تلك الفروع: بها تُقيَّد المستندات التجارية */
  warehouseIds: readonly string[];
}

const storage = new AsyncLocalStorage<BranchScope | null>();

/** ينفّذ `work` ونطاق الفروع `scope` نافذ على كل ما يستدعيه */
export function runInBranchScope<T>(
  scope: BranchScope | null,
  work: () => T,
): T {
  return storage.run(scope, work);
}

/** نطاق الطلب الحالي، أو null إذا لم يكن مقيَّداً */
export function currentBranchScope(): BranchScope | null {
  return storage.getStore() ?? null;
}

// قيمة لا تطابق أي معرّف: مستخدم مقيَّد بفروع بلا مخازن لا يرى شيئاً
const NOTHING = '00000000-0000-0000-0000-000000000000';
const orNothing = (ids: readonly string[]) =>
  ids.length ? [...ids] : [NOTHING];

/** مخازن النطاق لشرط IN، أو null إذا لم يكن الطلب مقيَّداً */
export function scopedWarehouseIds(): string[] | null {
  const scope = currentBranchScope();
  return scope ? orNothing(scope.warehouseIds) : null;
}

/** فروع النطاق لشرط IN، أو null إذا لم يكن الطلب مقيَّداً */
export function scopedBranchIds(): string[] | null {
  const scope = currentBranchScope();
  return scope ? orNothing(scope.branchIds) : null;
}

export function isWarehouseAllowed(warehouseId?: string | null): boolean {
  const scope = currentBranchScope();
  return !scope || (!!warehouseId && scope.warehouseIds.includes(warehouseId));
}

export function isBranchAllowed(branchId?: string | null): boolean {
  const scope = currentBranchScope();
  return !scope || (!!branchId && scope.branchIds.includes(branchId));
}

/**
 * سجل من مخزن خارج فروع المستخدم يُعامل كغير موجود (404 لا 403): لا يُكشف
 * حتى وجوده.
 */
export function assertWarehouseVisible(
  warehouseId: string | null | undefined,
  notFoundMessage: string,
): void {
  if (!isWarehouseAllowed(warehouseId)) {
    throw new NotFoundException(notFoundMessage);
  }
}

export function assertBranchVisible(
  branchId: string | null | undefined,
  notFoundMessage: string,
): void {
  if (!isBranchAllowed(branchId)) throw new NotFoundException(notFoundMessage);
}

/** اختيار صريح لمخزن خارج الفروع المسموحة (في نموذج إدخال): رفض واضح */
export function assertWarehouseAllowed(warehouseId?: string | null): void {
  if (!isWarehouseAllowed(warehouseId)) {
    throw new ForbiddenException('هذا المخزن يتبع فرعاً خارج فروعك');
  }
}

export function assertBranchAllowed(branchId?: string | null): void {
  if (!isBranchAllowed(branchId)) {
    throw new ForbiddenException('هذا الفرع خارج فروعك');
  }
}

/** يقيّد استعلاماً بمخازن النطاق. `column` مثل ‎"invoice.warehouseId"‎ */
export function restrictToScopedWarehouses<T extends ObjectLiteral>(
  qb: SelectQueryBuilder<T>,
  column: string,
): SelectQueryBuilder<T> {
  const ids = scopedWarehouseIds();
  return ids
    ? qb.andWhere(`${column} IN (:...scopedWarehouseIds)`, {
        scopedWarehouseIds: ids,
      })
    : qb;
}

/** يقيّد استعلاماً بفروع النطاق. `column` مثل ‎"employee.branchId"‎ */
export function restrictToScopedBranches<T extends ObjectLiteral>(
  qb: SelectQueryBuilder<T>,
  column: string,
): SelectQueryBuilder<T> {
  const ids = scopedBranchIds();
  return ids
    ? qb.andWhere(`${column} IN (:...scopedBranchIds)`, {
        scopedBranchIds: ids,
      })
    : qb;
}

// ═══════════════════════════ نطاق الفريق ═══════════════════════════

const teamStorage = new AsyncLocalStorage<readonly string[] | null>();

/** ينفّذ `work` وفريق المستخدم `employeeIds` نافذ (null = كل الموظفين) */
export function runInTeamScope<T>(
  employeeIds: readonly string[] | null,
  work: () => T,
): T {
  return teamStorage.run(employeeIds, work);
}

/** موظفو النطاق لشرط ANY، أو null إذا لم يكن الطلب مقيَّداً بفريق */
export function scopedEmployeeIds(): string[] | null {
  const team = teamStorage.getStore() ?? null;
  return team ? orNothing(team) : null;
}

export function isEmployeeAllowed(employeeId?: string | null): boolean {
  const team = teamStorage.getStore() ?? null;
  return !team || (!!employeeId && team.includes(employeeId));
}

type EmployeeRef = { id?: string | null; branchId?: string | null };

/** موظف داخل فروع المستخدم وفريقه */
export function isEmployeeVisible(
  employee: EmployeeRef | null | undefined,
): boolean {
  return isBranchAllowed(employee?.branchId) && isEmployeeAllowed(employee?.id);
}

/** موظف خارج فروع المستخدم أو فريقه يُعامل كغير موجود (404 لا 403) */
export function assertEmployeeVisible(
  employee: EmployeeRef | null | undefined,
  notFoundMessage: string,
): void {
  if (!isEmployeeVisible(employee)) {
    throw new NotFoundException(notFoundMessage);
  }
}

/** سجل موظف (بمعرّفه وحده) خارج الفريق: غير موجود */
export function assertEmployeeInTeam(
  employeeId: string | null | undefined,
  notFoundMessage: string,
): void {
  if (!isEmployeeAllowed(employeeId)) {
    throw new NotFoundException(notFoundMessage);
  }
}

/**
 * تغيير مدير موظف بنطاق «فريقه فقط»: المدير الجديد من الفريق، ولا يُخرج أحداً
 * من فريقه (بلا مدير = قمة الهيكل خارج فريقه). بلا نطاق فريق: لا شيء.
 */
export function assertManagerInTeam(
  managerId: string | null | undefined,
): void {
  const team = teamStorage.getStore() ?? null;
  if (!team) return;
  if (!managerId) {
    throw new BadRequestException(
      'لا تُخرج موظفاً من فريقك: اختر له مديراً من فريقك',
    );
  }
  if (!team.includes(managerId)) {
    throw new NotFoundException('المدير غير موجود');
  }
}

/**
 * مدير موظف جديد: بنطاق «فريقه فقط» يدخل الفريق دائماً — المختار من الفريق،
 * وإلا المستخدم نفسه. بلا نطاق فريق يبقى المختار كما هو.
 */
export function managerWithinTeam(
  managerId: string | null | undefined,
  ownEmployeeId: string | null | undefined,
): string | null | undefined {
  const team = teamStorage.getStore() ?? null;
  if (!team) return managerId;
  const chosen = managerId || ownEmployeeId;
  if (!chosen) {
    throw new BadRequestException(
      'حسابك غير مرتبط بملف موظف: لا فريق تضيف إليه',
    );
  }
  assertManagerInTeam(chosen);
  return chosen;
}

/** يقيّد استعلاماً بفريق النطاق. `column` معرّف الموظف مثل ‎"e.id"‎ */
export function restrictToScopedEmployees<T extends ObjectLiteral>(
  qb: SelectQueryBuilder<T>,
  column: string,
): SelectQueryBuilder<T> {
  const ids = scopedEmployeeIds();
  return ids
    ? qb.andWhere(`${column} = ANY(:scopedEmployeeIds)`, {
        scopedEmployeeIds: ids,
      })
    : qb;
}

/**
 * بيانات موظفين: فروع النطاق وفريقه معاً. `alias` اسم جدول الموظفين في
 * الاستعلام (يُقيَّد ‎alias.branchId‎ و‎alias.id‎).
 */
export function restrictToScopedEmployeeRows<T extends ObjectLiteral>(
  qb: SelectQueryBuilder<T>,
  alias: string,
): SelectQueryBuilder<T> {
  restrictToScopedBranches(qb, `${alias}.branchId`);
  return restrictToScopedEmployees(qb, `${alias}.id`);
}

/**
 * شرط find لسجل يتبع موظفاً (سلفة، إجازة، عقد...): موظفو فروع النطاق وفريقه.
 * يُفرد داخل where: ‎{ tenantId, ...scopedEmployeeWhere() }‎
 */
export function scopedEmployeeWhere(): {
  employee?: {
    branchId?: ReturnType<typeof In<string>>;
    id?: ReturnType<typeof In<string>>;
  };
} {
  const branchIds = scopedBranchIds();
  const employeeIds = scopedEmployeeIds();
  if (!branchIds && !employeeIds) return {};
  return {
    employee: {
      ...(branchIds && { branchId: In(branchIds) }),
      ...(employeeIds && { id: In(employeeIds) }),
    },
  };
}
