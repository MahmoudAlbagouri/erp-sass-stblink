// src/modules/auth/auth.service.ts
import {
  Injectable,
  ForbiddenException,
  ConflictException,
  BadRequestException,
  Logger,
  UnauthorizedException,
} from '@nestjs/common';
import { randomInt } from 'crypto';
import { JwtService } from '@nestjs/jwt';
import { InjectEntityManager } from '@nestjs/typeorm';
import { EntityManager } from 'typeorm';
import * as argon2 from 'argon2';
import { MailerService } from '@nestjs-modules/mailer';
import { UsersService } from '../users/users.service';
import { TenantsService } from '../tenants/tenants.service';
import { Subscription } from '../subscriptions/entities/subscription.entity'; // ✅ استيراد Entity الاشتراك
import { User } from '../users/entities/user.entity';
import { LoginDto } from './dto/login.dto';
import { RegisterDto } from './dto/register.dto';
import { ForgotPasswordDto } from './dto/forgot-password.dto';
import { ResetPasswordDto } from './dto/reset-password.dto';
import { ChangePasswordDto } from './dto/change-password.dto';
import { PasswordAttempts } from './password-attempts';
import { getCountry } from '../../common/constants/countries';
import { isCountryOpen } from '../../common/constants/tax';
import { UserStatus } from '../../common/enums/user.enums';
import { SubscriptionStatus } from '../../common/enums/subscription.enums'; // ✅ استيراد Enum الحالات
import {
  getJwtAccessSecret,
  getJwtRefreshSecret,
  JWT_ACCESS_EXPIRES_IN,
} from '../../config/jwt.config';
import type {
  CurrentUserData,
  JwtPayload,
} from '../../common/types/auth.types';
import {
  extendSession,
  openSession,
  revokeOtherSessions,
  revokeSession,
  revokeUserSessions,
  sessionTokenState,
  sessionTtlDaysOf,
  setSessionSupport,
  upgradeSession,
  type SessionOptions,
} from './auth-sessions';
import { DomainEvents } from '../../common/events/domain-events';
import { AuditService } from '../audit/audit.service';
import { AuthzService } from '../authz/authz.service';
import { SubscriptionManagerService } from '../subscriptions/subscription-manager.service';
import { SupportService } from './support.service';
import type { AccessSnapshotDto } from './dto/access-snapshot.dto';

/** خيارات التوكن من ترويسات الدخول (انظر auth-client) */
type TokenOptions = Pick<SessionOptions, 'tokenVersion' | 'cookieRefresh'>;

/**
 * توكنات جلسة كما تصدرها الخدمة. المتحكم يقرر أين يذهب توكن التجديد: كوكي
 * HttpOnly (cookieRefresh) أو جسم الرد.
 */
export interface IssuedTokens {
  accessToken: string;
  refreshToken: string;
  /** عمر توكن التجديد بالأيام (عمر الكوكي) */
  refreshDays: number;
  cookieRefresh: boolean;
}

@Injectable()
export class AuthService {
  private readonly logger = new Logger(AuthService.name);
  private readonly passwordAttempts = new PasswordAttempts();

  constructor(
    private readonly usersService: UsersService,
    private readonly tenantsService: TenantsService,
    private readonly jwtService: JwtService,
    private readonly mailerService: MailerService,
    @InjectEntityManager() private readonly entityManager: EntityManager,
    private readonly events: DomainEvents,
    private readonly audit: AuditService,
    private readonly authz: AuthzService,
    private readonly support: SupportService,
    private readonly subscriptions: SubscriptionManagerService,
  ) {}

  async register(dto: RegisterDto, options: TokenOptions = {}) {
    const existingUser = await this.usersService.findOneByEmail(dto.email);
    if (existingUser)
      throw new ConflictException('البريد الإلكتروني مستخدم بالفعل');

    if (!isCountryOpen(dto.country)) {
      throw new BadRequestException(
        `التسجيل غير متاح حالياً في ${getCountry(dto.country).nameAr}`,
      );
    }

    let createdUser!: User;

    await this.entityManager.transaction(async (manager: EntityManager) => {
      const tenant = await this.tenantsService.create(
        {
          companyName: String(dto.companyName),
          phone: dto.phone,
          address: dto.address,
          country: dto.country,
          language: 'ar',
        },
        manager,
      );

      const hashedPassword = await argon2.hash(dto.password);
      const admin = manager.create(User, {
        username: dto.username,
        email: dto.email,
        password: hashedPassword,
        tenantId: tenant.id,
        isSuperAdmin: true,
        status: UserStatus.ACTIVE,
      });

      createdUser = await manager.save(admin);
    });

    this.events.emit('tenant.registered', {
      tenantId: createdUser.tenantId!,
      companyName: String(dto.companyName),
      adminEmail: dto.email,
      country: dto.country ?? null,
    });

    return {
      message: 'تم إنشاء الحساب بنجاح',
      userId: createdUser.id,
      ...(await this.getTokens(
        createdUser.id,
        await openSession(this.entityManager, createdUser.id, options),
      )),
    };
  }

