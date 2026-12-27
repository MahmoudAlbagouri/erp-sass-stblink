// src/modules/reports/commerce-reports.service.ts
import {
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import type { Response } from 'express';
import { DataSource } from 'typeorm';
import { PERMS } from '../../common/constants/permissions';
import { ReportService } from '../../common/reports/report.service';
import type { CurrentUserData } from '../../common/types/auth.types';
import { SubscriptionManagerService } from '../subscriptions/subscription-manager.service';
import { DeliveryReportsService } from './delivery-reports.service';
import { CommerceReportQueryDto } from './dto/reports.dto';
import { InventoryReportsService } from './inventory-reports.service';
import { PurchasingReportsService } from './purchasing-reports.service';
import { buildReportContext } from './report-context';
import type {
  ReportArea,
  ReportCatalogItem,
  ReportDefinition,
  ReportResult,
} from './report.types';
import { SalesReportsService } from './sales-reports.service';

/**
 * سجل التقارير التجارية ومشغّلها: كل موديول (مبيعات، مشتريات، مخزون) يعرّف
 * تقاريره في خدمته، وهنا تُشغَّل بنفس الخطوات — الفترة بتقويم الشركة، نطاق
 * فروع المستخدم، إخفاء التكلفة والربح عمّن لا يملك صلاحيتها — وتُصدَّر Excel.
 * تقرير جديد = تعريف في خدمة موديوله فقط: يظهر في القائمة والواجهة وحده.
 */
@Injectable()
export class CommerceReportsService {
  private readonly registry: Record<ReportArea, Map<string, ReportDefinition>>;

  constructor(
    private readonly dataSource: DataSource,
    private readonly reportService: ReportService,
    private readonly subscriptions: SubscriptionManagerService,
    sales: SalesReportsService,
    purchasing: PurchasingReportsService,
    inventory: InventoryReportsService,
    delivery: DeliveryReportsService,
  ) {
    const index = (definitions: ReportDefinition[]) =>
      new Map(definitions.map((d) => [d.key, d]));
    this.registry = {
      sales: index(sales.definitions()),
      purchasing: index(purchasing.definitions()),
      inventory: index(inventory.definitions()),
      delivery: index(delivery.definitions()),
    };
  }

  /** تقارير الموديول: عنوان كل تقرير ووصفه وفلاتره */
  catalog(area: ReportArea): ReportCatalogItem[] {
    return [...this.registry[area].values()].map(
      ({ key, title, description, filters, kind, days }) => ({
        key,
        title,
        description,
        filters,
        kind,
        ...(days ? { days } : {}),
      }),
    );
  }

  async run(
    area: ReportArea,
    key: string,
    user: CurrentUserData,
    tenantId: string,
    query: CommerceReportQueryDto,
  ): Promise<ReportResult> {
    const definition = this.registry[area].get(key);
    if (!definition) throw new NotFoundException('التقرير غير موجود');
    const ctx = await buildReportContext(
      this.dataSource.manager,
      tenantId,
      query,
      // التكلفة والربح في تقارير المبيعات لمن يملك صلاحية الأرباح وحده
      area !== 'sales' || canSeeProfit(user),
    );
    const body = await definition.run(ctx);
    return {
      key: `${area}.${key}`,
      title: definition.title,
      period:
        definition.kind === 'period' ? { from: ctx.from, to: ctx.to } : null,
      asOf: definition.kind === 'snapshot' ? ctx.today : null,
      ...body,
    };
  }

  /** التقرير ملف Excel: نفس الأسطر، وسطر الإجماليات في آخرها */
  async exportExcel(
    res: Response,
    area: ReportArea,
    key: string,
    user: CurrentUserData,
    tenantId: string,
    query: CommerceReportQueryDto,
  ): Promise<void> {
    const report = await this.run(area, key, user, tenantId, query);
    const rows = [...report.rows];
    const first = report.columns[0]?.key;
    if (report.totals && first)
      rows.push({ [first]: 'الإجمالي', ...report.totals });
    const stamp = report.period
      ? `${report.period.from}_${report.period.to}`
      : (report.asOf ?? '');
    await this.reportService.sendReport(res, 'excel', {
      title: report.title,
      // اسم الملف بحروف لاتينية: ترويسة التنزيل لا تحمل العربية بأمان
      filename: `report-${area}-${key}-${stamp}`,
      columns: report.columns.map((c) => ({ header: c.label, key: c.key })),
      rows,
    });
  }

  /**
   * مسار التصدير يحرسه «تصدير التقارير» (ميزته تحل محل ميزة الموديول على
   * المسار)، فتُفحص ميزة الموديول هنا: لا يصدّر تقارير موديول ليس في باقته.
   */
  async assertFeature(user: CurrentUserData, feature: string): Promise<void> {
    if (user.isSystemAdmin) return;
    if (!(await this.subscriptions.hasFeature(user.tenantId, feature))) {
      throw new ForbiddenException(
        `هذه الميزة (${feature}) غير متاحة ضمن خطتكم الحالية`,
      );
    }
  }
}

function canSeeProfit(user: CurrentUserData): boolean {
  return (
    user.isSuperAdmin ||
    (user.permissions ?? []).includes(PERMS.SALES_PROFIT_VIEW.name)
  );
}
