// src/modules/employees/employees-onboarding.service.ts
import {
  Injectable,
  ConflictException,
  NotFoundException,
  BadRequestException,
  ForbiddenException,
} from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { DataSource, Repository, In, EntityManager } from 'typeorm';
import * as argon2 from 'argon2';

import { Employee } from './entities/employee.entity';
import { User } from '../users/entities/user.entity';
import { Role } from '../roles/entities/role.entity';
import { Permission } from '../permissions/entities/permission.entity';
import { Contract } from '../contracts/entities/contract.entity';
import { Salary } from '../salaries/entities/salary.entity';
import { SalaryChangeReason } from '../salaries/entities/salary-change.entity';
import { amountsOf, recordSalaryChange } from '../salaries/salary-history';
import { dayKeyOf } from '../../common/utils/date.utils';
import { tenantCalendarOf } from '../../common/utils/timezone.util';
import { OnboardEmployeeDto } from './dto/onboard-employee.dto';
import { CurrentUserData } from '../../common/decorators/current-user.decorator';
import { UserStatus } from '../../common/enums/user.enums';
import { PaymentMethodEnum } from '../../common/enums/salary.enums';
import { getLabor } from '../../common/constants/labor';
import { assertBankAccount } from '../../common/utils/iban.util';
import { HrSettingsService } from '../hr-settings/hr-settings.service';
import { assertCohort } from '../hr-settings/insurance.util';
import { assertResidency } from './residency.util';
import { PermissionScope } from '../permissions/entities/permission.entity';
import {
  calculateContractEndDate,
  calculateProbationEndDate,
} from '../contracts/utils/contract-dates.util';
import { filterTenantAssignablePermissions } from '../permissions/utils/permission-scope.util';
import { generateEmployeeCode } from './utils/employee-code.util';
import {
  resolveBranchId,
  resolveUserBranches,
} from '../branches/branches.util';

import { DomainEvents } from '../../common/events/domain-events';
import { managerWithinTeam, scopedEmployeeIds } from '../branches/branch-scope';
import { FilesService } from '../files/files.service';
import { assertManagerAllowed } from '../org-chart/org-rules.util';
import { employeeFileIds } from './employees.service';
import {
  assertPinFree,
  employeePin,
  relinkPunches,
} from '../attendance/utils/attendance-pin';

export interface OnboardingResult {
  employee: Employee;
  user?: User;
  role?: Role;
  contract?: Contract;
  salary?: Salary;
}

@Injectable()
export class EmployeesOnboardingService {
  constructor(
    private readonly dataSource: DataSource,
    @InjectRepository(Employee)
    private readonly employeeRepo: Repository<Employee>,
    @InjectRepository(User) private readonly userRepo: Repository<User>,
    private readonly events: DomainEvents,
    private readonly files: FilesService,
    private readonly hrSettings: HrSettingsService,
  ) {}

