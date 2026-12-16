// src/modules/tenants/dto/reset-tenant.dto.ts
import { IsNotEmpty, IsString, MaxLength } from 'class-validator';

export class ResetTenantDto {
  /** اسم الشركة كما هو بالضبط: تأكيد أن المقصودة هي هذه الشركة */
  @IsString()
  @IsNotEmpty({ message: 'اكتب اسم الشركة للتأكيد' })
  @MaxLength(200)
  confirmName!: string;

  /** كلمة مرور مالك المنصة نفسه (لا كلمة مرور الشركة) */
  @IsString()
  @IsNotEmpty({ message: 'كلمة المرور مطلوبة' })
  @MaxLength(200)
  password!: string;
}
