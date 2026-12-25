// src/modules/leaves/leave-types.service.ts
import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { EntityManager, Repository } from 'typeorm';
import {
  annualCountModeOf,
  leaveTemplatesOf,
  SYSTEM_LEAVE_TYPES,
  type LeaveKind,
  type LeaveTypeTemplate,
} from '../../common/constants/labor';
import { CompanyLeaveType } from './entities/leave-type.entity';
import { LeaveRequest } from './entities/leave-request.entity';
import type {
  CreateLeaveTypeDto,
  UpdateLeaveTypeDto,
} from './dto/leave-type.dto';
import { tiersError } from './leave-plan';

/** أنواع لها سلوك ثابت لا تُغيّر شرائحه الشركة */
const FIXED_PAY: Partial<Record<LeaveKind, string>> = {
  annual: 'السنوية بأجر كامل من رصيدها',
  casual: 'العارضة بأجر كامل من رصيد السنوية',
  unpaid: 'بدون راتب لا أجر لها',
};

/** النوع كما ينسخه القالب إلى الشركة */
function fromTemplate(
  template: LeaveTypeTemplate,
  sortOrder: number,
): Partial<CompanyLeaveType> {
  return {
    code: template.code,
    name: template.name,
    kind: template.kind,
    payTiers: template.payTiers ? [...template.payTiers] : [],
    tierScope: template.tierScope ?? 'year',
    maxDaysPerYear: template.maxDaysPerYear ?? null,
    maxDaysPerRequest: template.maxDaysPerRequest ?? null,
    maxTimesPerService: template.maxTimesPerService ?? null,
    minServiceMonths: template.minServiceMonths ?? 0,
    countMode: template.countMode ?? 'calendar',
    allowHalfDay: template.allowHalfDay ?? false,
    allowHours: template.allowHours ?? false,
    requiresAttachment: template.requiresAttachment ?? false,
    selfService: template.selfService ?? true,
    lawRef: template.law ?? null,
    sortOrder,
    active: true,
  };
}

@Injectable()
export class LeaveTypesService {
  constructor(
    @InjectRepository(CompanyLeaveType)
    private readonly repo: Repository<CompanyLeaveType>,
  ) {}

  private async countryOf(manager: EntityManager, tenantId: string) {
    const [row] = await manager.query<{ country: string | null }[]>(
      `SELECT "country" FROM tenants WHERE "id" = $1`,
      [tenantId],
    );
    return row?.country ?? null;
  }

  /**
   * أنواع الشركة. أول مرة (شركة جديدة): الأنواع الثلاثة الثابتة وقوالب دولتها.
   * الشركات القائمة أنشأت الهجرة أنواعها الثابتة بسلوكها القديم.
   */
  async ensure(
    tenantId: string,
    manager: EntityManager = this.repo.manager,
  ): Promise<void> {
    const exists = await manager.exists(CompanyLeaveType, {
      where: { tenantId },
      withDeleted: true,
    });
    if (exists) return;
    const country = await this.countryOf(manager, tenantId);
    const rows = [
      ...SYSTEM_LEAVE_TYPES.map((t, i) => ({
        ...fromTemplate(t, i),
        system: true,
        ...(t.kind === 'annual'
          ? { countMode: annualCountModeOf(country) }
          : {}),
      })),
      ...leaveTemplatesOf(country).templates.map((t, i) =>
        fromTemplate(t, 10 + i),
      ),
    ];
    await manager
      .createQueryBuilder()
      .insert()
      .into(CompanyLeaveType)
      .values(rows.map((row) => ({ ...row, tenantId })))
      .orIgnore()
      .execute();
  }

  async list(
    tenantId: string,
    options: { activeOnly?: boolean; selfOnly?: boolean } = {},
  ): Promise<CompanyLeaveType[]> {
    await this.ensure(tenantId);
    return this.repo.find({
      where: {
        tenantId,
        ...(options.activeOnly ? { active: true } : {}),
        ...(options.selfOnly ? { selfService: true } : {}),
      },
      order: { sortOrder: 'ASC', createdAt: 'ASC' },
    });
  }

  async findOne(tenantId: string, id: string): Promise<CompanyLeaveType> {
    const type = await this.repo.findOne({ where: { tenantId, id } });
    if (!type) throw new NotFoundException('نوع الإجازة غير موجود');
    return type;
  }

  /**
   * نوع الطلب: بمعرّفه، أو بمفتاحه القديم (annual / unpaid / other) من نسخة
   * تطبيق لا تعرف الأنواع.
   */
  async resolve(
    tenantId: string,
    ref: { leaveTypeId?: string | null; type?: string | null },
    manager: EntityManager = this.repo.manager,
  ): Promise<CompanyLeaveType> {
    await this.ensure(tenantId, manager);
    const type = ref.leaveTypeId
      ? await manager.findOne(CompanyLeaveType, {
          where: { tenantId, id: ref.leaveTypeId },
        })
      : ref.type
        ? await manager.findOne(CompanyLeaveType, {
            where: { tenantId, code: ref.type },
          })
        : null;
    if (!ref.leaveTypeId && !ref.type) {
      throw new BadRequestException('اختر نوع الإجازة');
    }
    if (!type) throw new BadRequestException('نوع الإجازة غير موجود');
    if (!type.active) throw new BadRequestException('نوع الإجازة موقوف');
    return type;
  }

