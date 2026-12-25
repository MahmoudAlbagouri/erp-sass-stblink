// src/modules/attendance/attendance-lock.service.ts
// قفل فترة الحضور: ما بعد إقفاله لا يُعدَّل يدوياً — لا بصمة يدوية ولا تعديل ولا
// استيراد ولا عطلة بأثر رجعي. يُقفل اليوم بطريقين:
//  - قفل الشركة حتى تاريخ (يضعه المسؤول، ويرفعه بصلاحيته مع تسجيل من فعل).
//  - شهر صُرف راتب الموظف عنه: مقفل له دائماً (المال خرج بأرقام ذلك الشهر).
// بصمات الأجهزة تُقبل دائماً: الجهاز لا يُرفض منه شيء.
import { ConflictException, Injectable } from '@nestjs/common';
import { DataSource, EntityManager } from 'typeorm';
import { AttendanceSettings } from './entities/attendance-settings.entity';

export interface AttendanceLockView {
  /** آخر يوم مقفل للشركة كلها (null = لا قفل يدوي) */
  lockedThrough: string | null;
  lockedAt: Date | null;
  lockedByName: string | null;
  /** الأشهر التي صُرف فيها مسير (YYYY-MM): مقفلة لموظفيها */
  disbursedMonths: string[];
}

/** يقول هل يوم موظف مقفل، ولماذا (null = مفتوح) */
export type ClosedDayCheck = (
  employeeId: string | null,
  day: string,
) => string | null;

@Injectable()
export class AttendanceLockService {
  constructor(private readonly dataSource: DataSource) {}

  async view(tenantId: string): Promise<AttendanceLockView> {
    const [saved, months] = await Promise.all([
      this.dataSource.manager.findOneBy(AttendanceSettings, { tenantId }),
      this.dataSource.query<{ month: string }[]>(
        `SELECT DISTINCT "year" || '-' || lpad("month"::text, 2, '0') AS "month"
           FROM payrolls
          WHERE "tenant_id" = $1 AND "is_disbursed" = true
          ORDER BY 1 DESC
          LIMIT 24`,
        [tenantId],
      ),
    ]);
    return {
      lockedThrough: saved?.lockedThrough ?? null,
      lockedAt: saved?.lockedAt ?? null,
      lockedByName: saved?.lockedByName ?? null,
      disbursedMonths: months.map((row) => row.month),
    };
  }

  /**
   * فاحص أيام لموظفين في فترة، بقراءة واحدة: قفل الشركة، وأشهر صُرف راتبهم عنها.
   * `employeeId` فارغ (بصمة بلا موظف) لا يقفله إلا قفل الشركة.
   */
  async closedDays(
    tenantId: string,
    employeeIds: string[],
    fromDay: string,
    toDay: string,
    manager: EntityManager = this.dataSource.manager,
  ): Promise<ClosedDayCheck> {
    const saved = await manager.findOneBy(AttendanceSettings, { tenantId });
    const lockedThrough = saved?.lockedThrough ?? null;
    const paid = new Set<string>();
    if (employeeIds.length > 0) {
      const rows = await manager.query<
        { employeeId: string; year: number; month: number }[]
      >(
        `SELECT DISTINCT pi."employee_id" AS "employeeId", p."year", p."month"
           FROM payroll_items pi
           JOIN payrolls p ON p."id" = pi."payroll_id"
          WHERE p."tenant_id" = $1
            AND p."is_disbursed" = true
            AND pi."employee_id" = ANY($2::uuid[])
            AND (p."year" * 100 + p."month") BETWEEN $3 AND $4`,
        [tenantId, employeeIds, monthNumber(fromDay), monthNumber(toDay)],
      );
      for (const row of rows) {
        paid.add(`${row.employeeId}:${row.year * 100 + row.month}`);
      }
    }
    return (employeeId, day) => {
      if (lockedThrough && day <= lockedThrough) {
        return `الحضور مقفل حتى ${lockedThrough}`;
      }
      if (employeeId && paid.has(`${employeeId}:${monthNumber(day)}`)) {
        return `صُرف راتب ${day.slice(0, 7)} لهذا الموظف: حضور الشهر مقفل، والتصحيح بمكافأة أو خصم في شهر مفتوح`;
      }
      return null;
    };
  }