  async login(dto: LoginDto, options: TokenOptions = {}) {
    const user = await this.usersService.findOneByEmail(dto.email);

    if (
      !user ||
      !user.password ||
      !(await argon2.verify(user.password, dto.password))
    ) {
      throw new ForbiddenException(
        'البريد الإلكتروني أو كلمة المرور غير صحيحة',
      );
    }

    // ✅ الحسابات الموقوفة/غير النشطة لا يُسمح لها بالدخول
    if (user.status !== UserStatus.ACTIVE) {
      throw new ForbiddenException(
        'حسابك غير نشط. يرجى التواصل مع مدير النظام.',
      );
    }

    // ✅ التحقق الدقيق من حالة الاشتراك وعرض رسالة مخصصة
    if (!user.isSystemAdmin && user.tenantId) {
      try {
        // جلب آخر اشتراك للشركة لمعرفة حالته الدقيقة
        const subRepo = this.entityManager.getRepository(Subscription);
        const subscription = await subRepo.findOne({
          where: { tenantId: user.tenantId },
          order: { created_at: 'DESC' },
        });

        if (!subscription) {
          throw new ForbiddenException(
            'لا يوجد اشتراك مسجل لهذه الشركة. يرجى التواصل مع الإدارة.',
          );
        }

        // منع الدخول بناءً على الحالة المحددة برسائل واضحة
        switch (subscription.status) {
          case SubscriptionStatus.CANCELLED:
            throw new ForbiddenException(
              'عذراً، حساب شركتكم ملغي نهائياً. لا يمكن تسجيل الدخول.',
            );

          case SubscriptionStatus.SUSPENDED:
            throw new ForbiddenException(
              'حساب شركتكم معلق حالياً. يرجى التواصل مع الإدارة لحل المشكلة.',
            );

          case SubscriptionStatus.PENDING:
            throw new ForbiddenException(
              'اشتراك شركتكم قيد المراجعة/الانتظار. يرجى الانتظار حتى يتم التفعيل.',
            );

          case SubscriptionStatus.EXPIRED:
            throw new ForbiddenException(
              'انتهت صلاحية اشتراك شركتكم. يرجى التجديد للمتابعة.',
            );
        }

        // إذا وصلنا هنا، فالحالة إما ACTIVE أو TRIAL، ونسمح بالدخول
      } catch (error) {
        // إعادة رمي الخطأ إذا كان ForbiddenException، وإلا نعتبره خطأ تقني
        if (error instanceof ForbiddenException) {
          throw error;
        }
        throw new ForbiddenException('حدث خطأ أثناء التحقق من حالة الاشتراك.');
      }
    }

    const sessionId = await openSession(this.entityManager, user.id, {
      client: dto.client,
      ...options,
    });
    await this.audit.record({
      tenantId: user.tenantId ?? null,
      userId: user.id,
      action: 'login',
      module: 'auth',
      label: dto.client === 'mobile' ? 'دخول من التطبيق' : 'تسجيل الدخول',
      entityType: 'user',
      entityId: user.id,
      entityName: user.username,
      targets: [`user:${user.id}`],
    });
    return { userId: user.id, ...(await this.getTokens(user.id, sessionId)) };
  }

  /**
   * تجديد الجلسة: التوقيع وحده لا يكفي — الجلسة يجب أن تكون قائمة (لم يخرج
   * صاحبها ولم تتغير كلمة مروره). توكن بلا جلسة (صادر قبلها) يُرفض.
   */
  async refreshTokens(
    userId: string,
    sessionId?: string,
    upgrade: TokenOptions = {},
  ): Promise<IssuedTokens> {
    if (
      !sessionId ||
      !(await extendSession(this.entityManager, sessionId, userId))
    ) {
      throw new UnauthorizedException('انتهت الجلسة — سجّل الدخول من جديد');
    }
    // عميل تحدّث وجلسته من قبل: تُرقّى للتوكن الخفيف (وكوكي التجديد للويب)
    await upgradeSession(this.entityManager, sessionId, userId, upgrade);
    // التجديد يقرأ المستخدم من القاعدة لا من الذاكرة: نقطة تحقق دورية كاملة
    this.authz.invalidateUser(userId);
    return this.getTokens(userId, sessionId);
  }

