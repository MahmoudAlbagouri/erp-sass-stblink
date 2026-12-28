// src/modules/salaries/salary-history.ts
//
// سجل الراتب داخل أي معاملة (تعديل الراتب، التعيين، تجديد العقد): يُسجَّل التغيير
// بتاريخ سريانه، ثم يُطابَق صف الراتب مع آخر فترة سرت حتى اليوم. المسير ونهاية
// الخدمة يقرآن صف الراتب (آخر راتب)، وبدل الإجازة يقرأ الفترات.
import { BadRequestException } from '@nestjs/common';
import { EntityManager, IsNull, LessThanOrEqual } from 'typeorm';
import Decimal from 'decimal.js';
import { addDays } from 'date-fns';
import { Salary } from './entities/salary.entity';
import {
  SalaryChange,
  SalaryChangeReason,
} from './entities/salary-change.entity';
import { Contract } from '../contracts/entities/contract.entity';
import { dayKeyOf } from '../../common/utils/date.utils';
import { tenantCalendarOf } from '../../common/utils/timezone.util';

export const SALARY_AMOUNT_FIELDS = [
  'basicSalary',
  'housingAllowance',
  'transportAllowance',
  'otherAllowances',
] as const;

export type SalaryAmounts = Record<
  (typeof SALARY_AMOUNT_FIELDS)[number],
  number
>;

/** من يسجّل التغيير (اسمه يُحفظ وقتها) */
export interface SalaryActor {
  id: string | null;
  name?: string | null;
}

/** فترة راتب: من تاريخ سريانها حتى التالية */
export interface SalaryPeriod {
  from: string;
  monthly: Decimal;
}

/** أقدم من أي خدمة: الفترة الأولى تغطي ما قبلها (لا نعرف ما سبق السجل) */
export const BEFORE_HISTORY = '0001-01-01';

export const amountsOf = (source: Partial<SalaryAmounts>): SalaryAmounts => ({
  basicSalary: Number(source.basicSalary ?? 0),
  housingAllowance: Number(source.housingAllowance ?? 0),
  transportAllowance: Number(source.transportAllowance ?? 0),
  otherAllowances: Number(source.otherAllowances ?? 0),
});

/** المبالغ المرسلة فقط (ما لم يُرسل يبقى كما هو) */
export const givenAmounts = (
  source: Partial<Record<keyof SalaryAmounts, number | null | undefined>>,
): Partial<SalaryAmounts> =>
  Object.fromEntries(
    SALARY_AMOUNT_FIELDS.filter(
      (field) => source[field] !== undefined && source[field] !== null,
    ).map((field) => [field, Number(source[field])]),
  );

export const totalOf = (amounts: SalaryAmounts): number =>
  SALARY_AMOUNT_FIELDS.reduce(
    (total, field) => total.plus(amounts[field]),
    new Decimal(0),
  ).toNumber();

export const sameAmounts = (a: SalaryAmounts, b: SalaryAmounts): boolean =>
  SALARY_AMOUNT_FIELDS.every((field) => new Decimal(a[field]).eq(b[field]));

export const dayAfter = (day: string): string =>
  dayKeyOf(addDays(new Date(`${day}T00:00:00`), 1));

/** اسم المستخدم كما يظهر في السجل (اسم الموظف، أو اسم الدخول) */
export async function actorNameOf(
  manager: EntityManager,
  userId: string | null | undefined,
): Promise<string | null> {
  if (!userId) return null;
  const [row] = await manager.query<{ name: string }[]>(
    `SELECT COALESCE(e."fullName", u.username) AS name
       FROM users u
       LEFT JOIN employees e ON e.user_id = u.id AND e."deletedAt" IS NULL
      WHERE u.id = $1`,
    [userId],
  );
  return row?.name ?? null;
}

/** فترات راتب الموظف من الأقدم، وبلا سجل: راتبه الحالي لكل المدة */
export async function salaryPeriodsOf(
  manager: EntityManager,
  employeeId: string,
  tenantId: string,
): Promise<SalaryPeriod[]> {
  const rows = await manager.find(SalaryChange, {
    select: { effectiveFrom: true, totalSalary: true },
    where: { employeeId, tenantId },
    order: { effectiveFrom: 'ASC' },
  });
  if (rows.length) {
    return rows.map((row, i) => ({
      from: i === 0 ? BEFORE_HISTORY : dayKeyOf(row.effectiveFrom),
      monthly: new Decimal(row.totalSalary),
    }));
  }
  const salary = await manager.findOne(Salary, {
    where: { employeeId, tenantId },
  });
  return salary
    ? [{ from: BEFORE_HISTORY, monthly: new Decimal(salary.totalSalary) }]
    : [];
}

/** فترات الراتب التي بدأت حتى يوم، من الأقدم بأسبابها (كشف التسوية) */
export async function salaryChangesUntil(
  manager: EntityManager,
  contract: Pick<Contract, 'employeeId' | 'tenantId' | 'startDate'>,
  until: string,
): Promise<
  { from: string; total: number; reason: string; note: string | null }[]
