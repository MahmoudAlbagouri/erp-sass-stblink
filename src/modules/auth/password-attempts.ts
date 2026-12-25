// src/modules/auth/password-attempts.ts
// حد المحاولات الخاطئة لكلمة المرور الحالية عند تغييرها من الملف الشخصي: بدونه
// يصير المسار وسيلة لتخمينها لمن معه جلسة مفتوحة (جهاز ترك صاحبه مفتوحاً، أو
// توكن مسروق)، ثم يغيّرها ويُخرج صاحبها. في الذاكرة: الإنتاج عملية واحدة.
import { HttpException, HttpStatus } from '@nestjs/common';

const MAX_FAILURES = 5;
const WINDOW_MS = 15 * 60 * 1000;

export class PasswordAttempts {
  private readonly failures = new Map<
    string,
    { count: number; until: number }
  >();

  /** يرمي 429 لمن استنفد محاولاته حتى تنتهي المدة */
  assertAllowed(userId: string, now = Date.now()): void {
    const entry = this.failures.get(userId);
    if (!entry) return;
    if (entry.until <= now) {
      this.failures.delete(userId);
      return;
    }
    if (entry.count >= MAX_FAILURES) {
      const minutes = Math.ceil((entry.until - now) / 60_000);
      throw new HttpException(
        `محاولات خاطئة كثيرة — حاول بعد ${minutes} دقيقة`,
        HttpStatus.TOO_MANY_REQUESTS,
      );
    }
  }

  /** محاولة خاطئة: المدة تبدأ من أول خطأ */
  fail(userId: string, now = Date.now()): void {
    const entry = this.failures.get(userId);
    if (!entry || entry.until <= now) {
      this.failures.set(userId, { count: 1, until: now + WINDOW_MS });
    } else {
      entry.count += 1;
    }
  }

  /** نجح التحقق: يبدأ العد من جديد */
  clear(userId: string): void {
    this.failures.delete(userId);
  }
}
