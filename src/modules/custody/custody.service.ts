// src/modules/custody/custody.service.ts
// عهد الموظفين: التسليم، إقرار الموظف، الاسترجاع أو الفقد مع تحميله القيمة
// (خصم ينتظر اعتماد الخصومات)، وما بقي في عهدته لإخلاء الطرف.
import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import { DataSource, EntityManager } from 'typeorm';
import {
  assertBranchVisible,
  restrictToScopedBranches,
} from '../branches/branch-scope';
import { tenantCalendarOf } from '../../common/utils/timezone.util';
import { DomainEvents } from '../../common/events/domain-events';
import { Employee } from '../employees/entities/employee.entity';
import { DeductionsService } from '../deduction/deduction.service';
import { DeductionStatus } from '../deduction/entities/deduction.entity';
import { EmployeeCustody } from './entities/employee-custody.entity';
import {
  CONDITION_LABELS,
  CUSTODY_LOSS_LABELS,
  type CustodyStatus,
} from './custody.constants';
import {
  CustodyQueryDto,
  IssueCustodyDto,
  LoseCustodyDto,
  ReturnCustodyDto,
  UpdateCustodyDto,
} from './dto/custody.dto';

const NOT_FOUND = 'العهدة غير موجودة';
const blank = (value?: string | null) => value?.trim() || null;

/** عهدة كما تُعرض: معها الموظف ومتأخرة عن موعدها أم لا */
export interface CustodyView extends Omit<EmployeeCustody, 'employee'> {
  employee: { id: string; fullName: string; employeeCode: string } | null;
  /** تجاوزت موعد إرجاعها المخطط وما زالت في عهدته */
  overdue: boolean;
}

@Injectable()
export class CustodyService {
  constructor(
    @InjectDataSource() private readonly dataSource: DataSource,
    private readonly deductions: DeductionsService,
    private readonly events: DomainEvents,
  ) {}

  // ═══════════════════════════ القراءة ═══════════════════════════

  /** عهد الشركة (مقيّدة بفروع المستخدم) بالفلاتر؛ ما في العهدة أولاً */
  async list(tenantId: string, q: CustodyQueryDto): Promise<CustodyView[]> {
    const { today } = await tenantCalendarOf(this.dataSource.manager, tenantId);
    const qb = this.dataSource
      .getRepository(EmployeeCustody)
      .createQueryBuilder('c')
      .leftJoin('c.employee', 'e')
      .addSelect(['e.id', 'e.fullName', 'e.employeeCode', 'e.branchId'])
      .where('c.tenantId = :tenantId', { tenantId });
    restrictToScopedBranches(qb, 'e.branchId');
    if (q.employeeId) qb.andWhere('c.employeeId = :employeeId', q);
    if (q.status) qb.andWhere('c.status = :status', q);
    if (q.category) qb.andWhere('c.category = :category', q);
    if (q.overdue) {
      qb.andWhere(`c.status = 'issued'`).andWhere(
        'c.expectedReturnOn < :today',
        { today },
      );
    }
    if (q.search) {
      qb.andWhere(
        '(c.name ILIKE :search OR c.serialNumber ILIKE :search OR e.fullName ILIKE :search OR e.employeeCode ILIKE :search)',
        { search: `%${q.search}%` },
      );
    }
    const rows = await qb
      .orderBy(`CASE WHEN c.status = 'issued' THEN 0 ELSE 1 END`)
      .addOrderBy('c.issuedOn', 'DESC')
      .addOrderBy('c.createdAt', 'DESC')
      .getMany();
    return rows.map((row) => viewOf(row, today));
  }

  /** عهد الموظف لنفسه (ملفي والتطبيق) */
  async mine(tenantId: string, employeeId?: string): Promise<CustodyView[]> {
    if (!employeeId) return [];
    const { today } = await tenantCalendarOf(this.dataSource.manager, tenantId);
    const rows = await this.dataSource.getRepository(EmployeeCustody).find({
      where: { tenantId, employeeId },
      order: { issuedOn: 'DESC', createdAt: 'DESC' },
    });
    return rows.map((row) => viewOf(row, today));
  }

  /** عدد ما بقي في عهدة الموظف (إخلاء الطرف) */
  openCount(manager: EntityManager, tenantId: string, employeeId: string) {
    return manager.count(EmployeeCustody, {
      where: { tenantId, employeeId, status: 'issued' },
    });
  }

  // ═══════════════════════════ التسليم ═══════════════════════════

