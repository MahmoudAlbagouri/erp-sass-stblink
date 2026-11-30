import { Injectable, Logger } from '@nestjs/common';
import { InjectDataSource, InjectRepository } from '@nestjs/typeorm';
import { DataSource, Repository } from 'typeorm';
import {
  type Paginated,
  paginated,
  resolvePagination,
} from '../../common/dto/pagination.dto';
import type { CurrentUserData } from '../../common/types/auth.types';
import {
  startOfDayInZone,
  tenantTimezoneOf,
} from '../../common/utils/timezone.util';
import { AUDIT_MODULE_LABELS } from './audit-catalog';
import type { AuditQueryDto, EntityAuditQueryDto } from './dto/audit-query.dto';
import { AuditLog } from './entities/audit-log.entity';

export type AuditRecordInput = Partial<AuditLog> &
  Pick<AuditLog, 'action' | 'module' | 'label'>;

const NAME_TTL_MS = 5 * 60 * 1000;
const DAY_MS = 24 * 60 * 60 * 1000;
const MAX_TARGETS = 80;

@Injectable()
export class AuditService {
  private readonly logger = new Logger(AuditService.name);
  private readonly names = new Map<
    string,
    { name: string | null; at: number }
  >();

  constructor(
    @InjectRepository(AuditLog) private readonly repo: Repository<AuditLog>,
    @InjectDataSource() private readonly dataSource: DataSource,
  ) {}

  /**
   * يكتب سطراً في سجل التدقيق. لا يرمي أبداً: تعذّر التسجيل يُكتب في سجل
   * السيرفر ولا يُفشل ما فعله المستخدم.
   */
  async record(input: AuditRecordInput): Promise<void> {
    try {
      const userName =
        input.userName ??
        (input.userId ? await this.nameOf(input.userId) : null);
      await this.repo.insert({
        ...input,
        actorKind: input.actorKind ?? 'user',
        module: input.module.slice(0, 40),
        label: input.label.slice(0, 300),
        path: input.path?.slice(0, 300) ?? null,
        userAgent: input.userAgent?.slice(0, 250) ?? null,
        entityName: input.entityName?.slice(0, 200) ?? null,
        userName: userName?.slice(0, 150) ?? null,
        // jsonb حر: نوع TypeORM الجزئي لا يعبّر عنه
        changes: (input.changes ?? []) as never,
        targets: (input.targets ?? []).slice(0, MAX_TARGETS),
      });
    } catch (error) {
      this.logger.error(
        `audit "${input.label}" failed: ${(error as Error).message}`,
      );
    }
  }

  /** اسم المستخدم (اسم ملفه كموظف إن وُجد)، بذاكرة قصيرة */
  async nameOf(userId: string): Promise<string | null> {
    const cached = this.names.get(userId);
    if (cached && Date.now() - cached.at < NAME_TTL_MS) return cached.name;
    const rows = await this.dataSource.query<{ name: string }[]>(
      `SELECT COALESCE(e."fullName", u.username) AS name
         FROM users u
         LEFT JOIN employees e ON e.user_id = u.id AND e."deletedAt" IS NULL
        WHERE u.id = $1`,
      [userId],
    );
    const name = rows[0]?.name ?? null;
    this.names.set(userId, { name, at: Date.now() });
    return name;
  }

  /** سجل الشركة بفلاتره، الأحدث أولاً */
  async list(
    user: CurrentUserData,
    query: AuditQueryDto,
  ): Promise<Paginated<AuditLog>> {
    const { page, limit, skip } = resolvePagination(query);
    const qb = this.repo.createQueryBuilder('log');
    if (user.tenantId) {
      qb.where('log.tenantId = :tenantId', { tenantId: user.tenantId });
    } else {
      qb.where('log.tenantId IS NULL');
    }
    if (query.userId) {
      qb.andWhere('log.userId = :userId', { userId: query.userId });
    }
    if (query.module) {
      qb.andWhere('log.module = :module', { module: query.module });
    }
    if (query.action) {
      qb.andWhere('log.action = :action', { action: query.action });
    }
    const search = query.search?.trim();
    if (search) {
      qb.andWhere(
        '(log.label ILIKE :search OR log.userName ILIKE :search OR log.entityName ILIKE :search)',
        { search: `%${search}%` },
      );
    }
    const zone = user.tenantId
      ? await tenantTimezoneOf(this.dataSource.manager, user.tenantId)
      : 'UTC';
    const from = query.from ? startOfDayInZone(query.from, zone) : null;
    const to = query.to ? startOfDayInZone(query.to, zone) : null;
    if (from) qb.andWhere('log.createdAt >= :from', { from });
    if (to) {
      qb.andWhere('log.createdAt < :to', {
        to: new Date(to.getTime() + DAY_MS),
      });
    }
    const [data, total] = await qb
      .orderBy('log.createdAt', 'DESC')
      .skip(skip)
      .take(limit)
      .getManyAndCount();
    return paginated(data, total, page, limit);
  }

  /** سجل كيان واحد: كل أكشن مسّه، الأحدث أولاً */
  async ofEntity(
    user: CurrentUserData,
    type: string,
    id: string,
    query: EntityAuditQueryDto,
  ): Promise<Paginated<AuditLog>> {
    const { page, limit, skip } = resolvePagination(query);
    const [data, total] = await this.repo
      .createQueryBuilder('log')
      .where('log.tenantId = :tenantId', { tenantId: user.tenantId })
      .andWhere('log.targets @> ARRAY[:target]::text[]', {
        target: `${type}:${id}`,
      })
      .orderBy('log.createdAt', 'DESC')
      .skip(skip)
      .take(limit)
      .getManyAndCount();
    return paginated(data, total, page, limit);
  }

  /** من ظهر في السجل (لقائمة فلتر المستخدم)، وأسماء الموديولات */
  async filters(user: CurrentUserData): Promise<{
    users: { id: string; name: string }[];
    modules: { key: string; label: string }[];
  }> {
    const tenantId = user.tenantId ?? null;
    const [users, modules] = await Promise.all([
      this.dataSource.query<{ id: string; name: string }[]>(
        `SELECT DISTINCT ON ("userId") "userId" AS id,
                COALESCE("userName", '—') AS name
           FROM audit_logs
          WHERE "tenantId" IS NOT DISTINCT FROM $1::uuid
            AND "userId" IS NOT NULL
          ORDER BY "userId", "createdAt" DESC`,
        [tenantId],
      ),
      this.dataSource.query<{ key: string }[]>(
        `SELECT DISTINCT module AS key FROM audit_logs
          WHERE "tenantId" IS NOT DISTINCT FROM $1::uuid`,
        [tenantId],
      ),
    ]);
    return {
      users: users.sort((a, b) => a.name.localeCompare(b.name, 'ar')),
      modules: modules
        .map(({ key }) => ({ key, label: AUDIT_MODULE_LABELS[key] ?? key }))
        .sort((a, b) => a.label.localeCompare(b.label, 'ar')),
    };
  }
}