  /** يرفض تعديلاً يمس يوماً مقفلاً لموظف */
  async assertOpen(
    tenantId: string,
    employeeId: string | null,
    days: string[],
    manager: EntityManager = this.dataSource.manager,
  ): Promise<void> {
    if (days.length === 0) return;
    const sorted = [...days].sort();
    const check = await this.closedDays(
      tenantId,
      employeeId ? [employeeId] : [],
      sorted[0],
      sorted[sorted.length - 1],
      manager,
    );
    for (const day of sorted) {
      const reason = check(employeeId, day);
      if (reason) throw new ConflictException(reason);
    }
  }

  /**
   * عطلة بأثر رجعي تغيّر أرقام الحضور: لا تُضاف ولا تُعدَّل في فترة مقفلة للشركة،
   * ولا في شهر صُرف فيه مسير.
   */
  async assertCompanyRangeOpen(
    tenantId: string,
    fromDay: string,
    toDay: string,
  ): Promise<void> {
    const saved = await this.dataSource.manager.findOneBy(AttendanceSettings, {
      tenantId,
    });
    if (saved?.lockedThrough && fromDay <= saved.lockedThrough) {
      throw new ConflictException(`الحضور مقفل حتى ${saved.lockedThrough}`);
    }
    const [paid] = await this.dataSource.query<{ month: number }[]>(
      `SELECT "month" FROM payrolls
        WHERE "tenant_id" = $1 AND "is_disbursed" = true
          AND ("year" * 100 + "month") BETWEEN $2 AND $3
        LIMIT 1`,
      [tenantId, monthNumber(fromDay), monthNumber(toDay)],
    );
    if (paid) {
      throw new ConflictException(
        'صُرف مسير في هذه الفترة: حضورها مقفل ولا تُغيَّر عطلاتها',
      );
    }
  }
}

/**
 * تغيير يسري من يوم ويمتد لما بعده (دوام موظف، مواعيد وردية): يُرفض إن كان
 * اليوم مقفلاً للشركة، أو صُرف مسير شهره أو شهر بعده (للموظفين المعنيين، أو
 * لأي موظف إن لم يُحدَّدوا). دالة لا خدمة: يستعملها موديول الورديات بلا تبعية.
 */
export async function assertOpenFrom(
  manager: EntityManager,
  tenantId: string,
  fromDay: string,
  employeeIds?: string[],
): Promise<void> {
  const saved = await manager.findOneBy(AttendanceSettings, { tenantId });
  if (saved?.lockedThrough && fromDay <= saved.lockedThrough) {
    throw new ConflictException(`الحضور مقفل حتى ${saved.lockedThrough}`);
  }
  if (employeeIds?.length === 0) return;
  const [paid] = await manager.query<{ month: string }[]>(
    `SELECT p."year" || '-' || lpad(p."month"::text, 2, '0') AS "month"
       FROM payrolls p
      WHERE p."tenant_id" = $1 AND p."is_disbursed" = true
        AND (p."year" * 100 + p."month") >= $2
        ${
          employeeIds
            ? `AND EXISTS (SELECT 1 FROM payroll_items pi
                            WHERE pi."payroll_id" = p."id"
                              AND pi."employee_id" = ANY($3::uuid[]))`
            : ''
        }
      ORDER BY 1 LIMIT 1`,
    employeeIds
      ? [tenantId, monthNumber(fromDay), employeeIds]
      : [tenantId, monthNumber(fromDay)],
  );
  if (paid) {
    throw new ConflictException(
      `صُرف مسير ${paid.month}: لا يتغير الدوام بأثر رجعي من تاريخ قبله`,
    );
  }
}

/** YYYY-MM-DD ← YYYYMM رقماً */
function monthNumber(day: string): number {
  return Number(day.slice(0, 4)) * 100 + Number(day.slice(5, 7));
}
