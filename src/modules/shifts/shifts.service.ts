import {
  BadRequestException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { DataSource, MoreThanOrEqual, Repository } from 'typeorm';
import { Shift } from './entities/shift.entity';
import { ShiftHistory, shiftTimesOf } from './entities/shift-history.entity';
import { CreateShiftDto, HH_MM } from './dto/create-shift.dto';
import { UpdateShiftDto } from './dto/update-shift.dto';
import { getShiftWindow, toMinutes } from './utils/shift-time.util';
import { tenantCalendarOf } from '../../common/utils/timezone.util';
import { assertOpenFrom } from '../attendance/attendance-lock.service';

@Injectable()
export class ShiftsService {
  constructor(
    @InjectRepository(Shift) private repo: Repository<Shift>,
    private readonly dataSource: DataSource,
  ) {}

  async create(dto: CreateShiftDto, tenantId: string) {
    const shift = this.repo.create({ ...dto, tenantId });
    assertShiftValid(shift);
    return await this.repo.save(shift);
  }

  async findAll(tenantId: string) {
    return await this.repo.find({ where: { tenantId } });
  }

  /**
   * تعديل الوردية. تغيير مواعيدها يسري من `applyFrom` (الافتراضي اليوم): تُحفظ
   * مواعيدها السابقة نسخةً حتى أمسه، فلا يتغير حساب ما مضى.
   */
  async update(
    id: string,
    dto: UpdateShiftDto,
    tenantId: string,
    actorUserId?: string,
  ) {
    const { applyFrom, ...changes } = dto;
    return this.dataSource.transaction(async (manager) => {
      const shift = await manager.findOne(Shift, {
        where: { id, tenantId },
        lock: { mode: 'pessimistic_write' },
      });
      if (!shift) throw new NotFoundException('الوردية غير موجودة');
      const before = shiftTimesOf(shift);
      Object.assign(shift, changes);
      assertShiftValid(shift);
      const after = shiftTimesOf(shift);

      if (!sameTimes(before, after)) {
        const { today } = await tenantCalendarOf(manager, tenantId);
        const from = applyFrom ?? today;
        if (from > today) {
          throw new BadRequestException(
            'المواعيد الجديدة تسري من اليوم أو من يوم مضى (للتصحيح)',
          );
        }
        if (from < today) await assertOpenFrom(manager, tenantId, from);
        const validUntil = addDay(from, -1);
        // اليوم السابق لسريانه يبقى بمواعيده (نسخة سابقة أو الحالية)، وما بعده
        // من نسخ يحل محله التعديل الجديد
        const versions = await manager.find(ShiftHistory, {
          where: { shiftId: id },
          order: { validUntil: 'ASC' },
        });
        const covering = versions.find(
          (v) => String(v.validUntil).slice(0, 10) >= validUntil,
        );
        await manager.delete(ShiftHistory, {
          shiftId: id,
          validUntil: MoreThanOrEqual(validUntil),
        });
        await manager.save(
          manager.create(ShiftHistory, {
            tenantId,
            shiftId: id,
            validUntil,
            times: covering?.times ?? before,
            changedById: actorUserId ?? null,
          }),
        );
      }
      return manager.save(shift);
    });
  }

  async remove(id: string, tenantId: string) {
    const result = await this.repo.delete({ id, tenantId });
    if (result.affected === 0)
      throw new NotFoundException('الوردية غير موجودة');
  }
}

function addDay(day: string, days: number): string {
  const date = new Date(`${day}T00:00:00Z`);
  date.setUTCDate(date.getUTCDate() + days);
  return date.toISOString().slice(0, 10);
}

/** هل تغيرت المواعيد (الوقت يُقارن بالساعة والدقيقة: العمود يعيد الثواني) */
function sameTimes(a: object, b: object): boolean {
  const norm = (value: unknown): unknown =>
    typeof value === 'string' && /^\d{2}:\d{2}(:\d{2})?$/.test(value)
      ? value.slice(0, 5)
      : Array.isArray(value)
        ? [...(value as unknown[])].sort()
        : value && typeof value === 'object'
          ? Object.fromEntries(
              Object.entries(value)
                .sort(([x], [y]) => x.localeCompare(y))
                .map(([k, v]) => [k, norm(v)]),
            )
          : value;
  return JSON.stringify(norm(a)) === JSON.stringify(norm(b));
}

/** ما لا يُفحص بالحقل وحده: الحقول المتلازمة ومواعيد الأيام */
function assertShiftValid(shift: Shift): void {
  const bad = (message: string) => {
    throw new BadRequestException(message);
  };
  if (!shift.secondStart !== !shift.secondEnd) {
    bad('حدد بداية الفترة الثانية ونهايتها معاً، أو اتركهما');
  }
  if (shift.secondStart && getShiftWindow(shift).segments.length < 2) {
    bad('الفترتان معاً لا تتجاوزان 24 ساعة من بداية الوردية');
  }
  if (!shift.ramadanStart !== !shift.ramadanEnd) {
    bad('حدد بداية دوام رمضان ونهايته معاً، أو اتركهما');
  }
  if (shift.ramadanStart && shift.ramadanStart === shift.ramadanEnd) {
    bad('بداية دوام رمضان ونهايته لا تتساويان');
  }
  if (shift.flexible) {
    if (!shift.latestStart || !shift.requiredMinutes) {
      bad('الدوام المرن يحتاج آخر موعد حضور ودقائق العمل المطلوبة');
    }
    if (shift.secondStart) bad('الدوام المرن فترة واحدة');
    const window =
      (toMinutes(shift.latestStart!) - toMinutes(shift.startTime) + 1440) %
      1440;
    if (window > 12 * 60)
      bad('آخر موعد حضور بعد أول موعد باثنتي عشرة ساعة على الأكثر');
  } else {
    shift.latestStart = null;
    shift.requiredMinutes = null;
  }

  const times = shift.weekdayTimes;
  if (times) {
    const cleaned: Record<string, { start: string; end: string }> = {};
    for (const [key, value] of Object.entries(times)) {
      if (!/^[0-6]$/.test(key))
        bad('مفتاح موعد اليوم رقم يوم الأسبوع من 0 إلى 6');
      if (
        !value ||
        typeof value.start !== 'string' ||
        typeof value.end !== 'string' ||
        !HH_MM.test(value.start) ||
        !HH_MM.test(value.end)
      ) {
        bad('موعد اليوم بداية ونهاية بصيغة HH:mm');
      }
      if (value!.start === value!.end)
        bad('بداية موعد اليوم ونهايته لا تتساويان');
      cleaned[key] = { start: value!.start, end: value!.end };
    }
    shift.weekdayTimes = Object.keys(cleaned).length ? cleaned : null;
  }
}
