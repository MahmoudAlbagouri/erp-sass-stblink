// التأمينات الاجتماعية: الحصة نسبة من (الأساسي + بدل السكن) ضمن حدّي الوعاء —
// لا من باقي البدلات ولا من الإضافي والمكافآت.
import Decimal from 'decimal.js';
import { roundMoney } from '../../common/utils/money.util';
import { NationalityType } from '../employees/entities/employee.entity';
import type { HrPolicy } from './hr-settings.service';

export interface InsuranceInput {
  nationalityType?: NationalityType | string | null;
  basicSalary: Decimal.Value;
  housingAllowance: Decimal.Value;
  /** false = غير مسجّل في التأمينات */
  enrolled: boolean;
  /** نسبتان خاصتان بالموظف (فارغة = نسبة جنسيته) */
  employeeRate?: Decimal.Value | null;
  employerRate?: Decimal.Value | null;
}

export interface InsuranceShares {
  /** الوعاء: الأساسي + السكن بعد الحدّين */
  base: number;
  employeeRate: number;
  employerRate: number;
  /** تُخصم من الراتب */
  employee: number;
  /** على المنشأة */
  employer: number;
}

export const NO_INSURANCE: InsuranceShares = {
  base: 0,
  employeeRate: 0,
  employerRate: 0,
  employee: 0,
  employer: 0,
};

export function insuranceShares(
  policy: HrPolicy,
  input: InsuranceInput,
  decimals: number,
): InsuranceShares {
  // خارج الكفالة ليس على تأمينات المنشأة
  if (
    !policy.insuranceEnabled ||
    !input.enrolled ||
    input.nationalityType === NationalityType.OUTSIDE_SPONSORSHIP
  ) {
    return NO_INSURANCE;
  }
  const wage = new Decimal(input.basicSalary || 0).plus(
    input.housingAllowance || 0,
  );
  if (wage.lte(0)) return NO_INSURANCE;

  let base = wage;
  if (policy.insuranceMinBase !== null) {
    base = Decimal.max(base, policy.insuranceMinBase);
  }
  if (policy.insuranceMaxBase !== null) {
    base = Decimal.min(base, policy.insuranceMaxBase);
  }

  const saudi = input.nationalityType === NationalityType.SAUDI;
  const employeeRate = Number(
    input.employeeRate ??
      (saudi ? policy.saudiEmployeeRate : policy.nonSaudiEmployeeRate),
  );
  const employerRate = Number(
    input.employerRate ??
      (saudi ? policy.saudiEmployerRate : policy.nonSaudiEmployerRate),
  );
  return {
    base: roundMoney(base, decimals),
    employeeRate,
    employerRate,
    employee: roundMoney(base.times(employeeRate).div(100), decimals),
    employer: roundMoney(base.times(employerRate).div(100), decimals),
  };
}
