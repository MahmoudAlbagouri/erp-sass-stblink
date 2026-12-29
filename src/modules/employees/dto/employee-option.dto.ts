import type { NationalityType } from '../entities/employee.entity';

/**
 * موظف في قائمة اختيار: ما يميّزه عن غيره فقط. لا جوال ولا هوية ولا راتب —
 * تصل لمن لا يملك «عرض الموظفين». لا تُضف حقلاً حساساً هنا بلا شرط صلاحية.
 */
export class EmployeeOptionDto {
  id!: string;
  fullName!: string;
  employeeCode!: string;
  jobTitle!: string | null;
  status!: 'active' | 'inactive' | 'terminated';
  branchId!: string | null;
  departmentId!: string | null;
  departmentName!: string | null;
  shiftId!: string | null;
  createdAt!: Date;
  /** لنموذج العقد والراتب فقط (قواعد التأمينات)، ويغيب عن غيرهما */
  nationalityType?: NationalityType;
  /** نهاية عقده: لنهاية الخدمة وتسوية الإجازات فقط، ويغيب عن غيرهما */
  contractEndDate?: Date | string | null;
  /** آخر يوم عمل لمن أُنهيت خدمته: للمسير النهائي فقط */
  terminationDate?: string | null;
}
