// src/modules/employees/dto/create-employee.dto.ts
import {
  IsBoolean,
  IsString,
  IsNotEmpty,
  IsOptional,
  IsEnum,
  IsDateString,
  IsUUID,
  ValidateIf,
  Matches,
  ValidateNested,
  IsArray,
  IsInt,
  Max,
  MaxLength,
  Min,
} from 'class-validator';
import { NationalityType } from '../entities/employee.entity';
import { EducationDto } from './education.dto';
import { Type } from 'class-transformer';

export class CreateEmployeeDto {
  @IsString()
  @IsNotEmpty({ message: 'الاسم الكامل مطلوب' })
  fullName!: string;

  @IsString()
  @IsOptional()
  employeeCode?: string;

  /**
   * رقم الموظف على جهاز البصمة إن اختلف عن كوده (موظف مسجّل على الجهاز من
   * قبل). فارغ/null = الجهاز يعرفه بكوده.
   */
  @IsOptional()
  @ValidateIf((_, value) => value !== null && value !== '')
  @IsString()
  @MaxLength(20)
  @Matches(/^[A-Za-z0-9]+$/, { message: 'رقم البصمة حروف وأرقام فقط' })
  attendancePin?: string | null;

  /** يسمح له بالبصمة من تطبيق الجوال، داخل نطاق فرعه */
  @IsOptional()
  @IsBoolean()
  mobilePunchEnabled?: boolean;

  @IsEnum(NationalityType)
  @IsNotEmpty({ message: 'نوع الجنسية مطلوب' })
  nationalityType!: NationalityType;

  @ValidateNested({ each: true })
  @Type(() => EducationDto)
  @IsArray()
  @IsOptional()
  educations?: EducationDto[];

  // إلزامه للوافد حسب دولة الشركة (دول الكفالة): تتحقق منه الخدمة
  @IsOptional()
  @IsDateString({}, { message: 'تاريخ انتهاء الإقامة غير صالح' })
  iqamaExpiryDate?: string;

  @IsString()
  @IsOptional()
  // طول رقم الهوية يختلف من دولة لأخرى (السعودية 10، مصر 14…)
  @Matches(/^[0-9]{6,20}$/, {
    message: 'رقم الهوية يجب أن يتكون من 6 إلى 20 رقماً',
  })
  nationalId?: string;

  /** الرقم الشخصي في وزارة الموارد البشرية (الإمارات، حتى 14 رقماً) لملف حماية الأجور */
  @IsOptional()
  @Matches(/^[0-9]{1,14}$/, {
    message: 'الرقم الشخصي في الوزارة أرقام فقط (حتى 14 رقماً)',
  })
  laborPersonId?: string | null;

  /** معرّف ملف صورة الهوية (من POST /files/employee)؛ null لإزالتها */
  @IsOptional()
  @IsUUID('4', { message: 'ملف الهوية غير صالح' })
  nationalIdCardFileId?: string | null;

  /** معرّف ملف صورة الموظف (من POST /files/employee)؛ null لإزالتها */
  @IsOptional()
  @IsUUID('4', { message: 'ملف الصورة غير صالح' })
  photoFileId?: string | null;

  /** المدير المباشر في الهيكل التنظيمي؛ null = قمة الهيكل */
  @IsOptional()
  @IsUUID('all', { message: 'المدير المباشر غير صالح' })
  managerId?: string | null;

  /**
   * بعد كم يوم من التحاقه يقدّم طلبات (إجازة، سلفة، قرض…). null = المدة العامة في
   * إعدادات الموارد البشرية (5 أيام ما لم تُغيَّر).
   */
  @IsOptional()
  @IsInt({ message: 'مهلة الطلبات عدد أيام صحيح' })
  @Min(0)
  @Max(365)
  requestEligibilityDays?: number | null;

  @IsString()
  @IsOptional()
  // دولي E.164 (+9665XXXXXXXX) أو محلي بالأرقام فقط: الطول يختلف من دولة لأخرى
  @Matches(/^\+?[0-9]{7,15}$/, { message: 'رقم الهاتف غير صالح' })
  phone?: string;

  @IsUUID()
  @IsOptional()
  shiftId?: string;

  @IsString()
  @IsOptional()
  jobTitle?: string;

  /** الفرع الذي يعمل فيه الموظف — يُترك فارغاً للفرع الرئيسي */
  @IsUUID()
  @IsOptional()
  branchId?: string;

  // ✅ department أصبح departmentId (UUID) بدل نص حر
  @IsUUID()
  @IsOptional()
  departmentId?: string;

  @IsEnum(['active', 'inactive', 'terminated'])
  @IsOptional()
  status?: 'active' | 'inactive' | 'terminated';

  /** حساب الموظف في النظام. في التعديل: null يفك ربطه */
  @IsString()
  @IsOptional()
  userId?: string | null;
}
