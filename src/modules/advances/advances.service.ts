import {
  Injectable,
  NotFoundException,
  BadRequestException,
} from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository, In } from 'typeorm';
import {
  scopedEmployeeWhere,
  assertEmployeeInTeam,
} from '../branches/branch-scope';
import { attachDeletedEmployees } from '../employees/deleted-employees';
import { assertStatusTransition } from '../../common/utils/status-transition.util';
import { Advance, AdvanceStatus } from './entities/advance.entity';
import { CreateAdvanceDto } from './dto/create-advance.dto';
import { SalariesService } from '../salaries/salaries.service';
import { PayoutMethod } from '../../common/enums/payout.enums';
import { DomainEvents } from '../../common/events/domain-events';
import type { CurrentUserData } from '../../common/types/auth.types';
import { PERMS } from '../../common/constants/permissions';
import { actorOf, ApprovalsService } from '../approvals/approvals.service';
import { lockRequest } from '../approvals/request-lock';
import type { DecideRequestDto } from '../approvals/dto/approvals.dto';
import { DebtPaymentsService } from '../hr-settings/debt-payments.service';
import { attachDeferrals } from '../hr-settings/installment-deferrals.service';
import type { CancelDebtDto } from '../hr-settings/dto/debt-payment.dto';
import { EmploymentRulesService } from '../hr-settings/employment-rules.service';

const ADVANCE_STATUS_LABEL: Record<AdvanceStatus, string> = {
  [AdvanceStatus.PENDING]: 'معلّقة',
  [AdvanceStatus.APPROVED]: 'معتمدة',
  [AdvanceStatus.REJECTED]: 'مرفوضة',
  [AdvanceStatus.PAID]: 'مدفوعة',
};

@Injectable()
export class AdvancesService {
  constructor(
    @InjectRepository(Advance) private repo: Repository<Advance>,
    private salariesService: SalariesService,
    private readonly events: DomainEvents,
    private readonly approvals: ApprovalsService,
    private readonly rules: EmploymentRulesService,
    private readonly debts: DebtPaymentsService,
  ) {}

  async create(
    dto: CreateAdvanceDto,
    employeeId: string,
    user: CurrentUserData,
    options: { self?: boolean } = {},
  ) {
    const { tenantId } = user;
    if (options.self) await this.rules.assertCanRequest(tenantId, employeeId);
    const salary = await this.salariesService.findByEmployee(
      employeeId,
      tenantId,
    );
    if (!salary)
      throw new NotFoundException('لم يتم العثور على سجل راتب لهذا الموظف');

    const totalSalary = Number(salary.totalSalary);
    const requestedAmount = Number(dto.amount);

    if (requestedAmount > totalSalary) {
      throw new BadRequestException(
        'قيمة السلفة لا يمكن أن تتجاوز إجمالي الراتب',
      );
    }

    const existingAdvances = await this.repo.find({
      where: {
        employeeId,
        tenantId,
        status: In([AdvanceStatus.PENDING, AdvanceStatus.APPROVED]),
      },
    });

    const totalPendingAdvances = existingAdvances.reduce(
      (sum, adv) => sum + Number(adv.amount) - Number(adv.repaidAmount ?? 0),
      0,
    );

    if (totalPendingAdvances + requestedAmount > totalSalary) {
      throw new BadRequestException(
        `لا يمكن طلب هذه السلفة. لديك سلف معلقة بقيمة (${totalPendingAdvances}) والحد الأقصى هو راتبك (${totalSalary})`,
      );
    }

    const advance = this.repo.create({
      ...dto,
      // الموظف يطلب، والإدارة وحدها تختار التحصيل خارج المسير
      repaymentMethod: options.self
        ? PayoutMethod.PAYROLL
        : (dto.repaymentMethod ?? PayoutMethod.PAYROLL),
      employeeId,
      tenantId,
      repaymentDate: new Date(dto.repaymentDate),
    });

    const saved = await this.repo.save(advance);
    await this.approvals.open(
      { tenantId, type: 'advance', requestId: saved.id, employeeId },
      user.id,
    );
    this.events.emit('advance.requested', {
      tenantId,
      actorUserId: user.id,
      advanceId: saved.id,
      employeeId,
      amount: Number(saved.amount),
      repaymentDate: dto.repaymentDate,
    });
    return saved;
  }

  // ✅ تحديث findAll لجلب بيانات الموظف
  async findAll(tenantId: string) {
    const rows = await this.repo.find({
      where: { tenantId, ...scopedEmployeeWhere() },
      relations: ['employee', 'disbursedBy'],
      order: { repaymentDate: 'ASC' },
    });
    await attachDeferrals(this.repo.manager, tenantId, rows);
    return attachDeletedEmployees(this.repo.manager, tenantId, rows);
  }

