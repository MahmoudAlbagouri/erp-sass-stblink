// src/modules/payroll/dto/bank-file.dto.ts
import { Transform } from 'class-transformer';
import { IsBoolean, IsIn, IsOptional } from 'class-validator';
import {
  BANK_FILE_FORMATS,
  type BankFileFormat,
} from '../bank-files/bank-file-formats';

export class BankFileQueryDto {
  /**
   * صيغة الملف: uae_sif حماية الأجور الإماراتي (SIF)، sa_wps حماية الأجور
   * السعودي (مُدد)، csv كشف عام لأي بنك
   */
  @IsIn(BANK_FILE_FORMATS, { message: 'صيغة الملف: uae_sif أو sa_wps أو csv' })
  format!: BankFileFormat;

  /** يصدر الملف بدون من تنقصهم بيانات البنك (يُصرف لهم خارجه) */
  @IsOptional()
  @Transform(
    ({ value }: { value: unknown }) => value === true || value === 'true',
  )
  @IsBoolean()
  skipInvalid?: boolean;
}
