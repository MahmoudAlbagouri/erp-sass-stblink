// التسجيل الجماعي للمكافآت والخصومات: معاينة بالأسماء والمبالغ، ثم حفظ ما اعتمده
// المستخدم منها. واحد للاثنين حتى لا يختلف سلوكهما.
import { BadRequestException, NotFoundException } from '@nestjs/common';
import Decimal from 'decimal.js';
import { EntityManager, In, QueryFailedError } from 'typeorm';
import { moneyDecimalsOf, roundMoney } from '../../common/utils/money.util';
import {
  isEmployeeVisible,
  restrictToScopedEmployeeRows,
} from '../branches/branch-scope';
import { Employee } from '../employees/entities/employee.entity';
import { Salary } from '../salaries/entities/salary.entity';
import {
  BULK_LIMIT,
  type BulkPreviewDto,
  type BulkRowDto,
} from './dto/bulk-pay.dto';

export interface BulkPreviewRow {
  employeeId: string;
  name: string;
  code: string;
  department: string | null;
  branch: string | null;
  /** null = لا راتب مسجل له فلا تُحسب نسبته */
  amount: number | null;
}

export interface BulkPreview {
  rows: BulkPreviewRow[];
  total: number;
  /** لا راتب مسجل لهم (النسبة وحدها) */
  withoutSalary: number;
}

export interface BulkResult {
  batchId: string;
  created: number;
  /** سُجّلوا في محاولة سابقة بالمعرّف نفسه */
  existing: number;
  total: number;
}

export async function previewBulk(
  manager: EntityManager,
  tenantId: string,
  dto: BulkPreviewDto,
): Promise<BulkPreview> {
  if (
    !dto.employeeIds?.length &&
    !dto.branchId &&
    !dto.departmentId &&
    !dto.all
  ) {
    throw new BadRequestException('اختر من تشملهم: موظفين أو فرعاً أو قسماً');
  }
  const qb = manager
    .createQueryBuilder(Employee, 'employee')
    .leftJoinAndSelect('employee.department', 'department')
    .leftJoinAndSelect('employee.branch', 'branch')
    .where('employee.tenantId = :tenantId', { tenantId })
    .andWhere(`employee.status = 'active'`)
    .orderBy('employee.fullName', 'ASC')
    .take(BULK_LIMIT + 1);
  if (dto.employeeIds?.length) {
    qb.andWhere('employee.id = ANY(:ids)', { ids: dto.employeeIds });
  }
  if (dto.branchId) {
    qb.andWhere('employee.branchId = :branchId', { branchId: dto.branchId });
  }
  if (dto.departmentId) {
    qb.andWhere('employee.departmentId = :departmentId', {
      departmentId: dto.departmentId,
    });
  }
  const people = await restrictToScopedEmployeeRows(qb, 'employee').getMany();
  if (people.length > BULK_LIMIT) {
    throw new BadRequestException(
      `العدد أكبر من ${BULK_LIMIT} موظف: سجّلهم على دفعات بفرع أو قسم`,
    );
  }
  const decimals = await moneyDecimalsOf(manager, tenantId);
  const wages = new Map<string, Decimal.Value>();
  if (dto.mode === 'percent' && people.length) {
    const salaries = await manager.find(Salary, {
      where: { tenantId, employeeId: In(people.map((p) => p.id)) },
    });
    for (const s of salaries) {
      wages.set(
        s.employeeId,
        dto.percentOf === 'basic' ? s.basicSalary : s.totalSalary,
      );
    }
  }
  const amountOf = (employeeId: string): number | null => {
    if (dto.mode === 'fixed') return roundMoney(dto.value, decimals);
    const wage = new Decimal(wages.get(employeeId) ?? 0);
    return wage.gt(0)
      ? roundMoney(wage.times(dto.value).div(100), decimals)
      : null;
  };
  const rows = people.map((p) => ({
    employeeId: p.id,
    name: p.fullName,
    code: p.employeeCode,
    department: p.department?.name ?? null,
    branch: p.branch?.name ?? null,
    amount: amountOf(p.id),
  }));
  return {
    rows,
    total: roundMoney(
      rows.reduce((sum, r) => sum.plus(r.amount ?? 0), new Decimal(0)),
      decimals,
    ),
    withoutSalary: rows.filter((r) => r.amount === null).length,
  };
}

/** كلهم موظفون نشطون يراهم المستخدم، وإلا لا يُحفظ شيء */
export async function assertBulkEmployees(
  manager: EntityManager,
  tenantId: string,
  rows: BulkRowDto[],
): Promise<void> {
  const people = await manager.find(Employee, {
    where: { tenantId, id: In(rows.map((r) => r.employeeId)) },
    select: { id: true, fullName: true, status: true, branchId: true },
  });
  if (
    people.length !== rows.length ||
    people.some((person) => !isEmployeeVisible(person))
  ) {
    throw new NotFoundException('بعض الموظفين غير موجودين: أعد المعاينة');
  }
  const left = people.filter((p) => String(p.status) !== 'active');
  if (left.length) {
    throw new BadRequestException(
      `انتهت خدمة ${left[0].fullName}${left.length > 1 ? ' وغيره' : ''}: أعد المعاينة`,
    );
  }
}

/**
 * يحفظ صفاً لكل موظف. `batchId` من العميل: إعادة الإرسال بعد انقطاع تكمل من لم
 * يُسجَّل، ولا تكرر من سُجّل (فهرس فريد في الجدول).
 */
export async function saveBulk(
  rows: BulkRowDto[],
  batchId: string,
  done: Set<string>,
  create: (row: BulkRowDto) => Promise<unknown>,
): Promise<BulkResult> {
  let created = 0;
  let total = new Decimal(0);
  for (const row of rows) {
    if (done.has(row.employeeId)) continue;
    try {
      await create(row);
    } catch (error) {
      // نفس الدفعة تُحفظ في طلب آخر في اللحظة نفسها
      const code = (error as { driverError?: { code?: string } }).driverError
        ?.code;
      if (error instanceof QueryFailedError && code === '23505') continue;
      throw error;
    }
    created += 1;
    total = total.plus(row.amount);
  }
  return {
    batchId,
    created,
    existing: rows.length - created,
    total: total.toNumber(),
  };
}
