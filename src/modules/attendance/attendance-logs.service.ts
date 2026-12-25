// src/modules/attendance/attendance-logs.service.ts
// قراءة سجلات البصمة: البحث بالفلاتر، سجل موظف، والتصدير. دور كل بصمة وساعات
// يومها من AttendanceService.annotateDayHours (نفس حساب الأيام).
import {
  BadRequestException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import {
  Between,
  DataSource,
  FindOptionsWhere,
  LessThanOrEqual,
  MoreThanOrEqual,
  Repository,
} from 'typeorm';
import {
  assertEmployeeVisible,
  restrictToScopedEmployeeRows,
} from '../branches/branch-scope';
import {
  AttendanceLog,
  PUNCH_ROLE_LABELS_AR,
  PUNCH_TYPE_LABELS_AR,
} from './entities/attendance-log.entity';
import { AttendanceQueryDto } from './dto/attendance-query.dto';
import { CurrentUserData } from '../../common/decorators/current-user.decorator';
import { Employee } from '../employees/entities/employee.entity';
import {
  ReportService,
  type ReportColumn,
  type ReportRow,
} from '../../common/reports/report.service';
import { formatDateTime } from '../../common/utils/format.util';
import {
  dayOffsetInZone,
  startOfDayInZone,
  tenantTimezoneOf,
} from '../../common/utils/timezone.util';
import { DAY_MINUTES } from './attendance-days';
import { AttendanceService } from './attendance.service';

const DATE_ONLY = /^\d{4}-\d{2}-\d{2}$/;

@Injectable()
export class AttendanceLogsService {
  constructor(
    @InjectRepository(AttendanceLog)
    private readonly logRepo: Repository<AttendanceLog>,
    private readonly dataSource: DataSource,
    private readonly reportService: ReportService,
    private readonly attendance: AttendanceService,
  ) {}

  /** منطقة الشركة الزمنية: بها تُفسَّر التواريخ وتُعرض الأوقات */
  private zoneOf(tenantId: string): Promise<string> {
    return tenantTimezoneOf(this.dataSource.manager, tenantId);
  }

  // ==========================================================
  // ✅ عرض السجلات مع الفلترة (نوع البصمة / الموظف / التاريخ)
  // ==========================================================

  /**
   * حدّا فترة البحث كلحظات. تاريخ بلا وقت (2026-06-30) يعني اليوم كاملاً
   * بتوقيت الشركة — فـ "إلى 30/6" تشمل بصمات مساء ذلك اليوم.
   */
  private resolveRange(
    query: Pick<AttendanceQueryDto, 'from' | 'to'>,
    zone: string,
  ): { from?: Date; to?: Date } {
    const from = query.from
      ? DATE_ONLY.test(query.from)
        ? (startOfDayInZone(query.from, zone) ?? undefined)
        : new Date(query.from)
      : undefined;
    const to = query.to
      ? DATE_ONLY.test(query.to)
        ? new Date(dayOffsetInZone(query.to, DAY_MINUTES, zone).getTime() - 1)
        : new Date(query.to)
      : undefined;

    if (from && to && from > to) {
      throw new BadRequestException('تاريخ البداية بعد تاريخ النهاية');
    }
    return { from, to };
  }

  private async buildLogsQuery(
    query: AttendanceQueryDto,
    user: CurrentUserData,
  ) {
    const qb = this.logRepo
      .createQueryBuilder('log')
      .leftJoinAndSelect('log.employee', 'employee')
      .leftJoinAndSelect('log.device', 'device')
      .where('log.tenantId = :tenantId', { tenantId: user.tenantId });
    // الحضور يتبع فرع الموظف (لا فرع الجهاز الذي بصم عليه)
    // وبنطاق «فريقه فقط» لا تظهر بصمة رقم غير مربوط بموظف
    restrictToScopedEmployeeRows(qb, 'employee');
    if (query.branchId) {
      qb.andWhere('employee.branchId = :branchId', {
        branchId: query.branchId,
      });
    }

    const { from, to } = this.resolveRange(
      query,
      await this.zoneOf(user.tenantId),
    );
    if (from) qb.andWhere('log.punchTime >= :from', { from });
    if (to) qb.andWhere('log.punchTime <= :to', { to });

    if (query.punchType) {
      qb.andWhere('log.punchType = :punchType', {
        punchType: query.punchType,
      });
    }
    if (query.employeeId) {
      qb.andWhere('log.employeeId = :employeeId', {
        employeeId: query.employeeId,
      });
    }
    if (query.employeeName) {
      qb.andWhere('LOWER(employee.fullName) LIKE LOWER(:name)', {
        name: `%${query.employeeName}%`,
      });
    }

    return qb;
  }

  async findLogs(query: AttendanceQueryDto, user: CurrentUserData) {
    const { page = 1 } = query;
    const limit = Math.min(query.limit ?? 50, 200);

    const qb = (await this.buildLogsQuery(query, user))
      .leftJoinAndSelect('log.selfie', 'selfie')
      .orderBy('log.punchTime', 'DESC')
      .take(limit)
      .skip((page - 1) * limit);

    const [data, total] = await qb.getManyAndCount();
    await this.attendance.annotateDayHours(user.tenantId, data);
    return { data, total, page, limit };
  }

  async findEmployeeLogs(
    employeeId: string,
    query: AttendanceQueryDto,
    user: CurrentUserData,
  ) {
    const employee = await this.dataSource.getRepository(Employee).findOne({
      where: { id: employeeId, tenantId: user.tenantId },
      select: { id: true, branchId: true },
    });
    if (!employee) throw new NotFoundException('الموظف غير موجود');
    assertEmployeeVisible(employee, 'الموظف غير موجود');

    const where: FindOptionsWhere<AttendanceLog> = {
      tenantId: user.tenantId,
      employeeId,
    };
    const { from, to } = this.resolveRange(
      query,
      await this.zoneOf(user.tenantId),
    );
    if (from && to) where.punchTime = Between(from, to);
    else if (from) where.punchTime = MoreThanOrEqual(from);
    else if (to) where.punchTime = LessThanOrEqual(to);

    const logs = await this.logRepo.find({
      where,
      relations: ['device'],
      order: { punchTime: 'ASC' },
    });
    await this.attendance.annotateDayHours(user.tenantId, logs);
    return logs;
  }

  // ✅ تصدير نتائج الفلترة PDF / Excel
  async exportLogs(
    query: AttendanceQueryDto,
    type: string,
    user: CurrentUserData,
  ): Promise<Buffer> {
    const zone = await this.zoneOf(user.tenantId);
    const logs = await (await this.buildLogsQuery(query, user))
      .orderBy('log.punchTime', 'DESC')
      .getMany();
    await this.attendance.annotateDayHours(user.tenantId, logs);

    const columns: ReportColumn[] = [
      { header: 'الموظف', key: 'employeeName' },
      { header: 'رقم البصمة', key: 'employeeCode' },
      { header: 'النوع', key: 'punchTypeLabel' },
      { header: 'وقت البصمة', key: 'punchTime' },
      { header: 'ساعات العمل', key: 'workHours' },
      { header: 'ساعات إضافية', key: 'overtimeHours' },
      { header: 'سبب الإجازة', key: 'leaveReason' },
      { header: 'تم تعديلها', key: 'editedLabel' },
    ];

    const rows: ReportRow[] = logs.map((l) => ({
      employeeName: l.employee?.fullName ?? '—',
      employeeCode: l.deviceUserId,
      punchTypeLabel: l.dayRole
        ? PUNCH_ROLE_LABELS_AR[l.dayRole]
        : (PUNCH_TYPE_LABELS_AR[l.punchType] ?? l.punchType),
      // بتوقيت الشركة، لا بتوقيت السيرفر
      punchTime: formatDateTime(l.punchTime, zone),
      workHours: l.workHours != null ? String(l.workHours) : '—',
      overtimeHours: l.overtimeHours ? String(l.overtimeHours) : '—',
      leaveReason: l.leaveReason ?? '—',
      editedLabel: l.isEdited ? `نعم (${l.editedByName ?? '-'})` : 'لا',
    }));

    return this.reportService.generate(type, {
      rows,
      columns,
      title: 'تقرير سجلات الحضور والانصراف',
    });
  }
}