  async issue(
    tenantId: string,
    dto: IssueCustodyDto,
    actorUserId: string,
  ): Promise<CustodyView> {
    const manager = this.dataSource.manager;
    const employee = await manager.findOne(Employee, {
      where: { id: dto.employeeId, tenantId },
    });
    if (!employee) throw new NotFoundException('الموظف غير موجود');
    assertBranchVisible(employee.branchId, 'الموظف غير موجود');
    if (employee.status === 'terminated') {
      throw new BadRequestException('لا تُسلَّم عهدة لموظف منتهي الخدمة');
    }
    const { today } = await tenantCalendarOf(manager, tenantId);
    const issuedOn = dto.issuedOn?.slice(0, 10) ?? today;
    assertIssueDays(issuedOn, dto.expectedReturnOn ?? null, today);

    const saved = await manager.save(
      manager.create(EmployeeCustody, {
        tenantId,
        employeeId: employee.id,
        branchId: employee.branchId ?? null,
        category: dto.category,
        name: dto.name,
        serialNumber: blank(dto.serialNumber),
        quantity: dto.quantity ?? 1,
        value: dto.value ?? null,
        issuedOn,
        issueCondition: dto.issueCondition ?? 'good',
        issueNote: blank(dto.issueNote),
        expectedReturnOn: dto.expectedReturnOn?.slice(0, 10) ?? null,
        issuedById: actorUserId,
        status: 'issued',
      }),
    );
    this.events.emit('custody.issued', {
      tenantId,
      actorUserId,
      custodyId: saved.id,
      employeeId: employee.id,
      name: saved.name,
      category: saved.category,
    });
    return this.view(tenantId, saved.id);
  }

  /** تعديل بيانات عهدة في عهدته. بعد إقراره لا يتغير يوم التسليم ولا حالتها يومها */
  async update(
    tenantId: string,
    id: string,
    dto: UpdateCustodyDto,
  ): Promise<CustodyView> {
    await this.dataSource.transaction(async (manager) => {
      const custody = await this.locked(manager, tenantId, id);
      assertOpen(custody);
      if (
        custody.acknowledgedAt &&
        ((dto.issuedOn && dto.issuedOn.slice(0, 10) !== custody.issuedOn) ||
          (dto.issueCondition && dto.issueCondition !== custody.issueCondition))
      ) {
        throw new ConflictException(
          'أقرّ الموظف باستلامها: يوم التسليم وحالتها يومها لا يتغيران',
        );
      }
      const { today } = await tenantCalendarOf(manager, tenantId);
      const issuedOn = dto.issuedOn?.slice(0, 10) ?? custody.issuedOn;
      const expected =
        dto.expectedReturnOn === undefined
          ? (custody.expectedReturnOn ?? null)
          : (dto.expectedReturnOn?.slice(0, 10) ?? null);
      assertIssueDays(issuedOn, expected, today);

      if (dto.category !== undefined) custody.category = dto.category;
      if (dto.name !== undefined) custody.name = dto.name;
      if (dto.serialNumber !== undefined) {
        custody.serialNumber = blank(dto.serialNumber);
      }
      if (dto.quantity !== undefined) custody.quantity = dto.quantity;
      if (dto.value !== undefined) custody.value = dto.value ?? null;
      if (dto.issueCondition !== undefined) {
        custody.issueCondition = dto.issueCondition;
      }
      if (dto.issueNote !== undefined) custody.issueNote = blank(dto.issueNote);
      custody.issuedOn = issuedOn;
      custody.expectedReturnOn = expected;
      await manager.save(custody);
    });
    return this.view(tenantId, id);
  }

  /** حذف عهدة سُجّلت خطأً: قبل إقرار الموظف وقبل إغلاقها فقط */
  async remove(tenantId: string, id: string): Promise<void> {
    await this.dataSource.transaction(async (manager) => {
      const custody = await this.locked(manager, tenantId, id);
      if (custody.status !== 'issued' || custody.acknowledgedAt) {
        throw new ConflictException(
          'لا تُحذف عهدة أقرّ بها الموظف أو أُغلقت: سجّل استرجاعها أو فقدها',
        );
      }
      await manager.softRemove(custody);
    });
  }

  // ═══════════════════════════ الإقرار ═══════════════════════════

  /** يقرّ الموظف باستلام عهدته (مرة واحدة) */
  async acknowledge(
    tenantId: string,
    id: string,
    employeeId?: string,
  ): Promise<CustodyView> {
    if (!employeeId) throw new NotFoundException(NOT_FOUND);
    await this.dataSource.transaction(async (manager) => {
      const custody = await manager.findOne(EmployeeCustody, {
        where: { id, tenantId, employeeId },
        lock: { mode: 'pessimistic_write' },
      });
      if (!custody) throw new NotFoundException(NOT_FOUND);
      assertOpen(custody);
      if (custody.acknowledgedAt) return;
      custody.acknowledgedAt = new Date();
      await manager.save(custody);
    });
    return this.view(tenantId, id);
  }

  // ═══════════════════════════ الإغلاق ═══════════════════════════

  /** استرجاع العهدة بحالتها، وتحميله قيمة التلف إن طُلب */
  async returnBack(
    tenantId: string,
    id: string,
    dto: ReturnCustodyDto,
    actorUserId: string,
  ): Promise<CustodyView> {
    return this.close(tenantId, id, dto, actorUserId, 'returned', (c) => {
      c.returnCondition = dto.condition;
      return `تلف عهدة (${CONDITION_LABELS[dto.condition]})`;
    });
  }

