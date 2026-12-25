// src/modules/attendance/attendance-settings.service.ts
// سياسة الحضور للشركة (أيام الراحة، ربط الحضور بالمسير، نسخ البصمات) وعطلاتها
// الرسمية، وتحميل "تقويم" فترة: ما يلزم لمعرفة نوع كل يوم لكل موظف.
import {
  BadRequestException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import {
  DataSource,
  EntityManager,
  In,
  LessThanOrEqual,
  MoreThanOrEqual,
  Repository,
} from 'typeorm';
import { AttendanceSettings } from './entities/attendance-settings.entity';
import { PublicHoliday } from './entities/public-holiday.entity';
import {
  LeaveRequest,
  LeaveStatus,
} from '../leaves/entities/leave-request.entity';
import { UpdateAttendanceSettingsDto } from './dto/attendance-settings.dto';
import {
  CreateHolidayDto,
  HolidayQueryDto,
  UpdateHolidayDto,
} from './dto/holiday.dto';
import { getLabor } from '../../common/constants/labor';
import {
  tenantCalendarOf,
  tenantTimezoneOf,
} from '../../common/utils/timezone.util';
import {
  addDays,
  type AttendanceCalendar,
  type CalendarLeave,
  type DayRequest,
  dayDiff,
  type EvaluationPolicy,
  isValidDay,
  toDayKey,
} from './attendance-days';
import { AttendanceRequest } from './entities/attendance-request.entity';
import { loadRoster } from '../shifts/utils/roster';
import { type OvertimeRules, overtimeRulesOf } from './utils/overtime';
import {
  AttendanceLockService,
  type AttendanceLockView,
} from './attendance-lock.service';
import type { CurrentUserData } from '../../common/decorators/current-user.decorator';
import { User } from '../users/entities/user.entity';

/** السياسة كما تُقرأ (حتى قبل أن تحفظ الشركة شيئاً) */
export type AttendancePolicy = Omit<
  AttendanceSettings,
  | 'tenant'
  | 'updatedAt'
  | 'lockedThrough'
  | 'lockedAt'
  | 'lockedById'
  | 'lockedByName'
>;

/** عطلة الأسبوع في الدول التي تختلف عن الجمعة */
const WEEKEND_BY_COUNTRY: Record<string, number[]> = {
  AE: [6, 0],
};

const MAX_HOLIDAY_DAYS = 60;

@Injectable()
export class AttendanceSettingsService {
  constructor(
    @InjectRepository(AttendanceSettings)
    private readonly settingsRepo: Repository<AttendanceSettings>,
    @InjectRepository(PublicHoliday)
    private readonly holidayRepo: Repository<PublicHoliday>,
    private readonly dataSource: DataSource,
    private readonly lock: AttendanceLockService,
  ) {}

  // ═════════════════════════════ السياسة ═════════════════════════════

  async getPolicy(
    tenantId: string,
    manager: EntityManager = this.dataSource.manager,
  ): Promise<AttendancePolicy> {
    const saved = await manager.findOneBy(AttendanceSettings, { tenantId });
    if (saved) {
      return {
        tenantId,
        weeklyOffDays: saved.weeklyOffDays,
        deductAbsence: saved.deductAbsence,
        deductLateness: saved.deductLateness,
        payOvertime: saved.payOvertime,
        overtimeRatePercent: saved.overtimeRatePercent,
        overtimeMode: saved.overtimeMode,
        overtimeBasis: saved.overtimeBasis,
        overtimeNightPercent: saved.overtimeNightPercent,
        overtimeRestDayPercent: saved.overtimeRestDayPercent,
        overtimeHolidayPercent: saved.overtimeHolidayPercent,
        nightFrom: saved.nightFrom,
        nightTo: saved.nightTo,
        overtimeMinMinutes: saved.overtimeMinMinutes,
        syncBiometrics: saved.syncBiometrics,
        graceMode: saved.graceMode,
        lateRounding: saved.lateRounding,
        overtimeRounding: saved.overtimeRounding,
        overtimeCount: saved.overtimeCount,
        punchPairing: saved.punchPairing,
        incompletePolicy: saved.incompletePolicy,
        lateTiers: saved.lateTiers,
        mobileSelfie: saved.mobileSelfie,
      };
    }
    return this.defaults(tenantId, manager);
  }

  /** طريقة قياس اليوم من السياسة */
  static evaluationOf(policy: AttendancePolicy): EvaluationPolicy {
    return {
      graceMode: policy.graceMode,
      lateRounding: policy.lateRounding,
      overtimeRounding: policy.overtimeRounding,
      overtimeCount: policy.overtimeCount,
      punchPairing: policy.punchPairing,
    };
  }

  async updatePolicy(
    tenantId: string,
    dto: UpdateAttendanceSettingsDto,
  ): Promise<AttendancePolicy> {
    const current = await this.getPolicy(tenantId);
    const next = { ...current, ...dto, tenantId };
    if ((next.nightFrom === null) !== (next.nightTo === null)) {
      throw new BadRequestException('حدد بداية الليل ونهايته معاً، أو اتركهما');
    }
    if (next.nightFrom !== null && next.nightFrom === next.nightTo) {
      throw new BadRequestException('بداية الليل ونهايته لا تتساويان');
    }
    if (next.lateTiers) {
      const tiers = [...next.lateTiers].sort((a, b) => a.minutes - b.minutes);
      const minutes = tiers.map((t) => t.minutes);
      if (new Set(minutes).size !== minutes.length) {
        throw new BadRequestException('لكل شريحة تأخير دقائق مختلفة');
      }
      if (
        tiers.some((t, i) => i > 0 && t.dayFraction < tiers[i - 1].dayFraction)
      ) {
        throw new BadRequestException(
          'خصم الشريحة الأطول لا يقل عن خصم الأقصر منها',
        );
      }
      next.lateTiers = tiers.length > 0 ? tiers : null;
    }
    await this.settingsRepo.save(next);
    return this.getPolicy(tenantId);
  }

  /**
   * يقفل الحضور حتى يوم (شاملاً)، أو يرفع القفل (null أو يوم أقدم)، ويسجّل من
   * فعل ومتى. لا قفل لليوم أو ما بعده: يوم لم ينتهِ ما زالت بصماته تصل.
   */
  async setLock(
    tenantId: string,
    through: string | null,
    user: CurrentUserData,
  ): Promise<AttendanceLockView> {
    const { today } = await tenantCalendarOf(this.dataSource.manager, tenantId);
    if (through !== null && through >= today) {
      throw new BadRequestException('يُقفل الحضور حتى أمس على الأكثر');
    }
    const current = await this.getPolicy(tenantId);
    const actor = await this.dataSource
      .getRepository(User)
      .findOne({ where: { id: user.id, tenantId } });
    await this.settingsRepo.save({
      ...current,
      tenantId,
      lockedThrough: through,
      lockedAt: new Date(),
      lockedById: user.id,
      lockedByName: actor?.username ?? actor?.email ?? null,
    });
    return this.lock.view(tenantId);
  }

  /**
   * كيف يُسعَّر إضافي الشركة: قانون دولتها أو نسبها، ونافذة الليل (ما ضبطته
   * الشركة يغلب نافذة القانون: الغروب يختلف بالمدينة والفصل).
   */
  async overtimeRules(
    tenantId: string,
    manager: EntityManager = this.dataSource.manager,
    policy?: AttendancePolicy,
  ): Promise<OvertimeRules> {
    const [current, country] = await Promise.all([
      policy ?? this.getPolicy(tenantId, manager),
      this.countryOf(tenantId, manager),
    ]);
    const rules = overtimeRulesOf(country, current);
    if (current.nightFrom && current.nightTo) {
      return {
        ...rules,
        nightFrom: current.nightFrom,
        nightTo: current.nightTo,
      };
    }
    return rules;
  }

  private async countryOf(
    tenantId: string,
    manager: EntityManager,
  ): Promise<string | null> {
    const [tenant] = await manager.query<{ country: string | null }[]>(
      `SELECT "country" FROM tenants WHERE "id" = $1`,
      [tenantId],
    );
    return tenant?.country ?? null;
  }

  private async defaults(
    tenantId: string,
    manager: EntityManager,
  ): Promise<AttendancePolicy> {
    const country = await this.countryOf(tenantId, manager);
    return {
      tenantId,
      weeklyOffDays: WEEKEND_BY_COUNTRY[country ?? ''] ?? [5],
      deductAbsence: false,
      deductLateness: false,
      payOvertime: false,
      overtimeRatePercent: getLabor(country).overtimePercent,
      overtimeMode: 'law',
      overtimeBasis: 'basic',
      overtimeNightPercent: null,
      overtimeRestDayPercent: null,
      overtimeHolidayPercent: null,
      nightFrom: null,
      nightTo: null,
      overtimeMinMinutes: 30,
      syncBiometrics: false,
      graceMode: 'full',
      lateRounding: 0,
      overtimeRounding: 0,
      overtimeCount: 'span',
      punchPairing: 'first_last',
      incompletePolicy: 'ignore',
      lateTiers: null,
      mobileSelfie: 'off',
    };
  }

  // ═════════════════════════════ العطلات الرسمية ═════════════════════════════

  findHolidays(tenantId: string, query: HolidayQueryDto) {
    return this.holidayRepo.find({
      where: {
        tenantId,
        ...(query.year
          ? {
              startDate: LessThanOrEqual(`${query.year}-12-31`),
              endDate: MoreThanOrEqual(`${query.year}-01-01`),
            }
          : {}),
      },
      order: { startDate: 'ASC' },
      take: 500,
    });
  }

  async createHoliday(tenantId: string, dto: CreateHolidayDto) {
    const range = holidayRange(dto.startDate, dto.endDate ?? dto.startDate);
    await this.lock.assertCompanyRangeOpen(
      tenantId,
      range.startDate,
      range.endDate,
    );
    return this.holidayRepo.save(
      this.holidayRepo.create({ tenantId, name: dto.name.trim(), ...range }),
    );
  }

  async updateHoliday(id: string, tenantId: string, dto: UpdateHolidayDto) {
    const holiday = await this.holidayRepo.findOneBy({ id, tenantId });
    if (!holiday) throw new NotFoundException('العطلة غير موجودة');
    // العطلة كما كانت وكما ستصير: كلاهما خارج الفترة المقفلة
    await this.lock.assertCompanyRangeOpen(
      tenantId,
      toDayKey(holiday.startDate),
      toDayKey(holiday.endDate),
    );

    const startDate = dto.startDate ?? holiday.startDate;
    // تغيير البداية وحدها لعطلة يوم واحد يحرّكها كلها
    const endDate =
      dto.endDate ??
      (dto.startDate && holiday.startDate === holiday.endDate
        ? dto.startDate
        : holiday.endDate);
    const range = holidayRange(startDate, endDate);
    await this.lock.assertCompanyRangeOpen(
      tenantId,
      range.startDate,
      range.endDate,
    );
    Object.assign(holiday, range);
    if (dto.name !== undefined) holiday.name = dto.name.trim();
    return this.holidayRepo.save(holiday);
  }

  async removeHoliday(id: string, tenantId: string): Promise<void> {
    const holiday = await this.holidayRepo.findOneBy({ id, tenantId });
    if (!holiday) throw new NotFoundException('العطلة غير موجودة');
    await this.lock.assertCompanyRangeOpen(
      tenantId,
      toDayKey(holiday.startDate),
      toDayKey(holiday.endDate),
    );
    await this.holidayRepo.delete({ id, tenantId });
  }

  // ═════════════════════════════ التقويم ═════════════════════════════

  /**
   * كل ما يحدد نوع الأيام من `fromDay` إلى `toDay` (شاملة): أيام الراحة،
   * العطلات، والإجازات المعتمدة للموظفين المطلوبين (أو كل موظفي الشركة).
   */
  async loadCalendar(
    tenantId: string,
    fromDay: string,
    toDay: string,
    employeeIds?: string[],
    manager: EntityManager = this.dataSource.manager,
  ): Promise<AttendanceCalendar> {
    const policy = await this.getPolicy(tenantId, manager);
    const zone = await tenantTimezoneOf(manager, tenantId);
    const [overtime, holidays, leaves, roster, requests] = await Promise.all([
      this.overtimeRules(tenantId, manager, policy),
      manager.find(PublicHoliday, {
        where: {
          tenantId,
          startDate: LessThanOrEqual(toDay),
          endDate: MoreThanOrEqual(fromDay),
        },
      }),
      employeeIds?.length === 0
        ? []
        : manager.find(LeaveRequest, {
            relations: { leaveType: true },
            where: {
              tenantId,
              status: LeaveStatus.APPROVED,
              ...(employeeIds ? { employeeId: In(employeeIds) } : {}),
              startDate: LessThanOrEqual(toDay) as unknown as Date,
              endDate: MoreThanOrEqual(fromDay) as unknown as Date,
            },
          }),
      loadRoster(manager, tenantId, employeeIds, zone),
      this.approvedRequests(manager, tenantId, fromDay, toDay, employeeIds),
    ]);

    const byEmployee = new Map<string, CalendarLeave[]>();
    for (const leave of leaves) {
      // نصف يوم أو ساعات: اليوم يوم عمل، والإجازة تغطي وقتها كالإذن
      if (leave.halfDay || leave.fromTime) {
        const list = requests.get(leave.employeeId) ?? [];
        list.push({
          type: 'leave',
          date: toDayKey(leave.startDate),
          endDate: null,
          from: leave.fromTime,
          to: leave.toTime,
          half: leave.halfDay,
          minutes: null,
        });
        requests.set(leave.employeeId, list);
        continue;
      }
      const list = byEmployee.get(leave.employeeId) ?? [];
      list.push({
        startDate: toDayKey(leave.startDate),
        endDate: toDayKey(leave.endDate),
        type: leave.type,
        name: leave.leaveType?.name,
      });
      byEmployee.set(leave.employeeId, list);
    }

    return {
      zone,
      weeklyOffDays: policy.weeklyOffDays,
      overtimeMinMinutes: policy.overtimeMinMinutes,
      nightWindow:
        overtime.nightFrom && overtime.nightTo
          ? { from: overtime.nightFrom, to: overtime.nightTo }
          : null,
      holidays: holidays.map((h) => ({
        name: h.name,
        startDate: toDayKey(h.startDate),
        endDate: toDayKey(h.endDate),
      })),
      leaves: byEmployee,
      roster,
      evaluation: AttendanceSettingsService.evaluationOf(policy),
      requests,
    };
  }

  /** طلبات الحضور المعتمدة التي تغيّر تقييم أيام الفترة (لا التصحيح: صار بصمة) */
  private async approvedRequests(
    manager: EntityManager,
    tenantId: string,
    fromDay: string,
    toDay: string,
    employeeIds?: string[],
  ): Promise<Map<string, DayRequest[]>> {
    const result = new Map<string, DayRequest[]>();
    if (employeeIds?.length === 0) return result;
    const qb = manager
      .createQueryBuilder(AttendanceRequest, 'r')
      .where('r.tenant_id = :tenantId', { tenantId })
      .andWhere(`r.status = 'approved'`)
      .andWhere(`r.type <> 'correction'`)
      .andWhere('r.date <= :to', { to: addDays(toDay, 1) })
      .andWhere('COALESCE(r.end_date, r.date) >= :from', {
        from: addDays(fromDay, -1),
      });
    if (employeeIds) {
      qb.andWhere('r.employee_id IN (:...ids)', { ids: employeeIds });
    }
    for (const row of await qb.getMany()) {
      const list = result.get(row.employeeId) ?? [];
      list.push({
        type: row.type as DayRequest['type'],
        date: toDayKey(row.date),
        endDate: row.endDate ? toDayKey(row.endDate) : null,
        from: row.fromTime ?? null,
        to: row.toTime ?? null,
        minutes: row.approvedMinutes ?? row.minutes ?? null,
      });
      result.set(row.employeeId, list);
    }
    return result;
  }
}

function holidayRange(startDate: string, endDate: string) {
  if (!isValidDay(startDate) || !isValidDay(endDate)) {
    throw new BadRequestException('تاريخ العطلة غير صالح');
  }
  if (endDate < startDate) {
    throw new BadRequestException('نهاية العطلة قبل بدايتها');
  }
  if (dayDiff(startDate, endDate) + 1 > MAX_HOLIDAY_DAYS) {
    throw new BadRequestException(
      `العطلة الواحدة لا تتجاوز ${MAX_HOLIDAY_DAYS} يوماً`,
    );
  }
  return { startDate, endDate };
}
