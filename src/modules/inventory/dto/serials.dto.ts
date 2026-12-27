// src/modules/inventory/dto/serials.dto.ts
import { Type } from 'class-transformer';
import {
  ArrayMaxSize,
  ArrayMinSize,
  IsArray,
  IsIn,
  IsOptional,
  IsString,
  IsUUID,
  MaxLength,
} from 'class-validator';
import { PaginationQueryDto } from '../../../common/dto/pagination.dto';
import { SerialStatus } from '../entities/product-serial.entity';

export class SerialQueryDto extends PaginationQueryDto {
  /** الرقم (أو جزء منه)، أو اسم الصنف / كوده */
  @IsOptional()
  @IsString()
  @MaxLength(100)
  search?: string;

  @IsOptional()
  @IsUUID()
  productId?: string;

  @IsOptional()
  @IsUUID()
  warehouseId?: string;

  /** in_stock / sold / supplier_returned */
  @IsOptional()
  @IsIn(Object.values(SerialStatus))
  status?: SerialStatus;
}

/** تسجيل أرقام بضاعة موجودة فعلاً (لا يغيّر الكميات) */
export class RegisterSerialsDto {
  @IsUUID()
  productId!: string;

  @IsUUID()
  warehouseId!: string;

  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(1000)
  @IsString({ each: true })
  @MaxLength(100, { each: true })
  serials!: string[];

  @IsOptional()
  @IsString()
  @MaxLength(300)
  note?: string;
}

/** حالة أرقام قبل البيع أو المرتجع (تنبيه فقط) */
export class CheckSerialsDto {
  @IsUUID()
  productId!: string;

  /** المخزن الذي يُباع منه (اختياري) */
  @IsOptional()
  @IsUUID()
  warehouseId?: string;

  @IsArray()
  @ArrayMaxSize(1000)
  @IsString({ each: true })
  @MaxLength(100, { each: true })
  @Type(() => String)
  serials!: string[];
}
