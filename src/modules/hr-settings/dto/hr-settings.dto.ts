import {
  IsBoolean,
  IsEnum,
  IsIn,
  IsInt,
  IsNumber,
  IsOptional,
  IsString,
  Max,
  Matches,
  MaxLength,
  Min,
  ValidateIf,
} from 'class-validator';
import { WAGE_BASES, type WageBase } from '../../../common/constants/labor';
import { NationalityType } from '../../employees/entities/employee.entity';
import { DEBT_EXCESS, type DebtExcess } from '../debt-cap.util';
import { TAX_CATEGORIES, type TaxCategory } from '../income-tax.util';
import {
  APPROVAL_MODES,
  type ApprovalMode,
  DAY_RATE_DIVISORS,
  type DayRateDivisor,
  DAY_RATE_WAGES,
  type DayRateWage,
  INSURANCE_MODES,
  type InsuranceMode,
} from '../entities/hr-settings.entity';

export class UpdateHrSettingsDto {
  /** تفعيل خصم التأمينات في المسير (غيابه = يبقى كما هو) */
  @IsOptional()
  @IsBoolean()
  insuranceEnabled?: boolean;

  /** law: نسب قانون دولة الشركة بتواريخها · custom: النسب أدناه */
  @IsOptional()
  @IsIn(INSURANCE_MODES)
  insuranceMode?: InsuranceMode;

  /** أجر الاشتراك في النسب المخصصة (null = أجر الدولة) */
  @IsOptional()
  @ValidateIf((_, value) => value !== null)
  @IsIn(WAGE_BASES)
  insuranceBase?: WageBase | null;

  /** النسب المخصصة: حصة المواطن % */
  @IsOptional()
  @IsNumber({ maxDecimalPlaces: 3 })
  @Min(0)
  @Max(50)
  citizenEmployeeRate?: number;

  /** حصة المنشأة عن المواطن % */
  @IsOptional()
  @IsNumber({ maxDecimalPlaces: 3 })
  @Min(0)
  @Max(50)
  citizenEmployerRate?: number;

  /** حصة الوافد % */
  @IsOptional()
  @IsNumber({ maxDecimalPlaces: 3 })
  @Min(0)
  @Max(50)
  expatEmployeeRate?: number;

  /** حصة المنشأة عن الوافد % */
  @IsOptional()
  @IsNumber({ maxDecimalPlaces: 3 })
  @Min(0)
  @Max(50)
  expatEmployerRate?: number;

  /** أقل وعاء تُحسب عليه التأمينات (null = بلا حد) */
  @IsOptional()
  @ValidateIf((_, value) => value !== null)
  @IsNumber()
  @Min(0)
  insuranceMinBase?: number | null;

  /** أقصى وعاء (null = بلا حد) */
  @IsOptional()
  @ValidateIf((_, value) => value !== null)
  @IsNumber()
  @Min(0)
  insuranceMaxBase?: number | null;

  /** تفعيل خصم ضريبة الدخل في المسير بقانون دولة الشركة (غيابه = يبقى كما هو) */
  @IsOptional()
  @IsBoolean()
  incomeTaxEnabled?: boolean;

  /** أقل قيمة لقرض (null = أقل قرض في دولة الشركة، أو بلا حد) */
  @IsOptional()
  @ValidateIf((_, value) => value !== null)
  @IsNumber({ maxDecimalPlaces: 3 })
  @Min(0)
  minLoanAmount?: number | null;

  /**
   * أقصى خصم شهري للسلف والقروض معاً % من إجمالي الراتب (null = حد قانون دولة
   * الشركة، أو 25% حيث لا حد)
   */
  @IsOptional()
  @ValidateIf((_, value) => value !== null)
  @IsNumber({ maxDecimalPlaces: 2 })
  @Min(1)
  @Max(100)
  debtDeductionPercent?: number | null;

  /**
   * ما زاد من أقساط السلف والقروض على الحد الشهري: `defer` يُرحَّل للشهر التالي
   * (الافتراضي)، أو `deduct` يُخصم كاملاً في حدود المتاح من راتبه مع تنبيه
   */
  @IsOptional()
  @IsIn(DEBT_EXCESS)
  debtExcess?: DebtExcess;

  /** القرض لا يتجاوز مكافأة نهاية الخدمة المستحقة (إلا بصلاحية التجاوز) */
  @IsOptional()
  @IsBoolean()
  loanEosLimit?: boolean;

