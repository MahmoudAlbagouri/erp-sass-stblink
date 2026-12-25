// src/modules/hr-letters/hr-letters.service.ts
// خطابات الموارد البشرية: الحقائق تُجمع يوم الإصدار وتُحفظ، والرقم عند الإصدار،
// والخطاب يُرسم منها دائماً. الصادر لا يُعدَّل: يُلغى بسبب ويُصدر غيره.
import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import Decimal from 'decimal.js';
import { DataSource, EntityManager, IsNull } from 'typeorm';
import {
  assertBranchVisible,
  restrictToScopedBranches,
} from '../branches/branch-scope';
import { getLabor } from '../../common/constants/labor';
import { DomainEvents } from '../../common/events/domain-events';
import { nextDocumentNumber } from '../../common/utils/document-number.util';
import { dayKeyOf } from '../../common/utils/date.utils';
import {
  dayKeyInZone,
  tenantCalendarOf,
} from '../../common/utils/timezone.util';
import {
  Employee,
  NationalityType,
} from '../employees/entities/employee.entity';
import { Contract } from '../contracts/entities/contract.entity';
import { Salary } from '../salaries/entities/salary.entity';
import { amountsInForce } from '../salaries/salary-history';
import { Tenant } from '../tenants/entities/tenant.entity';
import { HrSettingsService } from '../hr-settings/hr-settings.service';
import { HrLetter } from './entities/hr-letter.entity';
import {
  LETTER_TYPE_LABELS,
  renderLetter,
  WARNING_LEVEL_LABELS,
  type LetterContent,
  type LetterFacts,
} from './letter-content';
import {
  CancelLetterDto,
  IssueLetterDto,
  LetterQueryDto,
} from './dto/hr-letter.dto';

const NOT_FOUND = 'الخطاب غير موجود';
const blank = (value?: string | null) => value?.trim() || null;

/** سطر في القائمة: بلا حقائقه */
export interface LetterRow {
  id: string;
  employeeId: string;
  employee: { id: string; fullName: string; employeeCode: string } | null;
  type: HrLetter['type'];
  title: string;
  number: string;
  issuedOn: string;
  addressee: string | null;
  warningReason: HrLetter['warningReason'];
  warningLevel: HrLetter['warningLevel'];
  acknowledgedAt: Date | null;
  cancelledAt: Date | null;
  cancelReason: HrLetter['cancelReason'];
  createdAt: Date;
}

/** الخطاب كاملاً: سطره ومحتواه المطبوع */
export interface LetterView extends LetterRow {
  note: string | null;
  cancelNote: string | null;
  content: LetterContent;
}

@Injectable()
export class HrLettersService {
  constructor(
    @InjectDataSource() private readonly dataSource: DataSource,
    private readonly hrSettings: HrSettingsService,
    private readonly events: DomainEvents,
  ) {}

  // ═══════════════════════════ القراءة ═══════════════════════════

  async list(tenantId: string, q: LetterQueryDto): Promise<LetterRow[]> {
    const qb = this.dataSource
      .getRepository(HrLetter)
      .createQueryBuilder('l')
      .leftJoin('l.employee', 'e')
      .addSelect(['e.id', 'e.fullName', 'e.employeeCode', 'e.branchId'])
      .where('l.tenantId = :tenantId', { tenantId });
    restrictToScopedBranches(qb, 'e.branchId');
    if (q.employeeId) qb.andWhere('l.employeeId = :employeeId', q);
    if (q.type) qb.andWhere('l.type = :type', q);
    const rows = await qb
      .orderBy('l.issuedOn', 'DESC')
      .addOrderBy('l.createdAt', 'DESC')
      .getMany();
    return rows.map(rowOf);
  }

  async findOne(tenantId: string, id: string): Promise<LetterView> {
    const letter = await this.dataSource
      .getRepository(HrLetter)
      .createQueryBuilder('l')
      .leftJoin('l.employee', 'e')
      .addSelect(['e.id', 'e.fullName', 'e.employeeCode', 'e.branchId'])
      .where('l.id = :id AND l.tenantId = :tenantId', { id, tenantId })
      .getOne();
    if (!letter) throw new NotFoundException(NOT_FOUND);
    assertBranchVisible(letter.employee?.branchId, NOT_FOUND);
    return viewOf(letter);
  }

  /** خطاباتي (الصادرة غير الملغاة) */
  async mine(tenantId: string, employeeId?: string): Promise<LetterRow[]> {
    if (!employeeId) return [];
    const rows = await this.dataSource.getRepository(HrLetter).find({
      where: { tenantId, employeeId, cancelledAt: IsNull() },
      order: { issuedOn: 'DESC', createdAt: 'DESC' },
    });
    return rows.map(rowOf);
  }

