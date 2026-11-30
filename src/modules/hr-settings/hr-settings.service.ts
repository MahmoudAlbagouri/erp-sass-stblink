// إعدادات الموارد البشرية للشركة، بافتراضياتها قبل أن تحفظ شيئاً.
import { BadRequestException, Injectable } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import { DataSource, EntityManager } from 'typeorm';
import type { UpdateHrSettingsDto } from './dto/hr-settings.dto';
import { type ApprovalMode, HrSettings } from './entities/hr-settings.entity';

/** السياسة كما تُستعمل: أرقام لا نصوص، والتأمينات محسومة */
export interface HrPolicy {
  insuranceEnabled: boolean;
  /** لم تضبطها الشركة: حُسمت من دولتها */
  insuranceAuto: boolean;
  saudiEmployeeRate: number;
  saudiEmployerRate: number;
  nonSaudiEmployeeRate: number;
  nonSaudiEmployerRate: number;
  insuranceMinBase: number | null;
  insuranceMaxBase: number | null;
  debtDeductionPercent: number;
  loanEosLimit: boolean;
  requestEligibilityDays: number;
  approvalMode: ApprovalMode;
  approvalLevels: number;
  notifyLate: boolean;
  auditRetentionMonths: number;
}

/** حد أقصى وعاء التأمينات في السعودية */
const SA_MAX_BASE = 45_000;

const num = (value: unknown): number => Number(value);
const numOrNull = (value: unknown): number | null =>
  value === null || value === undefined ? null : Number(value);

@Injectable()
export class HrSettingsService {
  constructor(@InjectDataSource() private readonly dataSource: DataSource) {}

  async get(
    tenantId: string,
    manager: EntityManager = this.dataSource.manager,
  ): Promise<HrPolicy> {
    const [saved, [tenant]] = await Promise.all([
      manager.findOneBy(HrSettings, { tenantId }),
      manager.query<{ country: string | null }[]>(
        `SELECT "country" FROM tenants WHERE "id" = $1`,
        [tenantId],
      ),
    ]);
    const inSaudi = tenant?.country === 'SA';
    if (!saved) {
      return {
        insuranceEnabled: inSaudi,
        insuranceAuto: true,
        saudiEmployeeRate: 9.75,
        saudiEmployerRate: 11.75,
        nonSaudiEmployeeRate: 0,
        nonSaudiEmployerRate: 2,
        insuranceMinBase: null,
        insuranceMaxBase: inSaudi ? SA_MAX_BASE : null,
        debtDeductionPercent: 25,
        loanEosLimit: true,
        requestEligibilityDays: 5,
        approvalMode: 'single',
        approvalLevels: 1,
        notifyLate: true,
        auditRetentionMonths: 24,
      };
    }
    return {
      insuranceEnabled: saved.insuranceEnabled ?? inSaudi,
      insuranceAuto: saved.insuranceEnabled === null,
      saudiEmployeeRate: num(saved.saudiEmployeeRate),
      saudiEmployerRate: num(saved.saudiEmployerRate),
      nonSaudiEmployeeRate: num(saved.nonSaudiEmployeeRate),
      nonSaudiEmployerRate: num(saved.nonSaudiEmployerRate),
      insuranceMinBase: numOrNull(saved.insuranceMinBase),
      insuranceMaxBase: numOrNull(saved.insuranceMaxBase),
      debtDeductionPercent: num(saved.debtDeductionPercent),
      loanEosLimit: saved.loanEosLimit,
      requestEligibilityDays: saved.requestEligibilityDays,
      approvalMode: saved.approvalMode,
      approvalLevels: saved.approvalLevels,
      notifyLate: saved.notifyLate,
      auditRetentionMonths: saved.auditRetentionMonths,
    };
  }

  async update(tenantId: string, dto: UpdateHrSettingsDto): Promise<HrPolicy> {
    const { insuranceEnabled, insuranceAuto, ...current } =
      await this.get(tenantId);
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
    const repo = this.dataSource.getRepository(HrSettings);
    await repo.save(
      repo.create({
        ...next,
        tenantId,
        // لم تلمسها الشركة: تبقى تتبع الدولة
        insuranceEnabled:
          dto.insuranceEnabled ?? (insuranceAuto ? null : insuranceEnabled),
      }),
    );
    return this.get(tenantId);
  }
}
