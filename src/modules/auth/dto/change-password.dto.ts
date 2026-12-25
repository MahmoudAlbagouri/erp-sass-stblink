// src/modules/auth/dto/change-password.dto.ts
import { IsNotEmpty, IsString, MaxLength, MinLength } from 'class-validator';

export class ChangePasswordDto {
  /**
   * كلمة المرور الحالية: تثبت أن صاحب الحساب هو من يغيّرها، لا من وجد جهازه
   * مفتوحاً. 5 محاولات خاطئة توقف التغيير ربع ساعة.
   */
  @IsString()
  @IsNotEmpty({ message: 'أدخل كلمة المرور الحالية' })
  @MaxLength(128)
  currentPassword!: string;

  /** كلمة المرور الجديدة: 8 أحرف على الأقل، ولا تساوي الحالية */
  @IsString()
  @MinLength(8, { message: 'كلمة المرور الجديدة يجب أن تكون 8 أحرف على الأقل' })
  @MaxLength(128, { message: 'كلمة المرور الجديدة أطول من 128 حرفاً' })
  newPassword!: string;
}
