// src/common/decorators/data-scope.decorator.ts
// علامات نطاق «فريقه فقط» على المسارات (يقرؤها BranchScopeInterceptor).
import { applyDecorators, SetMetadata } from '@nestjs/common';
import { ApiExtension } from '@nestjs/swagger';

export const COMPANY_WIDE_KEY = 'company_wide';
export const ANY_EMPLOYEE_KEY = 'any_employee';

/**
 * إجراء على مستوى الشركة كلها (المسير، الإعدادات، الأدوار، الهيكل…): ممنوع (403)
 * على من نطاق دوره «فريقه فقط»، لأن نتيجته لا تصح بنظرة فريق.
 */
export const CompanyWide = () =>
  applyDecorators(
    SetMetadata(COMPANY_WIDE_KEY, true),
    ApiExtension('x-company-wide', true),
  );

/**
 * المسار يقبل `employeeId` لموظف خارج فريق صاحب الطلب عن قصد (اختيار بديل في
 * طلب لنفسه مثلاً)، فلا يفحصه الفحص العام. استعمله بحذر.
 */
export const AnyEmployee = () => SetMetadata(ANY_EMPLOYEE_KEY, true);
