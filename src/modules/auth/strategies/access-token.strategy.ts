// src/modules/auth/strategies/access-token.strategy.ts
import { Injectable } from '@nestjs/common';
import { PassportStrategy } from '@nestjs/passport';
import { ExtractJwt, Strategy } from 'passport-jwt';
import { getJwtAccessSecret } from '../../../config/jwt.config';
import type {
  CurrentUserData,
  JwtPayload,
} from '../../../common/types/auth.types';
import { AuthzService } from '../../authz/authz.service';

@Injectable()
export class AccessTokenStrategy extends PassportStrategy(Strategy, 'jwt') {
  constructor(private readonly authz: AuthzService) {
    super({
      jwtFromRequest: ExtractJwt.fromAuthHeaderAsBearerToken(),
      secretOrKey: getJwtAccessSecret(),
    });
  }

  /**
   * التوكن يثبت الهوية والجلسة؛ الصلاحيات والفروع والحالة يحسبها السيرفر الآن
   * (modules/authz) — حتى لتوكن قديم يحملها. null = 401: جلسة ملغاة، أو حساب
   * أُوقف أو حُذف، أو وضع دعم انتهى.
   */
  validate(payload: JwtPayload): Promise<CurrentUserData | null> {
    return this.authz.authenticate(payload);
  }
}
