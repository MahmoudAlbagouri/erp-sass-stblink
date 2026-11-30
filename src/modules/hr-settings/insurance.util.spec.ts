import { NationalityType } from '../employees/entities/employee.entity';
import type { HrPolicy } from './hr-settings.service';
import { insuranceShares, NO_INSURANCE } from './insurance.util';

const policy = {
  insuranceEnabled: true,
  saudiEmployeeRate: 9.75,
  saudiEmployerRate: 11.75,
  nonSaudiEmployeeRate: 0,
  nonSaudiEmployerRate: 2,
  insuranceMinBase: null,
  insuranceMaxBase: 45000,
} as HrPolicy;

const saudi = {
  nationalityType: NationalityType.SAUDI,
  basicSalary: 8000,
  housingAllowance: 2000,
  enrolled: true,
};

describe('التأمينات من الأساسي وبدل السكن', () => {
  it('السعودي: 9.75% عليه و11.75% على المنشأة', () => {
    expect(insuranceShares(policy, saudi, 2)).toEqual({
      base: 10000,
      employeeRate: 9.75,
      employerRate: 11.75,
      employee: 975,
      employer: 1175,
    });
  });

  it('غير السعودي: لا يُخصم منه، والمنشأة 2%', () => {
    const shares = insuranceShares(
      policy,
      { ...saudi, nationalityType: NationalityType.NON_SAUDI },
      2,
    );
    expect(shares).toMatchObject({ employee: 0, employer: 200 });
  });

  it('خارج الكفالة، وغير المسجّل، والمغلقة: لا تأمينات', () => {
    const outside = NationalityType.OUTSIDE_SPONSORSHIP;
    expect(
      insuranceShares(policy, { ...saudi, nationalityType: outside }, 2),
    ).toBe(NO_INSURANCE);
    expect(insuranceShares(policy, { ...saudi, enrolled: false }, 2)).toBe(
      NO_INSURANCE,
    );
    expect(
      insuranceShares({ ...policy, insuranceEnabled: false }, saudi, 2),
    ).toBe(NO_INSURANCE);
  });

  it('حدّا الوعاء', () => {
    const rich = { ...saudi, basicSalary: 50000 };
    expect(insuranceShares(policy, rich, 2)).toMatchObject({
      base: 45000,
      employee: 4387.5,
    });
    const poor = { ...saudi, basicSalary: 1000, housingAllowance: 0 };
    expect(
      insuranceShares({ ...policy, insuranceMinBase: 1500 }, poor, 2),
    ).toMatchObject({ base: 1500, employee: 146.25 });
  });

  it('نسبة خاصة بالموظف (ولو صفراً) تسبق نسبة جنسيته', () => {
    expect(
      insuranceShares(policy, { ...saudi, employeeRate: 10.25 }, 2).employee,
    ).toBe(1025);
    expect(
      insuranceShares(policy, { ...saudi, employeeRate: 0 }, 2).employee,
    ).toBe(0);
  });

  it('خانات عملة الشركة', () => {
    const odd = { ...saudi, basicSalary: '3333.33', housingAllowance: 0 };
    expect(insuranceShares(policy, odd, 2).employee).toBe(325);
    expect(insuranceShares(policy, odd, 3).employee).toBe(325);
    expect(
      insuranceShares(policy, { ...odd, basicSalary: 1111 }, 3).employee,
    ).toBe(108.323);
  });
});
