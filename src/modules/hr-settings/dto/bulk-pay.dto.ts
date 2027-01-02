import { Type } from 'class-transformer';
import {
  ArrayMaxSize,
  ArrayMinSize,
  ArrayUnique,
  IsArray,
  IsBoolean,
  IsIn,
  IsNumber,
  IsOptional,
  IsUUID,
  Max,
  Min,
  ValidateNested,
} from 'class-validator';

/** أقصى موظفين في تسجيل جماعي واحد */
export const BULK_LIMIT = 500;

export const BULK_MODES = ['fixed', 'percent'] as const;
export const BULK_BASES = ['basic', 'total'] as const;

/** من تشملهم المكافأة أو الخصم الجماعي، وكيف يُحسب مبلغ كل واحد */
export class BulkPreviewDto {
  /** موظفون بعينهم؛ ومع فرع أو قسم: من يطابق الكل */
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(BULK_LIMIT, { message: `حتى ${BULK_LIMIT} موظف في المرة` })
  @IsUUID('all', { each: true, message: 'موظف غير صالح' })
  employeeIds?: string[];

  @IsOptional()
  @IsUUID('all', { message: 'الفرع غير صالح' })
  branchId?: string;

  @IsOptional()
  @IsUUID('all', { message: 'القسم غير صالح' })
  departmentId?: string;

  /** كل النشطين الذين يراهم المستخدم (بلا فرع ولا قسم ولا أسماء) */
  @IsOptional()
  @IsBoolean()
  all?: boolean;

  /** fixed مبلغ واحد للجميع · percent نسبة من راتب كل واحد */
  @IsIn(BULK_MODES, { message: 'طريقة الحساب غير صالحة' })
  mode!: (typeof BULK_MODES)[number];

  /** المبلغ، أو النسبة المئوية */
  @IsNumber({}, { message: 'القيمة غير صالحة' })
  @Min(0.01, { message: 'القيمة يجب أن تكون أكبر من صفر' })
  value!: number;

  /** النسبة من ماذا: basic الأساسي · total الإجمالي (الافتراضي) */
  @IsOptional()
  @IsIn(BULK_BASES, { message: 'أساس النسبة غير صالح' })
  percentOf?: (typeof BULK_BASES)[number];
}

export class BulkRowDto {
  @IsUUID('all', { message: 'موظف غير صالح' })
  employeeId!: string;

  @IsNumber({}, { message: 'المبلغ غير صالح' })
  @Min(0.01, { message: 'المبلغ يجب أن يكون أكبر من صفر' })
  @Max(9_999_999_999, { message: 'المبلغ أكبر من المسموح' })
  amount!: number;
}

/** ما اعتمده المستخدم من المعاينة: كل موظف بمبلغه، فيُحفظ ما رآه بالضبط */
export const BULK_ROWS_RULES = () => (target: object, key: string) => {
  IsArray()(target, key);
  ArrayMinSize(1, { message: 'اختر موظفاً واحداً على الأقل' })(target, key);
  ArrayMaxSize(BULK_LIMIT, { message: `حتى ${BULK_LIMIT} موظف في المرة` })(
    target,
    key,
  );
  ArrayUnique((row: BulkRowDto) => row?.employeeId, {
    message: 'موظف مكرر في القائمة',
  })(target, key);
  ValidateNested({ each: true })(target, key);
  Type(() => BulkRowDto)(target, key);
};
