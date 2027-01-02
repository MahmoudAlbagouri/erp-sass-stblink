// إعدادات الموارد البشرية للشركة، بافتراضياتها قبل أن تحفظ شيئاً.
import { BadRequestException, Injectable, Optional } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import { DataSource, EntityManager } from 'typeorm';
import { getCountry } from '../../common/constants/countries';
import { DomainEvents } from '../../common/events/domain-events';
import { getLabor, type WageBase } from '../../common/constants/labor';
import Decimal from 'decimal.js';
import { moneyDecimalsOf, roundMoney } from '../../common/utils/money.util';
import { tenantCalendarOf } from '../../common/utils/timezone.util';
import type {
  InsurancePreviewDto,
  UpdateHrSettingsDto,
} from './dto/hr-settings.dto';
import {
  type ApprovalMode,
  type DayRateDivisor,
  type DayRateWage,
  HrSettings,
  type InsuranceMode,
} from './entities/hr-settings.entity';
import {
  incomeTaxOf,
  leviesOf,
  type LevyLine,
  TAX_MONTH_DAYS,
  type TaxCalculation,
} from './income-tax.util';
import type { DebtExcess } from './debt-cap.util';
import { insuranceShares, type InsuranceShares } from './insurance.util';
import { type LaborView, laborViewOf } from './labor-view';

/** السياسة كما تُستعمل: أرقام لا نصوص، والتأمينات محسومة */
export interface HrPolicy {
  /** دولة الشركة: منها قانون العمل (common/constants/labor) */
  country: string;
  insuranceEnabled: boolean;
  /** لم تضبطها الشركة: حُسمت من دولتها */
  insuranceAuto: boolean;
  insuranceMode: InsuranceMode;
  insuranceBase: WageBase | null;
  citizenEmployeeRate: number;
  citizenEmployerRate: number;
  expatEmployeeRate: number;
  expatEmployerRate: number;
  insuranceMinBase: number | null;
  insuranceMaxBase: number | null;
  /** خصم ضريبة الدخل في المسير */
  incomeTaxEnabled: boolean;
  /** لم تضبطها الشركة: حُسمت من دولتها */
  incomeTaxAuto: boolean;
  debtDeductionPercent: number;
  /** لم تحدده الشركة: يتبع قانون دولتها */
  debtDeductionAuto: boolean;
  /** النسبة من إجمالي الراتب، أو من الأساسي حيث نص القانون على ذلك */
  debtDeductionOf: 'basic' | 'total';
  /** ما زاد من الأقساط على الحد: يُرحَّل أو يُخصم كاملاً */
  debtExcess: DebtExcess;
  /** ما ضبطته الشركة لأقل قرض (null = minLoan الدولة) */
  minLoanAmount: number | null;
  /** أقل قرض ساري: ما ضبطته، وإلا أقل قرض في دولتها (0 = بلا حد) */
  minLoan: number;
  loanEosLimit: boolean;
  requestEligibilityDays: number;
  approvalMode: ApprovalMode;
  approvalLevels: number;
  /** مدير القسم يعتمد طلبات قسمه (انظر HrSettings.departmentHeadApproves) */
  departmentHeadApproves: boolean;
  notifyLate: boolean;
  auditRetentionMonths: number;
  dayRateWage: DayRateWage;
  dayRateDivisor: DayRateDivisor;
  /** المنشأة في حماية الأجور (ملفات رواتب البنوك) */
  wpsEmployerId: string | null;
  wpsRoutingCode: string | null;
  wpsReference: string | null;
}

/** ما يصل الموظف من راتبه قبل حفظه */
export interface PayPreview {
  insurance: InsuranceShares;
  /** null = لا ضريبة رواتب (دولة أو إعداد) */
  tax: TaxCalculation | null;
  levies: LevyLine[];
  net: number;
}

/** قبل أن تحفظ الشركة شيئاً (القيم نفسها افتراضيات الجدول) */
const DEFAULTS: Omit<HrSettings, 'tenantId' | 'tenant' | 'updatedAt'> = {
  insuranceEnabled: null,
  insuranceMode: 'law',
  insuranceBase: null,
  citizenEmployeeRate: 9.75,
  citizenEmployerRate: 11.75,
  expatEmployeeRate: 0,
  expatEmployerRate: 2,
  insuranceMinBase: null,
  insuranceMaxBase: null,
  incomeTaxEnabled: null,
  minLoanAmount: null,
  debtDeductionPercent: null,
  debtExcess: 'defer',
  loanEosLimit: true,
  requestEligibilityDays: 5,
  approvalMode: 'single',
  approvalLevels: 1,
  departmentHeadApproves: false,
  notifyLate: true,
  auditRetentionMonths: 24,
  dayRateWage: 'basic',
  dayRateDivisor: 'thirty',
  wpsEmployerId: null,
  wpsRoutingCode: null,
  wpsReference: null,
};

