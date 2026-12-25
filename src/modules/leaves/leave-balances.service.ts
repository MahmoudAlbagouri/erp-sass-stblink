// src/modules/leaves/leave-balances.service.ts
import { Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import Decimal from 'decimal.js';
import { In, Repository } from 'typeorm';
import type { LeaveKind } from '../../common/constants/labor';
import {
  dayKeyInZone,
  tenantTimezoneOf,
} from '../../common/utils/timezone.util';
import { ContractsService } from '../contracts/contracts.service';
import { LeaveRequest, LeaveStatus } from './entities/leave-request.entity';
import { LeaveAccrualService } from './leave-accrual.service';
import {
  addMonths,
  daysByYear,
  serviceMonths,
  serviceYearOf,
  tiersQuota,
} from './leave-plan';
import { LeaveTypesService } from './leave-types.service';

/** رصيد نوع إجازة للموظف في سنة خدمته الحالية */
export interface LeaveTypeBalance {
  leaveTypeId: string;
  code: string;
  name: string;
  kind: LeaveKind;
  /** المعتمد منه في سنة الخدمة الحالية */
  usedDays: number;
  /** المعلّق منه في السنة نفسها */
  pendingDays: number;
  /**
   * ما بقي له أن يطلبه بعد المعتمد والمعلّق (السنوية والعارضة: من رصيد
   * السنوية)؛ null = بلا حد سنوي
   */
  remainingDays: number | null;
  /** مرات طلبه في الخدمة كلها (المعتمد والمعلّق) وحدّها */
  timesUsed: number;
  maxTimes: number | null;
  /** لم يكمل مدة الخدمة اللازمة: أول يوم يحق له فيه */
  eligibleFrom: string | null;
  maxDaysPerRequest: number | null;
  allowHalfDay: boolean;
  allowHours: boolean;
  requiresAttachment: boolean;
  selfService: boolean;
}

@Injectable()
export class LeaveBalancesService {
  constructor(
    @InjectRepository(LeaveRequest)
    private readonly repo: Repository<LeaveRequest>,
    private readonly types: LeaveTypesService,
    private readonly contracts: ContractsService,
    private readonly accrual: LeaveAccrualService,
  ) {}

  /** أرصدة أنواع الشركة الفعّالة للموظف (`selfOnly`: ما يطلبه بنفسه فقط) */
  async of(
    employeeId: string,
    tenantId: string,
    options: { selfOnly?: boolean } = {},
  ): Promise<LeaveTypeBalance[]> {
    const manager = this.repo.manager;
    const [types, contract, zone] = await Promise.all([
      this.types.list(tenantId, { activeOnly: true, ...options }),
      this.contracts.getByEmployeeId(employeeId, tenantId),
      tenantTimezoneOf(manager, tenantId),
    ]);
    const today = dayKeyInZone(new Date(), zone);
    const serviceStart = contract
      ? String(contract.startDate).slice(0, 10)
      : null;
    const yearOf = (day: string) => serviceYearOf(serviceStart, day);
    const thisYear = yearOf(today);
    const requests = await this.repo.find({
      select: { id: true, leaveTypeId: true, payPlan: true, status: true },
      where: {
        tenantId,
        employeeId,
        status: In([LeaveStatus.APPROVED, LeaveStatus.PENDING]),
      },
    });
    const annualAvailable = contract
      ? (await this.accrual.standing(contract, today)).accrual.availableDays
      : null;

    return types.map((type) => {
      const mine = requests.filter((r) => r.leaveTypeId === type.id);
      const inYear = (status: LeaveStatus) =>
        mine
          .filter((r) => r.status === status)
          .reduce(
            (sum, r) =>
              sum.plus(daysByYear(r.payPlan ?? [], yearOf).get(thisYear) ?? 0),
            new Decimal(0),
          );
      const used = inYear(LeaveStatus.APPROVED);
      const pending = inYear(LeaveStatus.PENDING);
      const taken = used.plus(pending);

      let remaining: Decimal | null = null;
      const yearly =
        type.maxDaysPerYear ??
        (type.tierScope === 'year' ? tiersQuota(type.payTiers) : null);
      if (type.kind === 'annual') {
        remaining = annualAvailable;
      } else if (yearly !== null) {
        remaining = Decimal.max(new Decimal(yearly).minus(taken), 0);
        if (type.kind === 'casual' && annualAvailable) {
          remaining = Decimal.min(remaining, annualAvailable);
        }
      }
      const eligible =
        !serviceStart ||
        type.minServiceMonths === 0 ||
        serviceMonths(serviceStart, today) >= type.minServiceMonths;

      return {
        leaveTypeId: type.id,
        code: type.code,
        name: type.name,
        kind: type.kind,
        usedDays: used.toDecimalPlaces(2).toNumber(),
        pendingDays: pending.toDecimalPlaces(2).toNumber(),
        remainingDays: remaining?.toDecimalPlaces(2).toNumber() ?? null,
        timesUsed: mine.length,
        maxTimes: type.maxTimesPerService,
        eligibleFrom:
          eligible || !serviceStart
            ? null
            : addMonths(serviceStart, type.minServiceMonths),
        maxDaysPerRequest: type.maxDaysPerRequest,
        allowHalfDay: type.allowHalfDay,
        allowHours: type.allowHours,
        requiresAttachment: type.requiresAttachment,
        selfService: type.selfService,
      };
    });
  }
}
