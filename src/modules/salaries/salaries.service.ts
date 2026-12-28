// src/modules/salaries/salaries.service.ts
import { Injectable, NotFoundException } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { In, Repository } from 'typeorm';
import {
  scopedEmployeeWhere,
  assertEmployeeInTeam,
} from '../branches/branch-scope';
import { Salary } from './entities/salary.entity';
import { CreateSalaryDto } from './dto/create-salary.dto';
import { UpdateSalaryDto } from './dto/update-salary.dto';
import { PaymentMethodEnum } from '../../common/enums/salary.enums';
import { assertBankAccount } from '../../common/utils/iban.util';
import { HrSettingsService } from '../hr-settings/hr-settings.service';
import { assertCohort } from '../hr-settings/insurance.util';
import { Contract } from '../contracts/entities/contract.entity';
import { SalaryChangeReason } from './entities/salary-change.entity';
import {
  SALARY_AMOUNT_FIELDS,
  amountsInForce,
  amountsOf,
  ensureSalaryHistory,
  givenAmounts,
  recordSalaryChange,
  sameAmounts,
  totalOf,
  type SalaryActor,
} from './salary-history';
import { assertEffectiveDay } from './salary-history.service';
import { dayKeyOf } from '../../common/utils/date.utils';
import { tenantCalendarOf } from '../../common/utils/timezone.util';

@Injectable()
export class SalariesService {
  constructor(
    @InjectRepository(Salary) private repo: Repository<Salary>,
    private readonly hrSettings: HrSettingsService,
  ) {}

  /** أول راتب للموظف، ويُفتح سجله: يسري من بداية عقده (أو اليوم) */
  async create(
    dto: CreateSalaryDto,
    tenantId: string,
    actor: SalaryActor | null = null,
  ) {
    const { effectiveDate, ...fields } = dto;
    const totalSalary = totalOf(amountsOf(fields));
    // ✅ الآيبان يُحفظ فقط عند الدفع البنكي (منظّف من المسافات)
    const country = await this.hrSettings.countryOf(tenantId);
    assertCohort(country, dto.insuranceCohort);
    const iban =
      dto.paymentMethod === PaymentMethodEnum.BANK
        ? assertBankAccount(dto.iban, country)
        : null;
    return this.repo.manager.transaction(async (manager) => {
      const salary = await manager.save(
        manager.create(Salary, {
          ...fields,
          iban,
          // رمز توجيه البنك للدفع البنكي وحده
          bankRoutingCode: iban ? (fields.bankRoutingCode ?? null) : null,
          tenantId,
          totalSalary,
        }),
      );
      const { today } = await tenantCalendarOf(manager, tenantId);
      const contract = await manager.findOne(Contract, {
        select: { startDate: true },
        where: { employeeId: salary.employeeId, tenantId },
        order: { startDate: 'ASC' },
      });
      const from =
        effectiveDate ?? (contract ? dayKeyOf(contract.startDate) : today);
      assertEffectiveDay(from, today);
      await recordSalaryChange(manager, {
        salary,
        effectiveFrom: from,
        amounts: amountsOf(salary),
        reason: SalaryChangeReason.INITIAL,
        actor,
      });
      return salary;
    });
  }

  // ✅ تحديث findAll لجلب بيانات الموظف
  async findAll(tenantId: string) {
    const rows = await this.repo.find({
      where: { tenantId, ...scopedEmployeeWhere() },
      relations: ['employee'], // ✅ جلب بيانات الموظف للتصدير الجماعي
    });
    // راتب موظف محذوف ليس راتباً يُصرف: لا يُعرض ولا يُجمع
    return rows.filter((row) => !!(row.employee as unknown));
  }

  // ✅ إضافة دالة findOne المفقودة
  async findOne(id: string, tenantId: string) {
    const salary = await this.repo.findOne({
      where: { id, tenantId },
      relations: ['employee', 'employee.department'], // ✅ ضروري للتصدير الفردي
    });
    if (!salary) throw new NotFoundException('الراتب غير موجود');
    assertEmployeeInTeam(salary.employeeId, 'الراتب غير موجود');
    return salary;
  }

  /**
   * تعديل الراتب. المبالغ لا تُكتب على الصف مباشرة: تُسجَّل في سجل الراتب بتاريخ
   * سريانها (الافتراضي اليوم) وسببها، ثم يُطابَق الصف مع ما يسري اليوم — فتغيير
   * يبدأ بعد اليوم يُجدول ولا يمس المسير حتى يومه.
   */
  async update(
    id: string,
    dto: UpdateSalaryDto,
    tenantId: string,
    actor: SalaryActor | null = null,
  ) {
    const { effectiveDate, changeReason, changeNote, ...fields } = dto;
    const country = await this.hrSettings.countryOf(tenantId);
    assertCohort(country, dto.insuranceCohort);
    return this.repo.manager.transaction(async (manager) => {
      const salary = await manager.findOne(Salary, {
        where: { id, tenantId },
        lock: { mode: 'pessimistic_write' },
      });
      if (!salary) throw new NotFoundException('الراتب غير موجود');
      assertEmployeeInTeam(salary.employeeId, 'الراتب غير موجود');
      const given = givenAmounts(fields);
      const rest = { ...fields };
      for (const field of SALARY_AMOUNT_FIELDS) delete rest[field];
      this.applyDetails(salary, rest, dto, country);
      await manager.save(Salary, salary);

      if (Object.keys(given).length) {
        const { today } = await tenantCalendarOf(manager, tenantId);
        const day = effectiveDate ?? today;
        assertEffectiveDay(day, today);
        await ensureSalaryHistory(manager, salary);
        const base = await amountsInForce(manager, salary, day);
        const amounts = amountsOf({ ...base, ...given });
        if (!sameAmounts(amounts, base)) {
          await recordSalaryChange(manager, {
            salary,
            effectiveFrom: day,
            amounts,
            reason: changeReason ?? SalaryChangeReason.OTHER,
            note: changeNote,
            actor,
          });
        }
      }
      return manager.findOneByOrFail(Salary, { id, tenantId });
    });
  }

  /** ما سوى المبالغ: التأمينات والضريبة وطريقة الدفع والحساب البنكي */
  private applyDetails(
    salary: Salary,
    rest: Omit<UpdateSalaryDto, (typeof SALARY_AMOUNT_FIELDS)[number]>,
    dto: UpdateSalaryDto,
    country: string,
  ): void {
    Object.assign(salary, rest);

    // ✅ مواءمة طريقة الدفع والآيبان بعد الدمج
    // (فحص الـ DTO لا يكفي في التحديث الجزئي: قد يصل iban بدون paymentMethod)
    if (salary.paymentMethod === PaymentMethodEnum.BANK) {
      // حساب محفوظ من قبل ولم يتغير لا يُعاد فحصه: قد سبق قواعد الدولة
      if (dto.iban !== undefined || dto.paymentMethod !== undefined) {
        salary.iban = assertBankAccount(salary.iban, country);
      }
    } else {
      salary.iban = null;
      salary.bankRoutingCode = null;
    }
  }

  async findByEmployeeIds(ids: string[]) {
    if (!ids.length) return [];
    return await this.repo.find({
      where: { employeeId: In(ids) },
    });
  }

  // دالة جديدة لجلب راتب موظف محدد للتحقق منه عند طلب سلفة
  async findByEmployee(employeeId: string, tenantId: string) {
    return await this.repo.findOne({
      where: { employeeId, tenantId },
    });
  }
}
