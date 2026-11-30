// حساب مكافأة نهاية الخدمة (نظام العمل السعودي، المادتان 84 و85): نصف راتب عن
// كل سنة من الخمس الأولى، وراتب كامل عن كل سنة بعدها؛ والاستقالة تنقصها حسب
// المدة. دالة واحدة يستعملها التسجيل الفعلي وسقف القرض.
import Decimal from 'decimal.js';
import { EOSReason } from '../entities/eos.entity';

/**
 * ✅ مدة الخدمة تقويمياً (سنوات كاملة + شهور + أيام) بدل قسمة الأيام على 365،
 * حتى لا يقع الموظف في الشريحة الخطأ (2 أو 5 أو 10 سنين) بفروق السنوات الكبيسة.
 */
export function serviceYearsBetween(startDate: Date, endDate: Date): Decimal {
  let years = endDate.getFullYear() - startDate.getFullYear();
  let months = endDate.getMonth() - startDate.getMonth();
  let days = endDate.getDate() - startDate.getDate();

  if (days < 0) {
    months -= 1;
    // عدد أيام الشهر السابق لشهر تاريخ الانتهاء (يراعي فبراير/الكبيسة)
    days += new Date(endDate.getFullYear(), endDate.getMonth(), 0).getDate();
  }
  if (months < 0) {
    years -= 1;
    months += 12;
  }
  return new Decimal(years)
    .plus(new Decimal(months).dividedBy(12))
    .plus(new Decimal(days).dividedBy(365));
}

export function eosAmountOf(
  serviceYears: Decimal,
  totalSalary: Decimal.Value,
  reason: EOSReason,
): Decimal {
  let amount: Decimal;
  if (serviceYears.lte(5)) {
    amount = serviceYears.times(totalSalary).times(0.5);
  } else {
    const firstFive = new Decimal(5).times(totalSalary).times(0.5);
    amount = firstFive.plus(serviceYears.minus(5).times(totalSalary));
  }
  if (reason !== EOSReason.RESIGNATION) return amount;

  // الاستقالة: لا شيء قبل سنتين، ثلث حتى خمس، ثلثان حتى عشر، ثم كاملة
  if (serviceYears.lt(2)) return new Decimal(0);
  if (serviceYears.lt(5)) return amount.dividedBy(3);
  if (serviceYears.lt(10)) return amount.times(2).dividedBy(3);
  return amount;
}
