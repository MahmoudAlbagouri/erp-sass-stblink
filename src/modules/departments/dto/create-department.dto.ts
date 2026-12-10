import {
  IsNotEmpty,
  IsOptional,
  IsString,
  Matches,
  MaxLength,
  ValidateIf,
} from 'class-validator';

export class CreateDepartmentDto {
  @IsString()
  @IsNotEmpty({ message: 'اسم القسم مطلوب' })
  @MaxLength(100, { message: 'اسم القسم أطول من 100 حرف' })
  name!: string;

  /**
   * لون القسم في الهيكل التنظيمي (#RRGGBB)؛ null = تلقائي. رئيس القسم لا يُحدَّد
   * هنا: PATCH /org-chart/departments/:id بصلاحية تعديل الهيكل.
   */
  @IsOptional()
  @ValidateIf((_, value) => value !== null)
  @Matches(/^#[0-9a-fA-F]{6}$/, { message: 'اللون بصيغة #RRGGBB' })
  color?: string | null;
}
