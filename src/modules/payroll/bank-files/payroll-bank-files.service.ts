// src/modules/payroll/bank-files/payroll-bank-files.service.ts
import {
  BadRequestException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import Decimal from 'decimal.js';
import { In, Repository } from 'typeorm';
import { PaymentMethodEnum } from '../../../common/enums/salary.enums';
import { tenantTimezoneOf } from '../../../common/utils/timezone.util';
import { HrSettingsService } from '../../hr-settings/hr-settings.service';
import { Salary } from '../../salaries/entities/salary.entity';
import { PayrollBankFile } from '../entities/payroll-bank-file.entity';
import type { Payroll } from '../entities/payroll.entity';
import type { PayrollItem } from '../entities/payroll-item.entity';
import { PayrollService } from '../payroll.service';
import {
  BANK_FILE_LABELS,
  type BankFileEmployer,
  type BankFileFormat,
  type BankFileRow,
  buildBankFile,
  employerIssues,
  rowIssues,
} from './bank-file-formats';

/** موظف لم يدخل الملف، ولماذا */
export interface BankFileExclusion {
  employeeId: string;
  name: string;
  reason: string;
}

/** ما ينقص موظفاً (أو المنشأة: employeeId = null) ليصدر الملف */
export interface BankFileIssue {
  employeeId: string | null;
  name: string | null;
  missing: string[];
}

export interface BankFileCheck {
  format: BankFileFormat;
  label: string;
  /** لا نقص: يصدر الملف كاملاً */
  ready: boolean;
  /** من سيدخل الملف وما سيُحوَّل لهم (بلا ناقصي البيانات) */
  count: number;
  total: number;
  issues: BankFileIssue[];
  /** يُصرف لهم خارج الملف: نقداً، أو بلا صافٍ */
  excluded: BankFileExclusion[];
}

const dec = (value: unknown) => new Decimal((value as number | string) ?? 0);
const monthEnd = (year: number, month: number) =>
  new Date(Date.UTC(year, month, 0)).getUTCDate();
const pad2 = (value: number) => String(value).padStart(2, '0');

/**
 * ملفات رواتب البنوك من مسير: فحص ما ينقص، ثم إصدار الملف بصيغة البنك وتسجيل ما
 * أُرسل. الصيغ نفسها دوال نقية في bank-file-formats.ts.
 */
@Injectable()
export class PayrollBankFilesService {
  constructor(
    private readonly payrolls: PayrollService,
    private readonly hrSettings: HrSettingsService,
    @InjectRepository(Salary)
    private readonly salaries: Repository<Salary>,
    @InjectRepository(PayrollBankFile)
    private readonly files: Repository<PayrollBankFile>,
  ) {}

  private async load(tenantId: string, payrollId: string) {
    // المسير كما يراه المستخدم: المقيَّد بفروع يرى موظفي فروعه وحدهم
    const payroll = await this.payrolls.findOneWithDetails(payrollId, tenantId);
    if (!payroll) throw new NotFoundException('المسير غير موجود');
    const policy = await this.hrSettings.get(tenantId);
    const employer: BankFileEmployer = {
      employerId: policy.wpsEmployerId,
      routingCode: policy.wpsRoutingCode,
      reference: policy.wpsReference,
    };
    const items = payroll.items ?? [];
    const ids = items.map((item) => item.employeeId);
    const salaries = ids.length
      ? await this.salaries.find({
          where: { tenantId, employeeId: In(ids) },
          order: { createdAt: 'DESC' },
        })
      : [];
    const salaryOf = new Map<string, Salary>();
    for (const salary of salaries) {
      if (!salaryOf.has(salary.employeeId)) {
        salaryOf.set(salary.employeeId, salary);
      }
    }
    return { payroll, employer, items, salaryOf };
  }

  private rowOf(
    payroll: Payroll,
    item: PayrollItem,
    salary?: Salary,
  ): BankFileRow {
    const employee = item.employee;
    const from = `${payroll.year}-${pad2(payroll.month)}-01`;
    const to = `${payroll.year}-${pad2(payroll.month)}-${pad2(monthEnd(payroll.year, payroll.month))}`;
    const unpaidLeave = (item.leaveLines ?? [])
      .filter((line) => line.kind === 'unpaid')
      .reduce((sum, line) => sum + Number(line.days), 0);
    return {
      employeeId: item.employeeId,
      code: employee?.employeeCode ?? '',
      name: employee?.fullName ?? '',
      nationalId: employee?.nationalId ?? null,
      laborPersonId: employee?.laborPersonId ?? null,
      iban: salary?.iban ?? null,
      routingCode: salary?.bankRoutingCode ?? null,
      basic: dec(item.basicSalary),
      housing: dec(item.housingAllowance),
      transport: dec(item.transportAllowance),
      other: dec(item.otherAllowances),
      overtime: dec(item.overtimeAmount),
      extras: dec(item.bonusesAmount)
        .minus(dec(item.prepaidBonuses))
        .plus(dec(item.settlementsAmount))
        .minus(dec(item.prepaidSettlements))
        .plus(dec(item.eosAmount))
        .minus(dec(item.prepaidEos)),
      net: dec(item.netSalary),
      paidFrom: item.paidFrom ?? from,
      paidTo: item.paidTo ?? to,
      paidDays: item.paidDays ?? monthEnd(payroll.year, payroll.month),
      unpaidLeaveDays: Math.round(unpaidLeave),
    };
  }

  /** يفرز بنود المسير: من يدخل الملف، ومن يُصرف له خارجه، وما ينقص */
  private sort(
    format: BankFileFormat,
    loaded: Awaited<ReturnType<PayrollBankFilesService['load']>>,
  ) {
    const { payroll, employer, items, salaryOf } = loaded;
    const ready: BankFileRow[] = [];
    const issues: BankFileIssue[] = [];
    const excluded: BankFileExclusion[] = [];
    const missingEmployer = employerIssues(format, employer);
    if (missingEmployer.length) {
      issues.push({ employeeId: null, name: null, missing: missingEmployer });
    }
    for (const item of items) {
      const salary = salaryOf.get(item.employeeId);
      const row = this.rowOf(payroll, item, salary);
      if (salary?.paymentMethod !== PaymentMethodEnum.BANK) {
        excluded.push({
          employeeId: row.employeeId,
          name: row.name,
          reason: 'يُصرف نقداً',
        });
        continue;
      }
      if (row.net.lte(0)) {
        excluded.push({
          employeeId: row.employeeId,
          name: row.name,
          reason: 'لا صافٍ له هذا الشهر',
        });
        continue;
      }
      const missing = rowIssues(format, row);
      if (missing.length) {
        issues.push({ employeeId: row.employeeId, name: row.name, missing });
      } else {
        ready.push(row);
      }
    }
    return { ready, issues, excluded, missingEmployer };
  }

  async check(
    tenantId: string,
    payrollId: string,
    format: BankFileFormat,
  ): Promise<BankFileCheck> {
    const { ready, issues, excluded } = this.sort(
      format,
      await this.load(tenantId, payrollId),
    );
    return {
      format,
      label: BANK_FILE_LABELS[format],
      ready: issues.length === 0 && ready.length > 0,
      count: ready.length,
      total: ready
        .reduce((sum, row) => sum.plus(row.net), new Decimal(0))
        .toDecimalPlaces(2)
        .toNumber(),
      issues,
      excluded,
    };
  }

  /**
   * يصدر الملف ويسجّله. ناقص البيانات يمنع الإصدار، إلا إن طُلب تخطيه
   * (`skipInvalid`: يُصرف له خارج الملف). نقص المنشأة يمنع دائماً.
   */
  async generate(
    tenantId: string,
    payrollId: string,
    format: BankFileFormat,
    options: { skipInvalid?: boolean; userId?: string | null },
  ) {
    const loaded = await this.load(tenantId, payrollId);
    const { ready, issues, excluded, missingEmployer } = this.sort(
      format,
      loaded,
    );
    if (missingEmployer.length) {
      throw new BadRequestException(
        `أكمل بيانات المنشأة أولاً: ${missingEmployer.join('، ')}`,
      );
    }
    if (issues.length && !options.skipInvalid) {
      throw new BadRequestException(
        `${issues.length} موظفاً تنقصهم بيانات البنك — أكملها أو أصدر الملف بدونهم`,
      );
    }
    if (!ready.length) {
      throw new BadRequestException('لا أحد في المسير يُحوَّل له بالبنك');
    }
    const built = buildBankFile(format, {
      employer: loaded.employer,
      rows: ready,
      month: loaded.payroll.month,
      year: loaded.payroll.year,
      createdAt: new Date(),
      zone: await tenantTimezoneOf(this.files.manager, tenantId),
    });
    await this.files.save(
      this.files.create({
        tenantId,
        payrollId,
        format,
        fileName: built.fileName,
        employeeCount: built.count,
        total: built.total.toDecimalPlaces(3).toNumber(),
        skippedCount: issues.length + excluded.length,
        lines: ready.map((row) => ({
          employeeId: row.employeeId,
          account: row.iban ?? '',
          amount: row.net.toDecimalPlaces(3).toNumber(),
        })),
        createdById: options.userId ?? null,
      }),
    );
    return built;
  }

  /** ما أُصدر من ملفات لهذا المسير، الأحدث أولاً (بلا الأسطر) */
  async history(tenantId: string, payrollId: string) {
    const payroll = await this.payrolls.findOneWithDetails(payrollId, tenantId);
    if (!payroll) throw new NotFoundException('المسير غير موجود');
    return this.files.find({
      select: {
        id: true,
        format: true,
        fileName: true,
        employeeCount: true,
        total: true,
        skippedCount: true,
        createdAt: true,
        createdById: true,
      },
      where: { tenantId, payrollId },
      order: { createdAt: 'DESC' },
    });
  }
}
