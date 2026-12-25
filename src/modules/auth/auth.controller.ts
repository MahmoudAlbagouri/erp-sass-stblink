import {
  Controller,
  Delete,
  Get,
  Post,
  Body,
  HttpCode,
  Req,
  Res,
  UseGuards,
} from '@nestjs/common';
import { ApiHeader, ApiOkResponse, ApiTags } from '@nestjs/swagger';
import type { Request, Response } from 'express';
import { createHash } from 'crypto';
import { apiTag } from '../../config/swagger.config';
import { AuthService, type IssuedTokens } from './auth.service';
import { LoginDto } from './dto/login.dto';
import { RegisterDto } from './dto/register.dto';
import { ForgotPasswordDto } from './dto/forgot-password.dto';
import { ResetPasswordDto } from './dto/reset-password.dto';
import { ChangePasswordDto } from './dto/change-password.dto';
import { AccessSnapshotDto } from './dto/access-snapshot.dto';
import { RefreshTokenGuard } from './guards/refresh-token.guard';
import { JwtAuthGuard } from './guards/jwt-auth.guard';
import {
  CurrentUser,
  type CurrentUserData,
} from '../../common/decorators/current-user.decorator';
import { SkipDisclaimer } from '../../common/decorators/skip-disclaimer.decorator';
import {
  AUTH_TRANSPORT_HEADER,
  AUTH_VERSION_HEADER,
  assertWebRequest,
  clearRefreshCookie,
  sessionOptionsFrom,
  setRefreshCookie,
} from './auth-client';
import { SupportService } from './support.service';

const versionHeader = {
  name: AUTH_VERSION_HEADER,
  required: false,
  description:
    '2 = توكن هوية خفيف والصلاحيات من GET /auth/me. غيابه = التوكن القديم بالصلاحيات (لتطبيقات لم تتحدث).',
};
const transportHeader = {
  name: AUTH_TRANSPORT_HEADER,
  required: false,
  description:
    'cookie = توكن التجديد في كوكي HttpOnly لا في جسم الرد (الويب، مع الإصدار 2 فقط).',
};

// ✅ كل راوتات Auth (بما فيها accept-disclaimer و refresh) مستثناة من DisclaimerGuard
@SkipDisclaimer()
@ApiTags(apiTag('AUTH'))
@Controller('auth')
export class AuthController {
  constructor(
    private readonly authService: AuthService,
    private readonly support: SupportService,
  ) {}

  /** تسجيل شركة جديدة مع مديرها (يحدد الدولة والعملة والمنطقة الزمنية) */
  @Post('register')
  @ApiHeader(versionHeader)
  @ApiHeader(transportHeader)
  async register(
    @Body() dto: RegisterDto,
    @Req() request: Request,
    @Res({ passthrough: true }) response: Response,
  ) {
    const { userId, message, ...tokens } = await this.authService.register(
      dto,
      sessionOptionsFrom(request),
    );
    return { message, userId, ...deliver(tokens, request, response) };
  }

  /** إعدادات تطبيق الجوال قبل الدخول: أقل إصدار يقبله السيرفر */
  @Get('app-config')
  appConfig() {
    return { minMobileVersion: process.env.MOBILE_MIN_VERSION ?? '1.0.0' };
  }

  /** تسجيل الدخول بالبريد وكلمة المرور */
  @Post('login')
  @ApiHeader(versionHeader)
  @ApiHeader(transportHeader)
  async login(
    @Body() dto: LoginDto,
    @Req() request: Request,
    @Res({ passthrough: true }) response: Response,
  ) {
    const { userId, ...tokens } = await this.authService.login(
      dto,
      sessionOptionsFrom(request),
    );
    return { userId, ...deliver(tokens, request, response) };
  }

  /**
   * تجديد الجلسة بتوكن التجديد (والجلسة لم تُلغَ): من الترويسة، أو من الكوكي
   * مع X-Requested-With: stb-web ومن مصدر في WEB_ORIGINS.
   *
   * ترويسات الدخول هنا تُرقّي جلسة قديمة بلا دخول جديد: X-Auth-Version: 2 ←
   * توكن خفيف، ومعها X-Auth-Transport: cookie (من صفحة الويب) ← كوكي HttpOnly.
   */
  @UseGuards(RefreshTokenGuard)
  @Post('refresh')
  @ApiHeader(versionHeader)
  @ApiHeader(transportHeader)
  async refreshTokens(
    @CurrentUser() user: CurrentUserData,
    @Req() request: Request,
    @Res({ passthrough: true }) response: Response,
  ) {
    const upgrade = sessionOptionsFrom(request);
    // نقل توكن التجديد إلى كوكي يُطلب من صفحة الويب وحدها
    if (upgrade.cookieRefresh) assertWebRequest(request);
    return deliver(
      await this.authService.refreshTokens(user.id, user.sessionId, upgrade),
      request,
      response,
    );
  }

