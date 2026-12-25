import {
  ArrayMaxSize,
  ArrayMinSize,
  ArrayUnique,
  IsArray,
  IsOptional,
  IsUUID,
} from 'class-validator';

/**
 * نطاق المسير: بلا شيء = الشركة كلها، `branchId` = موظفو فرع، `employeeIds` =
 * مسير نهائي/استثنائي لموظفين بعينهم (تسوية من انتهت خدمته قبل نهاية الشهر).
 * الموظف لا يدخل مسيرين في الشهر نفسه: من في مسير قائم يُستثنى.
 */
export class GeneratePayrollDto {
  /** مسير موظفي هذا الفرع فقط */
  @IsOptional()
  @IsUUID()
  branchId?: string;

  /** مسير نهائي/استثنائي لهؤلاء الموظفين فقط */
  @IsOptional()
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(200)
  @ArrayUnique()
  @IsUUID('all', { each: true })
  employeeIds?: string[];
}
