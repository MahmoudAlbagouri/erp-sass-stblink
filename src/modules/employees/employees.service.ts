import {
  BadRequestException,
  Injectable,
  NotFoundException,
  ConflictException,
} from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { In, Repository } from 'typeorm';
import { Employee } from './entities/employee.entity';
import { CreateEmployeeDto } from './dto/create-employee.dto';
import { UpdateEmployeeDto } from './dto/update-employee.dto';
import { User } from '../users/entities/user.entity';
import { clearTermination } from './termination-reasons';
import { generateEmployeeCode } from './utils/employee-code.util';
import {
  assertEmployeeVisible,
  restrictToScopedEmployeeRows,
  scopedBranchIds,
  scopedEmployeeIds,
  managerWithinTeam,
  assertManagerInTeam,
} from '../branches/branch-scope';
import { DomainEvents } from '../../common/events/domain-events';
import { resolveBranchId } from '../branches/branches.util';
import { HrSettingsService } from '../hr-settings/hr-settings.service';
import { assertResidency } from './residency.util';
import { attachPayoutStatus } from '../settlements/settlement-payout-status';
import { FilesService } from '../files/files.service';
import { EmployeeOptionDto } from './dto/employee-option.dto';
import { assertManagerAllowed } from '../org-chart/org-rules.util';
import { ShiftPlanningService } from '../attendance/shift-planning.service';
import {
  assertPinFree,
  employeePin,
  pinKey,
  relinkPunches,
} from '../attendance/utils/attendance-pin';

/** ما تعرضه بطاقة الموظف في القائمة، ومنه ملفاته (تصل بروابط موقَّعة) */
const CARD_RELATIONS = [
  'user',
  'educations',
  'educations.attachment',
  'department',
  'contract',
  'contract.attachments',
  'branch',
  'nationalIdCard',
  'photo',
  'manager',
];

/** ملفات الموظف المرسلة في الطلب: الهوية ومرفقات الشهادات */
export const employeeFileIds = (dto: {
  nationalIdCardFileId?: string | null;
  photoFileId?: string | null;
  educations?: { attachmentFileId?: string | null }[];
}) => [
  dto.nationalIdCardFileId,
  dto.photoFileId,
  ...(dto.educations ?? []).map((edu) => edu.attachmentFileId),
];

export interface EmployeeFilterOptions {
  status?: string;
  nationalityType?: string;
  departmentId?: string;
  shiftId?: string;
  branchId?: string;
  hasUser?: boolean;
  hasContract?: boolean;
  iqamaExpiringSoon?: boolean;
  search?: string;
}

@Injectable()
export class EmployeesService {
  constructor(
    @InjectRepository(Employee) private repo: Repository<Employee>,
    @InjectRepository(User) private userRepo: Repository<User>,
    private readonly files: FilesService,
    private readonly hrSettings: HrSettingsService,
    private readonly events: DomainEvents,
  ) {}

  private async checkNationalIdUniqueness(
    nationalId: string | undefined,
    tenantId: string,
    excludeId?: string,
  ): Promise<void> {
    if (!nationalId) return;

    const existing = await this.repo.findOne({
      where: { nationalId, tenantId },
    });

    if (existing && existing.id !== excludeId) {
      throw new ConflictException(
        `رقم الهوية "${nationalId}" مستخدم بالفعل من قبل الموظف: ${existing.fullName}`,
      );
    }
  }

