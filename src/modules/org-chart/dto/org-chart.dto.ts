import {
  ArrayMaxSize,
  ArrayNotEmpty,
  IsArray,
  IsBoolean,
  IsOptional,
  IsString,
  IsUUID,
  Matches,
  MaxLength,
  ValidateIf,
} from 'class-validator';

/** نقل موظف أو أكثر تحت مدير */
export class MoveEmployeesDto {
  @IsArray()
  @ArrayNotEmpty({ message: 'اختر من تنقله' })
  @ArrayMaxSize(500)
  @IsUUID('all', { each: true })
  employeeIds!: string[];

  /** المدير الجديد؛ null = قمة الهيكل */
  @ValidateIf((_, value) => value !== null)
  @IsUUID('all', { message: 'المدير غير صالح' })
  managerId!: string | null;
}

/** ترتيب الإخوة تحت مدير واحد */
export class ReorderDto {
  @IsArray()
  @ArrayNotEmpty()
  @ArrayMaxSize(500)
  @IsUUID('all', { each: true })
  employeeIds!: string[];
}

/** تعديل سريع لبطاقة موظف من الشجرة */
export class UpdateOrgEmployeeDto {
  @IsOptional()
  @IsString()
  @MaxLength(100)
  jobTitle?: string;

  @IsOptional()
  @ValidateIf((_, value) => value !== null)
  @IsUUID('all', { message: 'القسم غير صالح' })
  departmentId?: string | null;

  /** المدير المباشر؛ null = قمة الهيكل */
  @IsOptional()
  @ValidateIf((_, value) => value !== null)
  @IsUUID('all', { message: 'المدير غير صالح' })
  managerId?: string | null;

  /** صورة الموظف (من POST /files/employee)؛ null لإزالتها */
  @IsOptional()
  @ValidateIf((_, value) => value !== null)
  @IsUUID('4', { message: 'ملف الصورة غير صالح' })
  photoFileId?: string | null;
}

export class UpdateOrgDepartmentDto {
  /** رئيس القسم؛ null لإزالته */
  @IsOptional()
  @ValidateIf((_, value) => value !== null)
  @IsUUID('all', { message: 'رئيس القسم غير صالح' })
  managerId?: string | null;

  /** لون القسم في الهيكل (#RRGGBB)؛ null = تلقائي */
  @IsOptional()
  @ValidateIf((_, value) => value !== null)
  @Matches(/^#[0-9a-fA-F]{6}$/, { message: 'اللون بصيغة #RRGGBB' })
  color?: string | null;
}

export class AutoAssignDto {
  /** true: يعيد توزيع من له مدير أيضاً (الافتراضي: من بلا مدير فقط) */
  @IsOptional()
  @IsBoolean()
  overwrite?: boolean;
}