> {
  const { employeeId, tenantId } = contract;
  const rows = await manager.find(SalaryChange, {
    where: { employeeId, tenantId, effectiveFrom: LessThanOrEqual(until) },
    order: { effectiveFrom: 'ASC' },
  });
  if (rows.length) {
    return rows.map((row) => ({
      from: dayKeyOf(row.effectiveFrom),
      total: Number(row.totalSalary),
      reason: row.reason,
      note: row.note ?? null,
    }));
  }
  const salary = await manager.findOne(Salary, {
    where: { employeeId, tenantId },
  });
  return salary
    ? [
        {
          from: dayKeyOf(contract.startDate),
          total: Number(salary.totalSalary),
          reason: SalaryChangeReason.OPENING,
          note: null,
        },
      ]
    : [];
}

/** الراتب الساري في يوم: آخر فترة بدأت فيه أو قبله (أو أقدمها) */
export async function amountsInForce(
  manager: EntityManager,
  salary: Salary,
  day: string,
): Promise<SalaryAmounts> {
  const row =
    (await manager.findOne(SalaryChange, {
      where: {
        salaryId: salary.id,
        tenantId: salary.tenantId,
        effectiveFrom: LessThanOrEqual(day),
      },
      order: { effectiveFrom: 'DESC' },
    })) ??
    (await manager.findOne(SalaryChange, {
      where: { salaryId: salary.id, tenantId: salary.tenantId },
      order: { effectiveFrom: 'ASC' },
    }));
  return amountsOf(row ?? salary);
}

/**
 * راتب بلا سجل (قبل السجل أو من مسار لم يسجّله): يُفتح سجله براتبه الحالي من
 * بداية عقده، حتى لا يُنسب ما قبل أول تغيير للراتب الجديد.
 */
export async function ensureSalaryHistory(
  manager: EntityManager,
  salary: Salary,
): Promise<void> {
  const count = await manager.count(SalaryChange, {
    where: { salaryId: salary.id, tenantId: salary.tenantId },
  });
  if (count) return;
  const contract = await manager.findOne(Contract, {
    select: { startDate: true },
    where: { employeeId: salary.employeeId, tenantId: salary.tenantId },
    order: { startDate: 'ASC' },
  });
  const amounts = amountsOf(salary);
  await manager.save(
    manager.create(SalaryChange, {
      tenantId: salary.tenantId,
      salaryId: salary.id,
      employeeId: salary.employeeId,
      effectiveFrom: dayKeyOf(contract?.startDate ?? salary.createdAt),
      ...amounts,
      totalSalary: totalOf(amounts),
      reason: SalaryChangeReason.OPENING,
      appliedAt: new Date(),
    }),
  );
}

/**
 * يسجّل راتباً يسري من يوم: صف بنفس التاريخ يُستبدل (تصحيح لا فترة جديدة).
 * ثم يطابق صف الراتب مع ما يسري اليوم. يُستدعى داخل معاملة.
 */
export async function recordSalaryChange(
  manager: EntityManager,
  input: {
    salary: Salary;
    effectiveFrom: string;
    amounts: SalaryAmounts;
    reason: SalaryChangeReason;
    note?: string | null;
    actor?: SalaryActor | null;
  },
): Promise<SalaryChange> {
  const { salary, effectiveFrom, amounts, reason } = input;
  if (SALARY_AMOUNT_FIELDS.some((field) => amounts[field] < 0)) {
    throw new BadRequestException('مبالغ الراتب لا تكون سالبة');
  }
  const existing = await manager.findOne(SalaryChange, {
    where: { salaryId: salary.id, tenantId: salary.tenantId, effectiveFrom },
  });
  const actor = input.actor ?? null;
  const row = existing ?? manager.create(SalaryChange);
  Object.assign(row, {
    tenantId: salary.tenantId,
    salaryId: salary.id,
    employeeId: salary.employeeId,
    effectiveFrom,
    ...amounts,
    totalSalary: totalOf(amounts),
    reason,
    note: input.note?.trim() || null,
    appliedAt: null,
    createdById: actor?.id ?? null,
    createdByName:
      actor?.name ?? (await actorNameOf(manager, actor?.id ?? null)),
  });
  const saved = await manager.save(SalaryChange, row);
  await syncSalary(manager, salary);
  return saved;
}

/**
 * صف الراتب = آخر فترة سرت حتى اليوم (بتقويم الشركة)، وما سرى يُعلَّم مطبَّقاً.
 * فترات مجدولة وحدها لا تغيّره حتى يحين يومها.
 */
export async function syncSalary(
  manager: EntityManager,
  salary: Salary,
): Promise<void> {
  const { today } = await tenantCalendarOf(manager, salary.tenantId);
  const where = {
    salaryId: salary.id,
    tenantId: salary.tenantId,
    effectiveFrom: LessThanOrEqual(today),
  };
  const current = await manager.findOne(SalaryChange, {
    where,
    order: { effectiveFrom: 'DESC' },
  });
  if (!current) return;
  const amounts = amountsOf(current);
  if (!sameAmounts(amounts, amountsOf(salary))) {
    const totalSalary = totalOf(amounts);
    await manager.update(
      Salary,
      { id: salary.id, tenantId: salary.tenantId },
      { ...amounts, totalSalary },
    );
    Object.assign(salary, amounts, { totalSalary });
  }
  await manager.update(
    SalaryChange,
    { ...where, appliedAt: IsNull() },
    { appliedAt: new Date() },
  );
}
