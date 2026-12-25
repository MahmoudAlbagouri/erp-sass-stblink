import {
  Injectable,
  NotFoundException,
  ConflictException,
} from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { Department } from './entities/department.entity';
import { CreateDepartmentDto } from './dto/create-department.dto';
import { UpdateDepartmentDto } from './dto/update-department.dto';
import {
  DepartmentHeadIssue,
  DepartmentsOverviewDto,
} from './dto/department-overview.dto';
import { HrSettingsService } from '../hr-settings/hr-settings.service';
import { scopedBranchIds, scopedEmployeeIds } from '../branches/branch-scope';

interface OverviewRow {
  id: string;
  name: string;
  color: string | null;
  employeesCount: number;
  withoutManagerCount: number;
  linkedCount: number;
  headId: string | null;
  headName: string | null;
  headJobTitle: string | null;
  headStatus: string | null;
  headDeleted: boolean | null;
  userStatus: string | null;
}

@Injectable()
export class DepartmentsService {
  constructor(
    @InjectRepository(Department)
    private readonly repo: Repository<Department>,
    private readonly hrSettings: HrSettingsService,
  ) {}

  /**
   * لوحة الأقسام: كل قسم برئيسه وهل يستطيع أن يعتمد فعلاً، وعدد موظفيه ومن بلا
   * مدير مباشر منهم، مع حالة خيار اعتماد رئيس القسم. العدّ ضمن فروع المستخدم
   * إن كان مقيّداً؛ الرئيس يظهر دائماً (صفة القسم لا قائمة موظفين).
   */
  async overview(tenantId: string): Promise<DepartmentsOverviewDto> {
    const [rows, policy] = await Promise.all([
      this.repo.manager.query<OverviewRow[]>(
        `SELECT d.id, d.name, d.color,
                COUNT(e.id) FILTER (WHERE e.status <> 'terminated'
                  AND ($2::uuid[] IS NULL OR e.branch_id = ANY($2::uuid[]))
                  AND ($3::uuid[] IS NULL OR e.id = ANY($3::uuid[])))::int
                  AS "employeesCount",
                COUNT(e.id) FILTER (WHERE e.status <> 'terminated'
                  AND e.manager_id IS NULL AND e.id IS DISTINCT FROM d.manager_id
                  AND ($2::uuid[] IS NULL OR e.branch_id = ANY($2::uuid[]))
                  AND ($3::uuid[] IS NULL OR e.id = ANY($3::uuid[])))::int
                  AS "withoutManagerCount",
                COUNT(e.id)::int AS "linkedCount",
                h.id AS "headId", h."fullName" AS "headName",
                h."jobTitle" AS "headJobTitle", h.status AS "headStatus",
                (h."deletedAt" IS NOT NULL) AS "headDeleted",
                u.status AS "userStatus"
           FROM departments d
           LEFT JOIN employees e ON e.department_id = d.id
                                AND e."deletedAt" IS NULL
           LEFT JOIN employees h ON h.id = d.manager_id
           LEFT JOIN users u ON u.id = h.user_id AND u.deleted_at IS NULL
          WHERE d.tenant_id = $1
          GROUP BY d.id, h.id, u.id
          ORDER BY d.name`,
        // العدّ ضمن فروعه وفريقه؛ linkedCount للشركة كلها (يمنع حذف قسم فيه موظفون)
        [tenantId, scopedBranchIds(), scopedEmployeeIds()],
      ),
      this.hrSettings.get(tenantId),
    ]);

    return {
      departmentHeadApproves: policy.departmentHeadApproves,
      departments: rows.map((row) => {
        const issue = headIssue(row);
        return {
          id: row.id,
          name: row.name,
          color: row.color,
          employeesCount: row.employeesCount,
          withoutManagerCount: row.withoutManagerCount,
          linkedCount: row.linkedCount,
          head: row.headId
            ? {
                employeeId: row.headId,
                fullName: row.headName ?? '',
                jobTitle: row.headJobTitle,
                canDecide: issue === null,
                issue,
              }
            : null,
        };
      }),
    };
  }

  async create(
    dto: CreateDepartmentDto,
    tenantId: string,
  ): Promise<Department> {
    const existing = await this.repo.findOne({
      where: { name: dto.name, tenantId },
    });
    if (existing) {
      throw new ConflictException(`القسم "${dto.name}" موجود بالفعل`);
    }
    const department = this.repo.create({ ...dto, tenantId });
    return await this.repo.save(department);
  }

  async findAll(tenantId: string): Promise<Department[]> {
    return await this.repo.find({
      where: { tenantId },
      order: { name: 'ASC' },
    });
  }

  /**
   * ✅ الأقسام مع عدد الموظفين في كل قسم — تُستخدم في الصفحة الرئيسية
   */
  async findAllWithCounts(
    tenantId: string,
  ): Promise<Array<Department & { employeesCount: number }>> {
    const team = scopedEmployeeIds();
    const departments = await this.repo
      .createQueryBuilder('department')
      .loadRelationCountAndMap(
        'department.employeesCount',
        'department.employees',
        'member',
        // نطاق «فريقه فقط»: عدد فريقه في كل قسم
        (qb) => (team ? qb.andWhere('member.id IN (:...team)', { team }) : qb),
      )
      .where('department.tenantId = :tenantId', { tenantId })
      .orderBy('department.name', 'ASC')
      .getMany();

    return departments as Array<Department & { employeesCount: number }>;
  }

  async update(
    id: string,
    dto: UpdateDepartmentDto,
    tenantId: string,
  ): Promise<Department> {
    const department = await this.repo.findOne({ where: { id, tenantId } });
    if (!department) throw new NotFoundException('القسم غير موجود');

    if (dto.name && dto.name !== department.name) {
      const existing = await this.repo.findOne({
        where: { name: dto.name, tenantId },
      });
      if (existing && existing.id !== id) {
        throw new ConflictException(`القسم "${dto.name}" موجود بالفعل`);
      }
    }

    Object.assign(department, dto);
    return await this.repo.save(department);
  }

  async remove(id: string, tenantId: string): Promise<void> {
    const department = await this.repo.findOne({
      where: { id, tenantId },
      relations: ['employees'],
    });
    if (!department) throw new NotFoundException('القسم غير موجود');

    if (department.employees && department.employees.length > 0) {
      throw new ConflictException(
        `لا يمكن حذف القسم لوجود ${department.employees.length} موظف مرتبط به`,
      );
    }

    await this.repo.remove(department);
  }
}

/** نفس شرط departmentHeadOf: موظف نشط غير محذوف، وحساب دخول نشط */
function headIssue(row: OverviewRow): DepartmentHeadIssue | null {
  if (!row.headId) return null;
  if (row.headDeleted || row.headStatus !== 'active') {
    return 'employee_inactive';
  }
  if (!row.userStatus) return 'no_account';
  if (row.userStatus !== 'active') return 'account_inactive';
  return null;
}