  async create(
    tenantId: string,
    dto: CreateLeaveTypeDto,
  ): Promise<CompanyLeaveType> {
    await this.ensure(tenantId);
    const fields = this.validated(dto.kind, dto);
    const taken = await this.repo.exists({
      where: { tenantId, code: dto.code },
    });
    if (taken) throw new ConflictException('مفتاح النوع مستعمل في شركتك');
    return this.repo.save(
      this.repo.create({
        ...fields,
        code: dto.code,
        name: dto.name.trim(),
        kind: dto.kind,
        system: false,
        tenantId,
      }),
    );
  }

  async update(
    tenantId: string,
    id: string,
    dto: UpdateLeaveTypeDto,
  ): Promise<CompanyLeaveType> {
    const type = await this.findOne(tenantId, id);
    if (type.system && dto.kind && dto.kind !== type.kind) {
      throw new BadRequestException('نوع الإجازة الثابت لا يتغير');
    }
    if (type.system && dto.active === false) {
      throw new BadRequestException('الأنواع الثابتة لا تُوقف');
    }
    const kind = dto.kind ?? type.kind;
    const fields = this.validated(kind, { ...type, ...dto });
    Object.assign(type, fields, {
      kind,
      ...(dto.name ? { name: dto.name.trim() } : {}),
    });
    return this.repo.save(type);
  }

  /** الحذف لنوع لم يُطلب قط؛ المستعمل يُوقف بدلاً منه */
  async remove(tenantId: string, id: string): Promise<{ id: string }> {
    const type = await this.findOne(tenantId, id);
    if (type.system) {
      throw new BadRequestException('الأنواع الثابتة لا تُحذف');
    }
    const used = await this.repo.manager.exists(LeaveRequest, {
      where: { tenantId, leaveTypeId: id },
    });
    if (used) {
      throw new ConflictException('طُلب هذا النوع من قبل: أوقفه بدلاً من حذفه');
    }
    await this.repo.softRemove(type);
    return { id };
  }

  /** قوالب دولة الشركة، وأيها أُضيف من قبل */
  async templates(tenantId: string) {
    await this.ensure(tenantId);
    const country = await this.countryOf(this.repo.manager, tenantId);
    const { templates, reviewed } = leaveTemplatesOf(country);
    const codes = new Set(
      (
        await this.repo.find({ where: { tenantId }, select: { code: true } })
      ).map((t) => t.code),
    );
    return {
      reviewed,
      templates: templates.map((t) => ({ ...t, added: codes.has(t.code) })),
    };
  }

  /** يضيف من قوالب الدولة ما لم يُضف؛ الموجود لا يُمس */
  async applyTemplates(
    tenantId: string,
    codes: string[],
  ): Promise<CompanyLeaveType[]> {
    await this.ensure(tenantId);
    const country = await this.countryOf(this.repo.manager, tenantId);
    const wanted = leaveTemplatesOf(country).templates.filter((t) =>
      codes.includes(t.code),
    );
    if (wanted.length === 0) {
      throw new BadRequestException('اختر من قوالب دولة شركتك');
    }
    await this.repo
      .createQueryBuilder()
      .insert()
      .into(CompanyLeaveType)
      .values(
        wanted.map((t, i) => ({
          ...fromTemplate(t, 10 + i),
          tenantId,
          system: false,
        })),
      )
      .orIgnore()
      .execute();
    return this.list(tenantId);
  }

  /** حقول نوع صالحة لنوعه الثابت */
  private validated(
    kind: LeaveKind,
    dto: Partial<CreateLeaveTypeDto>,
  ): Partial<CompanyLeaveType> {
    const tiers = (dto.payTiers ?? []).map((t) => ({
      days: t.days ?? null,
      percent: Number(t.percent),
    }));
    const fixed = FIXED_PAY[kind];
    if (fixed && dto.payTiers && dto.payTiers.length > 0) {
      const expected = kind === 'unpaid' ? [{ days: null, percent: 0 }] : [];
      if (JSON.stringify(tiers) !== JSON.stringify(expected)) {
        throw new BadRequestException(`${fixed}: لا شرائح أجر لها`);
      }
    }
    const error = tiersError(tiers);
    if (error) throw new BadRequestException(error);
    const perRequest = dto.maxDaysPerRequest ?? null;
    const perYear = dto.maxDaysPerYear ?? null;
    if (perRequest && perYear && perRequest > perYear) {
      throw new BadRequestException('حد الطلب الواحد لا يزيد على حد السنة');
    }
    return {
      payTiers:
        kind === 'unpaid' ? [{ days: null, percent: 0 }] : fixed ? [] : tiers,
      tierScope: dto.tierScope ?? 'year',
      maxDaysPerYear: perYear,
      maxDaysPerRequest: perRequest,
      maxTimesPerService: dto.maxTimesPerService ?? null,
      minServiceMonths: dto.minServiceMonths ?? 0,
      countMode: dto.countMode ?? 'calendar',
      allowHalfDay: dto.allowHalfDay ?? false,
      allowHours: dto.allowHours ?? false,
      requiresAttachment: dto.requiresAttachment ?? false,
      selfService: dto.selfService ?? true,
      active: dto.active ?? true,
      sortOrder: dto.sortOrder ?? 0,
      lawRef: dto.lawRef?.trim() || null,
    };
  }
}
