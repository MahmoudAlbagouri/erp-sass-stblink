// src/modules/authz/access-version.interceptor.ts
// بصمة صلاحيات صاحب الطلب مع كل رد: الواجهة والتطبيق يقارنانها بما عندهما،
// فإن اختلفت (غيّر المدير دوره، أو بدأ تفويض) يعيدان تحميل GET /auth/me فوراً
// بلا انتظار ولا خروج.
import {
  CallHandler,
  ExecutionContext,
  Injectable,
  NestInterceptor,
} from '@nestjs/common';
import type { Response } from 'express';
import type { Observable } from 'rxjs';
import type { CurrentUserData } from '../../common/types/auth.types';

export const ACCESS_VERSION_HEADER = 'X-Access-Version';

@Injectable()
export class AccessVersionInterceptor implements NestInterceptor {
  intercept(context: ExecutionContext, next: CallHandler): Observable<unknown> {
    if (context.getType() === 'http') {
      const http = context.switchToHttp();
      // الـ Guards عملت قبل هذا: request.user جاهز إن كان الطلب بجلسة
      const user = http.getRequest<{ user?: CurrentUserData | false }>().user;
      const version = user ? user.accessVersion : undefined;
      const response = http.getResponse<Response>();
      if (version && !response.headersSent) {
        response.setHeader(ACCESS_VERSION_HEADER, version);
      }
    }
    return next.handle();
  }
}