  /**
   * `ownEmployeeId`: ملف من يضيف. بنطاق «فريقه فقط» يدخل الجديد فريقه: تحت
   * المدير المختار من الفريق، وإلا تحته هو.
   */
  async create(
    dto: CreateEmployeeDto,
    tenantId: string,
    ownEmployeeId?: string | null,
  ): Promise<Employee> {
    const managerId = managerWithinTeam(dto.managerId, ownEmployeeId);
    assertResidency(
      await this.hrSettings.countryOf(tenantId),
      dto.nationalityType,
      dto.iqamaExpiryDate,
    );
    await this.checkNationalIdUniqueness(dto.nationalId, tenantId);
    await this.files.assertOwned(employeeFileIds(dto), tenantId);
    const attendancePin = cleanAttendancePin(dto.attendancePin);
    if (attendancePin) {
      await assertPinFree(this.repo.manager, tenantId, attendancePin);
    }

    let user: User | null = null;
    if (dto.userId) {
      user = await this.userRepo.findOneBy({ id: dto.userId, tenantId });
      if (!user)
        throw new NotFoundException('المستخدم غير موجود أو لا ينتمي لشركتك');
    }

    const branchId = await resolveBranchId(
      this.repo.manager,
      tenantId,
      dto.branchId,
    );
    if (managerId) {
      await assertManagerAllowed(this.repo.manager, tenantId, null, managerId);
    }

    const MAX_RETRIES = 3;
    let lastError: unknown;

    for (let attempt = 0; attempt < MAX_RETRIES; attempt++) {
      const employeeCode = await generateEmployeeCode(this.repo, tenantId);

      const processedEducations = dto.educations?.map((edu) => ({
        ...edu,
        expiryDate: edu.expiryDate ? new Date(edu.expiryDate) : undefined,
      }));

      const employee = this.repo.create({
        ...dto,
        branchId,
        employeeCode,
        attendancePin,
        managerId: managerId ?? null,
        user: user ?? undefined,
        tenantId,
        iqamaExpiryDate: dto.iqamaExpiryDate
          ? new Date(dto.iqamaExpiryDate)
          : undefined,
        educations: processedEducations,
      });

      try {
        const saved = await this.repo.save(employee);
        // بصمات وصلت بهذا الرقم قبل إضافة الموظف تُنسب له
        await relinkPunches(
          this.repo.manager,
          tenantId,
          saved.id,
          employeePin(saved),
        );
        // موظف تحت مدير: فرق المديرين (نطاق «فريقه فقط») تتجدد فوراً
        if (managerId) {
          this.events.emit('org.structure_changed', { tenantId });
        }
        return await this.findForCard(saved.id, tenantId);
      } catch (error: unknown) {
        const pgError = error as { code?: string; detail?: string };
        const isEmployeeCodeConflict =
          pgError.code === '23505' &&
          (pgError.detail?.includes('employeeCode') ||
            pgError.detail?.includes('employee_code'));

        if (!isEmployeeCodeConflict) throw error;
        lastError = error;
      }
    }

    throw lastError;
  }

  async findAll(tenantId: string): Promise<Employee[]> {
    const allowed = scopedBranchIds();
    const team = scopedEmployeeIds();
    return this.repo.find({
      where: {
        tenantId,
        ...(allowed ? { branchId: In(allowed) } : {}),
        ...(team ? { id: In(team) } : {}),
      },
      relations: CARD_RELATIONS,
      order: { createdAt: 'DESC' },
    });
  }

