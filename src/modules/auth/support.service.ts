// src/modules/auth/support.service.ts
import { Injectable } from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import { InjectEntityManager, InjectRepository } from '@nestjs/typeorm';
import { EntityManager, MoreThan, Repository } from 'typeorm';
import type {
  CurrentUserData,
  JwtPayload,
} from '../../common/types/auth.types';
import { AuthzService } from '../authz/authz.service';
import { sessionTokenState, setSessionSupport } from './auth-sessions';
import {
  getJwtAccessSecret,
  JWT_ACCESS_EXPIRES_IN,
} from '../../config/jwt.config';
import { TenantsService } from '../tenants/tenants.service';
import { SupportSession } from './entities/support-session.entity';

/** تجديد خلال هذه المدة يُعدّ استمراراً لنفس الجلسة لا جلسة جديدة */
const SESSION_GAP_MS = 30 * 60 * 1000;
const LOG_LIMIT = 100;

export interface SupportAccess {
  accessToken: string;
  tenant: { id: string; companyName: string };
}

/**
 * وضع الدعم: مالك النظام يعمل داخل شركة محددة كأنه مديرها — ليرى ما يراه
 * العميل ويساعده.
 *
 * يُصدر توكن وصول قصير العمر يحمل معرّف الشركة، بصلاحيات مدير شركة لا مالك
 * نظام: فيخضع لخطة الشركة وحدودها كعميلها تماماً، ولا يصل لصفحات إدارة
 * النظام وهو داخلها. لا يُصدر توكن تجديد: الجلسة تتجدد فقط بتوكن المالك
 * الأصلي، فانتهاؤه أو سحب صلاحيته ينهيها.
 *
 * الجلسات الجديدة (tokenVersion 2) تحفظ الشركة على الجلسة نفسها: التجديد يصدر
 * توكن دعم لها (auth.service)، والتوكن يحمل sid فيُلغى بإلغاء الجلسة، والخروج
 * منه DELETE /auth/support. الجلسات القديمة: توكن بلا جلسة كما كان.
 */
@Injectable()
export class SupportService {
  constructor(
    @InjectRepository(SupportSession)
    private readonly sessions: Repository<SupportSession>,
    private readonly tenants: TenantsService,
    private readonly jwt: JwtService,
    @InjectEntityManager() private readonly manager: EntityManager,
    private readonly authz: AuthzService,
  ) {}

  async enter(
    owner: CurrentUserData,
    tenantId: string,
  ): Promise<SupportAccess> {
    // يرمي 404 إذا لم تكن الشركة موجودة
    const tenant = await this.tenants.findOne(tenantId);
    await this.touchSession(owner.id, tenant.id);

    // جلسة جديدة: وضع الدعم عليها، فيبقى مع التجديد وإعادة تحميل الصفحة
    const session = owner.sessionId
      ? await sessionTokenState(this.manager, owner.sessionId)
      : null;
    const sessionId = session?.tokenVersion === 2 ? owner.sessionId : undefined;
    if (sessionId) {
      await setSessionSupport(this.manager, sessionId, tenant.id);
      this.authz.invalidateSession(sessionId);
    }

    return {
      accessToken: await this.sign(owner.id, tenant.id, sessionId),
      tenant: { id: tenant.id, companyName: tenant.companyName },
    };
  }

  /**
   * تجديد جلسة في وضع الدعم: توكن دعم جديد للشركة (null إن حُذفت). يمدّ سجل
   * الدعم كما كان يمدّه طلب التوكن مع كل تجديد.
   */
  async renew(
    ownerId: string,
    tenantId: string,
    sessionId: string,
  ): Promise<string | null> {
    const exists = await this.tenants
      .findOne(tenantId)
      .then(() => true)
      .catch(() => false);
    if (!exists) return null;
    await this.touchSession(ownerId, tenantId);
    return this.sign(ownerId, tenantId, sessionId);
  }

  /** الخروج من وضع الدعم: التجديد التالي يعيد توكن المالك */
  async exit(user: CurrentUserData): Promise<void> {
    if (!user.sessionId) return;
    await setSessionSupport(this.manager, user.sessionId, null);
    this.authz.invalidateSession(user.sessionId);
  }

  private async sign(
    ownerId: string,
    tenantId: string,
    sessionId?: string,
  ): Promise<string> {
    const payload: JwtPayload = {
      sub: ownerId,
      tenantId,
      isSuperAdmin: true,
      isSystemAdmin: false,
      // المالك ليس طرفاً في إقرار الشركة: لا يُحجب بصفحته
      isDisclaimerAccepted: true,
      role: null,
      supportBy: ownerId,
      ...(await this.tenants.findLocale(tenantId)),
      ...(sessionId ? { sid: sessionId, ver: 2 as const } : {}),
    };
    return this.jwt.signAsync(payload, {
      secret: getJwtAccessSecret(),
      expiresIn: JWT_ACCESS_EXPIRES_IN,
    });
  }

  /** آخر جلسات الدعم (للمراجعة) */
  findRecent(): Promise<SupportSession[]> {
    return this.sessions.find({
      relations: ['tenant'],
      order: { startedAt: 'DESC' },
      take: LOG_LIMIT,
    });
  }

  /** جلسة جديدة، أو تمديد الجارية (التوكن يُجدَّد كل ربع ساعة تقريباً) */
  private async touchSession(ownerId: string, tenantId: string): Promise<void> {
    const now = new Date();
    const current = await this.sessions.findOne({
      where: {
        ownerId,
        tenantId,
        lastSeenAt: MoreThan(new Date(now.getTime() - SESSION_GAP_MS)),
      },
      order: { lastSeenAt: 'DESC' },
    });

    if (current) {
      await this.sessions.update({ id: current.id }, { lastSeenAt: now });
    } else {
      await this.sessions.save(
        this.sessions.create({
          ownerId,
          tenantId,
          startedAt: now,
          lastSeenAt: now,
        }),
      );
    }
  }
}