  /** بعد كم يوم من الالتحاق يقدّم الموظف طلباته (0 = من أول يوم) */
  @IsOptional()
  @IsInt()
  @Min(0)
  @Max(365)
  requestEligibilityDays?: number;

  /** single: قرار واحد يكفي · sequential: المدير ثم صاحب الصلاحية */
  @IsOptional()
  @IsIn(APPROVAL_MODES)
  approvalMode?: ApprovalMode;

  /** كم مستوى من المديرين يسبق صاحب الصلاحية */
  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(5)
  approvalLevels?: number;

  /**
   * مدير القسم يعرض طلبات موظفي قسمه ويعتمدها (قسمه فقط)، ويصله طلب من لا
   * مدير له في الهيكل
   */
  @IsOptional()
  @IsBoolean()
  departmentHeadApproves?: boolean;

  /** أساس أجر اليوم في الغياب والإجازة بلا راتب: basic الأساسي، total الإجمالي */
  @IsOptional()
  @IsIn(DAY_RATE_WAGES)
  dayRateWage?: DayRateWage;

  /**
   * thirty: الأجر الشهري ÷ 30 دائماً · calendar: ÷ أيام الشهر الفعلية. يسري على
   * أجر اليوم وعلى جزء الشهر لمن التحق أو انتهت خدمته خلاله
   */
  @IsOptional()
  @IsIn(DAY_RATE_DIVISORS)
  dayRateDivisor?: DayRateDivisor;

  /** إشعار المدير المباشر وشؤون الموظفين بمن تأخر */
  @IsOptional()
  @IsBoolean()
  notifyLate?: boolean;

  /** كم شهراً يبقى سجل التدقيق */
  @IsOptional()
  @IsInt()
  @Min(3)
  @Max(120)
  auditRetentionMonths?: number;

  /** رقم المنشأة في وزارة الموارد البشرية (الإمارات، حتى 13 رقماً) لملف حماية الأجور */
  @IsOptional()
  @Matches(/^\d{1,13}$/, { message: 'رقم المنشأة أرقام فقط (حتى 13 رقماً)' })
  wpsEmployerId?: string | null;

  /** رمز توجيه بنك المنشأة (9 أرقام) */
  @IsOptional()
  @Matches(/^\d{9}$/, { message: 'رمز توجيه البنك 9 أرقام' })
  wpsRoutingCode?: string | null;

  /** مرجع المنشأة في ملف الرواتب (اختياري، حتى 35 حرفاً) */
  @IsOptional()
  @IsString()
  @MaxLength(35)
  wpsReference?: string | null;
}

/** راتب تُحسب تأميناته وضريبته للعرض قبل حفظه (لا يُحفظ شيء) */
export class InsurancePreviewDto {
  /** مشترك في التأمينات (غيابه = نعم) */
  @IsOptional()
  @IsBoolean()
  insuranceEnrolled?: boolean;

  /** معاملته الضريبية (غيابه = جهة عمله الأصلية) */
  @IsOptional()
  @IsIn(TAX_CATEGORIES)
  taxCategory?: TaxCategory;

  /** ما يدفعه شهرياً في تأمين خاص */
  @IsOptional()
  @ValidateIf((_, value) => value !== null)
  @IsNumber()
  @Min(0)
  taxPrivateInsurance?: number | null;

  @IsEnum(NationalityType)
  nationalityType!: NationalityType;

  @IsNumber()
  @Min(0)
  basicSalary!: number;

  @IsOptional()
  @IsNumber()
  @Min(0)
  housingAllowance?: number;

  /** الإجمالي بكل البدلات */
  @IsNumber()
  @Min(0)
  totalSalary!: number;

  @IsOptional()
  @IsString()
  @MaxLength(20)
  insuranceCohort?: string | null;

  /** أجر الاشتراك المسجّل (null = من الراتب) */
  @IsOptional()
  @ValidateIf((_, value) => value !== null)
  @IsNumber()
  @Min(0)
  insuranceWage?: number | null;

  @IsOptional()
  @ValidateIf((_, value) => value !== null)
  @IsNumber()
  @Min(0)
  @Max(50)
  insuranceEmployeeRate?: number | null;

  @IsOptional()
  @ValidateIf((_, value) => value !== null)
  @IsNumber()
  @Min(0)
  @Max(50)
  insuranceEmployerRate?: number | null;
}