  /** الخروج: يلغي الجلسة على السيرفر فلا يجدّدها توكنها، ولا يُقبل توكن وصولها */
  async logout(userId: string, sessionId?: string): Promise<void> {
    if (!sessionId) return;
    await revokeSession(this.entityManager, sessionId, userId);
    this.authz.invalidateSession(sessionId);
  }

  // ✅ قبول الإقرار: تحديث الحالة + إصدار Tokens جديدة تحمل isDisclaimerAccepted = true
  async acceptDisclaimer(user: CurrentUserData) {
    const userId = user.id;
    // الشرط isDisclaimerAccepted = false يجعل العملية idempotent:
    // تكرار الطلب لا يُغيّر تاريخ الموافقة الأصلي
    await this.entityManager.update(
      User,
      { id: userId, isDisclaimerAccepted: false },
      { isDisclaimerAccepted: true, disclaimerAcceptedAt: new Date() },
    );
    this.authz.invalidateUser(userId);

    return {
      message: 'تم تسجيل الإقرار بنجاح',
      userId,
      // نفس الجلسة (توكن صادر قبل الجلسات: جلسة جديدة)
      ...(await this.getTokens(
        userId,
        user.sessionId ?? (await openSession(this.entityManager, userId)),
      )),
    };
  }

  async forgotPassword(dto: ForgotPasswordDto) {
    const user = await this.usersService.findOneByEmail(dto.email);
    if (!user) {
      return { message: 'إذا كان البريد مسجلاً، ستصلك تعليمات إعادة التعيين' };
    }

    // ✅ مولّد آمن تشفيرياً (Math.random قابل للتوقع)
    const resetCode = randomInt(100000000000, 1000000000000).toString();
    const hashedCode = await argon2.hash(resetCode);
    const expiresAt = new Date(Date.now() + 15 * 60 * 1000);

    await this.entityManager.update(User, user.id, {
      resetPasswordToken: hashedCode,
      resetPasswordExpires: expiresAt,
    });

    try {
      await this.mailerService.sendMail({
        to: dto.email,
        subject: 'رمز استعادة كلمة المرور - ERP System',
        html: `
          <div dir="rtl" style="font-family: Arial, sans-serif; padding: 20px;">
            <h2 style="color: #333;">استعادة كلمة المرور</h2>
            <p>مرحباً بك،</p>
            <p>لقد طلبت إعادة تعيين كلمة المرور. استخدم الرمز التالي لإتمام العملية:</p>
            <div style="background-color: #f4f4f4; padding: 15px; border-radius: 5px; margin: 20px 0; text-align: center;">
              <h1 style="letter-spacing: 5px; color: #2c3e50; margin: 0;">${resetCode}</h1>
            </div>
            <p style="color: #666; font-size: 14px;">هذا الرمز صالح لمدة 15 دقيقة فقط.</p>
          </div>
        `,
      });
    } catch (error) {
      this.logger.error('Failed to send reset email', error);
    }

    return { message: 'إذا كان البريد مسجلاً، ستصلك تعليمات إعادة التعيين' };
  }

  async resetPassword(dto: ResetPasswordDto) {
    const user = await this.usersService.findOneByEmail(dto.email);
    if (!user || !user.resetPasswordToken || !user.resetPasswordExpires) {
      throw new BadRequestException('رمز التحقق غير صالح أو انتهت صلاحيته');
    }

    if (new Date() > user.resetPasswordExpires) {
      throw new BadRequestException(
        'انتهت صلاحية رمز التحقق، يرجى طلب رمز جديد',
      );
    }

    const inputCode = dto.code.trim();
    let isCodeValid = false;
    try {
      isCodeValid = await argon2.verify(user.resetPasswordToken, inputCode);
    } catch {
      throw new BadRequestException('حدث خطأ أثناء التحقق من الرمز');
    }

    if (!isCodeValid) {
      throw new BadRequestException('رمز التحقق غير صحيح');
    }

    await this.entityManager.transaction(async (manager) => {
      const hashedPassword = await argon2.hash(dto.newPassword);
      await manager.update(User, user.id, {
        password: hashedPassword,
        resetPasswordToken: null,
        resetPasswordExpires: null,
      });
      // من عرف كلمة المرور القديمة (أو سرق جلسة) يخرج من كل الأجهزة
      await revokeUserSessions(manager, user.id);
    });
    this.authz.invalidateUserSessions(user.id);

    return { message: 'تم تغيير كلمة المرور بنجاح' };
  }

