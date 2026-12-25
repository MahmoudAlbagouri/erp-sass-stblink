// الموظف البديل أثناء الإجازة: من يصلح، وأي صلاحيات يحق منحها له، والتفويض نفسه.
import {
  BadRequestException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import { DataSource, EntityManager } from 'typeorm';
import { PERMS } from '../../common/constants/permissions';
import type { CurrentUserData } from '../../common/types/auth.types';
import {
  Permission,
  PermissionScope,
} from '../permissions/entities/permission.entity';
import { filterTenantAssignablePermissions } from '../permissions/utils/permission-scope.util';
import {
  scopedBranchIds,
  scopedEmployeeIds,
  restrictToScopedEmployees,
  assertEmployeeInTeam,
} from '../branches/branch-scope';
import type { SubstituteDto } from './dto/approvals.dto';
import { PermissionDelegation } from './entities/permission-delegation.entity';
import type { SubstituteMode } from './substitute.types';
import { AuthzService } from '../authz/authz.service';

export interface PermissionOption {
  name: string;
  labelAr: string;
  /** يملكها الغائب */
  held: boolean;
}

export interface SubstituteCandidate {
  id: string;
  fullName: string;
  employeeCode: string;
  jobTitle: string | null;
  departmentName: string | null;
  hasAccount: boolean;
  /** مديره المباشر أو من فريقه نفسه: يُقترح أولاً */
  isManager: boolean;
  isTeammate: boolean;
  /** في إجازة معتمدة تتقاطع مع الفترة: لا يصلح بديلاً */
  onLeave: boolean;
}

export interface SubstituteOptions {
  employee: {
    id: string;
    fullName: string;
    hasAccount: boolean;
    /** مدير شركة: صلاحياته لا تُنسخ، تُختار قائمة */
    isSuperAdmin: boolean;
    roleName: string | null;
  };
  candidates: SubstituteCandidate[];
  /** ما يحق لمن يمنح أن يمنحه */
  permissions: PermissionOption[];
}

export interface ResolvedSubstitute {
  employeeId: string;
  fullName: string;
  userId: string | null;
  mode: SubstituteMode;
  permissions: string[];
}

interface AbsentRow {
  id: string;
  fullName: string;
  userId: string | null;
  isSuperAdmin: boolean | null;
  roleId: string | null;
  roleName: string | null;
  managerId: string | null;
  departmentId: string | null;
}

@Injectable()
export class DelegationsService {
  constructor(
    @InjectDataSource() private readonly dataSource: DataSource,
    private readonly authz: AuthzService,
  ) {}

  /** ما تحتاجه شاشة اختيار البديل: المرشحون، والصلاحيات التي يحق منحها */
  async options(
    user: CurrentUserData,
    employeeId: string,
    from: string,
    to: string,
  ): Promise<SubstituteOptions> {
    const { tenantId } = user;
    const manager = this.dataSource.manager;
    const absent = await this.absentee(manager, tenantId, employeeId);
    const branchIds = scopedBranchIds();
    const team = scopedEmployeeIds();
    const candidates = await manager.query<SubstituteCandidate[]>(
      `SELECT e.id, e."fullName", e."employeeCode", e."jobTitle",
              d.name AS "departmentName",
              (u.id IS NOT NULL) AS "hasAccount",
              COALESCE(e.id = $3, false) AS "isManager",
              (COALESCE(e.manager_id = $3, false)
                OR COALESCE(e.department_id = $4, false)) AS "isTeammate",
              EXISTS (SELECT 1 FROM leave_requests l
                       WHERE l."employeeId" = e.id AND l.status = 'approved'
                         AND l."startDate" <= $6::date
                         AND l."endDate" >= $5::date) AS "onLeave"
         FROM employees e
         LEFT JOIN departments d ON d.id = e.department_id
         LEFT JOIN users u ON u.id = e.user_id AND u.deleted_at IS NULL
                          AND u.status = 'active'
        WHERE e.tenant_id = $1 AND e.id <> $2 AND e.status = 'active'
          AND e."deletedAt" IS NULL
          AND ($7::uuid[] IS NULL OR e.branch_id = ANY($7::uuid[]) OR e.id = $3)
          AND ($8::uuid[] IS NULL OR e.id = ANY($8::uuid[]) OR e.id = $3)
        ORDER BY "isManager" DESC, "isTeammate" DESC, e."fullName"`,
      [
        tenantId,
        employeeId,
        absent.managerId,
        absent.departmentId,
        from,
        to,
        branchIds,
        team,
      ],
    );
    return {
      employee: {
        id: absent.id,
        fullName: absent.fullName,
        hasAccount: !!absent.userId,
        isSuperAdmin: !!absent.isSuperAdmin,
        roleName: absent.roleName,
      },
      candidates,
      permissions: await this.grantable(manager, user, absent),
    };
  }

  /**
   * يتحقق من البديل وصلاحياته قبل حفظه: نشط، ليس في إجازة في الفترة نفسها، له
   * حساب إن مُنح صلاحيات، ولا تُمنح صلاحية لا يملكها المانح ولا الغائب — ولا
   * يمنح أحد نفسه ما لا يملك.
   */
  async resolve(
    user: CurrentUserData,
    absentEmployeeId: string,
    period: { from: string; to: string },
    dto: SubstituteDto,
    manager: EntityManager = this.dataSource.manager,
  ): Promise<ResolvedSubstitute> {
    const { tenantId } = user;
    if (dto.employeeId === absentEmployeeId) {
      throw new BadRequestException('الموظف لا يكون بديلاً عن نفسه');
    }
    const absent = await this.absentee(manager, tenantId, absentEmployeeId);
    const [substitute] = await manager.query<
      {
        id: string;
        fullName: string;
        userId: string | null;
        status: string;
        onLeave: boolean;
      }[]
    >(
      `SELECT e.id, e."fullName", e.status, u.id AS "userId",
              EXISTS (SELECT 1 FROM leave_requests l
                       WHERE l."employeeId" = e.id AND l.status = 'approved'
                         AND l."startDate" <= $4::date
                         AND l."endDate" >= $3::date) AS "onLeave"
         FROM employees e
         LEFT JOIN users u ON u.id = e.user_id AND u.deleted_at IS NULL
                          AND u.status = 'active'
        WHERE e.id = $1 AND e.tenant_id = $2 AND e."deletedAt" IS NULL`,
      [dto.employeeId, tenantId, period.from, period.to],
    );
    if (!substitute) throw new NotFoundException('الموظف البديل غير موجود');
    if (substitute.status !== 'active') {
      throw new BadRequestException('الموظف البديل غير نشط');
    }
    if (substitute.onLeave) {
      throw new BadRequestException(
        `${substitute.fullName} في إجازة معتمدة خلال هذه الفترة — اختر بديلاً آخر`,
      );
    }
    const base = {
      employeeId: substitute.id,
      fullName: substitute.fullName,
      userId: substitute.userId,
    };
    if (dto.mode === 'none') return { ...base, mode: 'none', permissions: [] };

    if (!substitute.userId) {
      throw new BadRequestException(
        `${substitute.fullName} بلا حساب دخول: اختر «بلا صلاحيات» أو أنشئ له حساباً`,
      );
    }
    if (dto.mode === 'same') {
      if (absent.isSuperAdmin) {
        throw new BadRequestException(
          'صلاحيات مدير الشركة لا تُنسخ: اختر قائمة صلاحيات محددة',
        );
      }
      if (!absent.userId || !absent.roleId) {
        throw new BadRequestException(
          `${absent.fullName} بلا حساب أو مسمى يحمل صلاحيات — اختر «بلا صلاحيات» أو قائمة محددة`,
        );
      }
      const held = await this.rolePermissions(manager, absent.roleId);
      this.assertNotSelfElevating(user, substitute.userId, held);
      return { ...base, mode: 'same', permissions: [] };
    }

    const wanted = [...new Set(dto.permissions ?? [])];
    if (!wanted.length) {
      throw new BadRequestException('اختر صلاحيات البديل');
    }
    const grantable = new Set(
      (await this.grantable(manager, user, absent)).map((p) => p.name),
    );
    if (wanted.some((name) => !grantable.has(name))) {
      throw new ForbiddenException(
        'من الصلاحيات المختارة ما لا تملكه أنت ولا الموظف الغائب',
      );
    }
    this.assertNotSelfElevating(user, substitute.userId, wanted);
    return { ...base, mode: 'custom', permissions: wanted };
  }

  /** تفويض جديد لإجازة اعتُمدت (يلغي ما سبق لها) */
  async grant(
    input: {
      tenantId: string;
      fromEmployeeId: string;
      leaveRequestId: string;
      startDate: string;
      endDate: string;
      substitute: ResolvedSubstitute;
      grantedById: string;
      grantedByName: string | null;
    },
    manager: EntityManager = this.dataSource.manager,
  ): Promise<void> {
    await this.revokeForLeave(
      input.tenantId,
      input.leaveRequestId,
      input.grantedById,
      manager,
    );
    const { substitute } = input;
    if (substitute.mode === 'none' || !substitute.userId) return;
    const repo = manager.getRepository(PermissionDelegation);
    await repo.save(
      repo.create({
        tenantId: input.tenantId,
        fromEmployeeId: input.fromEmployeeId,
        toEmployeeId: substitute.employeeId,
        toUserId: substitute.userId,
        leaveRequestId: input.leaveRequestId,
        mode: substitute.mode,
        permissions: substitute.permissions,
        startDate: input.startDate,
        endDate: input.endDate,
        grantedById: input.grantedById,
        grantedByName: input.grantedByName,
      }),
    );
  }

  async revokeForLeave(
    tenantId: string,
    leaveRequestId: string,
    revokedById: string | null,
    manager: EntityManager = this.dataSource.manager,
  ): Promise<void> {
    const repo = manager.getRepository(PermissionDelegation);
    const active = (
      await repo.find({ where: { tenantId, leaveRequestId } })
    ).filter((d) => !d.revokedAt);
    for (const delegation of active) {
      delegation.revokedAt = new Date();
      delegation.revokedById = revokedById;
      await repo.save(delegation);
    }
  }

  /** التفويضات: الجارية والقادمة والمنتهية، الأحدث أولاً */
  async list(user: CurrentUserData, mine: boolean) {
    const qb = this.dataSource
      .getRepository(PermissionDelegation)
      .createQueryBuilder('d')
      .leftJoin('d.fromEmployee', 'fromEmployee')
      .leftJoin('d.toEmployee', 'toEmployee')
      .addSelect([
        'fromEmployee.id',
        'fromEmployee.fullName',
        'fromEmployee.employeeCode',
        'toEmployee.id',
        'toEmployee.fullName',
        'toEmployee.employeeCode',
      ])
      .where('d.tenantId = :tenantId', { tenantId: user.tenantId });
    if (mine) {
      qb.andWhere('(d.toUserId = :userId OR d.fromEmployeeId = :employeeId)', {
        userId: user.id,
        employeeId: user.employeeId ?? null,
      });
    } else {
      // نطاق «فريقه فقط»: تفويضات أفراد فريقه وحدها
      restrictToScopedEmployees(qb, 'd.fromEmployeeId');
    }
    return qb.orderBy('d.createdAt', 'DESC').take(200).getMany();
  }

  async revoke(user: CurrentUserData, id: string): Promise<void> {
    const repo = this.dataSource.getRepository(PermissionDelegation);
    const delegation = await repo.findOne({
      where: { id, tenantId: user.tenantId },
    });
    if (!delegation) throw new NotFoundException('التفويض غير موجود');
    assertEmployeeInTeam(delegation.fromEmployeeId, 'التفويض غير موجود');
    if (delegation.revokedAt) {
      throw new BadRequestException('أُلغي هذا التفويض من قبل');
    }
    delegation.revokedAt = new Date();
    delegation.revokedById = user.id;
    await repo.save(delegation);
    // البديل يفقد الصلاحيات من طلبه التالي (المنح والإلغاء داخل قرار الإجازة
    // يمسحهما AuthzService عند حدث leave.decided بعد الـ commit)
    this.authz.invalidateUser(delegation.toUserId);
  }

  private async absentee(
    manager: EntityManager,
    tenantId: string,
    employeeId: string,
  ): Promise<AbsentRow> {
    const [row] = await manager.query<AbsentRow[]>(
      `SELECT e.id, e."fullName", e.manager_id AS "managerId",
              e.department_id AS "departmentId", u.id AS "userId",
              u."isSuperAdmin", u.role_id AS "roleId", r.name AS "roleName"
         FROM employees e
         LEFT JOIN users u ON u.id = e.user_id AND u.deleted_at IS NULL
         LEFT JOIN roles r ON r.id = u.role_id
        WHERE e.id = $1 AND e.tenant_id = $2 AND e."deletedAt" IS NULL`,
      [employeeId, tenantId],
    );
    if (!row) throw new NotFoundException('الموظف غير موجود');
    return row;
  }

  private async rolePermissions(
    manager: EntityManager,
    roleId: string,
  ): Promise<string[]> {
    const rows = await manager.query<{ name: string }[]>(
      `SELECT p.name FROM roles_permissions_permissions rp
         JOIN permissions p ON p.id = rp."permissionsId"
        WHERE rp."rolesId" = $1`,
      [roleId],
    );
    return rows.map((r) => r.name);
  }

  /** ما يحق منحه: كل صلاحيات الشركة لمديرها، وإلا ما يملكه المانح أو الغائب */
  private async grantable(
    manager: EntityManager,
    user: CurrentUserData,
    absent: AbsentRow,
  ): Promise<PermissionOption[]> {
    const all = filterTenantAssignablePermissions(
      await manager.find(Permission, {
        where: { scope: PermissionScope.TENANT },
        order: { displayNameAr: 'ASC' },
      }),
      user.tenantId,
    );
    const held = new Set(
      absent.roleId ? await this.rolePermissions(manager, absent.roleId) : [],
    );
    const own = new Set(user.permissions ?? []);
    const everything = user.isSuperAdmin || user.isSystemAdmin;
    return all
      .filter((p) => everything || own.has(p.name) || held.has(p.name))
      .map((p) => ({
        name: p.name,
        labelAr: p.displayNameAr || p.name,
        held: held.has(p.name),
      }));
  }

  private assertNotSelfElevating(
    user: CurrentUserData,
    substituteUserId: string,
    permissions: string[],
  ): void {
    if (
      substituteUserId !== user.id ||
      user.isSuperAdmin ||
      user.isSystemAdmin
    ) {
      return;
    }
    const own = new Set(user.permissions ?? []);
    if (permissions.some((name) => !own.has(name))) {
      throw new ForbiddenException(
        'لا تمنح نفسك صلاحيات لا تملكها: اختر بديلاً آخر أو اطلب ذلك من مدير الشركة',
      );
    }
  }
}

/** من يستطيع فتح شاشة اختيار البديل بلا قرار في طلب بعينه */
export const canPickSubstitute = (user: CurrentUserData): boolean =>
  user.isSuperAdmin ||
  user.isSystemAdmin ||
  [PERMS.LEAVE_APPROVE.name, PERMS.LEAVE_CREATE_ADMIN.name].some((name) =>
    (user.permissions ?? []).includes(name),
  );