  /**
   * الموظفون لقوائم الاختيار، داخل فروع المستخدم وفريقه. الجنسية ونهاية العقد
   * وآخر يوم عمل لمن يحتاجها نموذجه.
   */
  async options(
    tenantId: string,
    include: {
      nationality: boolean;
      contractEnd: boolean;
      termination: boolean;
    },
  ): Promise<EmployeeOptionDto[]> {
    const qb = this.repo
      .createQueryBuilder('employee')
      .leftJoin('employee.department', 'department')
      .select([
        'employee.id',
        'employee.fullName',
        'employee.employeeCode',
        'employee.jobTitle',
        'employee.status',
        'employee.branchId',
        'employee.departmentId',
        'employee.shiftId',
        'employee.createdAt',
        'department.id',
        'department.name',
      ])
      .where('employee.tenantId = :tenantId', { tenantId })
      .orderBy('employee.fullName', 'ASC');
    if (include.nationality) qb.addSelect('employee.nationalityType');
    if (include.termination) qb.addSelect('employee.terminationDate');
    if (include.contractEnd) {
      qb.leftJoin('employee.contract', 'contract').addSelect([
        'contract.id',
        'contract.endDate',
      ]);
    }
    restrictToScopedEmployeeRows(qb, 'employee');

    return (await qb.getMany()).map((e) => ({
      id: e.id,
      fullName: e.fullName,
      employeeCode: e.employeeCode,
      jobTitle: e.jobTitle ?? null,
      status: e.status,
      branchId: e.branchId ?? null,
      departmentId: e.departmentId ?? null,
      departmentName: e.department?.name ?? null,
      shiftId: e.shiftId ?? null,
      createdAt: e.createdAt,
      ...(include.nationality && { nationalityType: e.nationalityType }),
      ...(include.contractEnd && {
        contractEndDate: e.contract?.endDate ?? null,
      }),
      ...(include.termination && {
        terminationDate: e.terminationDate ?? null,
      }),
    }));
  }

  /** الموظف كما تعرضه بطاقته (يُعاد بعد الإنشاء والتعديل فتُحدَّث البطاقة) */
  private async findForCard(id: string, tenantId: string): Promise<Employee> {
    return this.repo.findOneOrFail({
      where: { id, tenantId },
      relations: CARD_RELATIONS,
    });
  }

  async findOne(id: string, tenantId: string): Promise<Employee> {
    const employee = await this.repo.findOne({
      where: { id, tenantId },
      relations: [
        'user',
        'user.role',
        'contract',
        'contract.attachments',
        'educations',
        'educations.attachment',
        'nationalIdCard',
        'photo',
        'manager',
        'advances',
        'loans',
        'bonuses',
        'deductions',
        'leaveRequests',
        'leaveRequests.leaveType',
        'settlements',
        'endOfServices',
        'resignationRequests',
        'salaries',
        'shift',
        'department', // ✅
        'branch',
      ],
      order: {
        createdAt: 'DESC',
        leaveRequests: { startDate: 'DESC' },
        salaries: { createdAt: 'DESC' },
      },
    });

    if (!employee) throw new NotFoundException('الموظف غير موجود');
    assertEmployeeVisible(employee, 'الموظف غير موجود');
    await attachPayoutStatus(
      this.repo.manager,
      tenantId,
      employee.settlements ?? [],
    );
    return employee;
  }