  /** تسجيل فقدها وسببه، وتحميله قيمتها إن طُلب */
  async markLost(
    tenantId: string,
    id: string,
    dto: LoseCustodyDto,
    actorUserId: string,
  ): Promise<CustodyView> {
    return this.close(tenantId, id, dto, actorUserId, 'lost', (c) => {
      c.lossReason = dto.reason;
      return `فقد عهدة (${CUSTODY_LOSS_LABELS[dto.reason]})`;
    });
  }

  private async close(
    tenantId: string,
    id: string,
    dto: ReturnCustodyDto | LoseCustodyDto,
    actorUserId: string,
    status: Exclude<CustodyStatus, 'issued'>,
    apply: (custody: EmployeeCustody) => string,
  ): Promise<CustodyView> {
    await this.dataSource.transaction(async (manager) => {
      const custody = await this.locked(manager, tenantId, id);
      assertOpen(custody);
      const { today } = await tenantCalendarOf(manager, tenantId);
      const closedOn = dto.closedOn?.slice(0, 10) ?? today;
      if (closedOn > today) {
        throw new BadRequestException('يوم الإغلاق لا يكون في المستقبل');
      }
      if (closedOn < custody.issuedOn) {
        throw new BadRequestException('يوم الإغلاق لا يسبق يوم التسليم');
      }
      const chargeName = apply(custody);
      custody.status = status;
      custody.closedOn = closedOn;
      custody.closeNote = blank(dto.note);
      custody.closedById = actorUserId;
      custody.closedAt = new Date();

      // التحميل خصم «معلّق» يمر بدورة اعتماد الخصومات: من يسجّل العهد لا يقرر
      // الخصم من الراتب وحده. يُنشأ والصف مقفول: لا يُحمَّل مرتين.
      if (dto.chargeAmount) {
        const deduction = await this.deductions.create(
          {
            employeeId: custody.employeeId,
            name: `${chargeName}: ${custody.name}`.slice(0, 255),
            totalAmount: dto.chargeAmount,
            startDate: today,
            installmentsCount: dto.chargeInstallments ?? 1,
            notes: blank(dto.note) ?? undefined,
            status: DeductionStatus.PENDING,
          },
          tenantId,
          actorUserId,
        );
        custody.chargeAmount = dto.chargeAmount;
        custody.deductionId = deduction.id;
      }
      await manager.save(custody);
    });
    return this.view(tenantId, id);
  }

  // ═══════════════════════════ مساعدات ═══════════════════════════

  private async view(tenantId: string, id: string): Promise<CustodyView> {
    const custody = await this.dataSource
      .getRepository(EmployeeCustody)
      .createQueryBuilder('c')
      .leftJoin('c.employee', 'e')
      .addSelect(['e.id', 'e.fullName', 'e.employeeCode', 'e.branchId'])
      .where('c.id = :id AND c.tenantId = :tenantId', { id, tenantId })
      .getOne();
    if (!custody) throw new NotFoundException(NOT_FOUND);
    const { today } = await tenantCalendarOf(this.dataSource.manager, tenantId);
    return viewOf(custody, today);
  }

  private async locked(
    manager: EntityManager,
    tenantId: string,
    id: string,
  ): Promise<EmployeeCustody> {
    const custody = await manager.findOne(EmployeeCustody, {
      where: { id, tenantId },
      lock: { mode: 'pessimistic_write' },
    });
    if (!custody) throw new NotFoundException(NOT_FOUND);
    const employee = await manager.findOne(Employee, {
      where: { id: custody.employeeId, tenantId },
      select: { id: true, branchId: true },
    });
    assertBranchVisible(employee?.branchId, NOT_FOUND);
    return custody;
  }
}

function assertOpen(custody: EmployeeCustody): void {
  if (custody.status !== 'issued') {
    throw new ConflictException('العهدة أُغلقت (أُعيدت أو سُجّل فقدها)');
  }
}

function assertIssueDays(
  issuedOn: string,
  expectedReturnOn: string | null,
  today: string,
): void {
  if (issuedOn > today) {
    throw new BadRequestException('يوم التسليم لا يكون في المستقبل');
  }
  if (expectedReturnOn && expectedReturnOn.slice(0, 10) < issuedOn) {
    throw new BadRequestException('موعد الإرجاع لا يسبق يوم التسليم');
  }
}

function viewOf(custody: EmployeeCustody, today: string): CustodyView {
  const { employee, ...rest } = custody;
  return {
    ...rest,
    employee: employee
      ? {
          id: employee.id,
          fullName: employee.fullName,
          employeeCode: employee.employeeCode,
        }
      : null,
    overdue:
      custody.status === 'issued' &&
      !!custody.expectedReturnOn &&
      custody.expectedReturnOn < today,
  };
}
