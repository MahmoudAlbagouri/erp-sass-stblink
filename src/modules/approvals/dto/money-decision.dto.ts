import { IsIn, IsOptional, IsString, MaxLength } from 'class-validator';
import { REJECT_REASONS, type RejectReason } from '../reject-reasons';

/** سبب القرار وملاحظته (للرفض والإلغاء) */
class DecisionReasonDto {
  /** ملاحظة القرار (تظهر في مسار الاعتماد) */
  @IsOptional()
  @IsString()
  @MaxLength(1000)
  notes?: string;

  /** سبب الرفض أو الإلغاء من القائمة (يُهمل مع الاعتماد) */
  @IsOptional()
  @IsIn(REJECT_REASONS, { message: 'السبب غير معروف' })
  reasonCode?: RejectReason;
}

/** قرار في مكافأة: اعتماد، أو رفض (ورفض المعتمدة قبل صرفها إلغاء لها) */
export class DecideBonusDto extends DecisionReasonDto {
  @IsIn(['approved', 'rejected'], { message: 'القرار إما اعتماد أو رفض' })
  status!: 'approved' | 'rejected';
}

/** قرار في خصم: اعتماد، أو إلغاء (رفض المعلّق وإيقاف ما بقي من المعتمد) */
export class DecideDeductionDto extends DecisionReasonDto {
  @IsIn(['active', 'cancelled'], { message: 'القرار إما اعتماد أو إلغاء' })
  status!: 'active' | 'cancelled';
}
