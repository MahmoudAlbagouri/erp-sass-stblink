// src/modules/salaries/salaries.service.ts
import { Injectable, NotFoundException } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { In, Repository } from 'typeorm';
import { scopedEmployeeWhere } from '../branches/branch-scope';
import { Salary } from './entities/salary.entity';
import { CreateSalaryDto } from './dto/create-salary.dto';
import { UpdateSalaryDto } from './dto/update-salary.dto';
import { PaymentMethodEnum } from '../../common/enums/salary.enums';
import { assertBankAccount } from '../../common/utils/iban.util';
import { HrSettingsService } from '../hr-settings/hr-settings.service';
import { assertCohort } from '../hr-settings/insurance.util';

@Injectable()
export class SalariesService {
  constructor(
    @InjectRepository(Salary) private repo: Repository<Salary>,
    private readonly hrSettings: HrSettingsService,
  ) {}

  // نستخدم النوع الصحيح بدلاً من any
  private calculateTotal(
    data:
      | CreateSalaryDto
      | UpdateSalaryDto
      | Partial<
          Pick<
            Salary,
            | 'basicSalary'
            | 'housingAllowance'
            | 'transportAllowance'
            | 'otherAllowances'
          >
        >,
  ): number {
    return (
      Number(data.basicSalary || 0) +
      Number(data.housingAllowance || 0) +
      Number(data.transportAllowance || 0) +
      Number(data.otherAllowances || 0)
    );
  }

  async create(dto: CreateSalaryDto, tenantId: string) {
    const totalSalary = this.calculateTotal(dto);
    // ✅ الآيبان يُحفظ فقط عند الدفع البنكي (منظّف من المسافات)
    const country = await this.hrSettings.countryOf(tenantId);
    assertCohort(country, dto.insuranceCohort);
    const iban =
      dto.paymentMethod === PaymentMethodEnum.BANK
        ? assertBankAccount(dto.iban, country)
        : null;
    const salary = this.repo.create({ ...dto, iban, tenantId, totalSalary });
    return await this.repo.save(salary);
  }

  // ✅ تحديث findAll لجلب بيانات الموظف
  async findAll(tenantId: string) {
    return await this.repo.find({
      where: { tenantId, ...scopedEmployeeWhere() },
      relations: ['employee'], // ✅ جلب بيانات الموظف للتصدير الجماعي
    });
  }

  // ✅ إضافة دالة findOne المفقودة
  async findOne(id: string, tenantId: string) {
    const salary = await this.repo.findOne({
      where: { id, tenantId },
      relations: ['employee', 'employee.department'], // ✅ ضروري للتصدير الفردي
    });
    if (!salary) throw new NotFoundException('الراتب غير موجود');
    return salary;
  }

  async update(id: string, dto: UpdateSalaryDto, tenantId: string) {
    const salary = await this.repo.findOne({ where: { id, tenantId } });
    if (!salary) throw new NotFoundException('الراتب غير موجود');

    const country = await this.hrSettings.countryOf(tenantId);
    assertCohort(country, dto.insuranceCohort);
    Object.assign(salary, dto);
    salary.totalSalary = this.calculateTotal(salary);

    // ✅ مواءمة طريقة الدفع والآيبان بعد الدمج
    // (فحص الـ DTO لا يكفي في التحديث الجزئي: قد يصل iban بدون paymentMethod)
    if (salary.paymentMethod === PaymentMethodEnum.BANK) {
      // حساب محفوظ من قبل ولم يتغير لا يُعاد فحصه: قد سبق قواعد الدولة
      if (dto.iban !== undefined || dto.paymentMethod !== undefined) {
        salary.iban = assertBankAccount(salary.iban, country);
      }
    } else {
      salary.iban = null;
    }

    return await this.repo.save(salary);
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
