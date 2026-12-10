// src/modules/auth/strategies/refresh-token.strategy.ts
import { Injectable } from '@nestjs/common';
import { PassportStrategy } from '@nestjs/passport';
import type { Request } from 'express';
import { ExtractJwt, Strategy } from 'passport-jwt';
import { getJwtRefreshSecret } from '../../../config/jwt.config';
import type { CurrentUserData } from '../../../common/types/auth.types';
import { assertWebRequest, readCookie, REFRESH_COOKIE } from '../auth-client';

/** توكن التجديد: من الترويسة (الجوال)، أو من كوكي HttpOnly (الويب) */
const fromRefreshCookie = (request: Request): string | null =>
  readCookie(request, REFRESH_COOKIE);

@Injectable()
export class RefreshTokenStrategy extends PassportStrategy(
  Strategy,
  'jwt-refresh',
) {
  constructor() {
    super({
      jwtFromRequest: ExtractJwt.fromExtractors([
        ExtractJwt.fromAuthHeaderAsBearerToken(),
        fromRefreshCookie,
      ]),
      secretOrKey: getJwtRefreshSecret(),
      passReqToCallback: true,
    });
  }

  /**
   * request.user لمسارات التجديد والخروج: صاحب التوكن وجلسته. التوقيع وحده لا
   * يكفي — الخدمة تتحقق أن الجلسة لم تُلغَ (انظر auth-sessions). توكن جاء من
   * الكوكي يُقبل من صفحة الويب وحدها (انظر auth-client).
   */
  validate(
    request: Request,
    payload: { sub: string; tenantId?: string; sid?: string },
  ): Partial<CurrentUserData> {
    const refreshViaCookie = !request.headers.authorization;
    if (refreshViaCookie) assertWebRequest(request);
    return {
      id: payload.sub,
      tenantId: payload.tenantId,
      sessionId: payload.sid,
      refreshViaCookie,
    };
  }
}
