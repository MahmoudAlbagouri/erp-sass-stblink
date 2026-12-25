import {
  IsString,
  IsNotEmpty,
  IsOptional,
  IsEnum,
  IsIn,
  IsDateString,
  IsUUID,
  IsEmail,
  IsNumber,
  Min,
  ValidateIf,
  ValidateNested,
  IsArray,
  Matches,
  ArrayMaxSize,
  IsBoolean,
  IsInt,
  Max,
  MaxLength,
} from 'class-validator';
import { Type, Transform } from 'class-transformer';
import { NationalityType } from '../entities/employee.entity';
import { ContractType } from '../../contracts/entities/contract.entity';
import {
  TicketType,
  ProbationPeriod,
  MedicalInsuranceType,
} from '../../contracts/entities/contract.entity';
import { PaymentMethodEnum } from '../../../common/enums/salary.enums';
import {
  TAX_CATEGORIES,
  type TaxCategory,
} from '../../hr-settings/income-tax.util';
import { TaxOpeningDto } from '../../salaries/dto/create-salary.dto';
import { EducationDto } from './education.dto';

export class OnboardUserDto {
  @IsString()
  @IsNotEmpty({ message: 'اسم المستخدم مطلوب' })
  username!: string;

  @IsEmail({}, { message: 'بريد إلكتروني غير صالح' })
  email!: string;

  @IsString()
  @IsNotEmpty({ message: 'كلمة المرور مطلوبة' })
  password!: string;

  @IsUUID()
  @IsOptional()
  roleId?: string;

  @IsString()
  @IsOptional()
  roleName?: string;

  @IsArray()
  @IsOptional()
  permissionIds?: string[];
}

export class OnboardContractDto {
  @IsEnum(ContractType)
  @IsNotEmpty()
  contractType!: ContractType;

  @IsDateString()
  @IsNotEmpty()
  startDate!: string;

  @IsDateString()
  @IsOptional()
  endDate?: string;

  @IsNumber()
  @IsOptional()
  annualLeaveDays?: number;

  @IsNumber()
  @IsOptional()
  @Min(1)
  contractDurationMonths?: number;

  @IsEnum(TicketType)
  @IsOptional()
  ticketType?: TicketType;

  @IsEnum(ProbationPeriod)
  @IsOptional()
  probationPeriod?: ProbationPeriod;

  @IsEnum(MedicalInsuranceType)
  @IsOptional()
  medicalInsurance?: MedicalInsuranceType;

  @IsString()
  @IsOptional()
  nationality?: string;

  @IsString()
  @IsOptional()
  notes?: string;

  /** معرّفات ملفات المرفقات (من POST /files/contract) — تحل محل الحالية */
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(10)
  @IsUUID('4', { each: true, message: 'ملف مرفق غير صالح' })
  attachmentFileIds?: string[];
}

export class OnboardSalaryDto {
  @IsNumber()
  @Min(0)
  @IsNotEmpty()
  basicSalary!: number;

  @IsNumber()
  @Min(0)
  @IsOptional()
  housingAllowance?: number;

  @IsNumber()
  @Min(0)
  @IsOptional()
  transportAllowance?: number;

  @IsNumber()
  @Min(0)
  @IsOptional()
  otherAllowances?: number;

  /** خاضع للتأمينات الاجتماعية (الافتراضي نعم) */
  @IsOptional()
  @IsBoolean()
  insuranceEnrolled?: boolean;

  /** نسبة خاصة بالموظف % بدل نسبة جنسيته (null = نسبة جنسيته) */
  @IsOptional()
  @IsNumber({ maxDecimalPlaces: 3 })
  @Min(0)
  @Max(50)
  insuranceEmployeeRate?: number | null;

  @IsOptional()
  @IsNumber({ maxDecimalPlaces: 3 })
  @Min(0)
  @Max(50)
  insuranceEmployerRate?: number | null;

  /** نظامه في تأمينات دولته، مثل new_2024 (null = الافتراضي) */
  @IsOptional()
  @IsString()
  @MaxLength(20)
  insuranceCohort?: string | null;

  /** أجر الاشتراك المسجّل إن اختلف عن راتبه (null = من الراتب) */
  @IsOptional()
  @IsNumber({ maxDecimalPlaces: 3 })
  @Min(0)
  insuranceWage?: number | null;

  /** معاملته الضريبية: main · disabled · secondary · exempt (الافتراضي main) */
  @IsOptional()
  @IsIn(TAX_CATEGORIES, { message: 'المعاملة الضريبية غير معروفة' })
  taxCategory?: TaxCategory;

  /** ما يدفعه شهرياً في تأمين خاص، يُطرح من وعاء الضريبة */
  @IsOptional()
  @ValidateIf((_, value) => value !== null)
  @IsNumber({ maxDecimalPlaces: 3 })
  @Min(0)
  taxPrivateInsurance?: number | null;

  /** ما مضى من سنته الضريبية قبل النظام */
  @IsOptional()
  @ValidateIf((_, value) => value !== null)
  @ValidateNested()
  @Type(() => TaxOpeningDto)
  taxOpening?: TaxOpeningDto | null;

  @IsEnum(PaymentMethodEnum, { message: 'طريقة الدفع غير صالحة' })
  @IsNotEmpty({ message: 'طريقة الدفع مطلوبة' })
  paymentMethod!: PaymentMethodEnum;

  // ✅ إجباري فقط عند الدفع البنكي
  @ValidateIf(
    (o: OnboardSalaryDto) => o.paymentMethod === PaymentMethodEnum.BANK,
  )
  @Transform(({ value }: { value: unknown }) =>
    typeof value === 'string' ? value.replace(/\s+/g, '').toUpperCase() : value,
  )
  @IsString({ message: 'رقم الحساب البنكي غير صالح' })
  @IsNotEmpty({ message: 'رقم الحساب البنكي مطلوب عند الدفع البنكي' })
  @MaxLength(34, { message: 'رقم الحساب البنكي غير صالح' })
  iban?: string;

  /** رمز توجيه بنك الموظف أو وكيله (الإمارات، 9 أرقام) لملف حماية الأجور */
  @IsOptional()
  @Matches(/^\d{9}$/, { message: 'رمز توجيه البنك 9 أرقام' })
  bankRoutingCode?: string | null;
}

export class OnboardEmployeeDto {
  @IsString()
  @IsNotEmpty({ message: 'الاسم الكامل مطلوب' })
  fullName!: string;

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

  @IsString()
  @IsOptional()
  jobTitle?: string;

  /** الفرع الذي يعمل فيه الموظف — يُترك فارغاً للفرع الرئيسي */
  @IsUUID()
  @IsOptional()
  branchId?: string;

  // ✅ department أصبح departmentId
  @IsUUID()
  @IsOptional()
  departmentId?: string;

  @IsUUID()
  @IsOptional()
  shiftId?: string;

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

  @IsEnum(['active', 'inactive', 'terminated'])
  @IsOptional()
  status?: 'active' | 'inactive' | 'terminated';

  @ValidateNested()
  @Type(() => OnboardUserDto)
  @IsOptional()
  user?: OnboardUserDto;

  @ValidateNested()
  @Type(() => OnboardContractDto)
  @IsOptional()
  contract?: OnboardContractDto;

  @ValidateNested()
  @Type(() => OnboardSalaryDto)
  @IsOptional()
  salary?: OnboardSalaryDto;
}