  async mineOne(
    tenantId: string,
    id: string,
    employeeId?: string,
  ): Promise<LetterView> {
    const letter = employeeId
      ? await this.dataSource.getRepository(HrLetter).findOne({
          where: { id, tenantId, employeeId, cancelledAt: IsNull() },
        })
      : null;
    if (!letter) throw new NotFoundException(NOT_FOUND);
    return viewOf(letter);
  }

  // ═══════════════════════════ الإصدار ═══════════════════════════

  /** الخطاب كما سيصدر، بلا رقم ولا حفظ */
  async preview(tenantId: string, dto: IssueLetterDto): Promise<LetterContent> {
    const manager = this.dataSource.manager;
    const { today } = await tenantCalendarOf(manager, tenantId);
    const facts = await this.factsOf(manager, tenantId, dto, today);
    const content = renderLetter(
      {
        type: dto.type,
        number: '—',
        issuedOn: today,
        addressee: blank(dto.addressee),
        cancelled: false,
      },
      facts,
    );
    return { ...content, stamp: 'معاينة — لم يصدر بعد' };
  }

  async issue(
    tenantId: string,
    dto: IssueLetterDto,
    actorUserId: string,
  ): Promise<LetterView> {
    const saved = await this.dataSource.transaction(async (manager) => {
      const { today } = await tenantCalendarOf(manager, tenantId);
      const facts = await this.factsOf(manager, tenantId, dto, today);
      const number = await nextDocumentNumber(
        manager,
        'hr_letters',
        'HL-',
        tenantId,
      );
      return manager.save(
        manager.create(HrLetter, {
          tenantId,
          employeeId: dto.employeeId,
          type: dto.type,
          number,
          issuedOn: today,
          addressee: dto.type === 'warning' ? null : blank(dto.addressee),
          facts,
          warningReason: facts.warning?.reason ?? null,
          warningLevel: facts.warning?.level ?? null,
          incidentOn: facts.warning?.incidentOn ?? null,
          note: blank(dto.note),
          issuedById: actorUserId,
        }),
      );
    });
    this.events.emit('hr_letter.issued', {
      tenantId,
      actorUserId,
      letterId: saved.id,
      employeeId: saved.employeeId,
      type: saved.type,
      title: titleOf(saved),
    });
    return this.findOne(tenantId, saved.id);
  }

  /** إلغاء خطاب صدر خطأً (يبقى في السجل بختم «ملغى») */
  async cancel(
    tenantId: string,
    id: string,
    dto: CancelLetterDto,
    actorUserId: string,
  ): Promise<LetterView> {
    await this.dataSource.transaction(async (manager) => {
      const letter = await manager.findOne(HrLetter, {
        where: { id, tenantId },
        lock: { mode: 'pessimistic_write' },
      });
      if (!letter) throw new NotFoundException(NOT_FOUND);
      const employee = await manager.findOne(Employee, {
        where: { id: letter.employeeId, tenantId },
        select: { id: true, branchId: true },
      });
      assertBranchVisible(employee?.branchId, NOT_FOUND);
      if (letter.cancelledAt) throw new ConflictException('الخطاب ملغى من قبل');
      letter.cancelledAt = new Date();
      letter.cancelledById = actorUserId;
      letter.cancelReason = dto.reason;
      letter.cancelNote = blank(dto.note);
      await manager.save(letter);
    });
    return this.findOne(tenantId, id);
  }

  /** يقرّ الموظف باستلام إنذاره (مرة واحدة) */
  async acknowledge(
    tenantId: string,
    id: string,
    employeeId?: string,
  ): Promise<LetterView> {
    if (!employeeId) throw new NotFoundException(NOT_FOUND);
    await this.dataSource.transaction(async (manager) => {
      const letter = await manager.findOne(HrLetter, {
        where: { id, tenantId, employeeId, cancelledAt: IsNull() },
        lock: { mode: 'pessimistic_write' },
      });
      if (!letter) throw new NotFoundException(NOT_FOUND);
      if (letter.type !== 'warning') {
        throw new BadRequestException('الإقرار بالاستلام للإنذارات فقط');
      }
      if (letter.acknowledgedAt) return;
      letter.acknowledgedAt = new Date();
      await manager.save(letter);
    });
    return this.mineOne(tenantId, id, employeeId);
  }

  // ═══════════════════════════ الحقائق ═══════════════════════════