  async onboard(
    dto: OnboardEmployeeDto,
    tenantId: string,
    currentUser: CurrentUserData,
  ): Promise<OnboardingResult> {
    // ... التحقق من البريد والهوية (نفس الكود السابق) ...

    if (dto.user?.email) {
      const emailExists = await this.userRepo.findOne({
        where: { email: dto.user.email },
      });
      if (emailExists)
        throw new ConflictException(
          `البريد الإلكتروني "${dto.user.email}" مستخدم بالفعل`,
        );
    }

    if (dto.nationalId) {
      const nationalIdExists = await this.employeeRepo.findOne({
        where: { nationalId: dto.nationalId, tenantId },
      });
      if (nationalIdExists)
        throw new ConflictException(
          `رقم الهوية "${dto.nationalId}" مستخدم بالفعل`,
        );
    }

    // نطاق «فريقه فقط»: الجديد يدخل فريقه، وحساب الدخول ودوره قرار شركة —
    // وإلا أنشأ حساباً بدور «كل الموظفين» ودخل به
    const managerId = managerWithinTeam(dto.managerId, currentUser.employeeId);
    if (dto.user && scopedEmployeeIds()) {
      throw new ForbiddenException(
        'حساب الدخول ودوره على مستوى الشركة كلها، ونطاق دورك «فريقه فقط»: أضف ملف الموظف، ويُنشئ حسابه من نطاقه كل الموظفين',
      );
    }

    // الهوية والشهادات ومرفقات العقد: ملفات مرفوعة لهذه الشركة فقط
    await this.files.assertOwned(employeeFileIds(dto), tenantId);
    const contractFiles = await this.files.resolve(
      dto.contract?.attachmentFileIds ?? [],
      tenantId,
    );

    // قانون دولة الشركة: الإقامة، نظام التأمينات، وصيغة الحساب البنكي
    const country = await this.hrSettings.countryOf(tenantId);
    assertResidency(country, dto.nationalityType, dto.iqamaExpiryDate);
    assertCohort(country, dto.salary?.insuranceCohort);

    // ✅ تنفيذ الـ Transaction وحفظ النتيجة
    const result = await this.dataSource.transaction(
      async (manager: EntityManager) => {
        // ... كل كود الـ transaction السابق كما هو بدون تغيير ...
        // (نفس المنطق الموجود عندك تماماً)

        const result: OnboardingResult = {} as OnboardingResult;

        let role: Role | undefined;
        if (dto.user) {
          if (dto.user.roleId) {
            const existingRole = await manager.findOne(Role, {
              where: { id: dto.user.roleId },
              relations: ['permissions'],
            });
            // ✅ عزل الشركات: لا يُسمح بإسناد دور يخص شركة أخرى
            if (
              !existingRole ||
              (existingRole.tenantId && existingRole.tenantId !== tenantId)
            )
              throw new NotFoundException(
                `الدور بالمعرف "${dto.user.roleId}" غير موجود`,
              );
            role = existingRole;
          } else if (dto.user.roleName) {
            // ✅ استبعاد صلاحيات system: وصلاحيات الشركات الأخرى
            const permissions = dto.user.permissionIds?.length
              ? filterTenantAssignablePermissions(
                  await manager.find(Permission, {
                    where: { id: In(dto.user.permissionIds) },
                  }),
                  tenantId,
                )
              : [];
            const newRole = manager.create(Role, {
              name: dto.user.roleName,
              scope: PermissionScope.TENANT,
              tenantId,
              permissions,
            });
            role = await manager.save(Role, newRole);
            result.role = role;
          }
        }

        let user: User | undefined;
        if (dto.user) {
          const hashedPassword = await argon2.hash(dto.user.password);
          const newUser = manager.create(User, {
            username: dto.user.username,
            email: dto.user.email,
            password: hashedPassword,
            tenantId,
            role,
            status: UserStatus.ACTIVE,
            isSuperAdmin: false,
            isSystemAdmin: false,
            // من ينشئه مستخدم مقيَّد بفروع يرث فروعه: لا يرى أكثر ممن أنشأه
            branches: await resolveUserBranches(manager, tenantId),
          });
          user = await manager.save(User, newUser);
          result.user = user;
        }

        if (managerId) {
          await assertManagerAllowed(manager, tenantId, null, managerId);
        }
        const employeeCode = await generateEmployeeCode(
          manager.getRepository(Employee),
          tenantId,
        );
        const attendancePin = dto.attendancePin?.trim() || null;
        if (attendancePin) {
          await assertPinFree(manager, tenantId, attendancePin);
        }

        const processedEducations = dto.educations?.map((edu) => ({
          ...edu,
          expiryDate: edu.expiryDate ? new Date(edu.expiryDate) : undefined,
        }));

        const newEmployee = manager.create(Employee, {
          fullName: dto.fullName,
          nationalityType: dto.nationalityType,
          iqamaExpiryDate: dto.iqamaExpiryDate
            ? new Date(dto.iqamaExpiryDate)
            : undefined,
          nationalId: dto.nationalId,
          laborPersonId: dto.laborPersonId ?? null,
          nationalIdCardFileId: dto.nationalIdCardFileId,
          photoFileId: dto.photoFileId,
          managerId: managerId ?? null,
          requestEligibilityDays: dto.requestEligibilityDays ?? null,
          phone: dto.phone,
          jobTitle: dto.jobTitle,
          departmentId: dto.departmentId, // ✅ بدل department النصي
          branchId: await resolveBranchId(manager, tenantId, dto.branchId),
          shiftId: dto.shiftId,
          status: dto.status ?? 'active',
          employeeCode,
          attendancePin,
          tenantId,
          user,
          educations: processedEducations,
        });
        const savedEmployee = await manager.save(Employee, newEmployee);
        result.employee = savedEmployee;
        // بصمات وصلت برقمه على الجهاز قبل إضافته تُنسب له
        await relinkPunches(
          manager,
          tenantId,
          savedEmployee.id,
          employeePin(savedEmployee),
        );

        if (dto.contract) {
          const startDate = new Date(dto.contract.startDate);
          const probationEndDate = calculateProbationEndDate(
            startDate,
            dto.contract.probationPeriod,
          );
          const calculatedEndDate = calculateContractEndDate(
            startDate,
            dto.contract.endDate,
            dto.contract.contractDurationMonths,
          );

          const newContract = manager.create(Contract, {
            contractType: dto.contract.contractType,
            startDate,
            endDate: calculatedEndDate,
            annualLeaveDays:
              dto.contract.annualLeaveDays ??
              getLabor(country).annualLeave.suggested ??
              getLabor(country).annualLeave.days,
            contractDurationYears: dto.contract.contractDurationMonths
              ? Math.floor(dto.contract.contractDurationMonths / 12)
              : undefined,
            ticketType: dto.contract.ticketType,
            probationPeriod: dto.contract.probationPeriod,
            probationEndDate,
            medicalInsurance: dto.contract.medicalInsurance,
            nationality: dto.contract.nationality,
            notes: dto.contract.notes,
            attachments: contractFiles,
            employeeId: savedEmployee.id,
            tenantId,
          });
          result.contract = await manager.save(Contract, newContract);
        }

        if (dto.salary) {
          if (!dto.salary.basicSalary || dto.salary.basicSalary <= 0)
            throw new BadRequestException(
              'الراتب الأساسي يجب أن يكون أكبر من صفر',
            );

          const totalSalary =
            Number(dto.salary.basicSalary) +
            Number(dto.salary.housingAllowance ?? 0) +
            Number(dto.salary.transportAllowance ?? 0) +
            Number(dto.salary.otherAllowances ?? 0);

          // ✅ الآيبان يُحفظ فقط عند الدفع البنكي
          const isBank = dto.salary.paymentMethod === PaymentMethodEnum.BANK;

          const newSalary = manager.create(Salary, {
            employeeId: savedEmployee.id,
            basicSalary: dto.salary.basicSalary,
            housingAllowance: dto.salary.housingAllowance ?? 0,
            transportAllowance: dto.salary.transportAllowance ?? 0,
            otherAllowances: dto.salary.otherAllowances ?? 0,
            totalSalary,
            insuranceEnrolled: dto.salary.insuranceEnrolled ?? true,
            insuranceEmployeeRate: dto.salary.insuranceEmployeeRate ?? null,
            insuranceEmployerRate: dto.salary.insuranceEmployerRate ?? null,
            insuranceCohort: dto.salary.insuranceCohort ?? null,
            insuranceWage: dto.salary.insuranceWage ?? null,
            taxCategory: dto.salary.taxCategory ?? 'main',
            taxPrivateInsurance: dto.salary.taxPrivateInsurance ?? null,
            taxOpening: dto.salary.taxOpening ?? null,
            paymentMethod: dto.salary.paymentMethod,
            iban: isBank ? assertBankAccount(dto.salary.iban, country) : null,
            bankRoutingCode: isBank
              ? (dto.salary.bankRoutingCode ?? null)
              : null,
            tenantId,
          });
          result.salary = await manager.save(Salary, newSalary);
          // أول سطر في سجل راتبه: يسري من بداية عقده (أو اليوم بلا عقد)
          await recordSalaryChange(manager, {
            salary: result.salary,
            effectiveFrom: result.contract
              ? dayKeyOf(result.contract.startDate)
              : (await tenantCalendarOf(manager, tenantId)).today,
            amounts: amountsOf(result.salary),
            reason: SalaryChangeReason.INITIAL,
            actor: { id: currentUser.id },
          });
        }

        return result;
      },
    );

    // بعد نجاح المعاملة: الموظف محفوظ فعلاً
    this.events.emit('employee.onboarded', {
      tenantId,
      actorUserId: currentUser.id,
      employeeId: result.employee.id,
      userId: result.user?.id ?? null,
    });

    return result;
  }
}