/** حد خصم السلف والقروض حيث لا حد في قانون الدولة */
const DEFAULT_DEBT_PERCENT = 25;

const num = (value: unknown): number => Number(value);
const numOrNull = (value: unknown): number | null =>
  value === null || value === undefined ? null : Number(value);

@Injectable()
export class HrSettingsService {
  constructor(
    @InjectDataSource() private readonly dataSource: DataSource,
    // اختياري: اختبارات التكامل تبنيه يدوياً بلا أحداث
    @Optional() private readonly events?: DomainEvents,
  ) {}

  async get(
    tenantId: string,
    manager: EntityManager = this.dataSource.manager,
  ): Promise<HrPolicy> {
    const row = await manager.findOneBy(HrSettings, { tenantId });
    const registered = await this.registeredCountry(tenantId, manager);
    const country = getCountry(registered).code;
    const saved = row ?? DEFAULTS;
    // شركة بلا دولة مسجلة لا يُفترض لها قانون
    const legalDebt = registered ? getLabor(country).loanDeduction : undefined;
    return {
      country,
      // أرقام غير مؤكدة، أو شركة بلا دولة: لا يُخصم من راتب أحد حتى تفعّلها الشركة
      insuranceEnabled:
        saved.insuranceEnabled ??
        (!!registered && !!getLabor(country).insurance?.verified),
      insuranceAuto: saved.insuranceEnabled === null,
      insuranceMode: saved.insuranceMode,
      insuranceBase: saved.insuranceBase,
      citizenEmployeeRate: num(saved.citizenEmployeeRate),
      citizenEmployerRate: num(saved.citizenEmployerRate),
      expatEmployeeRate: num(saved.expatEmployeeRate),
      expatEmployerRate: num(saved.expatEmployerRate),
      insuranceMinBase: numOrNull(saved.insuranceMinBase),
      insuranceMaxBase: numOrNull(saved.insuranceMaxBase),
      incomeTaxEnabled:
        saved.incomeTaxEnabled ??
        (!!registered && !!getLabor(country).incomeTax?.verified),
      incomeTaxAuto: saved.incomeTaxEnabled === null,
      minLoanAmount: numOrNull(saved.minLoanAmount),
      minLoan: numOrNull(saved.minLoanAmount) ?? getLabor(country).minLoan ?? 0,
      debtDeductionPercent: num(
        saved.debtDeductionPercent ??
          legalDebt?.percent ??
          DEFAULT_DEBT_PERCENT,
      ),
      debtDeductionAuto: saved.debtDeductionPercent === null,
      debtDeductionOf:
        saved.debtDeductionPercent === null && legalDebt?.of === 'basic'
          ? 'basic'
          : 'total',
      debtExcess: saved.debtExcess,
      loanEosLimit: saved.loanEosLimit,
      requestEligibilityDays: saved.requestEligibilityDays,
      approvalMode: saved.approvalMode,
      approvalLevels: saved.approvalLevels,
      departmentHeadApproves: saved.departmentHeadApproves,
      notifyLate: saved.notifyLate,
      auditRetentionMonths: saved.auditRetentionMonths,
      dayRateWage: saved.dayRateWage,
      dayRateDivisor: saved.dayRateDivisor,
      wpsEmployerId: saved.wpsEmployerId,
      wpsRoutingCode: saved.wpsRoutingCode,
      wpsReference: saved.wpsReference,
    };
  }

  /** دولة الشركة (الافتراضية إن لم تُسجَّل) */
  async countryOf(
    tenantId: string,
    manager: EntityManager = this.dataSource.manager,
  ): Promise<string> {
    return getCountry(await this.registeredCountry(tenantId, manager)).code;
  }

  private async registeredCountry(
    tenantId: string,
    manager: EntityManager,
  ): Promise<string | null> {
    const [tenant] = await manager.query<{ country: string | null }[]>(
      `SELECT "country" FROM tenants WHERE "id" = $1`,
      [tenantId],
    );
    return tenant?.country ?? null;
  }