  private async factsOf(
    manager: EntityManager,
    tenantId: string,
    dto: IssueLetterDto,
    today: string,
  ): Promise<LetterFacts> {
    const employee = await manager.findOne(Employee, {
      where: { id: dto.employeeId, tenantId },
      relations: { department: true },
    });
    if (!employee) throw new NotFoundException('الموظف غير موجود');
    assertBranchVisible(employee.branchId, 'الموظف غير موجود');
    const active = employee.status !== 'terminated';

    if (
      !active &&
      (dto.type === 'salary_certificate' || dto.type === 'warning')
    ) {
      throw new BadRequestException(
        'الموظف منتهي الخدمة: أصدر له شهادة خبرة أو خطاب تعريف بمدة عمله',
      );
    }

    const [tenant, country, firstContract, calendar] = await Promise.all([
      manager.findOne(Tenant, {
        where: { id: tenantId },
        select: { id: true, companyName: true },
      }),
      this.hrSettings.countryOf(tenantId, manager),
      manager.findOne(Contract, {
        where: { employeeId: employee.id, tenantId },
        order: { startDate: 'ASC' },
        select: { id: true, startDate: true },
      }),
      tenantCalendarOf(manager, tenantId),
    ]);
    const labor = getLabor(country);

    const facts: LetterFacts = {
      companyName: tenant?.companyName ?? 'الشركة',
      employeeName: employee.fullName,
      employeeCode: employee.employeeCode,
      nationalIdLabel: labor.nationalIdLabel,
      nationalId: employee.nationalId ?? null,
      citizenship:
        employee.nationalityType === NationalityType.SAUDI
          ? labor.citizen
          : null,
      jobTitle: employee.jobTitle ?? null,
      departmentName: employee.department?.name ?? null,
      hireDate: firstContract?.startDate
        ? dayKeyOf(firstContract.startDate)
        : dayKeyInZone(employee.createdAt, calendar.zone),
      lastDay: employee.terminationDate
        ? dayKeyOf(employee.terminationDate)
        : null,
      active,
      salary: null,
      warning: null,
    };

    if (dto.type === 'salary_certificate') {
      const salary = await manager.findOne(Salary, {
        where: { employeeId: employee.id, tenantId },
      });
      if (!salary) {
        throw new BadRequestException('لا راتب مسجّل للموظف: سجّل راتبه أولاً');
      }
      const amounts = await amountsInForce(manager, salary, today);
      facts.salary = {
        ...amounts,
        total: new Decimal(amounts.basicSalary)
          .plus(amounts.housingAllowance)
          .plus(amounts.transportAllowance)
          .plus(amounts.otherAllowances)
          .toNumber(),
      };
    }

    if (dto.type === 'warning') {
      const incidentOn = dto.incidentOn!.slice(0, 10);
      if (incidentOn > today) {
        throw new BadRequestException('يوم المخالفة لا يكون في المستقبل');
      }
      const details = blank(dto.details);
      if (dto.warningReason === 'other' && !details) {
        throw new BadRequestException('اكتب تفاصيل المخالفة للسبب «أخرى»');
      }
      facts.warning = {
        reason: dto.warningReason!,
        level: dto.warningLevel!,
        incidentOn,
        details,
      };
    }
    return facts;
  }
}

function titleOf(letter: HrLetter): string {
  return letter.type === 'warning' && letter.warningLevel
    ? WARNING_LEVEL_LABELS[letter.warningLevel]
    : LETTER_TYPE_LABELS[letter.type];
}

function rowOf(letter: HrLetter): LetterRow {
  return {
    id: letter.id,
    employeeId: letter.employeeId,
    employee: letter.employee
      ? {
          id: letter.employee.id,
          fullName: letter.employee.fullName,
          employeeCode: letter.employee.employeeCode,
        }
      : null,
    type: letter.type,
    title: titleOf(letter),
    number: letter.number,
    issuedOn: letter.issuedOn,
    addressee: letter.addressee ?? null,
    warningReason: letter.warningReason ?? null,
    warningLevel: letter.warningLevel ?? null,
    acknowledgedAt: letter.acknowledgedAt ?? null,
    cancelledAt: letter.cancelledAt ?? null,
    cancelReason: letter.cancelReason ?? null,
    createdAt: letter.createdAt,
  };
}

function viewOf(letter: HrLetter): LetterView {
  return {
    ...rowOf(letter),
    note: letter.note ?? null,
    cancelNote: letter.cancelNote ?? null,
    content: renderLetter(
      {
        type: letter.type,
        number: letter.number,
        issuedOn: letter.issuedOn,
        addressee: letter.addressee ?? null,
        cancelled: !!letter.cancelledAt,
      },
      letter.facts,
    ),
  };
}
