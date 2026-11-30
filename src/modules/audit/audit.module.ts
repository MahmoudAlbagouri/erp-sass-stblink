import { Global, Injectable, Logger, Module } from '@nestjs/common';
import { APP_INTERCEPTOR } from '@nestjs/core';
import { Cron } from '@nestjs/schedule';
import { InjectDataSource, TypeOrmModule } from '@nestjs/typeorm';
import { DataSource } from 'typeorm';
import { AuditController } from './audit.controller';
import { AuditInterceptor } from './audit.interceptor';
import { AuditService } from './audit.service';
import { AuditSubscriber } from './audit.subscriber';
import { AuditLog } from './entities/audit-log.entity';

/** مدة الاحتفاظ لمن لم يضبطها في إعدادات الموارد البشرية */
const DEFAULT_RETENTION_MONTHS = 24;

@Injectable()
export class AuditCleanup {
  private readonly logger = new Logger(AuditCleanup.name);

  constructor(@InjectDataSource() private readonly dataSource: DataSource) {}

  @Cron('45 3 * * *', { name: 'audit-cleanup' })
  async run(): Promise<number> {
    const [, removed] = await this.dataSource.query<[unknown, number]>(
      `DELETE FROM audit_logs a
        WHERE a."createdAt" < now() - make_interval(months => COALESCE(
          (SELECT s."auditRetentionMonths" FROM hr_settings s
            WHERE s."tenantId" = a."tenantId"), $1))`,
      [DEFAULT_RETENTION_MONTHS],
    );
    if (removed) this.logger.log(`حُذف ${removed} سطراً قديماً من التدقيق`);
    return removed;
  }
}

/**
 * التدقيق على مستوى النظام كله (docs/modules/audit.md): يسجّل كل أكشن تلقائياً
 * بلا سطر في الموديولات. عام: من يريد تسجيلاً خاصاً يحقن AuditService، أو
 * ينادي auditNote / auditSubject من audit-context.
 */
@Global()
@Module({
  imports: [TypeOrmModule.forFeature([AuditLog])],
  controllers: [AuditController],
  providers: [
    AuditService,
    AuditSubscriber,
    AuditCleanup,
    { provide: APP_INTERCEPTOR, useClass: AuditInterceptor },
  ],
  exports: [AuditService],
})
export class AuditModule {}
