// src/modules/payroll/my-payslips.service.ts
// قسائم الموظف لنفسه. لا تظهر قسيمة قبل تأكيد صرف المسير: المسودة قد تتغير.
import { Injectable, NotFoundException } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import Decimal from 'decimal.js';
import { Repository } from 'typeorm';
import { type CurrentUserData } from '../../common/decorators/current-user.decorator';
import { getLabor } from '../../common/constants/labor';
import type { ReportDefinition } from '../../common/reports/report.service';
import { moneyDecimalsOf } from '../../common/utils/money.util';
import { Employee } from '../employees/entities/employee.entity';
import { HrSettingsService } from '../hr-settings/hr-settings.service';
import { PayrollItem } from './entities/payroll-item.entity';

const EARNINGS: [keyof PayrollItem, string][] = [
  ['basicSalary', 'الراتب الأساسي'],
  ['housingAllowance', 'بدل السكن'],
  ['transportAllowance', 'بدل النقل'],
  ['otherAllowances', 'بدلات أخرى'],
  ['overtimeAmount', 'العمل الإضافي'],
  ['bonusesAmount', 'المكافآت'],
  ['settlementsAmount', 'بدل الإجازات'],
  ['eosAmount', 'نهاية الخدمة'],
];

const DEDUCTIONS: [keyof PayrollItem, string][] = [
  ['insuranceDeduction', 'التأمينات الاجتماعية'],
  ['incomeTax', 'ضريبة الدخل'],
  ['leviesDeduction', 'استقطاعات قانونية'],
  ['loanDeduction', 'قسط القرض'],
  ['advanceDeduction', 'سداد السلفة'],
  ['unpaidLeaveDeduction', 'إجازة بدون راتب'],
  ['absenceDeduction', 'الغياب'],
  ['lateDeduction', 'التأخير'],
  ['otherDeductions', 'خصومات أخرى'],
  ['prepaidBonuses', 'مكافآت صُرفت مسبقاً'],
  ['prepaidSettlements', 'بدل إجازات صُرف مسبقاً'],
  ['prepaidEos', 'نهاية خدمة صُرفت مسبقاً'],
  ['prepaidAllowances', 'بدلات صُرفت مسبقاً'],
];

@Injectable()
export class MyPayslipsService {
  constructor(
    @InjectRepository(PayrollItem)
    private readonly items: Repository<PayrollItem>,
    private readonly hrSettings: HrSettingsService,
  ) {}

  private employeeIdOf(user: CurrentUserData): string {
    if (!user.employeeId) {
      throw new NotFoundException('حسابك غير مرتبط بملف موظف');
    }
    return user.employeeId;
  }

  private disbursedQuery(user: CurrentUserData) {
    return this.items
      .createQueryBuilder('item')
      .innerJoinAndSelect('item.payroll', 'payroll')
      .where('item.employeeId = :employeeId', {
        employeeId: this.employeeIdOf(user),
      })
      .andWhere('payroll.tenantId = :tenantId', { tenantId: user.tenantId })
      .andWhere('payroll.isDisbursed = true');
  }

  private summaryOf(item: PayrollItem) {
    return {
      id: item.id,
      month: item.payroll.month,
      year: item.payroll.year,
      netSalary: item.netSalary,
      paymentDate: item.payroll.paymentDate,
    };
  }

  async list(user: CurrentUserData) {
    const rows = await this.disbursedQuery(user)
      .orderBy('payroll.year', 'DESC')
      .addOrderBy('payroll.month', 'DESC')
      .getMany();
    return rows.map((item) => this.summaryOf(item));
  }

  async detail(user: CurrentUserData, id: string) {
    const item = await this.disbursedQuery(user)
      .andWhere('item.id = :id', { id })
      .getOne();
    if (!item) throw new NotFoundException('القسيمة غير موجودة');

    const earnings = this.linesOf(item, EARNINGS);
    const insuranceName =
      getLabor(await this.hrSettings.countryOf(user.tenantId)).insurance
        ?.name ?? 'التأمينات الاجتماعية';
    const deductions = this.linesOf(
      item,
      DEDUCTIONS.map(([column, label]) => [
        column,
        {
          insuranceDeduction: insuranceName,
          incomeTax: item.incomeTaxCalc?.name,
          leviesDeduction: item.levyLines?.map((l) => l.name).join('، '),
        }[column as string] ?? label,
      ]),
    );
    return {
      ...this.summaryOf(item),
      earnings,
      deductions,
      totalEarnings: this.sumOf(earnings),
      totalDeductions: this.sumOf(deductions),
      absenceDays: item.absenceDays,
      lateMinutes: item.lateMinutes,
      overtimeMinutes: item.overtimeMinutes,
      insuranceBase: item.insuranceBase,
      insuranceEmployer: item.insuranceEmployer,
      insuranceName,
      insuranceLines: item.insuranceLines ?? [],
      /** كيف حُسبت ضريبة الشهر (null = لا ضريبة) */
      incomeTax: item.incomeTaxCalc ?? null,
      notes: item.notes ?? null,
    };
  }

  /** القسيمة جدولاً للطباعة: المستحقات، ثم الخصومات، ثم الصافي */
  async report(
    user: CurrentUserData,
    id: string,
  ): Promise<ReportDefinition & { filename: string }> {
    const slip = await this.detail(user, id);
    const { manager } = this.items;
    const [employee, decimals] = await Promise.all([
      manager.findOneOrFail(Employee, {
        where: { id: this.employeeIdOf(user), tenantId: user.tenantId },
        withDeleted: true,
      }),
      moneyDecimalsOf(manager, user.tenantId),
    ]);
    const text = (amount: Decimal.Value) =>
      new Decimal(amount).toFixed(decimals);
    const row = (item: string, earning = '', deduction = '') => ({
      item,
      earning,
      deduction,
    });
    const employer = new Decimal(slip.insuranceEmployer ?? 0);
    return {
      title: `قسيمة راتب ${slip.month}/${slip.year} — ${employee.fullName} (${employee.employeeCode})`,
      columns: [
        { header: 'البند', key: 'item' },
        { header: 'المستحق', key: 'earning' },
        { header: 'الخصم', key: 'deduction' },
      ],
      rows: [
        ...slip.earnings.map((l) => row(l.label, text(l.amount))),
        ...slip.deductions.map((l) => row(l.label, '', text(l.amount))),
        row('الإجمالي', text(slip.totalEarnings), text(slip.totalDeductions)),
        row('صافي الراتب', text(slip.netSalary)),
        ...(employer.gt(0)
          ? [row(`${slip.insuranceName} — على المنشأة`, text(employer))]
          : []),
      ],
      filename: `payslip_${slip.year}_${slip.month}`,
    };
  }

  /** السطور التي لها قيمة فقط: قسيمة الموظف لا تعرض أصفاراً */
  private linesOf(item: PayrollItem, columns: [keyof PayrollItem, string][]) {
    return columns
      .map(([column, label]) => ({
        label,
        amount: new Decimal(item[column] as Decimal.Value).toString(),
      }))
      .filter((line) => !new Decimal(line.amount).isZero());
  }

  private sumOf(lines: { amount: string }[]): string {
    return lines
      .reduce((sum, line) => sum.plus(line.amount), new Decimal(0))
      .toString();
  }
}