  /**
   * تغيير كلمة المرور من الملف الشخصي بالحالية: الجهاز الذي غيّرها يبقى داخلاً،
   * وباقي أجهزته تخرج فوراً (توكن وصولها يُرفض من طلبها التالي). رمز استعادة
   * معلّق يسقط، والتغيير يُسجَّل في التدقيق ويصل صاحبه تنبيه بالبريد.
   */
  async changePassword(
    user: CurrentUserData,
    dto: ChangePasswordDto,
    client: { ip?: string | null; userAgent?: string | null } = {},
  ): Promise<{ message: string; signedOutSessions: number }> {
    // مالك النظام داخل شركة عميل: الحساب الذي يعمل به ليس حسابه
    if (user.supportBy) {
      throw new ForbiddenException(
        'لا يمكن تغيير كلمة المرور في وضع الدعم — اخرج منه أولاً',
      );
    }
    this.passwordAttempts.assertAllowed(user.id);

    const account = await this.entityManager.findOne(User, {
      where: { id: user.id },
      select: { id: true, username: true, email: true, password: true },
    });
    const valid = account?.password
      ? await argon2
          .verify(account.password, dto.currentPassword)
          .catch(() => false)
      : false;
    // 400 لا 401: الجلسة سليمة، والواجهة تفهم 401 انتهاءً لها
    if (!account || !valid) {
      this.passwordAttempts.fail(user.id);
      throw new BadRequestException('كلمة المرور الحالية غير صحيحة');
    }
    this.passwordAttempts.clear(user.id);
    if (dto.newPassword === dto.currentPassword) {
      throw new BadRequestException(
        'كلمة المرور الجديدة هي نفس الحالية — اختر غيرها',
      );
    }

    const hashedPassword = await argon2.hash(dto.newPassword);
    const signedOutSessions = await this.entityManager.transaction(
      async (manager) => {
        await manager.update(User, account.id, {
          password: hashedPassword,
          resetPasswordToken: null,
          resetPasswordExpires: null,
        });
        return revokeOtherSessions(manager, account.id, user.sessionId);
      },
    );
    this.authz.invalidateUserSessions(account.id);

    await this.audit.record({
      tenantId: user.tenantId ?? null,
      userId: account.id,
      action: 'update',
      module: 'auth',
      label: 'تغيير كلمة المرور',
      entityType: 'user',
      entityId: account.id,
      entityName: account.username,
      targets: [`user:${account.id}`],
      ip: client.ip ?? null,
      userAgent: client.userAgent ?? null,
    });
    void this.notifyPasswordChanged(account.email);

    return { message: 'تم تغيير كلمة المرور', signedOutSessions };
  }

  /** تنبيه بالبريد: إن لم يكن هو من غيّرها يعرف فوراً ويستعيد حسابه */
  private async notifyPasswordChanged(email: string): Promise<void> {
    if (process.env.NODE_ENV === 'test') return;
    try {
      await this.mailerService.sendMail({
        to: email,
        subject: 'تم تغيير كلمة المرور - ERP System',
        html: `
          <div dir="rtl" style="font-family: Arial, sans-serif; padding: 20px;">
            <h2 style="color: #333;">تم تغيير كلمة المرور</h2>
            <p>تم تغيير كلمة مرور حسابك الآن، وتم تسجيل الخروج من باقي أجهزتك.</p>
            <p style="color: #b42318;">إن لم تكن أنت من غيّرها، استخدم «نسيت كلمة المرور» في صفحة الدخول فوراً، وأبلغ مدير النظام.</p>
          </div>
        `,
      });
    } catch (error) {
      this.logger.error('Failed to send password-changed email', error);
    }
  }