  /**
   * ✅ فلترة متقدمة — تُستخدم في صفحة الموظفين وفي التصدير المُفلتر
   */
  async findFiltered(
    tenantId: string,
    filters: EmployeeFilterOptions,
  ): Promise<Employee[]> {
    const qb = this.repo
      .createQueryBuilder('employee')
      .leftJoinAndSelect('employee.user', 'user')
      .leftJoinAndSelect('employee.department', 'department')
      .leftJoinAndSelect('employee.contract', 'contract')
      .leftJoinAndSelect('contract.attachments', 'contractAttachments')
      .leftJoinAndSelect('employee.shift', 'shift')
      .leftJoinAndSelect('employee.educations', 'educations')
      .leftJoinAndSelect('educations.attachment', 'educationAttachment')
      .leftJoinAndSelect('employee.branch', 'branch')
      .leftJoinAndSelect('employee.nationalIdCard', 'nationalIdCard')
      .leftJoinAndSelect('employee.photo', 'photo')
      .leftJoinAndSelect('employee.manager', 'manager')
      .where('employee.tenantId = :tenantId', { tenantId });
    restrictToScopedEmployeeRows(qb, 'employee');

    if (filters.branchId) {
      qb.andWhere('employee.branchId = :branchId', {
        branchId: filters.branchId,
      });
    }

    if (filters.status) {
      qb.andWhere('employee.status = :status', { status: filters.status });
    }
    if (filters.nationalityType) {
      qb.andWhere('employee.nationalityType = :nationalityType', {
        nationalityType: filters.nationalityType,
      });
    }
    if (filters.departmentId) {
      qb.andWhere('employee.departmentId = :departmentId', {
        departmentId: filters.departmentId,
      });
    }
    if (filters.shiftId) {
      qb.andWhere('employee.shiftId = :shiftId', {
        shiftId: filters.shiftId,
      });
    }
    if (filters.hasUser === true) {
      qb.andWhere('user.id IS NOT NULL');
    } else if (filters.hasUser === false) {
      qb.andWhere('user.id IS NULL');
    }
    if (filters.hasContract === true) {
      qb.andWhere('contract.id IS NOT NULL');
    } else if (filters.hasContract === false) {
      qb.andWhere('contract.id IS NULL');
    }
    if (filters.iqamaExpiringSoon) {
      const now = new Date();
      const in60Days = new Date();
      in60Days.setDate(now.getDate() + 60);
      qb.andWhere('employee.iqamaExpiryDate BETWEEN :now AND :in60Days', {
        now,
        in60Days,
      });
    }
    if (filters.search) {
      qb.andWhere(
        '(employee.fullName ILIKE :search OR employee.employeeCode ILIKE :search OR employee.nationalId ILIKE :search OR employee.jobTitle ILIKE :search OR employee.phone ILIKE :search)',
        { search: `%${filters.search}%` },
      );
    }

    qb.orderBy('employee.createdAt', 'DESC');

    return await qb.getMany();
  }

