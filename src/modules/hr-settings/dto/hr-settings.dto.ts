import {
  IsBoolean,
  IsIn,
  IsInt,
  IsNumber,
  IsOptional,
  Max,
  Min,
  ValidateIf,
} from 'class-validator';
import { APPROVAL_MODES, type ApprovalMode } from '../entities/hr-settings.entity';

export class UpdateHrSettingsDto {
  /** تفعيل خصم التأمينات في المسير (غيابه = يبقى كما هو) */
  @IsOptional()
  @IsBoolean()
  insuranceEnabled?: boolean;

  /** حصة الموظف السعودي % من (الأساسي + بدل السكن) */
  @IsOptional()
  @IsNumber({ maxDecimalPlaces: 2 })
  @Min(0)
  @Max(50)
  saudiEmployeeRate?: number;

  /** حصة المنشأة عن السعودي % */
  @IsOptional()
  @IsNumber({ maxDecimalPlaces: 2 })
  @Min(0)
  @Max(50)
  saudiEmployerRate?: number;

  /** حصة الموظف غير السعودي % */
  @IsOptional()
  @IsNumber({ maxDecimalPlaces: 2 })
  @Min(0)
  @Max(50)
  nonSaudiEmployeeRate?: number;

  /** حصة المنشأة عن غير السعودي % */
  @IsOptional()
  @IsNumber({ maxDecimalPlaces: 2 })
  @Min(0)
  @Max(50)
  nonSaudiEmployerRate?: number;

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

  /** أقصى خصم شهري للسلف والقروض معاً % من إجمالي الراتب */
  @IsOptional()
  @IsNumber({ maxDecimalPlaces: 2 })
  @Min(1)
  @Max(100)
  debtDeductionPercent?: number;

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
}
