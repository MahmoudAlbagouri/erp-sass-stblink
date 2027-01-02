// تأجيل قسط شهر من قرض أو سلفة أو خصم: لا يُخصم في مسير ذلك الشهر، ويبقى على
// الموظف فيُخصم في الشهور التالية. واحد للثلاثة حتى لا يختلف سلوكهم.
import {
  BadRequestException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import Decimal from 'decimal.js';
import { DataSource, EntityManager, In, IsNull } from 'typeorm';
import { PayoutMethod } from '../../common/enums/payout.enums';
import { DomainEvents } from '../../common/events/domain-events';
import type { CurrentUserData } from '../../common/types/auth.types';
import { isMonthPaid } from '../../common/utils/payroll-payout.util';
import { tenantCalendarOf } from '../../common/utils/timezone.util';
import { Advance, AdvanceStatus } from '../advances/entities/advance.entity';
import { assertEmployeeInTeam } from '../branches/branch-scope';
import { deductionDue } from '../deduction/deduction-due';
import {
  Deduction,
  DeductionStatus,
} from '../deduction/entities/deduction.entity';
import { Loan, LoanStatus } from '../loans/entities/loan.entity';
import { actorNameOf } from '../salaries/salary-history';
import type { DeferInstallmentDto } from './dto/installment-deferral.dto';
import {
  advanceOutstanding,
  loanOutstanding,
} from './employment-rules.service';
import {
  DEFERRAL_REASON_LABEL,
  type InstallmentKind,
  InstallmentDeferral,
} from './entities/installment-deferral.entity';

type Source = Loan | Advance | Deduction;

const NAMES: Record<InstallmentKind, string> = {
  loan: 'القرض',
  advance: 'السلفة',
  deduction: 'الخصم',
};

/** أبعد شهر يؤجَّل قسطه مقدماً */
const MONTHS_AHEAD = 12;

const monthOf = (value: string | Date): string =>
  (typeof value === 'string' ? value : value.toISOString()).slice(0, 7);

const shiftMonth = (month: string, by: number): string => {
  const [year, m] = month.split('-').map(Number);
  return new Date(Date.UTC(year, m - 1 + by, 1)).toISOString().slice(0, 7);
};

/** 2026-12 ← 12/2026 */
export const monthText = (month: string): string => {
  const [year, m] = month.split('-').map(Number);
  return `${m}/${year}`;
};

/** التأجيلات السارية لشهر، بمعرّف القرض أو السلفة أو الخصم */
export async function deferralsOf(
  manager: EntityManager,
  tenantId: string,
  employeeIds: string[],
  month: string,
): Promise<Map<string, InstallmentDeferral>> {
  if (!employeeIds.length) return new Map();
  const rows = await manager.find(InstallmentDeferral, {
    where: {
      tenantId,
      employeeId: In(employeeIds),
      month,
      cancelledAt: IsNull(),
    },
  });
  return new Map(rows.map((row) => [row.sourceId, row]));
}

/** ملاحظة القسيمة عن قسط أُجّل */
export const deferralNote = (row: InstallmentDeferral): string =>
  `أُجّل قسط ${NAMES[row.kind]} عن هذا الشهر (${DEFERRAL_REASON_LABEL[row.reason]})`;

/** يُلحق بكل صف تأجيلاته السارية، الأحدث شهراً أولاً */
export async function attachDeferrals<T extends { id: string }>(
  manager: EntityManager,
  tenantId: string,
  rows: T[],
): Promise<(T & { deferrals: InstallmentDeferral[] })[]> {
  const found = rows.length
    ? await manager.find(InstallmentDeferral, {
        where: {
          tenantId,
          sourceId: In(rows.map((r) => r.id)),
          cancelledAt: IsNull(),
        },
        order: { month: 'DESC' },
      })
    : [];
  const bySource = new Map<string, InstallmentDeferral[]>();
  for (const row of found) {
    bySource.set(row.sourceId, [...(bySource.get(row.sourceId) ?? []), row]);
  }
  return rows.map((row) =>
    Object.assign(row, { deferrals: bySource.get(row.id) ?? [] }),
  );
}

@Injectable()
export class InstallmentDeferralsService {
  constructor(
    @InjectDataSource() private readonly dataSource: DataSource,
    private readonly events: DomainEvents,
  ) {}

  /** كل ما أُجّل من قرض أو سلفة أو خصم، والمتراجَع عنه */
  async list(
    kind: InstallmentKind,
    sourceId: string,
    tenantId: string,
  ): Promise<InstallmentDeferral[]> {
    await this.load(this.dataSource.manager, kind, sourceId, tenantId, false);
    return this.dataSource.manager.find(InstallmentDeferral, {
      where: { tenantId, kind, sourceId },
      order: { month: 'DESC', createdAt: 'DESC' },
    });
  }

  /** يؤجّل قسط شهر. `inDraft`: مسودة مسيره معدّة وفيها القسط، ويُصحَّح عند صرفها */
  async defer(
    kind: InstallmentKind,
    sourceId: string,
    dto: DeferInstallmentDto,
    user: CurrentUserData,
  ): Promise<InstallmentDeferral & { inDraft: boolean }> {
    const { tenantId } = user;
    const saved = await this.dataSource.transaction(async (manager) => {
      // القفل نفسه الذي يأخذه صرف المسير: لا يُؤجَّل قسط يُصرف مسيره الآن
      const source = await this.load(manager, kind, sourceId, tenantId, true);
      const { today } = await tenantCalendarOf(manager, tenantId);
      const current = today.slice(0, 7);
      const month = dto.month ?? current;
      const amount = this.dueOf(source);
      this.assertDeferrable(kind, source, amount);
      this.assertMonth(source, month, current);
      if (await isMonthPaid(manager, tenantId, source.employeeId, month)) {
        throw new BadRequestException(
          `صُرف مسير ${monthText(month)}: اختر شهراً لم يُصرف بعد`,
        );
      }
      const exists = await manager.countBy(InstallmentDeferral, {
        tenantId,
        sourceId,
        month,
        cancelledAt: IsNull(),
      });
      if (exists) {
        throw new BadRequestException(`قسط ${monthText(month)} مؤجَّل من قبل`);
      }
      // السلفة تُخصم في شهرها وحده: من هنا تدخل كل مسير بعده حتى تُسدَّد
      if (source instanceof Advance && !source.carriedTo) {
        source.carriedTo = `${month}-01`;
        await manager.save(Advance, source);
      }
      return manager.save(
        InstallmentDeferral,
        manager.create(InstallmentDeferral, {
          tenantId,
          employeeId: source.employeeId,
          kind,
          sourceId,
          month,
          amount: amount.toNumber(),
          reason: dto.reason,
          note: dto.note?.trim() || null,
          recordedById: user.id,
          recordedByName: await actorNameOf(manager, user.id),
        }),
      );
    });
    this.events.emit('installment.deferred', {
      tenantId,
      actorUserId: user.id,
      deferralId: saved.id,
      kind,
      sourceId,
      employeeId: saved.employeeId,
      month: saved.month,
      amount: Number(saved.amount),
    });
    return Object.assign(saved, { inDraft: await this.inDraft(saved) });
  }

  /** تراجع عن تأجيل لم يُصرف مسير شهره: يعود القسط لشهره */
  async cancel(
    kind: InstallmentKind,
    sourceId: string,
    deferralId: string,
    user: CurrentUserData,
  ): Promise<InstallmentDeferral> {
    const { tenantId } = user;
    return this.dataSource.transaction(async (manager) => {
      await this.load(manager, kind, sourceId, tenantId, true);
      const row = await manager.findOne(InstallmentDeferral, {
        where: { id: deferralId, tenantId, kind, sourceId },
        lock: { mode: 'pessimistic_write' },
      });
      if (!row) throw new NotFoundException('التأجيل غير موجود');
      if (row.cancelledAt) {
        throw new BadRequestException('أُلغي هذا التأجيل من قبل');
      }
      if (await isMonthPaid(manager, tenantId, row.employeeId, row.month)) {
        throw new BadRequestException(
          `صُرف مسير ${monthText(row.month)} بلا هذا القسط: لا يُلغى تأجيله`,
        );
      }
      row.cancelledAt = new Date();
      row.cancelledById = user.id;
      return manager.save(InstallmentDeferral, row);
    });
  }

  private dueOf(source: Source): Decimal {
    if (source instanceof Loan) {
      return Decimal.min(source.monthlyInstallment, loanOutstanding(source));
    }
    return source instanceof Advance
      ? advanceOutstanding(source)
      : deductionDue(source);
  }

  private assertDeferrable(
    kind: InstallmentKind,
    source: Source,
    amount: Decimal,
  ): void {
    const open =
      source.status === LoanStatus.APPROVED ||
      source.status === AdvanceStatus.APPROVED ||
      source.status === DeductionStatus.ACTIVE;
    if (!open || amount.lte(0)) {
      throw new BadRequestException(
        `لا قسط باقٍ يُؤجَّل: التأجيل لمعتمد لم يكتمل سداده`,
      );
    }
    const method =
      source instanceof Deduction
        ? source.payoutMethod
        : source.repaymentMethod;
    if (method === PayoutMethod.DIRECT) {
      throw new BadRequestException(
        `${NAMES[kind]} تحصيل مباشر لا يُخصم من المسير: لا قسط يُؤجَّل`,
      );
    }
  }

  private assertMonth(source: Source, month: string, current: string): void {
    // مسير الشهر الماضي يُعدّ أول هذا الشهر، وأقدم منه مضى
    if (month < shiftMonth(current, -1)) {
      throw new BadRequestException('لا يُؤجَّل قسط شهر مضى');
    }
    if (month > shiftMonth(current, MONTHS_AHEAD)) {
      throw new BadRequestException(`التأجيل حتى ${MONTHS_AHEAD} شهراً مقدماً`);
    }
    const first = monthOf(
      source instanceof Advance
        ? (source.carriedTo ?? source.repaymentDate)
        : source.startDate,
    );
    if (month < first) {
      throw new BadRequestException(
        `لا قسط في ${monthText(month)}: أول خصم في ${monthText(first)}`,
      );
    }
    // سلفة لم يحن شهرها: خصمها فيه وحده، فلا قسط في شهر بعده يُؤجَّل
    if (
      source instanceof Advance &&
      !source.carriedTo &&
      month > first &&
      first >= current
    ) {
      throw new BadRequestException(
        `السلفة تُخصم في ${monthText(first)}: أجّل قسط ذلك الشهر`,
      );
    }
  }

  private async inDraft(row: InstallmentDeferral): Promise<boolean> {
    const [year, month] = row.month.split('-').map(Number);
    const rows = await this.dataSource.query<unknown[]>(
      `SELECT 1 FROM payroll_items i JOIN payrolls p ON p."id" = i."payroll_id"
        WHERE i."employee_id" = $1 AND p."tenant_id" = $2
          AND p."month" = $3 AND p."year" = $4 AND NOT p."is_disbursed" LIMIT 1`,
      [row.employeeId, row.tenantId, month, year],
    );
    return rows.length > 0;
  }

  private async load(
    manager: EntityManager,
    kind: InstallmentKind,
    id: string,
    tenantId: string,
    lock: boolean,
  ): Promise<Source> {
    const options = {
      where: { id, tenantId },
      ...(lock ? { lock: { mode: 'pessimistic_write' as const } } : {}),
    };
    const row: Source | null =
      kind === 'loan'
        ? await manager.findOne(Loan, options)
        : kind === 'advance'
          ? await manager.findOne(Advance, options)
          : await manager.findOne(Deduction, options);
    const missing = `${NAMES[kind]} غير ${kind === 'advance' ? 'موجودة' : 'موجود'}`;
    if (!row) throw new NotFoundException(missing);
    assertEmployeeInTeam(row.employeeId, missing);
    return row;
  }
}
