// src/modules/zatca/dto/zatca.dto.ts
import { Type } from 'class-transformer';
import {
  ArrayMaxSize,
  IsArray,
  IsIn,
  IsOptional,
  IsString,
  IsUUID,
  Matches,
  MaxLength,
  ValidateNested,
} from 'class-validator';
import { PaginationQueryDto } from '../../../common/dto/pagination.dto';

const OTP = /^\d{6}$/;
const OTP_MESSAGE = 'رمز التفعيل 6 أرقام من بوابة فاتورة';

export class ConnectZatcaDto {
  /** production = الفعلية، simulation = المحاكاة (تجربة ببيانات المنشأة) */
  @IsIn(['production', 'simulation', 'sandbox'])
  environment!: 'production' | 'simulation' | 'sandbox';

  /** رمز التفعيل من بوابة فاتورة — صالح ساعة واحدة */
  @Matches(OTP, { message: OTP_MESSAGE })
  otp!: string;
}

export class ZatcaDocumentQueryDto extends PaginationQueryDto {
  @IsOptional()
  @IsIn(['pending', 'blocked', 'accepted', 'warning', 'rejected'])
  status?: string;

  /** رقم الفاتورة أو المرتجع */
  @IsOptional()
  @IsString()
  @MaxLength(50)
  search?: string;
}

export class BeginDeviceZatcaDto {
  /** طلب الشهادة الذي أنشأه الجهاز بمفتاحه */
  @IsString()
  @MaxLength(8000)
  csr!: string;

  @Matches(OTP, { message: OTP_MESSAGE })
  otp!: string;
}

export class ZatcaSampleDto {
  @IsUUID()
  uuid!: string;

  @IsString()
  @MaxLength(100)
  hash!: string;

  @IsString()
  @MaxLength(60_000)
  xml!: string;
}

export class ActivateDeviceZatcaDto {
  @IsUUID()
  unitId!: string;

  /** فاتورة وإشعار دائن وإشعار مدين وقّعها الجهاز للاختبار */
  @IsArray()
  @ArrayMaxSize(6)
  @ValidateNested({ each: true })
  @Type(() => ZatcaSampleDto)
  samples!: ZatcaSampleDto[];
}

/**
 * ما وقّعه الجهاز مع البيع أو المرتجع. بلا قيود طول صارمة: مستند لا يصلح
 * يُهمل ويوقّعه السيرفر، ولا يُرفض به بيع وقع.
 */
export class DeviceSignedDocumentDto {
  @IsString()
  unitId!: string;

  @IsString()
  xml!: string;
}
