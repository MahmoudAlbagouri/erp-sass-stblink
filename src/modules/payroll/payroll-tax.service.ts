// كشف ضريبة الرواتب للسنة: ما يُورَّد كل شهر، وتسوية كل موظف (ما عليه فعلاً، وما
// خُصم منه). من قسائم المسيرات المصروفة كما حُسبت وقتها.
import { Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import Decimal from 'decimal.js';
import { Repository } from 'typeorm';
import { scopedEmployeeWhere } from '../branches/branch-scope';
import type { TaxCategory } from '../hr-settings/income-tax.util';
import { PayrollItem } from './entities/payroll-item.entity';

/** أرقام شهر أو مجموع */
export interface TaxFigures {
  taxable: string;
  insurance: string;
  base: string;
  tax: string;
  levies: string;
}

export interface TaxStatementRow extends TaxFigures {
  employeeId: string;
  fullName: string;
  employeeCode: string;
  nationalId: string | null;
  category: TaxCategory;
  /** أيام خدمته المحسوبة في السنة (منها ما قبل النظام) */
  days: number;
  months: ({ month: number } & TaxFigures)[];
  /** ما مضى قبل النظام: وعاؤه وما خُصم فيه */
  openingBase: string;
  openingTax: string;
  /** ضريبة ما تقاضاه فعلاً حتى آخر شهر */
  due: string;
  /** المستحق ناقص المخصوم: موجب عليه، سالب له */
  difference: string;
}

export interface TaxStatement {
  year: number;
  name: string | null;
  levyName: string | null;
  rows: TaxStatementRow[];
  /** ما يُورَّد عن كل شهر */
  months: ({ month: number; employees: number } & TaxFigures)[];
  totals: TaxFigures & { due: string; difference: string };
}

/** تُحسب من أول السنة (لا نسبة واحدة ولا إعفاء) */
const isCumulative = ({ incomeTaxCalc }: PayrollItem): boolean =>
  incomeTaxCalc?.category === 'main' || incomeTaxCalc?.category === 'disabled';

type Sums = Record<keyof TaxFigures, Decimal>;

const zero = (): Sums => ({
  taxable: new Decimal(0),
  insurance: new Decimal(0),
  base: new Decimal(0),
  tax: new Decimal(0),
  levies: new Decimal(0),
});
const plus = (a: Sums, b: Sums): Sums => ({
  taxable: a.taxable.plus(b.taxable),
  insurance: a.insurance.plus(b.insurance),
  base: a.base.plus(b.base),
  tax: a.tax.plus(b.tax),
  levies: a.levies.plus(b.levies),
});
const text = (sums: Sums): TaxFigures => ({
  taxable: sums.taxable.toString(),
  insurance: sums.insurance.toString(),
  base: sums.base.toString(),
  tax: sums.tax.toString(),
  levies: sums.levies.toString(),
});

@Injectable()
export class PayrollTaxService {
  constructor(
    @InjectRepository(PayrollItem)
    private readonly items: Repository<PayrollItem>,
  ) {}

  async statement(tenantId: string, year: number): Promise<TaxStatement> {
    const items = (
      await this.items.find({
        where: {
          payroll: { tenantId, year, isDisbursed: true },
          ...scopedEmployeeWhere(),
        },
        relations: ['payroll', 'employee'],
        withDeleted: true,
      })
    )
      .filter((item) => item.incomeTaxCalc)
      .sort((a, b) => a.payroll.month - b.payroll.month);

    const byEmployee = new Map<string, PayrollItem[]>();
    for (const item of items) {
      const list = byEmployee.get(item.employeeId) ?? [];
      byEmployee.set(item.employeeId, [...list, item]);
    }
    const figures = ({ incomeTaxCalc, ...item }: PayrollItem): Sums => ({
      taxable: new Decimal(incomeTaxCalc!.taxable),
      insurance: new Decimal(incomeTaxCalc!.insurance),
      base: new Decimal(incomeTaxCalc!.base),
      tax: new Decimal(item.incomeTax),
      levies: new Decimal(item.leviesDeduction),
    });

    let dueTotal = new Decimal(0);
    let differenceTotal = new Decimal(0);
    const rows = [...byEmployee.values()].map((list): TaxStatementRow => {
      const { employee, incomeTaxCalc } = list.at(-1)!;
      const sums = list.map(figures).reduce(plus, zero());
      // المجمّعة تُسوّى بآخر شهر لها؛ وشهر بجهة غير أصلية أو معفى: خصمه هو المستحق
      const ytd = list.filter((item) => isCumulative(item));
      const last = ytd.at(-1)?.incomeTaxCalc;
      const own = ytd.map(figures).reduce(plus, zero());
      const others = list.filter((item) => !isCumulative(item));
      // ما قبل النظام كما دخل في آخر حساب: تغييره بعده يظهر مع المسير التالي
      const openingBase = new Decimal(last?.ytdBase ?? 0).minus(own.base);
      const openingTax = new Decimal(last?.withheldBefore ?? 0)
        .plus(ytd.at(-1)?.incomeTax ?? 0)
        .minus(own.tax);
      const due = others
        .reduce((sum, item) => sum.plus(item.incomeTax), new Decimal(0))
        .plus(last?.dueToDate ?? 0);
      const difference = due.minus(sums.tax).minus(openingTax);
      dueTotal = dueTotal.plus(due);
      differenceTotal = differenceTotal.plus(difference);
      return {
        employeeId: employee.id,
        fullName: employee.fullName,
        employeeCode: employee.employeeCode,
        nationalId: employee.nationalId ?? null,
        category: incomeTaxCalc!.category,
        days: others.reduce(
          (sum, item) => sum + item.incomeTaxCalc!.days,
          last?.ytdDays ?? 0,
        ),
        months: list.map((item) => ({
          month: item.payroll.month,
          ...text(figures(item)),
        })),
        openingBase: openingBase.toString(),
        openingTax: openingTax.toString(),
        ...text(sums),
        due: due.toString(),
        difference: difference.toString(),
      };
    });

    const months = [...new Set(items.map((i) => i.payroll.month))].map(
      (month) => {
        const list = items.filter((i) => i.payroll.month === month);
        return {
          month,
          employees: list.length,
          ...text(list.map(figures).reduce(plus, zero())),
        };
      },
    );
    const levyNames = new Set(
      items.flatMap((i) => i.levyLines?.map((l) => l.name) ?? []),
    );
    return {
      year,
      name: items.at(-1)?.incomeTaxCalc?.name ?? null,
      levyName: levyNames.size ? [...levyNames].join('، ') : null,
      rows: rows.sort((a, b) => a.fullName.localeCompare(b.fullName, 'ar')),
      months,
      totals: {
        ...text(items.map(figures).reduce(plus, zero())),
        due: dueTotal.toString(),
        difference: differenceTotal.toString(),
      },
    };
  }
}
