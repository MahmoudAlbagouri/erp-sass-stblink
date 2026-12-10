// src/modules/auth/entities/auth-session.entity.ts
import {
  Entity,
  PrimaryGeneratedColumn,
  Column,
  CreateDateColumn,
  ManyToOne,
  JoinColumn,
  Index,
} from 'typeorm';
import { User } from '../../users/entities/user.entity';
import type { SessionClient } from '../auth-sessions';

/**
 * جلسة دخول واحدة (جهاز/متصفح). توكن التجديد يحمل معرّفها، ولا يُجدَّد إلا
 * وهي قائمة: الخروج يلغيها فعلاً على السيرفر — لا يكفي حذف التوكن من المتصفح.
 */
@Entity('auth_sessions')
@Index(['userId'])
export class AuthSession {
  @PrimaryGeneratedColumn('uuid')
  id!: string;

  @Column({ name: 'user_id', type: 'uuid' })
  userId!: string;

  @ManyToOne(() => User, { onDelete: 'CASCADE' })
  @JoinColumn({ name: 'user_id' })
  user?: User;

  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' })
  createdAt!: Date;

  /** مصدر الدخول، ومنه عمر الجلسة (انظر auth-sessions) */
  @Column({ type: 'varchar', length: 10, default: 'web' })
  client!: SessionClient;

  /** آخر تجديد: الجلسة تمتد مع كل تجديد ما دام صاحبها يستخدمها */
  @Column({ name: 'last_used_at', type: 'timestamptz' })
  lastUsedAt!: Date;

  @Column({ name: 'expires_at', type: 'timestamptz' })
  expiresAt!: Date;

  /** خروج، أو كلمة مرور تغيّرت: لا تُجدَّد بعدها */
  @Column({ name: 'revoked_at', type: 'timestamptz', nullable: true })
  revokedAt?: Date | null;

  /**
   * شكل توكنات الجلسة: 1 القديم (الصلاحيات داخله) لعملاء لم يتحدثوا، 2 هوية
   * فقط والصلاحيات يحسبها السيرفر مع كل طلب (modules/authz). يُحدَّد عند الدخول
   * ويبقى مع كل تجديد.
   */
  @Column({ name: 'token_version', type: 'smallint', default: 1 })
  tokenVersion!: number;

  /** توكن التجديد في كوكي HttpOnly (الويب) بدل جسم الرد: لا يقرؤه JavaScript */
  @Column({ name: 'cookie_refresh', type: 'boolean', default: false })
  cookieRefresh!: boolean;

  /**
   * وضع الدعم: الشركة التي يعمل مالك النظام داخلها بهذه الجلسة. التجديد يصدر
   * توكن دعم لها، وإلغاء الجلسة ينهيه.
   */
  @Column({ name: 'support_tenant_id', type: 'uuid', nullable: true })
  supportTenantId?: string | null;
}
