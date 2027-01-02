// src/modules/zatca/core/amounts.ts
// الهيئة تشترط: ضريبة كل تصنيف = مجموع صافي أسطره × النسبة، مقرّبة مرة واحدة
// (BR-S-09 وBR-CO-17). التقريب لكل سطر قد يختلف عنها بهللات، فنوزّع الفرق هنا.
// كل الحساب بالهللات (أعداد صحيحة) فلا ضجيج فاصلة عائمة.
import Decimal from 'decimal.js';

export interface TaxedLine {
  taxCategory: string;
  taxRate: number;
  subtotal: number;
  taxAmount: number;
  total: number;
}

const cents = (value: number): number =>
  new Decimal(value).mul(100).toDecimalPlaces(0).toNumber();
const money = (value: number): number => new Decimal(value).div(100).toNumber();

/** ضريبة وعاء بالهللات، مقرّبة نصف لأعلى */
export const taxOf = (net: number, rate: number): number =>
  new Decimal(net).mul(rate).div(100).toDecimalPlaces(0).toNumber();

/** صافي مبلغ شامل: أقرب صافٍ يعيد الإجمالي نفسه (وقد يبقى فرق هللة واحدة) */
function netOf(total: number, rate: number): number {
  const net = new Decimal(total)
    .div(new Decimal(rate).div(100).plus(1))
    .toDecimalPlaces(0)
    .toNumber();
  return (
    [net, net - 1, net + 1].find((n) => n + taxOf(n, rate) === total) ?? net
  );
}

/** يوزّع فرقاً بالهللات: هللة لكل سطر من الأكبر قيمة، فلا يتشوّه سطر صغير */
function spread(
  difference: number,
  sizes: number[],
  apply: (index: number, cent: number) => void,
): void {
  const order = sizes
    .map((size, index) => ({ size: Math.abs(size), index }))
    .filter((line) => line.size > 0)
    .sort((a, b) => b.size - a.size || a.index - b.index);
  if (!order.length) return;
  const cent = Math.sign(difference);
  for (let i = 0; i < Math.abs(difference); i++) {
    apply(order[i % order.length].index, cent);
  }
}

/**
 * يضبط ضريبة الأسطر على قاعدة الهيئة.
 * - الأسعار شاملة الضريبة: إجمالي كل سطر (ما دفعه العميل) لا يتغير؛ يتغير توزيعه
 *   بين الصافي والضريبة.
 * - الأسعار قبل الضريبة: الصافي لا يتغير؛ الضريبة والإجمالي يتبعانه.
 */
export function settleTax<T extends TaxedLine>(
  lines: T[],
  pricesIncludeTax: boolean,
): T[] {
  const result = lines.map((line) => ({ ...line }));
  const groups = new Map<string, T[]>();
  for (const line of result) {
    const key = `${line.taxCategory}:${Number(line.taxRate)}`;
    groups.set(key, [...(groups.get(key) ?? []), line]);
  }
  for (const group of groups.values()) {
    const rate = Number(group[0].taxRate);
    if (!rate) continue;
    const net = group.reduce((sum, l) => sum + cents(l.subtotal), 0);
    const sizes = group.map((l) => cents(l.total));
    if (pricesIncludeTax) {
      const total = sizes.reduce((sum, size) => sum + size, 0);
      spread(netOf(total, rate) - net, sizes, (index, cent) => {
        const line = group[index];
        line.subtotal = money(cents(line.subtotal) + cent);
        line.taxAmount = money(cents(line.total) - cents(line.subtotal));
      });
    } else {
      const tax = group.reduce((sum, l) => sum + cents(l.taxAmount), 0);
      spread(taxOf(net, rate) - tax, sizes, (index, cent) => {
        const line = group[index];
        line.taxAmount = money(cents(line.taxAmount) + cent);
        line.total = money(cents(line.subtotal) + cents(line.taxAmount));
      });
    }
  }
  return result;
}

export interface TaxGroup {
  category: string;
  rate: number;
  exemptionCode?: string | null;
  exemptionReason?: string | null;
  taxable: number;
  tax: number;
}

export interface DocumentTotals {
  groups: TaxGroup[];
  net: number;
  tax: number;
  /** شامل الضريبة بقاعدة الهيئة */
  gross: number;
  /** ما طُبع ودُفع فعلاً */
  payable: number;
  /** الفرق بينهما (PayableRoundingAmount) — صفر في الأغلب */
  rounding: number;
}

/** إجماليات المستند كما تحسبها الهيئة من الأسطر */
export function documentTotals(
  lines: (TaxedLine & {
    exemptionCode?: string | null;
    exemptionReason?: string | null;
  })[],
): DocumentTotals {
  const groups = new Map<string, TaxGroup>();
  for (const line of lines) {
    const rate = Number(line.taxRate);
    const key = `${line.taxCategory}:${rate}:${line.exemptionCode ?? ''}`;
    const group = groups.get(key) ?? {
      category: line.taxCategory,
      rate,
      exemptionCode: line.exemptionCode,
      exemptionReason: line.exemptionReason,
      taxable: 0,
      tax: 0,
    };
    group.taxable += cents(line.subtotal);
    groups.set(key, group);
  }
  let net = 0;
  let tax = 0;
  for (const group of groups.values()) {
    group.tax = taxOf(group.taxable, group.rate);
    net += group.taxable;
    tax += group.tax;
    group.taxable = money(group.taxable);
    group.tax = money(group.tax);
  }
  const payable = lines.reduce((sum, l) => sum + cents(l.total), 0);
  return {
    groups: [...groups.values()],
    net: money(net),
    tax: money(tax),
    gross: money(net + tax),
    payable: money(payable),
    rounding: money(payable - net - tax),
  };
}
