import {
  Injectable,
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import {
  Repository,
  DataSource,
  EntityManager,
  Between,
  In,
  IsNull,
  LessThan,
  LessThanOrEqual,
  MoreThanOrEqual,
  FindOptionsWhere,
} from 'typeorm';
import { Payroll, type PayrollScope } from './entities/payroll.entity';
import { GeneratePayrollDto } from './dto/generate-payroll.dto';
import { assertBranchVisible, scopedBranchIds } from '../branches/branch-scope';
import { resolveBranchId } from '../branches/branches.util';
import {
  type AttendanceDaySnapshot,
  type PayrollDebtLine,
  PayrollItem,
  type PayrollPayLine,
} from './entities/payroll-item.entity';
import { attachDeletedEmployees } from '../employees/deleted-employees';
import { Salary } from '../salaries/entities/salary.entity';
import { Loan, LoanStatus } from '../loans/entities/loan.entity';
import { Advance, AdvanceStatus } from '../advances/entities/advance.entity';
import {
  LeaveRequest,
  LeaveStatus,
} from '../leaves/entities/leave-request.entity';
import { unpaidDaysIn } from '../leaves/leave-plan';
import { Employee } from '../employees/entities/employee.entity';
import { Bonus, BonusStatus } from '../bonuses/entities/bonus.entity';
import {
  Deduction,
  DeductionStatus,
} from '../deduction/entities/deduction.entity';
import { deductionDue } from '../deduction/deduction-due';
import { bonusTypeText } from '../../common/constants/pay-types';
import {
  deferralNote,
  deferralsOf,
} from '../hr-settings/installment-deferrals.service';
import { EmployeeDebtPayment } from '../hr-settings/entities/employee-debt-payment.entity';
import { settlePayrollSources } from './payroll-settlement';
import { Settlement } from '../settlements/entities/settlement.entity';
import { EndOfService } from '../eos/entities/eos.entity';
import {
  moneyDecimalsOf,
  roundMoney as roundMoneyTo,
} from '../../common/utils/money.util';
import Decimal from 'decimal.js';
import { DomainEvents } from '../../common/events/domain-events';
import {
  PAYOUT_PAYMENT_LABEL,
  PayoutMethod,
} from '../../common/enums/payout.enums';
import { isDirect } from '../../common/utils/payout.util';
import {
  allocateMonth,
  type DebtDue,
  debtCapOf,
} from '../hr-settings/debt-cap.util';
import {
  advanceOutstanding,
  isHandedOver,
  loanOutstanding,
} from '../hr-settings/employment-rules.service';
import { HrSettingsService } from '../hr-settings/hr-settings.service';
import {
  incomeTaxOf,
  leviesOf,
  NO_YTD,
  taxDaysIn,
  type TaxYearToDate,
} from '../hr-settings/income-tax.util';
import { insuranceShares } from '../hr-settings/insurance.util';
import { Contract } from '../contracts/entities/contract.entity';
import { SalaryChange } from '../salaries/entities/salary-change.entity';
import { dayKeyOf } from '../../common/utils/date.utils';
import {
  dayRateOf,
  monthBounds,
  monthPay,
  payTotal,
  type PayPeriod,
  payWindow,
  type PayWindow,
} from './utils/month-pay.util';
import { serviceYearsBetween } from '../eos/utils/eos-calculator';
import { AttendanceService } from '../attendance/attendance.service';
import {
  type AttendancePolicy,
  AttendanceSettingsService,
} from '../attendance/attendance-settings.service';
import { addDays, LEAVE_TYPE_LABELS_AR } from '../attendance/attendance-days';
import {
  addOvertime,
  noOvertime,
  type OvertimeMinutes,
  type OvertimeRules,
  overtimeAmount as priceOvertime,
} from '../attendance/utils/overtime';
import { getShiftWindow } from '../shifts/utils/shift-time.util';
import { shiftLabel } from '../shifts/utils/roster';
import type { LateTier } from '../attendance/entities/attendance-settings.entity';
import type { EmployeeDay } from '../attendance/attendance.service';
import { tenantCalendarOf } from '../../common/utils/timezone.util';

/** أثر الحضور على مسير موظف في الشهر */
/** معرّف لا يطابق شيئاً: يحمي In([]) */
const NO_ID = '00000000-0000-0000-0000-000000000000';

interface AttendanceFigures {
  absentDays: number;
  /** أيام البصمة الواحدة */
  incompleteDays: number;
  /** ما يُحسب منها غياباً بسياسة الشركة (1 لكل يوم، أو نصف) */
  incompleteCharge: number;
  /** التأخير + الانصراف المبكر + الخروج أثناء الدوام (بعد فترة السماح) */
  lateMinutes: number;
  /** ما يُخصم منها بالدقيقة (بشرائح التأخير: الانصراف والخروج وحدهما) */
  minuteLateMinutes: number;
  /** أجزاء الأيام المخصومة بشرائح التأخير */
  lateTierDays: number;
  overtimeMinutes: number;
  /** الإضافي بنوعه: يُسعَّر كل نوع بنسبته */
  overtime: OvertimeMinutes;
  /** أيام الشهر كما حُسبت (تُحفظ على البند) */
  days: AttendanceDaySnapshot[];
  /** مدة ورديته: بها يُحسب أجر الدقيقة */
  shiftMinutes: number;
}

type Round = (value: Decimal.Value) => number;

/** مجموع لكل موظف */
class Totals {
  private readonly map = new Map<string, Decimal>();

  add(employeeId: string, amount: Decimal.Value): void {
    this.map.set(employeeId, this.of(employeeId).plus(amount || 0));
  }

  of(employeeId: string): Decimal {
    return this.map.get(employeeId) ?? new Decimal(0);
  }
}

/** YYYY-MM-DD من عمود date */
const dayOf = (value: Date | string): string =>
  typeof value === 'string'
    ? value.slice(0, 10)
    : value.toISOString().slice(0, 10);

/** «مكافأة أداء: السبب» */
const bonusLabel = (bonus: Bonus): string => {
  const name =
    bonus.type && bonus.type !== 'other'
      ? `مكافأة ${bonusTypeText(bonus.type)}`
      : 'مكافأة';
  const reason = bonus.notes?.trim();
  return reason ? `${name}: ${reason}` : name;
};

/** ملاحظة قسيمة: ما صُرف أو حُصّل مباشرة خارج المسير */
const directNote = (
  label: string,
  amount: Decimal.Value,
  item: {
    isDisbursed: boolean;
    disbursedAt?: Date | null;
    payoutPaymentMethod?: string | null;
  },
  dueDate: Date | string,
  verb: string,
): string => {
  const method =
    PAYOUT_PAYMENT_LABEL[item.payoutPaymentMethod ?? 'cash'] ?? 'نقداً';
  return item.isDisbursed
    ? `${label} ${new Decimal(amount).toFixed(2)} ${verb} مباشرة ${dayOf(item.disbursedAt ?? dueDate)} (${method})`
    : `${label} ${new Decimal(amount).toFixed(2)} مجدولة مباشرة بتاريخ ${dayOf(dueDate)} — خارج هذا المسير`;
};

/** جزء اليوم المخصوم لتأخير يوم: أعلى شريحة بلغها (الشرائح مرتبة تصاعدياً) */
function tierFraction(lateMinutes: number, tiers: LateTier[]): number {
  let fraction = 0;
  for (const tier of tiers) {
    if (lateMinutes >= tier.minutes) fraction = tier.dayFraction;
  }
  return fraction;
}

/**
 * مدة الوردية المعتادة في الشهر (بها أجر الدقيقة): الأكثر تكراراً بين أيام
 * موعدها العام — لا موعد رمضان ولا اليوم القصير — ثم أي يوم، ثم وردية الملف.
 */
function normalShiftMinutes(
  days: EmployeeDay[],
  fallback: Parameters<typeof getShiftWindow>[0] | null | undefined,
): number {
  const pick = (list: EmployeeDay[]) => {
    const counts = new Map<number, number>();
    for (const d of list) {
      const minutes = getShiftWindow(d.shift!).durationMinutes;
      counts.set(minutes, (counts.get(minutes) ?? 0) + 1);
    }
    let best = 0;
    let bestCount = 0;
    for (const [minutes, count] of counts) {
      if (count > bestCount) [best, bestCount] = [minutes, count];
    }
    return best;
  };
  const withShift = days.filter((d) => d.shift);
  return (
    pick(withShift.filter((d) => d.shift!.variant === 'base')) ||
    pick(withShift) ||
    (fallback ? getShiftWindow(fallback).durationMinutes : 0)
  );
}

@Injectable()
export class PayrollService {
  private readonly logger = new Logger(PayrollService.name);

  constructor(
    @InjectRepository(Payroll) private payrollRepo: Repository<Payroll>,
    private dataSource: DataSource,
    private readonly events: DomainEvents,
    private readonly attendance: AttendanceService,
    private readonly attendanceSettings: AttendanceSettingsService,
    private readonly hrSettings: HrSettingsService,
  ) {}

  /**
   * الغياب والتأخير والإضافي من الحضور، حسب سياسة الشركة — لموظفي الورديات
   * فقط (من لا وردية له لا يُحاسب بالبصمة). الأيام حتى اليوم إن كان الشهر
   * جارياً، وأيام الراحة والعطلات والإجازات المعتمدة لا تُحسب غياباً.
   */
  private async attendanceFigures(
    tenantId: string,
    employeeIds: string[],
    month: number,
    year: number,
  ): Promise<{
    policy: AttendancePolicy;
    overtimeRules: OvertimeRules | null;
    figures: Map<string, AttendanceFigures>;
  }> {
    const policy = await this.attendanceSettings.getPolicy(tenantId);
    const overtimeRules = policy.payOvertime
      ? await this.attendanceSettings.overtimeRules(
          tenantId,
          this.dataSource.manager,
          policy,
        )
      : null;
    const figures = new Map<string, AttendanceFigures>();
    if (
      !policy.deductAbsence &&
      !policy.deductLateness &&
      !policy.payOvertime
    ) {
      return { policy, overtimeRules, figures };
    }

    const { today } = await tenantCalendarOf(this.dataSource.manager, tenantId);
    const first = `${year}-${String(month).padStart(2, '0')}-01`;
    const last = addDays(
      first,
      new Date(Date.UTC(year, month, 0)).getUTCDate() - 1,
    );
    const until = last < today ? last : today;

    const tracked = await this.attendance.shiftEmployeesAmong(
      tenantId,
      employeeIds,
    );
    const days = await this.attendance.attendanceDays(
      tenantId,
      tracked,
      first,
      until,
    );
    const tiers = policy.lateTiers?.length ? policy.lateTiers : null;
    for (const employee of tracked) {
      const list = days.get(employee.id) ?? [];
      const incompleteDays = list.filter(
        (d) => d.status === 'incomplete',
      ).length;
      const late = (d: EmployeeDay) =>
        d.lateMinutes + d.earlyLeaveMinutes + (d.gapMinutes ?? 0);
      figures.set(employee.id, {
        absentDays: list.filter((d) => d.status === 'absent').length,
        incompleteDays,
        incompleteCharge:
          policy.incompletePolicy === 'absent'
            ? incompleteDays
            : policy.incompletePolicy === 'half_day'
              ? incompleteDays / 2
              : 0,
        lateMinutes: list.reduce((sum, d) => sum + late(d), 0),
        minuteLateMinutes: list.reduce(
          (sum, d) => sum + late(d) - (tiers ? d.lateMinutes : 0),
          0,
        ),
        lateTierDays: tiers
          ? list.reduce((sum, d) => sum + tierFraction(d.lateMinutes, tiers), 0)
          : 0,
        overtimeMinutes: list.reduce((sum, d) => sum + d.overtimeMinutes, 0),
        overtime: list.reduce(
          (total, d) =>
            addOvertime(
              total,
              d.overtimeKinds ?? { normal: d.overtimeMinutes },
            ),
          noOvertime(),
        ),
        shiftMinutes: normalShiftMinutes(list, employee.shift),
        days: list.map((d) => ({
          date: d.date,
          status: d.status,
          minutes: d.minutes,
          late: d.lateMinutes,
          early: d.earlyLeaveMinutes,
          overtime: d.overtimeMinutes,
          ...(d.gapMinutes ? { gap: d.gapMinutes } : {}),
          ...(d.excusedMinutes ? { excused: d.excusedMinutes } : {}),
          shift: d.shift ? shiftLabel(d.shift) : null,
        })),
      });
    }
    return { policy, overtimeRules, figures };
  }

  /**
   * ما مضى من السنة الضريبية لكل موظف قبل هذا الشهر: من قسائم أشهرها السابقة
   * المحسوبة ضريبتها، وما سُجّل له أول المدة (شركة بدأت النظام في منتصف السنة).
   * جهة غير أصلية أو معفى لا يدخلان الوعاء المجمّع.
   */
  private async taxYearToDate(
    tenantId: string,
    employeeIds: string[],
    month: number,
    year: number,
    salaries: Salary[],
  ): Promise<Map<string, TaxYearToDate>> {
    const result = new Map<string, TaxYearToDate>();
    const add = (employeeId: string, part: TaxYearToDate) => {
      const before = result.get(employeeId) ?? NO_YTD;
      result.set(employeeId, {
        days: before.days + part.days,
        base: new Decimal(before.base).plus(part.base),
        privateInsurance: new Decimal(before.privateInsurance).plus(
          part.privateInsurance,
        ),
        tax: new Decimal(before.tax).plus(part.tax),
      });
    };
    for (const { employeeId, taxOpening } of salaries) {
      if (taxOpening?.year !== year) continue;
      add(employeeId, {
        days: taxOpening.days,
        base: taxOpening.base,
        privateInsurance: 0,
        tax: taxOpening.tax,
      });
    }
    const items = await this.dataSource.getRepository(PayrollItem).find({
      where: {
        employeeId: In(employeeIds),
        payroll: { tenantId, year, month: LessThan(month) },
      },
      relations: ['payroll'],
    });
    for (const { employeeId, incomeTax, incomeTaxCalc: calc } of items) {
      if (!calc || (calc.category !== 'main' && calc.category !== 'disabled')) {
        continue;
      }
      add(employeeId, {
        days: calc.days,
        base: calc.base,
        privateInsurance: calc.privateInsurance,
        tax: incomeTax,
      });
    }
    return result;
  }

  /**
   * ✅ توليد مسودة المسير الشهري فقط — بدون أي أثر جانبي مالي.
   * لا يتم هنا: ترقيم أقساط القروض/الخصومات، ولا تغيير حالة أي كيان
   * آخر. كل التعديلات المالية تحدث حصرياً داخل disbursePayroll.
   */
  async generateMonthlyPayroll(
    month: number,
    year: number,
    tenantId: string,
    options: GeneratePayrollDto = {},
  ) {
    const decimals = await moneyDecimalsOf(this.dataSource.manager, tenantId);
    const roundMoney: Round = (value) => roundMoneyTo(value, decimals);
    const hrPolicy = await this.hrSettings.get(tenantId);
    const now = new Date();
    const currentYear = now.getFullYear();
    const currentMonth = now.getMonth() + 1;

    if (year > currentYear || (year === currentYear && month > currentMonth)) {
      throw new BadRequestException('لا يمكن توليد مسير رواتب لتاريخ مستقبلي');
    }

    // النطاق: الشركة، أو فرع، أو موظفون بعينهم (نهائي/استثنائي)
    const scope: PayrollScope = options.employeeIds?.length
      ? 'final'
      : options.branchId
        ? 'branch'
        : 'company';
    const allowedBranches = scopedBranchIds();
    if (scope === 'company' && allowedBranches) {
      throw new ForbiddenException(
        'مسير الشركة كلها لمن لا يتقيد بفروع: أعدّ مسير فرعك',
      );
    }
    if (scope === 'branch') {
      await resolveBranchId(
        this.dataSource.manager,
        tenantId,
        options.branchId,
      );
      assertBranchVisible(options.branchId, 'الفرع غير موجود');
    }

    const monthKey = `${year}-${String(month).padStart(2, '0')}`;
    const monthStart = new Date(year, month - 1, 1);
    const monthEnd = new Date(year, month, 0, 23, 59, 59);
    const monthFirstDay = new Date(Date.UTC(year, month - 1, 1));
    const monthLastDay = new Date(Date.UTC(year, month, 0));

    // النشطون، ومن انتهت خدمته في هذا الشهر أو بعده (يُصرف له حتى آخر يوم عمل)
    const bounds = monthBounds(year, month);
    const narrow: FindOptionsWhere<Employee> =
      scope === 'final'
        ? { id: In(options.employeeIds!) }
        : scope === 'branch'
          ? { branchId: options.branchId }
          : {};
    const found = await this.dataSource.getRepository(Employee).find({
      where: [
        { tenantId, status: 'active', ...narrow },
        {
          tenantId,
          status: 'terminated',
          terminationDate: MoreThanOrEqual(bounds.first),
          ...narrow,
        },
      ],
    });
    if (scope === 'final') {
      if (found.length !== options.employeeIds!.length) {
        throw new BadRequestException(
          'بعض الموظفين غير موجودين، أو انتهت خدمتهم قبل هذا الشهر',
        );
      }
      for (const emp of found) {
        assertBranchVisible(emp.branchId, 'الموظف غير موجود');
      }
    }
    // الموظف لا يدخل مسيرين في الشهر نفسه
    const alreadyPaid = await this.employeesInMonth(
      this.dataSource.manager,
      tenantId,
      month,
      year,
      found.map((e) => e.id),
    );
    if (scope === 'final' && alreadyPaid.size) {
      throw new BadRequestException(
        'من اخترتهم (أو بعضهم) في مسير هذا الشهر بالفعل: احذف مسودته أولاً',
      );
    }
    const candidates = found.filter((e) => !alreadyPaid.has(e.id));
    if (found.length && candidates.length === 0) {
      throw new BadRequestException('تم إعداد مسير هذا الشهر مسبقاً');
    }

    // بداية الخدمة: فروع تأمين تتغير بسنواتها (مكافأة الوافد في البحرين)،
    // وأول يوم يُصرف عنه
    const startDates = new Map(
      (
        await this.dataSource.getRepository(Contract).find({
          where: {
            employeeId: In(candidates.map((e) => e.id).concat(NO_ID)),
            tenantId,
          },
          select: { id: true, employeeId: true, startDate: true },
        })
      ).map((c) => [c.employeeId, new Date(c.startDate)]),
    );

    // أيام الشهر التي كان فيها موظفاً: من التحق بعده أو انتهت خدمته قبله لا يدخله
    const windows = new Map<string, PayWindow>();
    for (const emp of candidates) {
      const start = startDates.get(emp.id);
      const window = payWindow(
        year,
        month,
        start ? dayKeyOf(start) : null,
        emp.terminationDate ? dayKeyOf(emp.terminationDate) : null,
      );
      if (window) windows.set(emp.id, window);
    }
    const employees = candidates.filter((e) => windows.has(e.id));

    if (employees.length === 0) {
      throw new BadRequestException('لا يوجد موظفون نشطون لتوليد المسير');
    }

    const employeeIds = employees.map((e) => e.id);

    // مستحقات الشهر التي لم تُصرف مع مسير، وما فاته مسير شهره فرُحّل لهذا
    const unpaidYet = {
      tenantId,
      employeeId: In(employeeIds),
      paidPayrollId: IsNull(),
      carriedTo: IsNull(),
    };
    const carriedHere = {
      tenantId,
      employeeId: In(employeeIds),
      payoutMethod: PayoutMethod.PAYROLL,
      isDisbursed: false,
      paidPayrollId: IsNull(),
      carriedTo: LessThanOrEqual(dayOf(monthLastDay)),
    };

    // ================= Batch Queries — لا استعلامات داخل الـ Loop =================
    const [
      salaries,
      bonuses,
      settlements,
      eosRecords,
      activeDeductions,
      activeLoans,
      advances,
      unpaidLeaves,
      collections,
    ] = await Promise.all([
      this.dataSource
        .getRepository(Salary)
        .find({ where: { employeeId: In(employeeIds), tenantId } }),

      // ✅ نجلب المكافآت المعتمدة فقط (المكافآت المعلقة/المرفوضة لا تُصرف)
      this.dataSource.getRepository(Bonus).find({
        where: [
          {
            ...unpaidYet,
            status: BonusStatus.APPROVED,
            payoutDate: Between(monthStart, monthEnd),
          },
          { ...carriedHere, status: BonusStatus.APPROVED },
        ],
        order: { payoutDate: 'ASC' },
      }),

      this.dataSource.getRepository(Settlement).find({
        where: [
          { ...unpaidYet, settlementDate: Between(monthStart, monthEnd) },
          carriedHere,
        ],
        order: { settlementDate: 'ASC' },
      }),

      this.dataSource.getRepository(EndOfService).find({
        where: [
          { ...unpaidYet, payoutDate: Between(monthStart, monthEnd) },
          carriedHere,
        ],
      }),

      // النشطة فقط (المعلّق والملغي لا يُخصم)، ومعها ما حُصّل مباشرة هذا
      // الشهر: يظهر ملاحظةً بلا خصم
      this.dataSource.getRepository(Deduction).find({
        where: [
          {
            tenantId,
            employeeId: In(employeeIds),
            status: DeductionStatus.ACTIVE,
            startDate: LessThanOrEqual(monthEnd),
          },
          {
            tenantId,
            employeeId: In(employeeIds),
            payoutMethod: PayoutMethod.DIRECT,
            status: DeductionStatus.COMPLETED,
            startDate: Between(monthStart, monthEnd),
          },
        ],
      }),

      // الأقدم أولاً: به يُوزَّع حد الخصم الشهري
      this.dataSource.getRepository(Loan).find({
        where: {
          tenantId,
          employeeId: In(employeeIds),
          status: LoanStatus.APPROVED,
          repaymentMethod: PayoutMethod.PAYROLL,
          startDate: LessThanOrEqual(monthEnd),
        },
        order: { startDate: 'ASC', createdAt: 'ASC' },
      }),

      // سلف هذا الشهر، وما رُحّل باقيه من مسير سابق لم يتسع له حد الخصم
      this.dataSource.getRepository(Advance).find({
        where: [
          {
            tenantId,
            employeeId: In(employeeIds),
            status: AdvanceStatus.APPROVED,
            repaymentMethod: PayoutMethod.PAYROLL,
            carriedTo: IsNull(),
            repaymentDate: Between(monthStart, monthEnd),
          },
          {
            tenantId,
            employeeId: In(employeeIds),
            status: AdvanceStatus.APPROVED,
            repaymentMethod: PayoutMethod.PAYROLL,
            carriedTo: LessThanOrEqual(dayOf(monthLastDay)),
          },
        ],
        order: { repaymentDate: 'ASC', createdAt: 'ASC' },
      }),

      // أي إجازة معتمدة تتداخل مع الشهر: ما لا يُدفع منها من خطة أجرها
      // (بدون راتب كلها، والمرضية بشرائحها…) — الفلترة باليوم أدناه
      this.dataSource.getRepository(LeaveRequest).find({
        relations: { leaveType: true },
        where: {
          tenantId,
          employeeId: In(employeeIds),
          status: LeaveStatus.APPROVED,
          startDate: LessThanOrEqual(monthEnd),
          endDate: MoreThanOrEqual(monthStart),
        },
      }),

      // ما دفعه الموظف مباشرة من قروضه وسلفه هذا الشهر: ملاحظة بلا خصم
      this.dataSource.getRepository(EmployeeDebtPayment).find({
        where: {
          tenantId,
          employeeId: In(employeeIds),
          cancelledAt: IsNull(),
          paidOn: Between(dayOf(monthFirstDay), dayOf(monthLastDay)),
        },
        order: { paidOn: 'ASC' },
      }),
    ]);

    // ما مضى من سنة كل موظف الضريبية: مسيرات أشهرها السابقة
    const taxYear = hrPolicy.incomeTaxEnabled
      ? await this.taxYearToDate(tenantId, employeeIds, month, year, salaries)
      : new Map<string, TaxYearToDate>();

    const { policy, overtimeRules, figures } = await this.attendanceFigures(
      tenantId,
      employeeIds,
      month,
      year,
    );

    // ================= تجميع كل شيء في Maps بمفتاح employeeId =================
    const salaryMap = new Map(salaries.map((s) => [s.employeeId, s]));

    // فترات الراتب من سجله: كل يوم في الشهر براتبه الساري فيه، لا الراتب الحالي
    const periodsOf = new Map<string, PayPeriod[]>();
    for (const change of await this.dataSource
      .getRepository(SalaryChange)
      .find({
        where: { tenantId, employeeId: In(employeeIds) },
        order: { effectiveFrom: 'ASC' },
      })) {
      const list = periodsOf.get(change.employeeId) ?? [];
      list.push({
        from: list.length === 0 ? '0001-01-01' : dayKeyOf(change.effectiveFrom),
        amounts: change,
      });
      periodsOf.set(change.employeeId, list);
    }

    // المصروف مباشرة (فعلاً أو مجدولاً بتاريخه) يظهر في القسيمة ثم يُخصم من
    // صافيها: لا يُصرف مرتين — ومعه ملاحظة بمتى وكيف
    const notes = new Map<string, string[]>();
    const note = (employeeId: string, text: string) =>
      notes.set(employeeId, [...(notes.get(employeeId) ?? []), text]);

    // كل مستحق وخصم بعينه: للعرض، وبه يُعلَّم مصروفاً عند تأكيد الصرف
    const payLines = new Map<string, PayrollPayLine[]>();
    const addLine = (employeeId: string, line: PayrollPayLine) =>
      payLines.set(employeeId, [
        ...(payLines.get(employeeId) ?? []),
        { ...line, amount: roundMoney(line.amount) },
      ]);

    for (const paid of collections) {
      note(
        paid.employeeId,
        `${paid.kind === 'loan' ? 'قرض' : 'سلفة'}: دفع ${new Decimal(paid.amount).toFixed(2)} مباشرة ${dayOf(paid.paidOn)} (${PAYOUT_PAYMENT_LABEL[paid.paymentMethod] ?? 'نقداً'})`,
      );
    }

    const bonusTotals = new Totals();
    const prepaidBonusTotals = new Totals();
    for (const b of bonuses) {
      bonusTotals.add(b.employeeId, b.amount);
      const direct = b.isDisbursed || isDirect(b);
      addLine(b.employeeId, {
        kind: 'bonus',
        id: b.id,
        label: bonusLabel(b),
        ...(b.type ? { type: b.type } : {}),
        amount: b.amount,
        date: dayOf(b.payoutDate),
        direct,
      });
      if (direct) {
        prepaidBonusTotals.add(b.employeeId, b.amount);
        note(
          b.employeeId,
          directNote('مكافأة', b.amount, b, b.payoutDate, 'صُرفت'),
        );
      }
    }

    const settlementTotals = new Totals();
    const prepaidSettlementTotals = new Totals();
    for (const st of settlements) {
      settlementTotals.add(st.employeeId, st.totalAmount);
      const direct = st.isDisbursed || isDirect(st);
      addLine(st.employeeId, {
        kind: 'settlement',
        id: st.id,
        label: `بدل إجازة (${new Decimal(st.unusedLeaveDays).toDecimalPlaces(2).toString()} يوم)`,
        amount: st.totalAmount,
        date: dayOf(st.settlementDate),
        direct,
      });
      if (direct) {
        prepaidSettlementTotals.add(st.employeeId, st.totalAmount);
        note(
          st.employeeId,
          directNote(
            'بدل إجازة',
            st.totalAmount,
            st,
            st.payoutDate ?? st.settlementDate,
            'صُرف',
          ),
        );
      }
    }

    const eosTotals = new Totals();
    const prepaidEosTotals = new Totals();
    for (const e of eosRecords) {
      eosTotals.add(e.employeeId, e.eosAmount);
      const direct = e.isDisbursed || isDirect(e);
      addLine(e.employeeId, {
        kind: 'eos',
        id: e.id,
        label: 'مكافأة نهاية خدمة',
        amount: e.eosAmount,
        date: dayOf(e.payoutDate),
        direct,
      });
      if (direct) {
        prepaidEosTotals.add(e.employeeId, e.eosAmount);
        note(
          e.employeeId,
          directNote(
            'مكافأة نهاية خدمة',
            e.eosAmount,
            e,
            e.payoutDate,
            'صُرفت',
          ),
        );
      }
    }

    // قسط أُجّل عن هذا الشهر لا يدخله، ويُذكر في القسيمة بسببه
    const deferred = await deferralsOf(
      this.dataSource.manager,
      tenantId,
      employeeIds,
      monthKey,
    );
    for (const row of deferred.values()) {
      note(row.employeeId, deferralNote(row));
    }

    // للعرض في القسيمة فقط — الترقيم الفعلي لـ paidInstallments يحدث
    // حصرياً داخل disbursePayroll
    const deductionRows = new Map<string, Deduction[]>();
    for (const d of activeDeductions) {
      if (isDirect(d)) {
        if (dayOf(d.startDate) >= dayOf(monthFirstDay)) {
          note(
            d.employeeId,
            directNote(
              `خصم «${d.name}»`,
              d.totalAmount,
              d,
              d.startDate,
              'حُصّل',
            ),
          );
        }
      } else if (deductionDue(d).gt(0) && !deferred.has(d.id)) {
        deductionRows.set(d.employeeId, [
          ...(deductionRows.get(d.employeeId) ?? []),
          d,
        ]);
      }
    }

    // ما يُستحق خصمه للقروض ثم السلف: يُوزَّع عليه حد الخصم الشهري لكل موظف
    const debts = new Map<string, DebtDue[]>();
    const owe = (employeeId: string, due: DebtDue) =>
      debts.set(employeeId, [...(debts.get(employeeId) ?? []), due]);
    // مبلغ لم يُسلَّم بعد لا يُسترد من راتب صاحبه
    const dueNow = (debt: Loan | Advance) =>
      isHandedOver(debt) && !deferred.has(debt.id);
    for (const loan of activeLoans.filter(dueNow)) {
      const left = loanOutstanding(loan);
      if (left.lte(0)) continue;
      owe(loan.employeeId, {
        kind: 'loan',
        id: loan.id,
        due: Decimal.min(loan.monthlyInstallment, left),
      });
    }
    for (const advance of advances.filter(dueNow)) {
      owe(advance.employeeId, {
        kind: 'advance',
        id: advance.id,
        due: advanceOutstanding(advance),
      });
    }

    // أيام الإجازات بلا أجر داخل أيام الموظف في الشهر، بنوعها: بدون راتب
    // يوم كامل، ويوم المرضية بثلاثة أرباع الأجر ربع يوم (خطة أجر الطلب)
    type LeaveLineSum = { kind: string; name: string; days: Decimal };
    const unpaidLeaveMap = new Map<string, Map<string, LeaveLineSum>>();
    for (const leave of unpaidLeaves) {
      const window = windows.get(leave.employeeId);
      if (!window) continue;
      const days = unpaidDaysIn(leave.payPlan ?? [], window.from, window.to);
      if (days.lte(0)) continue;
      const lines =
        unpaidLeaveMap.get(leave.employeeId) ?? new Map<string, LeaveLineSum>();
      const key = leave.leaveTypeId ?? leave.type;
      const line = lines.get(key) ?? {
        kind: leave.type,
        name: leave.leaveType?.name ?? LEAVE_TYPE_LABELS_AR[leave.type],
        days: new Decimal(0),
      };
      line.days = line.days.plus(days);
      lines.set(key, line);
      unpaidLeaveMap.set(leave.employeeId, lines);
    }

    // ================= بناء عناصر المسير (بدون أي استعلام إضافي) =================
    const payrollItems: Partial<PayrollItem>[] = [];
    let grandTotal = new Decimal(0);

    for (const emp of employees) {
      const salary = salaryMap.get(emp.id);
      const window = windows.get(emp.id)!;
      // ما يُستحق عن أيامه بفترات راتبه، والراتب الشهري الساري في آخرها
      const pay = monthPay(
        periodsOf.get(emp.id) ??
          (salary ? [{ from: '0001-01-01', amounts: salary }] : []),
        window,
        hrPolicy.dayRateDivisor,
      );
      if (!window.full) {
        note(
          emp.id,
          `يُصرف عن ${window.days} يوم (${window.from} — ${window.to})`,
        );
      }
      const basic = pay.earned.basicSalary;
      const housingAllowance = pay.earned.housingAllowance;
      const transportAllowance = pay.earned.transportAllowance;
      const otherAllowances = pay.earned.otherAllowances;
      const wage = basic
        .plus(housingAllowance)
        .plus(transportAllowance)
        .plus(otherAllowances);
      const monthlyWage = payTotal(pay.monthly);

      const bonusesAmount = bonusTotals.of(emp.id);
      const settlementsAmount = settlementTotals.of(emp.id);
      const eosAmount = eosTotals.of(emp.id);
      const prepaidBonuses = prepaidBonusTotals.of(emp.id);
      const prepaidSettlements = prepaidSettlementTotals.of(emp.id);
      const prepaidEos = prepaidEosTotals.of(emp.id);

      // التأمينات بقانون دولة الشركة ونسب هذا الشهر
      const startDate = startDates.get(emp.id);
      const insurance = insuranceShares(
        hrPolicy,
        {
          nationalityType: emp.nationalityType,
          basicSalary: pay.monthly.basicSalary,
          housingAllowance: pay.monthly.housingAllowance,
          totalSalary: monthlyWage,
          cohort: salary?.insuranceCohort,
          insuranceWage: salary?.insuranceWage,
          month: monthKey,
          serviceYears: startDate
            ? serviceYearsBetween(startDate, monthEnd).toNumber()
            : 0,
          enrolled: salary?.insuranceEnrolled ?? true,
          employeeRate: salary?.insuranceEmployeeRate,
          employerRate: salary?.insuranceEmployerRate,
        },
        decimals,
      );

      const dailyRate = dayRateOf(
        pay.monthly,
        hrPolicy.dayRateWage,
        hrPolicy.dayRateDivisor,
        window.monthDays,
      );
      const leaveLines = [...(unpaidLeaveMap.get(emp.id)?.values() ?? [])].map(
        (line) => ({
          kind: line.kind,
          name: line.name,
          days: line.days.toDecimalPlaces(2).toNumber(),
          amount: roundMoney(dailyRate.times(line.days)),
        }),
      );
      const unpaidLeaveDeduction = leaveLines.reduce(
        (sum, line) => sum.plus(line.amount),
        new Decimal(0),
      );

      // من الحضور: أجر الدقيقة = أجر اليوم ÷ مدة الوردية
      const attendance = figures.get(emp.id);
      const minuteRate =
        attendance && attendance.shiftMinutes > 0
          ? dailyRate.div(attendance.shiftMinutes)
          : new Decimal(0);
      const absenceDays = policy.deductAbsence
        ? (attendance?.absentDays ?? 0)
        : 0;
      // يوم البصمة الواحدة: غياب أو نصف يوم إن قررت الشركة ذلك
      const incompleteDays =
        policy.deductAbsence && attendance?.incompleteCharge
          ? attendance.incompleteDays
          : 0;
      const absenceDeduction = dailyRate.times(
        absenceDays + (incompleteDays ? attendance!.incompleteCharge : 0),
      );
      const lateMinutes = policy.deductLateness
        ? (attendance?.lateMinutes ?? 0)
        : 0;
      // شرائح التأخير تخصم جزءاً من اليوم، والباقي (الانصراف والخروج) بالدقيقة
      const lateDeduction = policy.deductLateness
        ? minuteRate
            .times(attendance?.minuteLateMinutes ?? 0)
            .plus(dailyRate.times(attendance?.lateTierDays ?? 0))
        : new Decimal(0);
      const overtimeMinutes = policy.payOvertime
        ? (attendance?.overtimeMinutes ?? 0)
        : 0;
      // كل نوع (يوم عمل، ليل، راحة، عطلة) بنسبته وأساسه من القانون أو الشركة
      const overtime =
        overtimeRules && attendance && overtimeMinutes > 0
          ? priceOvertime(
              attendance.overtime,
              overtimeRules,
              (base) =>
                attendance.shiftMinutes > 0
                  ? dayRateOf(
                      pay.monthly,
                      base,
                      hrPolicy.dayRateDivisor,
                      window.monthDays,
                    ).div(attendance.shiftMinutes)
                  : new Decimal(0),
              roundMoney,
            )
          : null;
      const overtimeAmount = overtime?.total ?? new Decimal(0);

      // Net Salary = (Basic + Allowances + Overtime + Bonuses/Settlements/EOS)
      //            - (Loans + Advances + Insurance + UnpaidLeave + Absence
      //               + Lateness + OtherDeductions + Prepaid)
      // ملاحظة: bonusesAmount/settlementsAmount يشملان كامل المستحق
      // (مصروف سلفاً + غير مصروف) للشفافية في القسيمة، ثم يُخصم الجزء
      // المصروف سلفاً (prepaid) فوراً من الصافي لمنع ازدواجية الصرف.
      // ⚠️ هذا الاحتساب "لحظة التوليد" فقط — يُصحَّح عند disbursePayroll
      // بما صُرف مباشرة أو سُدِّد بعد المسودة (settlePayrollSources).
      // الضريبة على ما استحقه فعلاً: الغياب والتأخير والإجازة بلا راتب لم تُستحق،
      // ونهاية الخدمة ورصيد الإجازات المصروف معها معفيان، والمباشر خاضع كغيره
      const leavePayTaxable = eosAmount.gt(0)
        ? new Decimal(0)
        : settlementsAmount;
      const earned = wage
        .plus(overtimeAmount)
        .plus(bonusesAmount)
        .plus(leavePayTaxable)
        .minus(unpaidLeaveDeduction)
        .minus(absenceDeduction)
        .minus(lateDeduction);
      const tax = hrPolicy.incomeTaxEnabled
        ? incomeTaxOf(
            hrPolicy.country,
            {
              category: salary?.taxCategory ?? 'main',
              month: monthKey,
              days: taxDaysIn(month, year, startDate, emp.terminationDate),
              taxable: earned,
              insurance: insurance.employee,
              privateInsurance: salary?.taxPrivateInsurance,
              ytd: taxYear.get(emp.id),
              final: eosAmount.gt(0),
            },
            decimals,
          )
        : null;
      const levies = hrPolicy.incomeTaxEnabled
        ? leviesOf(hrPolicy.country, earned, monthKey, decimals)
        : [];
      const leviesDeduction = levies.reduce(
        (sum, levy) => sum.plus(levy.amount),
        new Decimal(0),
      );
      if (tax && tax.tax < 0) {
        note(
          emp.id,
          `رُدّ ${new Decimal(tax.tax).neg().toFixed(2)} زاد خصمه من ${tax.name} خلال السنة`,
        );
      }

      // المتاح من مستحقه بعد كل ما لا يُؤجَّل، من الأرقام كما تُحفظ في القسيمة
      const available = [
        insurance.employee,
        tax?.tax ?? 0,
        leviesDeduction,
        unpaidLeaveDeduction,
        absenceDeduction,
        lateDeduction,
        prepaidBonuses,
        prepaidSettlements,
        prepaidEos,
      ].reduce<Decimal>(
        (left, amount) => left.minus(roundMoney(amount)),
        [
          basic,
          housingAllowance,
          transportAllowance,
          otherAllowances,
          overtimeAmount,
          bonusesAmount,
          settlementsAmount,
          eosAmount,
        ].reduce<Decimal>(
          (sum, amount) => sum.plus(roundMoney(amount)),
          new Decimal(0),
        ),
      );

      // القروض والسلف ثم الخصومات في حدود المتاح: ما لم يتسع له الراتب يُرحَّل
      // ولا يُعدّ مسدَّداً. والأقساط فوق حدها الشهري تُرحَّل أو تُخصم كما اختارت الشركة
      const cap = debtCapOf(
        hrPolicy.debtDeductionOf === 'basic' ? basic : wage,
        hrPolicy.debtDeductionPercent,
        decimals,
      );
      const ownDeductions = deductionRows.get(emp.id) ?? [];
      const taken = allocateMonth(
        {
          debts: debts.get(emp.id) ?? [],
          deductions: ownDeductions.map((d) => ({
            kind: 'deduction' as const,
            id: d.id,
            due: deductionDue(d),
          })),
        },
        { cap, available, excess: hrPolicy.debtExcess },
        decimals,
      );
      const debt = taken.debts;
      const debtLines = debt.lines.map((line): PayrollDebtLine => {
        const loan =
          line.kind === 'loan'
            ? activeLoans.find((l) => l.id === line.id)
            : undefined;
        const advance = advances.find((a) => a.id === line.id);
        const left = loan
          ? loanOutstanding(loan)
          : advance
            ? advanceOutstanding(advance)
            : new Decimal(0);
        return {
          ...line,
          ...(loan
            ? {
                installment: Math.min(
                  loan.paidInstallments + 1,
                  loan.installmentsCount,
                ),
                installments: loan.installmentsCount,
              }
            : {}),
          remaining: roundMoney(left.minus(line.amount)),
        };
      });
      const debtOf = (kind: PayrollDebtLine['kind']) =>
        debt.lines
          .filter((line) => line.kind === kind)
          .reduce((sum, line) => sum.plus(line.amount), new Decimal(0));
      const loanDeduction = debtOf('loan');
      const advanceDeduction = debtOf('advance');
      const otherDeductions = new Decimal(taken.deductions.total);
      for (const line of taken.deductions.lines) {
        const row = ownDeductions.find((d) => d.id === line.id)!;
        addLine(emp.id, {
          kind: 'deduction',
          id: row.id,
          label: row.name,
          ...(row.type ? { type: row.type } : {}),
          amount: line.amount,
          deferred: line.deferred,
          date: dayOf(row.startDate),
          ...(row.installmentsCount > 1
            ? {
                installment: Math.min(
                  row.paidInstallments + 1,
                  row.installmentsCount,
                ),
                installments: row.installmentsCount,
              }
            : {}),
        });
      }
      if (debt.deferred > 0) {
        note(
          emp.id,
          `رُحّل ${debt.deferred.toFixed(2)} من السلف والقروض: ${
            hrPolicy.debtExcess === 'deduct' || available.lt(cap)
              ? 'لا يتسع لها راتب هذا الشهر'
              : `الخصم بلغ حده ${hrPolicy.debtDeductionPercent}% من الراتب`
          }`,
        );
      }
      if (taken.deductions.deferred > 0) {
        note(
          emp.id,
          `رُحّل ${taken.deductions.deferred.toFixed(2)} من الخصومات: لا يتسع لها راتب هذا الشهر`,
        );
      }

      const net = roundMoney(
        Decimal.max(0, available.minus(debt.total).minus(otherDeductions)),
      );

      payrollItems.push({
        employeeId: emp.id,
        basicSalary: roundMoney(basic),
        housingAllowance: roundMoney(housingAllowance),
        transportAllowance: roundMoney(transportAllowance),
        otherAllowances: roundMoney(otherAllowances),
        overtimeAmount: roundMoney(overtimeAmount),
        bonusesAmount: roundMoney(bonusesAmount),
        settlementsAmount: roundMoney(settlementsAmount),
        eosAmount: roundMoney(eosAmount),
        prepaidBonuses: roundMoney(prepaidBonuses),
        prepaidSettlements: roundMoney(prepaidSettlements),
        prepaidEos: roundMoney(prepaidEos),
        prepaidAllowances: 0,
        insuranceBase: insurance.base,
        insuranceDeduction: insurance.employee,
        insuranceEmployer: insurance.employer,
        insuranceLines: insurance.lines,
        incomeTax: tax?.tax ?? 0,
        incomeTaxCalc: tax,
        levyLines: levies.length ? levies : null,
        leviesDeduction: roundMoney(leviesDeduction),
        loanDeduction: roundMoney(loanDeduction),
        advanceDeduction: roundMoney(advanceDeduction),
        deferredDebt: debt.deferred,
        debtOverLimit: taken.overLimit,
        breakdown: debtLines,
        payLines: payLines.get(emp.id) ?? [],
        unpaidLeaveDeduction: roundMoney(unpaidLeaveDeduction),
        leaveLines: leaveLines.length ? leaveLines : null,
        otherDeductions: roundMoney(otherDeductions),
        absenceDays,
        incompleteDays,
        absenceDeduction: roundMoney(absenceDeduction),
        lateMinutes,
        lateDeduction: roundMoney(lateDeduction),
        overtimeMinutes,
        overtimeLines: overtime?.lines.length ? overtime.lines : null,
        attendanceDays: attendance?.days.length ? attendance.days : null,
        paidFrom: window.from,
        paidTo: window.to,
        paidDays: window.days,
        salaryPieces: pay.pieces.length > 1 || !window.full ? pay.pieces : null,
        netSalary: net,
        notes: notes.get(emp.id)?.join('\n'),
      });

      grandTotal = grandTotal.plus(net);
    }

    // ================= حفظ المسودة فقط =================
    // ⚠️ ممنوع هنا أي تعديل على Loan / Deduction أو أي كيان آخر.
    const queryRunner = this.dataSource.createQueryRunner();
    await queryRunner.connect();
    await queryRunner.startTransaction();

    try {
      // مسيران يُعدّان معاً لا يأخذان الموظف نفسه
      await queryRunner.query(`SELECT pg_advisory_xact_lock(hashtext($1))`, [
        `payroll:${tenantId}:${monthKey}`,
      ]);
      const taken = await this.employeesInMonth(
        queryRunner.manager,
        tenantId,
        month,
        year,
        employeeIds,
      );
      if (taken.size) {
        throw new ConflictException(
          'أُعدّ مسير لبعض هؤلاء الموظفين للتو: أعد المحاولة',
        );
      }
      const payroll = await queryRunner.manager.save(Payroll, {
        scope,
        branchId: scope === 'branch' ? options.branchId : null,
        month,
        year,
        tenantId,
        totalNetSalary: roundMoney(grandTotal),
        paymentDate: new Date(),
        isDisbursed: false,
      });

      await queryRunner.manager.save(
        PayrollItem,
        payrollItems.map((item) => ({ ...item, payrollId: payroll.id })),
      );

      await queryRunner.commitTransaction();
      return payroll;
    } catch (err) {
      await queryRunner.rollbackTransaction();
      throw err;
    } finally {
      await queryRunner.release();
    }
  }

  /**
   * ✅ تأكيد صرف المسير — هنا فقط تحدث كل الآثار الجانبية المالية:
   * - كل مكافأة وبدل إجازة ونهاية خدمة في القسائم تُعلَّم مصروفة مع المسير
   * - أقساط القروض والسلف والخصومات تُسدَّد بما خُصم في القسائم بالضبط
   * - ما تغيّر بعد المسودة يُصحَّح أو يوقف الصرف (settlePayrollSources)
   * - تسجيل بيانات الصرف (isDisbursed / disbursedById / disbursedAt)
   * كل ذلك داخل معاملة ACID واحدة (QueryRunner) مع Rollback كامل عند
   * أي خطأ، وضمان release() دائماً.
   */
  async disbursePayroll(
    payrollId: string,
    tenantId: string,
    userId: string,
  ): Promise<Payroll> {
    const decimals = await moneyDecimalsOf(this.dataSource.manager, tenantId);
    const queryRunner = this.dataSource.createQueryRunner();
    await queryRunner.connect();
    await queryRunner.startTransaction();

    try {
      // 1. قفل المسير وحده ثم جلب عناصره: PostgreSQL يرفض FOR UPDATE على
      // الطرف الاختياري من LEFT JOIN (relations مع lock كانت تُفشل كل صرف)
      const payroll = await queryRunner.manager.findOne(Payroll, {
        where: { id: payrollId, tenantId },
        lock: { mode: 'pessimistic_write' },
      });

      if (!payroll) {
        throw new NotFoundException(
          'المسير غير موجود أو لا ينتمي لهذه المؤسسة',
        );
      }
      await this.assertPayrollWithinScope(queryRunner.manager, payroll);
      if (payroll.isDisbursed) {
        throw new BadRequestException('تم صرف هذا المسير مسبقاً');
      }
      payroll.items = await queryRunner.manager.find(PayrollItem, {
        where: { payrollId: payroll.id },
      });

      // 2. المصادر: ما صُرف يُعلَّم بهذا المسير، والخصومات والديون تُسدَّد
      await settlePayrollSources(queryRunner.manager, payroll, decimals);

      // 3. تسجيل بيانات الصرف
      payroll.isDisbursed = true;
      payroll.disbursedById = userId;
      payroll.disbursedAt = new Date();
      await queryRunner.manager.save(Payroll, payroll);

      await queryRunner.commitTransaction();

      this.events.emit('payroll.disbursed', {
        tenantId,
        actorUserId: userId,
        payrollId: payroll.id,
        month: payroll.month,
        year: payroll.year,
        items: payroll.items.map((item) => ({
          employeeId: item.employeeId,
          netSalary: Number(item.netSalary),
        })),
      });

      // إعادة الجلب مع العلاقات كاملة للفرونت
      const done = await this.payrollRepo.findOneOrFail({
        where: { id: payrollId, tenantId },
        relations: ['items', 'items.employee', 'disbursedBy'],
      });
      await this.nameDeleted([done], tenantId);
      return done;
    } catch (err) {
      await queryRunner.rollbackTransaction();
      if (
        err instanceof NotFoundException ||
        err instanceof BadRequestException
      ) {
        throw err;
      }
      // الرسالة العامة للمستخدم، والسبب الحقيقي في السجل
      this.logger.error(
        `payroll ${payrollId} disbursement failed: ${(err as Error)?.message}`,
        (err as Error)?.stack,
      );
      throw new BadRequestException('حدث خطأ أثناء تأكيد عملية الصرف');
    } finally {
      await queryRunner.release();
    }
  }

  /**
   * حذف مسودة: الإعداد لا يترك أثراً خارج المسير وبنوده، فحذفهما يعيد الشهر كما
   * كان ويسمح بإعداده من جديد. يقفل الصف أولاً فلا يسبق تأكيدَ صرفٍ جارٍ.
   */
  /** من في مسير لهذا الشهر بالفعل (مسودة أو مصروف) */
  private async employeesInMonth(
    manager: EntityManager,
    tenantId: string,
    month: number,
    year: number,
    employeeIds: string[],
  ): Promise<Set<string>> {
    if (employeeIds.length === 0) return new Set();
    const rows = await manager.query<{ employeeId: string }[]>(
      `SELECT DISTINCT i."employee_id" AS "employeeId"
         FROM payroll_items i JOIN payrolls p ON p."id" = i."payroll_id"
        WHERE p."tenant_id" = $1 AND p."month" = $2 AND p."year" = $3
          AND i."employee_id" = ANY($4::uuid[])`,
      [tenantId, month, year, employeeIds],
    );
    return new Set(rows.map((r) => r.employeeId));
  }

  /**
   * المقيَّد بفروع يعمل على مسير كله داخل فروعه (فرعه، أو نهائي لموظفيه)؛ مسير
   * فيه غيرهم كأنه غير موجود للصرف والحذف.
   */
  private async assertPayrollWithinScope(
    manager: EntityManager,
    payroll: Payroll,
  ): Promise<void> {
    const allowed = scopedBranchIds();
    if (!allowed) return;
    const [row] = await manager.query<{ outside: number }[]>(
      `SELECT COUNT(*)::int AS "outside"
         FROM payroll_items i JOIN employees e ON e."id" = i."employee_id"
        WHERE i."payroll_id" = $1
          AND (e."branch_id" IS NULL OR NOT (e."branch_id" = ANY($2::uuid[])))`,
      [payroll.id, allowed],
    );
    if (row?.outside) {
      throw new NotFoundException('المسير غير موجود أو لا ينتمي لهذه المؤسسة');
    }
  }

  /** بنود المسير التي يراها المستخدم (فروعه)، وإجمالي صافيها */
  private visibleItems<T extends Pick<PayrollItem, 'employee' | 'netSalary'>>(
    items: T[],
  ): T[] {
    const allowed = scopedBranchIds();
    if (!allowed) return items;
    return items.filter(
      (item) =>
        !!item.employee?.branchId && allowed.includes(item.employee.branchId),
    );
  }

  async deleteDraft(payrollId: string, tenantId: string): Promise<void> {
    await this.dataSource.transaction(async (manager) => {
      const payroll = await manager.findOne(Payroll, {
        where: { id: payrollId, tenantId },
        lock: { mode: 'pessimistic_write' },
      });
      if (!payroll) {
        throw new NotFoundException(
          'المسير غير موجود أو لا ينتمي لهذه المؤسسة',
        );
      }
      await this.assertPayrollWithinScope(manager, payroll);
      if (payroll.isDisbursed) {
        throw new BadRequestException(
          'لا يُحذف مسير تم صرفه: أثره المالي سُجّل في القروض والخصومات',
        );
      }
      await manager.delete(PayrollItem, { payrollId: payroll.id });
      await manager.delete(Payroll, { id: payroll.id });
    });
  }

  async findAllPayrolls(tenantId: string, year?: number, month?: number) {
    const where: FindOptionsWhere<Payroll> = { tenantId };
    if (year) where.year = year;
    if (month && year) where.month = month;
    const found = await this.payrollRepo.find({
      where,
      relations: ['items', 'items.employee', 'disbursedBy'],
      order: { year: 'DESC', month: 'DESC', generatedAt: 'DESC' },
    });
    await this.nameDeleted(found, tenantId);
    const payrolls = found
      .map((payroll) => this.scoped(payroll))
      .filter((payroll): payroll is Payroll => !!payroll);
    return payrolls.map((payroll) => ({
      ...payroll,
      /** كل ما خُصم من الموظفين: تأمينات وضريبة وقروض وسلف وغياب وتأخير وخصومات */
      totalDeductions: (payroll.items ?? [])
        .reduce(
          (sum, item) =>
            sum
              .plus(item.insuranceDeduction ?? 0)
              .plus(item.incomeTax ?? 0)
              .plus(item.leviesDeduction ?? 0)
              .plus(item.loanDeduction ?? 0)
              .plus(item.advanceDeduction ?? 0)
              .plus(item.unpaidLeaveDeduction ?? 0)
              .plus(item.absenceDeduction ?? 0)
              .plus(item.lateDeduction ?? 0)
              .plus(item.otherDeductions ?? 0),
          new Decimal(0),
        )
        .toFixed(2),
    }));
  }

  async findByMonth(month: number, year: number, tenantId: string) {
    return this.payrollRepo.find({
      where: { month, year, tenantId },
      order: { generatedAt: 'ASC' },
    });
  }

  async findOneWithDetails(id: string, tenantId: string) {
    const payroll = await this.payrollRepo.findOne({
      where: { id, tenantId },
      relations: [
        'items',
        'items.employee',
        'items.employee.department',
        'disbursedBy',
      ],
      order: { items: { netSalary: 'DESC' } },
    });
    if (!payroll) return null;
    await this.nameDeleted([payroll], tenantId);
    return this.scoped(payroll);
  }

  /** بنود موظفين حُذفوا بعد المسير تبقى بأسمائهم */
  private async nameDeleted(
    payrolls: Payroll[],
    tenantId: string,
  ): Promise<void> {
    await attachDeletedEmployees(
      this.dataSource.manager,
      tenantId,
      payrolls.flatMap((payroll) => payroll.items ?? []),
    );
  }

  /**
   * المسير كما يراه المستخدم: المقيَّد بفروع يرى بنود موظفي فروعه وإجماليها، ولا
   * يرى مسيراً ليس فيه أحد منهم.
   */
  private scoped(payroll: Payroll): Payroll | null {
    if (!scopedBranchIds()) return payroll;
    const items = this.visibleItems(payroll.items ?? []);
    if (items.length === 0) return null;
    return Object.assign(payroll, {
      items,
      totalNetSalary: items
        .reduce((sum, i) => sum.plus(i.netSalary ?? 0), new Decimal(0))
        .toNumber(),
    });
  }
}
