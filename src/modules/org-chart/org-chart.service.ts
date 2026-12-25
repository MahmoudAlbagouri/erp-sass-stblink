// الهيكل التنظيمي: شجرة المديرين والفرق كما تعرضها الصفحة الرئيسية، وتعديلها.
import {
  BadRequestException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import { DataSource, EntityManager, In, Not } from 'typeorm';
import { FEATURES } from '../../common/constants/features';
import { DomainEvents } from '../../common/events/domain-events';
import type { CurrentUserData } from '../../common/types/auth.types';
import { tenantCalendarOf } from '../../common/utils/timezone.util';
import { AttendanceService } from '../attendance/attendance.service';
import {
  arrivalLateMinutes,
  type AttendanceStatus,
  toDayKey,
} from '../attendance/attendance-days';
import {
  scopedBranchIds,
  scopedEmployeeIds,
  assertManagerInTeam,
} from '../branches/branch-scope';
import { Department } from '../departments/entities/department.entity';
import { Employee } from '../employees/entities/employee.entity';
import type { StoredFile } from '../files/entities/stored-file.entity';
import { FilesService } from '../files/files.service';
import { SubscriptionManagerService } from '../subscriptions/subscription-manager.service';
import type {
  AutoAssignDto,
  MoveEmployeesDto,
  UpdateOrgDepartmentDto,
  UpdateOrgEmployeeDto,
} from './dto/org-chart.dto';
import { assertManagerAllowed } from './org-rules.util';

export interface OrgAttendance {
  status: AttendanceStatus;
  checkIn: Date | null;
  checkOut: Date | null;
  lateMinutes: number;
  leaveReason: string | null;
}

/** موظف في الشجرة، بما تعرضه بطاقته ودرجه */
export interface OrgNode {
  id: string;
  fullName: string;
  employeeCode: string;
  jobTitle: string | null;
  status: string;
  managerId: string | null;
  order: number;
  departmentId: string | null;
  departmentName: string | null;
  branchId: string | null;
  branchName: string | null;
  phone: string | null;
  email: string | null;
  /** حساب دخوله (null = بلا حساب: لا تصله طلبات فريقه) */
  roleName: string | null;
  hasAccount: boolean;
  photo: StoredFile | null;
  shiftName: string | null;
  nationalityType: string;
  hireDate: string | null;
  contractType: string | null;
  contractEnd: string | null;
  probationEnd: string | null;
  /** أقسام يرأسها */
  headOf: string[];
  attendance: OrgAttendance | null;
  /** إجازة معتمدة جارية أو قادمة خلال 30 يوماً */
  leave: {
    startDate: string;
    endDate: string;
    type: string;
    current: boolean;
    substituteId: string | null;
    substituteName: string | null;
  } | null;
}

export interface OrgDepartment {
  id: string;
  name: string;
  color: string | null;
  managerId: string | null;
  employees: number;
}

export interface OrgChart {
  date: string;
  nodes: OrgNode[];
  departments: OrgDepartment[];
  /** حالة الحضور متاحة (الميزة في الخطة) */
  attendance: boolean;
}

const UPCOMING_LEAVE_DAYS = 30;

@Injectable()
export class OrgChartService {
  constructor(
    @InjectDataSource() private readonly dataSource: DataSource,
    private readonly attendance: AttendanceService,
    private readonly subscriptions: SubscriptionManagerService,
    private readonly files: FilesService,
    private readonly events: DomainEvents,
  ) {}

  async chart(tenantId: string): Promise<OrgChart> {
    const manager = this.dataSource.manager;
    const { today, zone } = await tenantCalendarOf(manager, tenantId);
    const branchIds = scopedBranchIds();
    // نطاق «فريقه فقط»: الشجرة تبدأ منه وتشمل من تحته فقط
    const team = scopedEmployeeIds();

    const [employees, departments, withAttendance] = await Promise.all([
      manager.find(Employee, {
        where: {
          tenantId,
          status: Not('terminated' as const),
          ...(branchIds ? { branchId: In(branchIds) } : {}),
          ...(team ? { id: In(team) } : {}),
        },
        relations: [
          'department',
          'branch',
          'shift',
          'photo',
          'contract',
          'user',
          'user.role',
        ],
        order: { orgOrder: 'ASC', fullName: 'ASC' },
      }),
      manager.find(Department, { where: { tenantId }, order: { name: 'ASC' } }),
      this.subscriptions
        .hasFeature(tenantId, FEATURES.ATTENDANCE_MODULE.name)
        .catch(() => false),
    ]);

    const ids = employees.map((e) => e.id);
    const active = employees.filter((e) => e.status === 'active');
    const visibleManager = await this.visibleManagers(manager, tenantId, ids);
    const [days, leaves] = await Promise.all([
      withAttendance
        ? this.attendance.attendanceDays(tenantId, active, today, today)
        : new Map<string, never[]>(),
      this.leavesOf(manager, tenantId, ids, today),
    ]);

    const headOf = new Map<string, string[]>();
    for (const department of departments) {
      if (!department.managerId) continue;
      const list = headOf.get(department.managerId) ?? [];
      list.push(department.name);
      headOf.set(department.managerId, list);
    }
    const counts = new Map<string, number>();
    for (const e of employees) {
      if (e.departmentId) {
        counts.set(e.departmentId, (counts.get(e.departmentId) ?? 0) + 1);
      }
    }

    return {
      date: today,
      attendance: withAttendance,
      departments: departments.map((d) => ({
        id: d.id,
        name: d.name,
        color: d.color ?? null,
        managerId: d.managerId ?? null,
        employees: counts.get(d.id) ?? 0,
      })),
      nodes: employees.map((e) => {
        const day = days.get(e.id)?.[0];
        return {
          id: e.id,
          fullName: e.fullName,
          employeeCode: e.employeeCode,
          jobTitle: e.jobTitle ?? null,
          status: e.status,
          managerId: visibleManager.get(e.id) ?? null,
          order: e.orgOrder,
          departmentId: e.departmentId ?? null,
          departmentName: e.department?.name ?? null,
          branchId: e.branchId ?? null,
          branchName: e.branch?.name ?? null,
          phone: e.phone ?? null,
          email: e.user?.email ?? null,
          roleName: e.user?.isSuperAdmin
            ? 'مدير الشركة'
            : (e.user?.role?.name ?? null),
          hasAccount: !!e.user,
          photo: e.photo ?? null,
          shiftName: day?.shift?.name ?? e.shift?.name ?? null,
          nationalityType: e.nationalityType,
          hireDate: e.contract?.startDate
            ? toDayKey(e.contract.startDate)
            : toDayKey(e.createdAt),
          contractType: e.contract?.contractType ?? null,
          contractEnd: e.contract?.endDate
            ? toDayKey(e.contract.endDate)
            : null,
          probationEnd: e.contract?.probationEndDate
            ? toDayKey(e.contract.probationEndDate)
            : null,
          headOf: headOf.get(e.id) ?? [],
          attendance:
            day && day.status !== 'not_employed'
              ? {
                  status: day.status,
                  checkIn: day.checkIn?.punchTime ?? null,
                  checkOut: day.checkOut?.punchTime ?? null,
                  // لم ينصرف بعد: تأخره من وقت حضوره وحده
                  lateMinutes:
                    day.status === 'incomplete' && day.checkIn && day.shift
                      ? arrivalLateMinutes(
                          day.checkIn.punchTime,
                          day.shift,
                          today,
                          zone,
                        )
                      : day.lateMinutes,
                  leaveReason: day.leaveReason ?? null,
                }
              : null,
          leave: leaves.get(e.id) ?? null,
        };
      }),
    };
  }

  /**
   * أقرب مدير ظاهر فوق كل موظف: مدير انتهت خدمته أو خارج فروع من يعرض لا يقطع
   * الشجرة — فريقه يظهر تحت من فوقه.
   */
  private async visibleManagers(
    manager: EntityManager,
    tenantId: string,
    ids: string[],
  ): Promise<Map<string, string>> {
    const rows = await manager.query<
      { id: string; managerId: string | null }[]
    >(
      `SELECT id, manager_id AS "managerId" FROM employees WHERE tenant_id = $1`,
      [tenantId],
    );
    const parent = new Map(rows.map((r) => [r.id, r.managerId]));
    const visible = new Set(ids);
    const result = new Map<string, string>();
    for (const id of ids) {
      const seen = new Set([id]);
      let above = parent.get(id) ?? null;
      while (above && !visible.has(above) && !seen.has(above)) {
        seen.add(above);
        above = parent.get(above) ?? null;
      }
      if (above && visible.has(above) && above !== id) result.set(id, above);
    }
    return result;
  }

  /** نقل موظف أو أكثر تحت مدير (سحب وإفلات)، أو إلى قمة الهيكل */
  async move(user: CurrentUserData, dto: MoveEmployeesDto): Promise<void> {
    const ids = [...new Set(dto.employeeIds)];
    // نطاق «فريقه فقط»: النقل داخل فريقه، تحت مدير منه
    assertManagerInTeam(dto.managerId);
    await this.dataSource.transaction(async (manager) => {
      const employees = await this.visibleEmployees(
        manager,
        user.tenantId,
        ids,
      );
      for (const employee of employees) {
        if ((employee.managerId ?? null) === dto.managerId) continue;
        if (dto.managerId) {
          await assertManagerAllowed(
            manager,
            user.tenantId,
            employee.id,
            dto.managerId,
          );
        }
        employee.managerId = dto.managerId;
        await manager.save(Employee, employee);
      }
    });
    this.announce(user, ids, dto.managerId);
  }

  /** ترتيب الإخوة: كما وصلوا من اليمين لليسار */
  async reorder(user: CurrentUserData, employeeIds: string[]): Promise<void> {
    const employees = await this.visibleEmployees(
      this.dataSource.manager,
      user.tenantId,
      employeeIds,
    );
    const byId = new Map(employees.map((e) => [e.id, e]));
    const managers = new Set(employees.map((e) => e.managerId ?? null));
    if (managers.size > 1) {
      throw new BadRequestException('الترتيب بين من يتبعون المدير نفسه');
    }
    await this.dataSource.transaction(async (manager) => {
      for (const [index, id] of employeeIds.entries()) {
        const employee = byId.get(id);
        if (!employee || employee.orgOrder === index) continue;
        employee.orgOrder = index;
        await manager.save(Employee, employee);
      }
    });
  }

  /** تعديل سريع من البطاقة: المسمى، القسم، المدير، الصورة */
  async updateEmployee(
    user: CurrentUserData,
    id: string,
    dto: UpdateOrgEmployeeDto,
  ): Promise<void> {
    const manager = this.dataSource.manager;
    const [employee] = await this.visibleEmployees(manager, user.tenantId, [
      id,
    ]);
    const managerChanged =
      dto.managerId !== undefined &&
      dto.managerId !== (employee.managerId ?? null);
    if (managerChanged) assertManagerInTeam(dto.managerId);
    if (managerChanged && dto.managerId) {
      await assertManagerAllowed(manager, user.tenantId, id, dto.managerId);
    }
    const departmentChanged =
      dto.departmentId !== undefined &&
      (dto.departmentId ?? null) !== (employee.departmentId ?? null);
    if (dto.departmentId) {
      const exists = await manager.existsBy(Department, {
        id: dto.departmentId,
        tenantId: user.tenantId,
      });
      if (!exists) throw new NotFoundException('القسم غير موجود');
    }
    await this.files.assertOwned([dto.photoFileId], user.tenantId);

    if (dto.jobTitle !== undefined) employee.jobTitle = dto.jobTitle.trim();
    if (dto.departmentId !== undefined) {
      employee.departmentId = dto.departmentId as string;
    }
    if (dto.managerId !== undefined) employee.managerId = dto.managerId;
    if (dto.photoFileId !== undefined) employee.photoFileId = dto.photoFileId;
    await manager.save(Employee, employee);
    if (managerChanged) this.announce(user, [id], dto.managerId ?? null);
    // القسم يدخل في فريق رئيسه (إن كان رئيس القسم يعتمد)
    if (departmentChanged) {
      this.events.emit('org.structure_changed', { tenantId: user.tenantId });
    }
  }

  async updateDepartment(
    user: CurrentUserData,
    id: string,
    dto: UpdateOrgDepartmentDto,
  ): Promise<void> {
    const manager = this.dataSource.manager;
    const department = await manager.findOne(Department, {
      where: { id, tenantId: user.tenantId },
    });
    if (!department) throw new NotFoundException('القسم غير موجود');
    if (dto.managerId) {
      await assertManagerAllowed(manager, user.tenantId, null, dto.managerId);
    }
    const headChanged =
      dto.managerId !== undefined && dto.managerId !== department.managerId;
    if (dto.managerId !== undefined) department.managerId = dto.managerId;
    if (dto.color !== undefined) department.color = dto.color;
    await manager.save(Department, department);
    // رئيس القسم جزء من تعريف «الفريق»: تتجدد صلاحيات النطاق فوراً
    if (headChanged) {
      this.events.emit('org.structure_changed', { tenantId: user.tenantId });
    }
  }

  /** من سيوضع تحت رئيس قسمه (بلا حفظ) */
  async autoAssignPreview(
    tenantId: string,
    dto: AutoAssignDto,
  ): Promise<{ employeeId: string; fullName: string; managerName: string }[]> {
    return this.autoAssignPlan(this.dataSource.manager, tenantId, dto);
  }

  /**
   * التوزيع التلقائي: كل موظف بلا مدير يوضع تحت رئيس قسمه. رئيس القسم نفسه
   * يبقى كما هو، ومن قسمه بلا رئيس لا يُمسّ.
   */
  async autoAssign(
    user: CurrentUserData,
    dto: AutoAssignDto,
  ): Promise<{ moved: number }> {
    let moved = 0;
    await this.dataSource.transaction(async (manager) => {
      const plan = await this.autoAssignPlan(manager, user.tenantId, dto);
      for (const item of plan) {
        // يُعاد الفحص مع كل نقل: نقل سابق قد يجعل التالي حلقة
        const ok = await assertManagerAllowed(
          manager,
          user.tenantId,
          item.employeeId,
          item.managerId,
        ).then(
          () => true,
          () => false,
        );
        if (!ok) continue;
        const employee = await manager.findOneByOrFail(Employee, {
          id: item.employeeId,
        });
        employee.managerId = item.managerId;
        await manager.save(Employee, employee);
        moved += 1;
      }
    });
    if (moved) {
      this.events.emit('org.structure_changed', { tenantId: user.tenantId });
    }
    return { moved };
  }

  private async autoAssignPlan(
    manager: EntityManager,
    tenantId: string,
    dto: AutoAssignDto,
  ) {
    const branchIds = scopedBranchIds();
    return manager.query<
      {
        employeeId: string;
        fullName: string;
        managerId: string;
        managerName: string;
      }[]
    >(
      `SELECT e.id AS "employeeId", e."fullName",
              h.id AS "managerId", h."fullName" AS "managerName"
         FROM employees e
         JOIN departments d ON d.id = e.department_id
         JOIN employees h ON h.id = d.manager_id AND h."deletedAt" IS NULL
                         AND h.status <> 'terminated'
        WHERE e.tenant_id = $1 AND e."deletedAt" IS NULL
          AND e.status <> 'terminated' AND e.id <> h.id
          AND ($2::boolean OR e.manager_id IS NULL)
          AND e.manager_id IS DISTINCT FROM h.id
          AND ($3::uuid[] IS NULL OR e.branch_id = ANY($3::uuid[]))
          -- رئيس قسم يتبع رئيس قسم آخر: يبقى كما رُتّب باليد
          AND NOT (e.manager_id IS NOT NULL AND EXISTS (
            SELECT 1 FROM departments x WHERE x.manager_id = e.id))
        ORDER BY h."fullName", e."fullName"`,
      [tenantId, dto.overwrite ?? false, branchIds],
    );
  }

  private async visibleEmployees(
    manager: EntityManager,
    tenantId: string,
    ids: string[],
  ): Promise<Employee[]> {
    const branchIds = scopedBranchIds();
    const team = scopedEmployeeIds();
    const employees = await manager.find(Employee, {
      where: {
        id: In(ids),
        tenantId,
        ...(branchIds ? { branchId: In(branchIds) } : {}),
        ...(team ? { id: In(ids.filter((id) => team.includes(id))) } : {}),
      },
    });
    if (employees.length !== new Set(ids).size) {
      throw new NotFoundException('الموظف غير موجود');
    }
    return employees;
  }

  private announce(
    user: CurrentUserData,
    employeeIds: string[],
    managerId: string | null,
  ): void {
    for (const employeeId of employeeIds) {
      this.events.emit('employee.manager_changed', {
        tenantId: user.tenantId,
        actorUserId: user.id,
        employeeId,
        managerId,
      });
    }
  }

  private async leavesOf(
    manager: EntityManager,
    tenantId: string,
    ids: string[],
    today: string,
  ): Promise<Map<string, NonNullable<OrgNode['leave']>>> {
    if (!ids.length) return new Map();
    const rows = await manager.query<
      {
        employeeId: string;
        startDate: string;
        endDate: string;
        type: string;
        current: boolean;
        substituteId: string | null;
        substituteName: string | null;
      }[]
    >(
      `SELECT DISTINCT ON (l."employeeId") l."employeeId",
              l."startDate"::text AS "startDate", l."endDate"::text AS "endDate",
              l.type, (l."startDate" <= $3::date) AS current,
              s.id AS "substituteId", s."fullName" AS "substituteName"
         FROM leave_requests l
         LEFT JOIN employees s ON s.id = l.substitute_employee_id
        WHERE l.tenant_id = $1 AND l."employeeId" = ANY($2::uuid[])
          AND l.status = 'approved' AND l."endDate" >= $3::date
          AND l."startDate" <= $3::date + ${UPCOMING_LEAVE_DAYS}
        ORDER BY l."employeeId", l."startDate"`,
      [tenantId, ids, today],
    );
    return new Map(rows.map(({ employeeId, ...leave }) => [employeeId, leave]));
  }
}