  async update(tenantId: string, dto: UpdateHrSettingsDto): Promise<HrPolicy> {
    const {
      insuranceEnabled,
      insuranceAuto,
      incomeTaxEnabled,
      incomeTaxAuto,
      debtDeductionPercent,
      debtDeductionAuto,
      country,
      ...current
    } = await this.get(tenantId);
    const next = { ...current, ...dto };
    if (
      next.insuranceMinBase !== null &&
      next.insuranceMaxBase !== null &&
      next.insuranceMinBase > next.insuranceMaxBase
    ) {
      throw new BadRequestException(
        'الحد الأدنى لوعاء التأمينات لا يتجاوز حده الأقصى',
      );
    }
    if (
      dto.insuranceEnabled &&
      next.insuranceMode === 'law' &&
      !getLabor(country).insurance
    ) {
      throw new BadRequestException(
        `لا نظام تأمينات للقطاع الخاص في ${getCountry(country).nameAr}: استعمل النسب المخصصة`,
      );
    }
    if (dto.incomeTaxEnabled && !getLabor(country).incomeTax) {
      throw new BadRequestException(
        getLabor(country).salaryTax
          ? `ضريبة الرواتب في ${getCountry(country).nameAr} لا يحسبها النظام بعد`
          : `لا ضريبة دخل على الرواتب في ${getCountry(country).nameAr}`,
      );
    }
    const repo = this.dataSource.getRepository(HrSettings);
    await repo.save(
      repo.create({
        ...next,
        tenantId,
        // لم تلمسها الشركة: تبقى تتبع الدولة
        insuranceEnabled:
          dto.insuranceEnabled ?? (insuranceAuto ? null : insuranceEnabled),
        incomeTaxEnabled:
          dto.incomeTaxEnabled ?? (incomeTaxAuto ? null : incomeTaxEnabled),
        debtDeductionPercent:
          dto.debtDeductionPercent === undefined
            ? debtDeductionAuto
              ? null
              : debtDeductionPercent
            : dto.debtDeductionPercent,
      }),
    );
    // «رئيس القسم يعتمد» يدخل في تعريف فريق المدير: تتجدد صلاحيات النطاق فوراً
    if (
      dto.departmentHeadApproves !== undefined &&
      dto.departmentHeadApproves !== current.departmentHeadApproves
    ) {
      this.events?.emit('org.structure_changed', { tenantId });
    }
    return this.get(tenantId);
  }

  /** قانون عمل دولة الشركة بنسب هذا الشهر (مسمياته ونماذجه في الواجهة) */
  async labor(tenantId: string): Promise<LaborView> {
    const manager = this.dataSource.manager;
    const policy = await this.get(tenantId, manager);
    const { today } = await tenantCalendarOf(manager, tenantId);
    return laborViewOf(policy, today.slice(0, 7));
  }

  /** راتب قبل حفظه: تأميناته وضريبته وصافيه لشهر كامل — نفس حساب المسير */
  async previewPay(
    tenantId: string,
    dto: InsurancePreviewDto,
  ): Promise<PayPreview> {
    const manager = this.dataSource.manager;
    const policy = await this.get(tenantId, manager);
    const { today } = await tenantCalendarOf(manager, tenantId);
    const decimals = await moneyDecimalsOf(manager, tenantId);
    const month = today.slice(0, 7);
    const insurance = await this.previewInsurance(tenantId, dto);
    const levies = policy.incomeTaxEnabled
      ? leviesOf(policy.country, dto.totalSalary, month, decimals)
      : [];
    const tax = policy.incomeTaxEnabled
      ? incomeTaxOf(
          policy.country,
          {
            category: dto.taxCategory ?? 'main',
            month,
            days: TAX_MONTH_DAYS,
            taxable: dto.totalSalary,
            insurance: insurance.employee,
            privateInsurance: dto.taxPrivateInsurance,
          },
          decimals,
        )
      : null;
    const net = levies
      .reduce(
        (left, levy) => left.minus(levy.amount),
        new Decimal(dto.totalSalary),
      )
      .minus(insurance.employee)
      .minus(tax?.tax ?? 0);
    return { insurance, tax, levies, net: roundMoney(net, decimals) };
  }

  /** تأمينات راتب قبل حفظه، بنسب هذا الشهر — نفس حساب المسير */
  async previewInsurance(
    tenantId: string,
    dto: InsurancePreviewDto,
  ): Promise<InsuranceShares> {
    const manager = this.dataSource.manager;
    const policy = await this.get(tenantId, manager);
    const { today } = await tenantCalendarOf(manager, tenantId);
    return insuranceShares(
      policy,
      {
        nationalityType: dto.nationalityType,
        basicSalary: dto.basicSalary,
        housingAllowance: dto.housingAllowance ?? 0,
        totalSalary: dto.totalSalary,
        enrolled: dto.insuranceEnrolled ?? true,
        cohort: dto.insuranceCohort,
        insuranceWage: dto.insuranceWage,
        employeeRate: dto.insuranceEmployeeRate,
        employerRate: dto.insuranceEmployerRate,
        month: today.slice(0, 7),
      },
      await moneyDecimalsOf(manager, tenantId),
    );
  }
}