  async update(
    id: string,
    dto: UpdateEmployeeDto,
    tenantId: string,
  ): Promise<Employee> {
    const employee = await this.repo.findOne({
      where: { id, tenantId },
      relations: ['user', 'educations'],
    });

    if (!employee) throw new NotFoundException('الموظف غير موجود');
    assertEmployeeVisible(employee, 'الموظف غير موجود');

    if (dto.nationalityType || dto.iqamaExpiryDate !== undefined) {
      assertResidency(
        await this.hrSettings.countryOf(tenantId),
        dto.nationalityType ?? employee.nationalityType,
        dto.iqamaExpiryDate === undefined
          ? employee.iqamaExpiryDate
          : dto.iqamaExpiryDate,
      );
    }
    if (dto.branchId && dto.branchId !== employee.branchId) {
      await resolveBranchId(this.repo.manager, tenantId, dto.branchId);
    }
    if (dto.nationalId && dto.nationalId !== employee.nationalId) {
      await this.checkNationalIdUniqueness(dto.nationalId, tenantId, id);
    }
    await this.files.assertOwned(employeeFileIds(dto), tenantId);
    const structureChanged =
      (dto.managerId !== undefined &&
        (dto.managerId ?? null) !== (employee.managerId ?? null)) ||
      (dto.departmentId !== undefined &&
        (dto.departmentId ?? null) !== (employee.departmentId ?? null));
    if (
      dto.managerId !== undefined &&
      (dto.managerId ?? null) !== (employee.managerId ?? null)
    ) {
      // من نطاقه فريقه لا ينقل موظفاً تحت مدير خارج فريقه ولا يُخرجه منه
      assertManagerInTeam(dto.managerId);
    }
    if (dto.managerId && dto.managerId !== employee.managerId) {
      await assertManagerAllowed(
        this.repo.manager,
        tenantId,
        id,
        dto.managerId,
      );
    }

    // الإنهاء إجراء له آثاره (آخر يوم عمل، جزء الشهر، الحساب، الأجهزة): لا حالة تُكتب
    if (dto.status === 'terminated' && employee.status !== 'terminated') {
      throw new BadRequestException(
        'لإنهاء الخدمة استعمل «إنهاء الخدمة»: يحدد آخر يوم عمل وسببه، ويوقف الحساب ويحذفه من أجهزة البصمة',
      );
    }
    // إعادة منتهي الخدمة للعمل: يُمسح إنهاؤه (حسابه يُفعَّل من المستخدمين)
    if (dto.status === 'active' && employee.status === 'terminated') {
      clearTermination(employee);
    }

    const previousUserId = employee.user?.id;
    if (dto.userId && dto.userId !== previousUserId) {
      const user = await this.userRepo.findOneBy({ id: dto.userId, tenantId });
      if (!user) throw new NotFoundException('المستخدم المحدد غير موجود');
      employee.user = user;
    }
    // غياب الحقل = لا تغيير، وnull = يُفك ربطه بحسابه
    const userChanged =
      dto.userId !== undefined &&
      (dto.userId || null) !== (previousUserId ?? null);
    if (userChanged && !dto.userId) {
      Object.assign(employee, { user: null });
    }

    // ✅ الحقول ذات المعالجة الخاصة تُفصل عن باقي الـ DTO حتى لا يعيد
    // Object.assign الكتابة فوق قيمها المُعالَجة (كان يُرجع educations الخام)
    const { educations, iqamaExpiryDate, attendancePin, ...rest } = dto;
    delete rest.userId; // الربط بالمستخدم تم أعلاه عبر employee.user
    // الكود يولّده النظام وبه تتعرف عليه أجهزة البصمة: لا يُعدَّل
    delete rest.employeeCode;
    const previousShiftId = employee.shiftId ?? null;
    Object.assign(employee, rest);

    // غياب الحقل = لا تغيير، وقيمة فارغة/null = يعود الجهاز يعرفه بكوده
    let pinChanged = false;
    if (attendancePin !== undefined) {
      const pin = cleanAttendancePin(attendancePin);
      const effective =
        pin && pinKey(pin) === pinKey(employee.employeeCode) ? null : pin;
      if (effective) {
        await assertPinFree(this.repo.manager, tenantId, effective, id);
      }
      pinChanged = effective !== (employee.attendancePin ?? null);
      employee.attendancePin = effective;
    }

    if (educations !== undefined) {
      employee.educations = educations.map((edu) => ({
        ...edu,
        expiryDate: edu.expiryDate ? new Date(edu.expiryDate) : undefined,
        employeeId: employee.id,
      })) as Employee['educations'];
    }

    // غياب الحقل = لا تغيير، وقيمة فارغة/null = مسح التاريخ
    if (iqamaExpiryDate !== undefined) {
      employee.iqamaExpiryDate = iqamaExpiryDate
        ? new Date(iqamaExpiryDate)
        : null;
    }

    await this.repo.save(employee);
    // تغيير الوردية من الملف يسري من اليوم: ما قبله يبقى بورديته القديمة
    if (
      dto.shiftId !== undefined &&
      (dto.shiftId ?? null) !== previousShiftId
    ) {
      await ShiftPlanningService.recordProfileChange(
        this.repo.manager,
        tenantId,
        employee.id,
        previousShiftId,
        dto.shiftId ?? null,
      );
    }
    if (pinChanged) {
      await relinkPunches(
        this.repo.manager,
        tenantId,
        employee.id,
        employeePin(employee),
      );
    }
    // ومن يفتح بحسابه ملفاً آخر (أو لا ملف): موظف الجلسة وفريقه يُحسبان من جديد
    if (structureChanged || userChanged) {
      this.events.emit('org.structure_changed', { tenantId });
    }
    return this.findForCard(employee.id, tenantId);
  }

  async remove(id: string, tenantId: string): Promise<void> {
    const employee = await this.findOne(id, tenantId);
    await this.repo.softRemove(employee);
  }
}

/** رقم البصمة كما يُحفظ: بلا مسافات، والفارغ null */
function cleanAttendancePin(pin?: string | null): string | null {
  return pin?.trim() || null;
}