  /**
   * لقطة الوصول (GET /auth/me): هوية المستخدم وصلاحياته وفروعه وقيود خطته كما
   * يراها السيرفر الآن. الواجهة والتطبيق يبنيان عليها الإظهار والإخفاء، ويعيدان
   * طلبها حين تتغير X-Access-Version. السيرفر يبقى الحاكم في كل طلب.
   */
  async accessSnapshot(user: CurrentUserData): Promise<AccessSnapshotDto> {
    const plan = await this.subscriptions.planAccess(
      user.tenantId,
      user.isSystemAdmin,
    );
    const locale = user.tenantId
      ? await this.tenantsService.findLocaleView(user.tenantId)
      : null;
    const support = user.supportBy
      ? {
          tenantId: user.tenantId,
          companyName: (await this.tenantsService.findOne(user.tenantId))
            .companyName,
        }
      : null;
    return {
      version: user.accessVersion ?? '',
      user: {
        id: user.id,
        tenantId: user.tenantId ?? null,
        employeeId: user.employeeId ?? null,
        isSuperAdmin: user.isSuperAdmin,
        isSystemAdmin: user.isSystemAdmin,
        isDisclaimerAccepted: user.isDisclaimerAccepted === true,
        role: user.role ? { id: user.role.id, name: user.role.name } : null,
      },
      support,
      locale,
      permissions: user.permissions ?? [],
      branchIds: user.branchIds ?? [],
      dataScope: user.dataScope ?? 'all',
      plan,
    };
  }

  /**
   * توكنات الجلسة بشكلها (tokenVersion على الجلسة):
   * - 2: هوية فقط (~0.7KB ثابت). الصلاحيات من GET /auth/me.
   * - 1: نفس الهوية + role بصلاحياته + branchIds، لتطبيقات لم تتحدث بعد. السيرفر
   *   لا يقرأ صلاحياتها في الحالتين (modules/authz).
   * وضع الدعم على الجلسة: توكن الوصول توكن دعم لشركتها.
   */
  private async getTokens(
    userId: string,
    sessionId: string,
  ): Promise<IssuedTokens> {
    const session = await sessionTokenState(this.entityManager, sessionId);
    const access = await this.authz.resolveUser(userId);
    if (!access) {
      throw new ForbiddenException(
        'حسابك غير نشط. يرجى التواصل مع مدير النظام.',
      );
    }
    const thin = session?.tokenVersion === 2;
    // مالك النظام بلا شركة: لا دولة ولا عملة في توكنه
    const locale = access.tenantId
      ? await this.tenantsService.findLocale(access.tenantId)
      : {};

    const identity: JwtPayload = {
      ...locale,
      sub: access.userId,
      tenantId: access.tenantId ?? undefined,
      isSuperAdmin: access.isSuperAdmin,
      isSystemAdmin: access.isSystemAdmin,
      isDisclaimerAccepted: access.isDisclaimerAccepted, // ✅ حالة الإقرار داخل التوكن
      employeeId: access.employeeId ?? undefined,
      sid: sessionId,
    };
    const accessPayload: JwtPayload = thin
      ? { ...identity, ver: 2 }
      : { ...identity, branchIds: [...access.branchIds], role: access.role };
    const refreshPayload: JwtPayload = thin
      ? {
          sub: access.userId,
          tenantId: access.tenantId ?? undefined,
          isSuperAdmin: access.isSuperAdmin,
          isSystemAdmin: access.isSystemAdmin,
          sid: sessionId,
          ver: 2,
        }
      : accessPayload;

    const supportToken =
      thin && session?.supportTenantId
        ? await this.supportAccessToken(
            access,
            sessionId,
            session.supportTenantId,
          )
        : null;

    const [accessToken, refreshToken] = await Promise.all([
      supportToken ??
        this.jwtService.signAsync(accessPayload, {
          secret: getJwtAccessSecret(),
          expiresIn: JWT_ACCESS_EXPIRES_IN,
        }),
      this.jwtService.signAsync(refreshPayload, {
        secret: getJwtRefreshSecret(),
        expiresIn: `${sessionTtlDaysOf(session?.client ?? 'web')}d`,
      }),
    ]);

    return {
      accessToken,
      refreshToken,
      refreshDays: sessionTtlDaysOf(session?.client ?? 'web'),
      cookieRefresh: !!session?.cookieRefresh,
    };
  }

  /**
   * جلسة في وضع الدعم: توكن دعم جديد لنفس الشركة. لم يعد صاحبها مالك نظام، أو
   * حُذفت الشركة: يُرفع وضع الدعم ويعود لتوكنه العادي.
   */
  private async supportAccessToken(
    owner: { userId: string; isSystemAdmin: boolean },
    sessionId: string,
    tenantId: string,
  ): Promise<string | null> {
    const token = owner.isSystemAdmin
      ? await this.support.renew(owner.userId, tenantId, sessionId)
      : null;
    if (!token) {
      await setSessionSupport(this.entityManager, sessionId, null);
      this.authz.invalidateSession(sessionId);
    }
    return token;
  }
}