  // ✅ إضافة findOne لدعم التصدير الفردي
  async findOne(id: string, tenantId: string) {
    const advance = await this.repo.findOne({
      where: { id, tenantId },
      relations: ['employee', 'disbursedBy'],
    });
    if (!advance) throw new NotFoundException('السلفة غير موجودة');
    await attachDeletedEmployees(this.repo.manager, tenantId, [advance]);
    assertEmployeeInTeam(advance.employeeId, 'السلفة غير موجودة');
    return advance;
  }

  /**
   * اعتماد أو رفض سلفة معلّقة، أو التراجع عن اعتماد سلفة لم تُسلَّم بعد.
   * سلفة سُلّمت للموظف لا تُرفض من هنا (المال خرج فعلاً): تُلغى من مسارها.
   */
  async updateStatus(id: string, dto: DecideRequestDto, user: CurrentUserData) {
    const { tenantId } = user;
    const status = dto.status as AdvanceStatus;
    const advance = await this.repo.findOne({ where: { id, tenantId } });
    if (!advance) throw new NotFoundException('السلفة غير موجودة');
    assertEmployeeInTeam(advance.employeeId, 'السلفة غير موجودة');
    assertStatusTransition(
      advance.status,
      status,
      {
        [AdvanceStatus.PENDING]: [
          AdvanceStatus.APPROVED,
          AdvanceStatus.REJECTED,
        ],
        [AdvanceStatus.APPROVED]:
          advance.isDisbursed || Number(advance.repaidAmount) > 0
            ? []
            : [AdvanceStatus.REJECTED],
      },
      ADVANCE_STATUS_LABEL,
    );
    const before = advance.status;
    const { final, saved } = await this.repo.manager.transaction(
      async (manager) => {
        await lockRequest(manager, Advance, { id, tenantId, status: before });
        const outcome = await this.approvals.decide(
          {
            tenantId,
            type: 'advance',
            requestId: advance.id,
            employeeId: advance.employeeId,
          },
          actorOf(user),
          PERMS.ADVANCE_APPROVE.name,
          {
            status: dto.status,
            notes: dto.notes,
            reasonCode: dto.reasonCode,
            reopen: before === AdvanceStatus.APPROVED,
          },
          manager,
        );
        if (!outcome.final) return { final: false, saved: advance };
        advance.status = status;
        if (status === AdvanceStatus.APPROVED) advance.approvedAt = new Date();
        else if (before === AdvanceStatus.APPROVED) {
          advance.cancelledAt = new Date();
        }
        return { final: true, saved: await manager.save(advance) };
      },
    );
    if (!final) {
      this.events.emit('request.step_approved', {
        tenantId,
        actorUserId: user.id,
        type: 'advance',
        requestId: advance.id,
        employeeId: advance.employeeId,
      });
      return advance;
    }

    this.events.emit('advance.decided', {
      tenantId,
      actorUserId: user.id,
      advanceId: saved.id,
      employeeId: saved.employeeId,
      status,
      amount: Number(saved.amount),
    });
    return saved;
  }

  /**
   * المبلغ سُلّم للموظف: يُقيَّد ذمة عليه، ومنه يبدأ خصم السداد من رواتبه في
   * موعده.
   */
  async disburse(
    id: string,
    paymentMethod: string | undefined,
    user: CurrentUserData,
  ): Promise<Advance> {
    const saved = (await this.debts.deliver(
      'advance',
      id,
      paymentMethod,
      user,
    )) as Advance;
    this.events.emit('advance.disbursed', {
      tenantId: user.tenantId,
      actorUserId: user.id,
      advanceId: saved.id,
      employeeId: saved.employeeId,
      amount: Number(saved.amount),
    });
    return saved;
  }

  /** إلغاء سلفة معتمدة لم يُسدَّد منها شيء، بسببه في مسار الاعتماد */
  async cancel(
    id: string,
    dto: CancelDebtDto,
    user: CurrentUserData,
  ): Promise<Advance> {
    const saved = (await this.debts.cancelDebt(
      'advance',
      id,
      dto.refundMethod,
      user.tenantId,
      async (manager, debt) => {
        await this.approvals.decide(
          {
            tenantId: user.tenantId,
            type: 'advance',
            requestId: debt.id,
            employeeId: debt.employeeId,
          },
          actorOf(user),
          PERMS.ADVANCE_APPROVE.name,
          {
            status: 'rejected',
            notes: dto.notes,
            reasonCode: dto.reasonCode,
            reopen: true,
          },
          manager,
        );
      },
    )) as Advance;
    this.events.emit('advance.cancelled', {
      tenantId: user.tenantId,
      actorUserId: user.id,
      advanceId: saved.id,
      employeeId: saved.employeeId,
      amount: Number(saved.amount),
    });
    return saved;
  }
}