  /** تسجيل الخروج: يلغي جلسة توكن التجديد على السيرفر (ويمسح كوكيه) */
  @UseGuards(RefreshTokenGuard)
  @Post('logout')
  @HttpCode(204)
  async logout(
    @CurrentUser() user: CurrentUserData,
    @Req() request: Request,
    @Res({ passthrough: true }) response: Response,
  ) {
    await this.authService.logout(user.id, user.sessionId);
    if (user.refreshViaCookie) clearRefreshCookie(request, response);
  }

  /**
   * لقطة الوصول: هوية المستخدم وصلاحياته وفروعه وقيود خطته كما يراها السيرفر
   * الآن. الرد بـ ETag؛ If-None-Match مطابق ← 304 بلا جسم.
   */
  @UseGuards(JwtAuthGuard)
  @Get('me')
  @ApiOkResponse({ type: AccessSnapshotDto })
  async me(
    @CurrentUser() user: CurrentUserData,
    @Req() request: Request,
    @Res({ passthrough: true }) response: Response,
  ): Promise<AccessSnapshotDto | undefined> {
    const snapshot = await this.authService.accessSnapshot(user);
    const etag = `"${createHash('sha256')
      .update(JSON.stringify(snapshot))
      .digest('base64url')
      .slice(0, 22)}"`;
    response.setHeader('ETag', etag);
    response.setHeader('Cache-Control', 'private, no-cache');
    if (request.headers['if-none-match'] === etag) {
      response.status(304);
      return undefined;
    }
    return snapshot;
  }

  /** الموافقة على الإقرار وإصدار توكن جديد */
  @UseGuards(JwtAuthGuard)
  @Post('accept-disclaimer')
  async acceptDisclaimer(
    @CurrentUser() user: CurrentUserData,
    @Req() request: Request,
    @Res({ passthrough: true }) response: Response,
  ) {
    const { message, userId, ...tokens } =
      await this.authService.acceptDisclaimer(user);
    return { message, userId, ...deliver(tokens, request, response) };
  }

  /**
   * الخروج من وضع الدعم (مالك النظام داخل شركة): التجديد التالي يعيد توكنه
   * العادي. لجلسة ليست في وضع الدعم: لا شيء.
   */
  @UseGuards(JwtAuthGuard)
  @Delete('support')
  @HttpCode(204)
  exitSupport(@CurrentUser() user: CurrentUserData) {
    return this.support.exit(user);
  }

  /** طلب رابط استعادة كلمة المرور بالبريد */
  @Post('forgot-password')
  forgotPassword(@Body() dto: ForgotPasswordDto) {
    return this.authService.forgotPassword(dto);
  }

  /** تعيين كلمة مرور جديدة برمز الاستعادة */
  @Post('reset-password')
  resetPassword(@Body() dto: ResetPasswordDto) {
    return this.authService.resetPassword(dto);
  }

  /**
   * تغيير كلمة المرور من الملف الشخصي بالحالية: هذا الجهاز يبقى داخلاً وباقي
   * الأجهزة تخرج فوراً. خطأ الحالية ← 400، و5 أخطاء ← 429 لربع ساعة.
   */
  @UseGuards(JwtAuthGuard)
  @Post('change-password')
  @HttpCode(200)
  changePassword(
    @CurrentUser() user: CurrentUserData,
    @Body() dto: ChangePasswordDto,
    @Req() request: Request,
  ) {
    return this.authService.changePassword(user, dto, {
      ip: request.ip,
      userAgent: request.headers['user-agent'],
    });
  }
}

/**
 * توكنات الجلسة للعميل: جلسة الكوكي (الويب) تستلم توكن التجديد في كوكي
 * HttpOnly ولا يظهر في الجسم؛ غيرها تستلمه في الجسم كما كان.
 */
function deliver(
  tokens: IssuedTokens,
  request: Request,
  response: Response,
): { accessToken: string; refreshToken?: string } {
  if (!tokens.cookieRefresh) {
    return {
      accessToken: tokens.accessToken,
      refreshToken: tokens.refreshToken,
    };
  }
  setRefreshCookie(request, response, tokens.refreshToken, tokens.refreshDays);
  return { accessToken: tokens.accessToken };
}
