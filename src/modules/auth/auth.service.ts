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
  sessionTtlDays,
  revokeSession,
  revokeUserSessions,
} from './auth-sessions';
import { DomainEvents } from '../../common/events/domain-events';
import { AuditService } from '../audit/audit.service';
import { tenantCalendarOf } from '../../common/utils/timezone.util';
import {
  type DelegatedAccess,
  delegatedAccess,
} from '../approvals/delegations.util';

@Injectable()
export class AuthService {
  private readonly logger = new Logger(AuthService.name);

  constructor(
    private readonly usersService: UsersService,
    private readonly tenantsService: TenantsService,
    private readonly jwtService: JwtService,
    private readonly mailerService: MailerService,
    @InjectEntityManager() private readonly entityManager: EntityManager,
    private readonly events: DomainEvents,
    private readonly audit: AuditService,
  ) {}

  async register(dto: RegisterDto) {
    const existingUser = await this.usersService.findOneByEmail(dto.email);
    if (existingUser)
      throw new ConflictException('البريد الإلكتروني مستخدم بالفعل');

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
        await openSession(this.entityManager, createdUser.id),
      )),
    };
  }

  async login(dto: LoginDto) {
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

    const sessionId = await openSession(
      this.entityManager,
      user.id,
      dto.client,
    );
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
  async refreshTokens(userId: string, sessionId?: string) {
    if (
      !sessionId ||
      !(await extendSession(this.entityManager, sessionId, userId))
    ) {
      throw new UnauthorizedException('انتهت الجلسة — سجّل الدخول من جديد');
    }
    const user = await this.usersService.findOne(userId);
    if (!user) throw new ForbiddenException('User not found');
    if (user.status !== UserStatus.ACTIVE) {
      throw new ForbiddenException(
        'حسابك غير نشط. يرجى التواصل مع مدير النظام.',
      );
    }
    return this.getTokens(user.id, sessionId);
  }

  /** الخروج: يلغي الجلسة على السيرفر فلا يجدّدها توكنها بعد الآن */
  async logout(userId: string, sessionId?: string): Promise<void> {
    if (sessionId) await revokeSession(this.entityManager, sessionId, userId);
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

    return { message: 'تم تغيير كلمة المرور بنجاح' };
  }

  private async delegatedAccess(user: User): Promise<DelegatedAccess> {
    if (!user.tenantId || user.isSuperAdmin || user.isSystemAdmin) {
      return { permissions: [], branchIds: [] };
    }
    const { today } = await tenantCalendarOf(
      this.entityManager,
      user.tenantId,
    );
    return delegatedAccess(this.entityManager, user.tenantId, user.id, today);
  }

  private async getTokens(userId: string, sessionId: string) {
    const user = await this.usersService.findOne(userId);
    // مالك النظام بلا شركة: لا دولة ولا عملة في توكنه
    const locale = user.tenantId
      ? await this.tenantsService.findLocale(user.tenantId)
      : {};
    // صلاحيات فُوِّضت له اليوم (بديل عن موظف في إجازة): تدخل مع صلاحيات دوره
    const delegated = await this.delegatedAccess(user);
    const ownPermissions = user.role?.permissions?.map((p) => p.name) ?? [];
    const ownBranches = (user.branches ?? [])
      .filter((b) => !b.deletedAt)
      .map((b) => b.id);
    const jwtPayload: JwtPayload = {
      ...locale,
      sub: user.id,
      tenantId: user.tenantId,
      isSuperAdmin: user.isSuperAdmin,
      isSystemAdmin: user.isSystemAdmin,
      isDisclaimerAccepted: user.isDisclaimerAccepted, // ✅ حالة الإقرار داخل التوكن
      employeeId: user.employee?.id,
      // مدير الشركة لا يُقيَّد بفروع
      branchIds:
        user.isSuperAdmin || !ownBranches.length
          ? []
          : [...new Set([...ownBranches, ...delegated.branchIds])],
      role:
        user.role || delegated.permissions.length
          ? {
              id: user.role?.id ?? 'delegated',
              name: user.role?.name ?? 'بديل',
              permissions: [
                ...new Set([...ownPermissions, ...delegated.permissions]),
              ].map((name) => ({ name })),
            }
          : null,
      sid: sessionId,
    };

    const refreshDays = await sessionTtlDays(this.entityManager, sessionId);
    const [accessToken, refreshToken] = await Promise.all([
      this.jwtService.signAsync(jwtPayload, {
        secret: getJwtAccessSecret(),
        expiresIn: JWT_ACCESS_EXPIRES_IN,
      }),
      this.jwtService.signAsync(jwtPayload, {
        secret: getJwtRefreshSecret(),
        expiresIn: `${refreshDays}d`,
      }),
    ]);

    return { accessToken, refreshToken };
  }
}
