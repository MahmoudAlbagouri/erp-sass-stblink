// src/modules/reports/dto/reports.dto.ts
import { Type } from 'class-transformer';
import {
  IsIn,
  IsInt,
  IsOptional,
  IsUUID,
  Matches,
  Max,
  Min,
} from 'class-validator';
import { DATE_ONLY } from '../../inventory/dto/inventory.dto';

const DATE_MESSAGE = 'التاريخ يجب أن يكون بصيغة YYYY-MM-DD';

/** فلاتر التقارير التجارية — كل تقرير يقرأ منها ما يخصه ويتجاهل الباقي */
export class CommerceReportQueryDto {
  /** بداية الفترة (الافتراضي أول الشهر الحالي بتوقيت الشركة) */
  @IsOptional()
  @Matches(DATE_ONLY, { message: DATE_MESSAGE })
  from?: string;

  /** نهاية الفترة (الافتراضي اليوم بتوقيت الشركة) */
  @IsOptional()
  @Matches(DATE_ONLY, { message: DATE_MESSAGE })
  to?: string;

  /** فرع واحد (الافتراضي كل فروعك) */
  @IsOptional()
  @IsUUID()
  branchId?: string;

  /** مخزن واحد */
  @IsOptional()
  @IsUUID()
  warehouseId?: string;

  /** تصنيف أصناف واحد */
  @IsOptional()
  @IsUUID()
  categoryId?: string;

  @IsOptional()
  @IsUUID()
  customerId?: string;

  @IsOptional()
  @IsUUID()
  supplierId?: string;

  /** تجميع تقارير الفترة: يوم بيوم أو شهر بشهر */
  @IsOptional()
  @IsIn(['day', 'month'])
  groupBy?: 'day' | 'month';

  /** عدد الأيام: الراكد (بلا خروج منذ) أو الصلاحية (تنتهي خلال) */
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(3650)
  days?: number;
}
