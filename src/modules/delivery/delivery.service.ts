// src/modules/delivery/delivery.service.ts
import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import Decimal from 'decimal.js';
import { DataSource, EntityManager, In, IsNull, Repository } from 'typeorm';
import {
  Paginated,
  paginated,
  resolvePagination,
} from '../../common/dto/pagination.dto';
import { getCountry } from '../../common/constants/countries';
import { DomainEvents } from '../../common/events/domain-events';
import {
  DELIVERY_CANCEL_REASON_LABELS,
  DELIVERY_FAIL_REASON_LABELS,
  DELIVERY_FAIL_REASONS,
  type DeliveryFailReason,
  type ReturnCondition,
} from '../../common/constants/commerce-reasons';
import { nextDocumentNumber } from '../../common/utils/document-number.util';
import { sumMoney } from '../../common/utils/document-totals.util';
import { moneyDecimalsOf, roundMoney } from '../../common/utils/money.util';
import {
  startOfDayInZone,
  tenantTimezoneOf,
} from '../../common/utils/timezone.util';
import {
  assertWarehouseAllowed,
  assertWarehouseVisible,
  restrictToScopedWarehouses,
  scopedWarehouseIds,
} from '../branches/branch-scope';
import { Product, ProductType } from '../catalog/entities/product.entity';
import { Unit } from '../catalog/entities/unit.entity';
import { CatalogSettingsService } from '../catalog/catalog-settings.service';
import { ProductsService } from '../catalog/products.service';
import { SalesPaymentMethod } from '../sales/entities/customer-payment.entity';
import {
  SalesInvoice,
  SalesInvoiceStatus,
} from '../sales/entities/sales-invoice.entity';
import { SalesInvoicesService } from '../sales/sales-invoices.service';
import { SalesReturnsService } from '../sales/sales-returns.service';
import { dateOnly } from '../sales/utils/payment-recorder';
import {
  MAX_CODE_ATTEMPTS,
  newDeliveryCode,
  newTrackingToken,
  normalizeCode,
} from './delivery-codes';
import { DeliverySettingsService } from './delivery-settings.service';
import {
  AssignDeliveryOrderDto,
  CancelDeliveryOrderDto,
  CancelDeliverySettlementDto,
  CreateDeliveryAgentDto,
  CreateDeliveryOrderDto,
  CreateDeliverySettlementDto,
  CreateDeliveryZoneDto,
  DELIVERY_STATUSES,
  DeliveryAgentQueryDto,
  DeliveryOrderQueryDto,
  DeliverySettlementQueryDto,
  DriverOperationDto,
  FailDeliveryOrderDto,
  ReceiveDeliveryReturnDto,
  UpdateDeliveryAgentDto,
  UpdateDeliveryZoneDto,
} from './dto/delivery.dto';
import {
  deviceKeyMatches,
  generateDeviceKey,
  hashDeviceKey,
} from '../pos/utils/pos-crypto.util';
import {
  DeliveryAgent,
  DeliveryAgentType,
  DeliveryOrderSource,
  DeliveryOrder,
  DeliveryOrderStatus,
  DeliveryPaymentMode,
  DeliveryProof,
  DeliverySettlement,
  DeliverySettlementStatus,
  DeliveryZone,
} from './entities/delivery.entity';

const ORDER_PREFIX = 'DLV-';
const SETTLEMENT_PREFIX = 'DST-';
/** صنف الخدمة الذي تُفوتر به رسوم التوصيل على العميل */
export const DELIVERY_FEE_SKU = 'DELIVERY-FEE';
const DELIVERY_FEE_NAME = 'رسوم التوصيل';
const SERVICE_UNIT_NAME = 'قطعة';

const ORDER_NOT_FOUND = 'أوردر التوصيل غير موجود';

/** الحالات التي يُعتبر فيها الأوردر "مفتوحاً" (لم ينتهِ) */
const OPEN_STATUSES = [
  DeliveryOrderStatus.NEW,
  DeliveryOrderStatus.ASSIGNED,
  DeliveryOrderStatus.OUT,
];
/** الحالات المنتهية التي تدخل التسوية */
const FINISHED_STATUSES = [
  DeliveryOrderStatus.DELIVERED,
  DeliveryOrderStatus.FAILED,
];

const STATUS_LABEL: Record<DeliveryOrderStatus, string> = {
  [DeliveryOrderStatus.NEW]: 'جديد',
  [DeliveryOrderStatus.ASSIGNED]: 'مُسند',
  [DeliveryOrderStatus.OUT]: 'خرج للتوصيل',
  [DeliveryOrderStatus.DELIVERED]: 'تم التسليم',
  [DeliveryOrderStatus.FAILED]: 'لم يُسلَّم',
  [DeliveryOrderStatus.CANCELLED]: 'ملغي',
};

/** ما ينزل لشاشة الكاشير لتبيع توصيل بلا إنترنت */
export interface PosDeliveryOptions {
  /** صنف "رسوم التوصيل": سطر في الفاتورة */
  feeProductId: string;
  agents: Pick<
    DeliveryAgent,
    'id' | 'type' | 'name' | 'defaultFee' | 'codFeePercent'
  >[];
  zones: {
    id: string;
    name: string;
    fee: number;
    estimatedMinutes: number | null;
  }[];
}

/** بيانات التوصيل التي يرفعها الكاشير مع الفاتورة */
export interface PosDeliveryInput {
  recipientName: string;
  phone: string;
  address: string;
  latitude?: number | null;
  longitude?: number | null;
  zoneId?: string | null;
  deliveryFee?: number;
  agentId?: string | null;
  agentFee?: number;
  /** خرج مع الطيار فور البيع */
  dispatchNow?: boolean;
  trackingNumber?: string | null;
  note?: string | null;
}

export interface PosDeliveryRecord {
  invoice: SalesInvoice;
  delivery: PosDeliveryInput;
  payments: { method: SalesPaymentMethod; amount: number }[];
  issuedAt: Date;
  deviceId: string;
  userId?: string;
}

export interface DriverBoard {
  agent: {
    id: string;
    name: string;
    heldAmount: number;
    unsettledCount: number;
    /** أوردرات لم تُسلَّم وبضاعتها ما زالت معه (يعيدها للمحل) */
    pendingReturnCount: number;
  };
  company: string;
  /** كود التسليم إلزامي: الشاشة تطلبه قبل "تم التسليم" */
  codeRequired: boolean;
  /**
   * دولة الشركة وعملتها وتوقيتها: الطيار بلا جلسة مستخدم (لا توكن يحملها)،
   * فتعرض شاشته المبالغ بعملة الشركة منها — وتحفظها لتفتح بها بلا إنترنت
   */
  tenant: { country: string; currency: string; timezone: string };
  orders: DeliveryOrder[];
}

/** نتيجة عملية رفعها الطيار (نفس شكل نتائج رفع الكاشير) */
export interface DriverOperationResult {
  id: string;
  /** duplicate = الأوردر في الحالة المطلوبة من قبل (رفع مكرر) */
  status: 'ok' | 'duplicate' | 'error';
  message?: string;
}

/** من أين جاء تأكيد التسليم (يحدد طريقة إثباته) */
export interface DeliverOptions {
  via: 'office' | 'driver' | 'driver_offline' | 'statement';
  /** كود التسليم كما أُدخل */
  code?: string | null;
  /** موظف اللوحة الذي أكّده */
  userId?: string;
}

/** الحالة التي تجعل عملية الطيار منفّذة من قبل */
const DRIVER_DONE_STATUSES: Record<
  DriverOperationDto['type'],
  DeliveryOrderStatus[]
> = {
  // خرج ثم انتهى: الاستلام وقع قبلها
  pickup: [
    DeliveryOrderStatus.OUT,
    DeliveryOrderStatus.DELIVERED,
    DeliveryOrderStatus.FAILED,
  ],
  deliver: [DeliveryOrderStatus.DELIVERED],
  fail: [DeliveryOrderStatus.FAILED],
};

export interface DeliverySummary {
  /** عدد الأوردرات في كل حالة (المنتهية: اليوم فقط) */
  counts: Record<DeliveryOrderStatus, number>;
  /** أوردرات في الطريق تجاوزت الوقت المتوقع لمنطقتها */
  lateCount: number;
  /** مال المحل مع جهات التوصيل (مُسلَّم بالتحصيل ولم يُسوَّ) */
  heldTotal: number;
  /** مبالغ تحصيل أوردرات في الطريق (ستُحصَّل عند التسليم) */
  outCodTotal: number;
  /** أوردرات لم تُسلَّم ولم تُستلم بضاعتها في المخزن بعد */
  pendingReturnCount: number;
  /** قيمة بضاعة تلك الأوردرات (بسعر فواتيرها) */
  pendingReturnValue: number;
}

/** إحصاءات جهة توصيل */
interface AgentStats {
  out: number;
  unsettled: number;
  held: number;
  pendingReturns: number;
  pendingReturnValue: number;
  carriedDue: number;
}

/**
 * التوصيل والشحن: أوردرات تخرج مع طيار المحل أو شركة شحن.
 *
 * الأوردر غلاف حول فاتورة بيع: يُنشئها مسودة، يصدرها عند خروجه (فتخرج
 * البضاعة من المخزن ويُسجَّل الدفع: "courier" للتحصيل عند الاستلام، أو طريقة
 * الدفع المقدّم)، ويُرجعها كاملة إن لم يُسلَّم. كل انتقال حالة يقع في معاملة
 * واحدة مع أثره على الفاتورة، وبشرط الحالة السابقة: ضغطتان متزامنتان لا
 * تُخرجان الأوردر مرتين.
 */
@Injectable()
export class DeliveryService {
  constructor(
    @InjectRepository(DeliveryAgent)
    private readonly agents: Repository<DeliveryAgent>,
    @InjectRepository(DeliveryZone)
    private readonly zones: Repository<DeliveryZone>,
    @InjectRepository(DeliveryOrder)
    private readonly orders: Repository<DeliveryOrder>,
    @InjectRepository(DeliverySettlement)
    private readonly settlements: Repository<DeliverySettlement>,
    private readonly invoices: SalesInvoicesService,
    private readonly returns: SalesReturnsService,
    private readonly products: ProductsService,
    private readonly catalogSettings: CatalogSettingsService,
    private readonly settings: DeliverySettingsService,
    private readonly events: DomainEvents,
    private readonly dataSource: DataSource,
  ) {}

  // ══════════════════════════ جهات التوصيل ══════════════════════════

  /** الطيارون وشركات الشحن، ومع كل جهة ما معها الآن من أوردرات ومال */
  async findAgents(
    tenantId: string,
    query: DeliveryAgentQueryDto = {},
  ): Promise<DeliveryAgent[]> {
    const agents = await this.agents.find({
      where: {
        tenantId,
        ...(query.type ? { type: query.type } : {}),
        ...(query.active === 'true' ? { isActive: true } : {}),
      },
      order: { isActive: 'DESC', name: 'ASC' },
    });

    const stats = await this.agentStats(tenantId);
    for (const agent of agents) applyAgentStats(agent, stats.get(agent.id));
    return agents;
  }

  async findAgent(id: string, tenantId: string): Promise<DeliveryAgent> {
    const agent = await this.agents.findOne({ where: { id, tenantId } });
    if (!agent) throw new NotFoundException('جهة التوصيل غير موجودة');
    applyAgentStats(agent, (await this.agentStats(tenantId, id)).get(id));
    return agent;
  }

  async createAgent(
    dto: CreateDeliveryAgentDto,
    tenantId: string,
  ): Promise<DeliveryAgent> {
    const name = dto.name.trim();
    await this.assertAgentNameFree(name, tenantId);
    const agent = await this.agents.save(
      this.agents.create({
        tenantId,
        type: dto.type,
        name,
        phone: dto.phone?.trim() || null,
        defaultFee: dto.defaultFee ?? 0,
        codFeePercent: dto.codFeePercent ?? 0,
        isActive: dto.isActive ?? true,
        note: dto.note ?? null,
      }),
    );
    return this.findAgent(agent.id, tenantId);
  }

  async updateAgent(
    id: string,
    dto: UpdateDeliveryAgentDto,
    tenantId: string,
  ): Promise<DeliveryAgent> {
    const agent = await this.findAgent(id, tenantId);
    const changes: Partial<DeliveryAgent> = {};
    if (dto.name !== undefined) {
      const name = dto.name.trim();
      if (name !== agent.name) await this.assertAgentNameFree(name, tenantId);
      changes.name = name;
    }
    if (dto.type !== undefined) changes.type = dto.type;
    if (dto.phone !== undefined) changes.phone = dto.phone?.trim() || null;
    if (dto.defaultFee !== undefined) changes.defaultFee = dto.defaultFee;
    if (dto.codFeePercent !== undefined) {
      changes.codFeePercent = dto.codFeePercent;
    }
    if (dto.isActive !== undefined) changes.isActive = dto.isActive;
    if (dto.note !== undefined) changes.note = dto.note;

    if (Object.keys(changes).length) {
      await this.agents.update({ id, tenantId }, changes);
    }
    return this.findAgent(id, tenantId);
  }

  /** حذف جهة لا شيء معلّق عليها (لا أوردرات مفتوحة ولا غير مسوّاة) */
  async removeAgent(id: string, tenantId: string): Promise<void> {
    const agent = await this.findAgent(id, tenantId);
    const pending = await this.orders.count({
      where: [
        { tenantId, agentId: id, status: In(OPEN_STATUSES) },
        {
          tenantId,
          agentId: id,
          status: In(FINISHED_STATUSES),
          settlementId: IsNull(),
        },
      ],
    });
    if (pending > 0) {
      throw new BadRequestException(
        `لا يمكن حذف "${agent.name}": عليه ${pending} أوردر لم ينتهِ أو لم يُسوَّ — سوِّه أولاً أو أوقفه بدل الحذف`,
      );
    }
    if (agent.carriedDue) {
      throw new BadRequestException(
        `لا يمكن حذف "${agent.name}": عليه عجز مرحّل من آخر تسوية — سوِّه أولاً أو أوقفه بدل الحذف`,
      );
    }
    await this.agents.softDelete({ id, tenantId });
  }

  private async assertAgentNameFree(
    name: string,
    tenantId: string,
  ): Promise<void> {
    const exists = await this.agents.exists({ where: { tenantId, name } });
    if (exists) {
      throw new ConflictException(`يوجد طيار أو شركة شحن بالاسم "${name}"`);
    }
  }

  /**
   * لكل جهة: أوردرات في الطريق، منتهية غير مسوّاة، المحصَّل معها، بضاعة
   * أوردرات راجعة لم تُستلم بعد، والعجز المرحّل عليها من آخر تسوية.
   */
  private async agentStats(
    tenantId: string,
    agentId?: string,
  ): Promise<Map<string, AgentStats>> {
    const params: unknown[] = [tenantId];
    let filter = '';
    if (agentId) {
      params.push(agentId);
      filter += ` AND o."agentId" = $${params.length}`;
    }
    const scoped = scopedWarehouseIds();
    if (scoped) {
      params.push(scoped);
      filter += ` AND o."warehouseId" = ANY($${params.length}::uuid[])`;
    }

    const rows = await this.dataSource.query<
      {
        agentId: string;
        out: string;
        unsettled: string;
        held: string;
        pendingReturns: string;
        pendingReturnValue: string;
      }[]
    >(
      `SELECT o."agentId",
              COUNT(*) FILTER (WHERE o."status" = 'out_for_delivery') AS "out",
              COUNT(*) FILTER (WHERE o."status" IN ('delivered', 'failed')
                                 AND o."settlementId" IS NULL) AS "unsettled",
              COALESCE(SUM(o."codAmount") FILTER (WHERE o."status" = 'delivered'
                                 AND o."settlementId" IS NULL), 0) AS "held",
              COUNT(*) FILTER (WHERE o."status" = 'failed'
                                 AND o."returnId" IS NULL) AS "pendingReturns",
              COALESCE(SUM(i."total" - i."returnedAmount") FILTER (
                WHERE o."status" = 'failed' AND o."returnId" IS NULL), 0)
                AS "pendingReturnValue"
         FROM "delivery_orders" o
         JOIN "sales_invoices" i ON i."id" = o."invoiceId"
        WHERE o."tenantId" = $1 AND o."agentId" IS NOT NULL
          AND o."deletedAt" IS NULL${filter}
        GROUP BY o."agentId"`,
      params,
    );
    const carried = await this.carriedDues(tenantId, agentId);
    const stats = new Map<string, AgentStats>();
    for (const row of rows) {
      stats.set(row.agentId, {
        out: Number(row.out),
        unsettled: Number(row.unsettled),
        held: Number(row.held),
        pendingReturns: Number(row.pendingReturns),
        pendingReturnValue: Number(row.pendingReturnValue),
        carriedDue: carried.get(row.agentId) ?? 0,
      });
    }
    for (const [id, due] of carried) {
      if (!stats.has(id)) {
        stats.set(id, {
          out: 0,
          unsettled: 0,
          held: 0,
          pendingReturns: 0,
          pendingReturnValue: 0,
          carriedDue: due,
        });
      }
    }
    return stats;
  }

  /** العجز المرحّل على كل جهة: من آخر تسوية سارية لها */
  private async carriedDues(
    tenantId: string,
    agentId?: string,
    manager: EntityManager = this.dataSource.manager,
  ): Promise<Map<string, number>> {
    const params: unknown[] = [tenantId];
    let filter = '';
    if (agentId) {
      params.push(agentId);
      filter = ` AND "agentId" = $2`;
    }
    const rows = await manager.query<{ agentId: string; due: string }[]>(
      `SELECT DISTINCT ON ("agentId") "agentId", "carriedDue" AS "due"
         FROM "delivery_settlements"
        WHERE "tenantId" = $1 AND "status" = 'posted'
          AND "deletedAt" IS NULL${filter}
        ORDER BY "agentId", "settledAt" DESC, "createdAt" DESC`,
      params,
    );
    return new Map(
      rows
        .filter((row) => Number(row.due) !== 0)
        .map((row) => [row.agentId, Number(row.due)]),
    );
  }

  // ══════════════════════════ المناطق ══════════════════════════

  findZones(tenantId: string): Promise<DeliveryZone[]> {
    return this.zones.find({
      where: { tenantId },
      order: { isActive: 'DESC', name: 'ASC' },
    });
  }

  async findZone(id: string, tenantId: string): Promise<DeliveryZone> {
    const zone = await this.zones.findOne({ where: { id, tenantId } });
    if (!zone) throw new NotFoundException('منطقة التوصيل غير موجودة');
    return zone;
  }

  async createZone(
    dto: CreateDeliveryZoneDto,
    tenantId: string,
  ): Promise<DeliveryZone> {
    const name = dto.name.trim();
    await this.assertZoneNameFree(name, tenantId);
    return this.zones.save(
      this.zones.create({
        tenantId,
        name,
        fee: dto.fee,
        estimatedMinutes: dto.estimatedMinutes ?? null,
        isActive: dto.isActive ?? true,
      }),
    );
  }

  async updateZone(
    id: string,
    dto: UpdateDeliveryZoneDto,
    tenantId: string,
  ): Promise<DeliveryZone> {
    const zone = await this.findZone(id, tenantId);
    const changes: Partial<DeliveryZone> = {};
    if (dto.name !== undefined) {
      const name = dto.name.trim();
      if (name !== zone.name) await this.assertZoneNameFree(name, tenantId);
      changes.name = name;
    }
    if (dto.fee !== undefined) changes.fee = dto.fee;
    if (dto.estimatedMinutes !== undefined) {
      changes.estimatedMinutes = dto.estimatedMinutes;
    }
    if (dto.isActive !== undefined) changes.isActive = dto.isActive;
    if (Object.keys(changes).length) {
      await this.zones.update({ id, tenantId }, changes);
    }
    return this.findZone(id, tenantId);
  }

  /** الأوردرات القديمة تحتفظ باسم منطقتها (الحذف ناعم) */
  async removeZone(id: string, tenantId: string): Promise<void> {
    await this.findZone(id, tenantId);
    await this.zones.softDelete({ id, tenantId });
  }

  private async assertZoneNameFree(
    name: string,
    tenantId: string,
  ): Promise<void> {
    if (await this.zones.exists({ where: { tenantId, name } })) {
      throw new ConflictException(`توجد منطقة توصيل بالاسم "${name}"`);
    }
  }

  // ══════════════════════════ الأوردرات ══════════════════════════

  async findOrders(
    tenantId: string,
    query: DeliveryOrderQueryDto,
  ): Promise<Paginated<DeliveryOrder>> {
    const { page, limit, skip } = resolvePagination(query);
    const qb = this.orderQuery(tenantId).addSelect([
      'o.deliveryCode',
      'o.trackingToken',
    ]);

    if (query.status) {
      const statuses = query.status
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean);
      const invalid = statuses.find(
        (s) => !DELIVERY_STATUSES.includes(s as DeliveryOrderStatus),
      );
      if (invalid) throw new BadRequestException(`حالة غير معروفة: ${invalid}`);
      if (statuses.length) {
        qb.andWhere('o.status IN (:...statuses)', { statuses });
      }
    }
    if (query.agentId) {
      qb.andWhere('o.agentId = :agentId', { agentId: query.agentId });
    }
    if (query.unsettled === 'true') {
      qb.andWhere('o.status IN (:...finished)', {
        finished: FINISHED_STATUSES,
      }).andWhere('o.settlementId IS NULL');
    }
    if (query.pendingReturn === 'true') {
      qb.andWhere('o.status = :failed', {
        failed: DeliveryOrderStatus.FAILED,
      }).andWhere('o.returnId IS NULL');
    }
    const search = query.search?.trim();
    if (search) {
      qb.andWhere(
        `(o.number ILIKE :like OR o.recipientName ILIKE :like OR o.phone ILIKE :like
          OR o.trackingNumber ILIKE :like OR invoice.number ILIKE :like)`,
        { like: `%${search}%` },
      );
    }
    if (query.from || query.to) {
      const zone = await tenantTimezoneOf(this.dataSource.manager, tenantId);
      if (query.from) {
        qb.andWhere('o.createdAt >= :from', {
          from: startOfDayInZone(query.from, zone),
        });
      }
      if (query.to) {
        const end = startOfDayInZone(query.to, zone)!;
        qb.andWhere('o.createdAt < :to', {
          to: new Date(end.getTime() + 24 * 60 * 60 * 1000),
        });
      }
    }

    const [data, total] = await qb
      .orderBy('o.createdAt', 'DESC')
      .skip(skip)
      .take(limit)
      .getManyAndCount();
    return paginated(data, total, page, limit);
  }

  async findOrder(id: string, tenantId: string): Promise<DeliveryOrder> {
    const order = await this.orderQuery(tenantId)
      // للوحة وحدها: كود التسليم ورابط التتبع (لا يصلان شاشة الطيار)
      .addSelect(['o.deliveryCode', 'o.trackingToken'])
      .leftJoinAndSelect('invoice.lines', 'line')
      .andWhere('o.id = :id', { id })
      .orderBy('line.sortOrder', 'ASC')
      .getOne();
    if (!order) throw new NotFoundException(ORDER_NOT_FOUND);
    return order;
  }

  /** لوحة التوصيل: أعداد الحالات، المتأخر، ومال المحل مع الجهات */
  async summary(tenantId: string): Promise<DeliverySummary> {
    const zone = await tenantTimezoneOf(this.dataSource.manager, tenantId);
    const today = startOfDayInZone(dateOnly(new Date(), zone), zone)!;

    const params: unknown[] = [tenantId, today];
    let scope = '';
    const scoped = scopedWarehouseIds();
    if (scoped) {
      params.push(scoped);
      scope = ` AND o."warehouseId" = ANY($3::uuid[])`;
    }

    const [row] = await this.dataSource.query<Record<string, string | null>[]>(
      `SELECT
         COUNT(*) FILTER (WHERE o."status" = 'new') AS "new",
         COUNT(*) FILTER (WHERE o."status" = 'assigned') AS "assigned",
         COUNT(*) FILTER (WHERE o."status" = 'out_for_delivery') AS "out_for_delivery",
         COUNT(*) FILTER (WHERE o."status" = 'delivered' AND o."deliveredAt" >= $2) AS "delivered",
         COUNT(*) FILTER (WHERE o."status" = 'failed' AND o."failedAt" >= $2) AS "failed",
         COUNT(*) FILTER (WHERE o."status" = 'cancelled' AND o."cancelledAt" >= $2) AS "cancelled",
         COUNT(*) FILTER (WHERE o."status" = 'out_for_delivery'
                            AND COALESCE(o."expectedMinutes", z."estimatedMinutes") IS NOT NULL
                            AND o."dispatchedAt" + make_interval(
                                  mins => COALESCE(o."expectedMinutes", z."estimatedMinutes")) < now()) AS "late",
         COALESCE(SUM(o."codAmount") FILTER (WHERE o."status" = 'delivered'
                            AND o."settlementId" IS NULL), 0) AS "held",
         COALESCE(SUM(o."codAmount") FILTER (WHERE o."status" = 'out_for_delivery'), 0) AS "outCod",
         COUNT(*) FILTER (WHERE o."status" = 'failed' AND o."returnId" IS NULL) AS "pendingReturns",
         COALESCE(SUM(i."total" - i."returnedAmount") FILTER (
           WHERE o."status" = 'failed' AND o."returnId" IS NULL), 0) AS "pendingReturnValue"
       FROM "delivery_orders" o
       LEFT JOIN "delivery_zones" z ON z."id" = o."zoneId"
       JOIN "sales_invoices" i ON i."id" = o."invoiceId"
      WHERE o."tenantId" = $1 AND o."deletedAt" IS NULL${scope}`,
      params,
    );

    const counts = Object.fromEntries(
      DELIVERY_STATUSES.map((status) => [status, Number(row?.[status] ?? 0)]),
    ) as Record<DeliveryOrderStatus, number>;
    return {
      counts,
      lateCount: Number(row?.late ?? 0),
      heldTotal: Number(row?.held ?? 0),
      outCodTotal: Number(row?.outCod ?? 0),
      pendingReturnCount: Number(row?.pendingReturns ?? 0),
      pendingReturnValue: Number(row?.pendingReturnValue ?? 0),
    };
  }

  /**
   * أوردر جديد: فاتورة بيع مسودة بأصنافه وسطر رسوم التوصيل. لا تخرج البضاعة
   * ولا يُسجَّل دفع حتى يخرج الأوردر مع الجهة.
   */
  async createOrder(
    dto: CreateDeliveryOrderDto,
    tenantId: string,
    userId?: string,
  ): Promise<DeliveryOrder> {
    assertWarehouseAllowed(dto.warehouseId);
    const prepaidMethod = paymentMethodOf(dto.paymentMode, dto.prepaidMethod);
    const location = geoPoint(dto.latitude, dto.longitude, true);

    const zone = dto.zoneId
      ? await this.activeZone(dto.zoneId, tenantId)
      : null;
    const agent = dto.agentId
      ? await this.activeAgent(dto.agentId, tenantId)
      : null;
    const deliveryFee = dto.deliveryFee ?? zone?.fee ?? 0;

    const lines = [...dto.lines];
    if (deliveryFee > 0) {
      const feeProduct = await this.deliveryFeeProduct(tenantId);
      lines.push({
        productId: feeProduct.id,
        quantity: 1,
        unitPrice: deliveryFee,
      });
    }

    const timezone = await tenantTimezoneOf(this.dataSource.manager, tenantId);
    const invoice = await this.invoices.create(
      {
        warehouseId: dto.warehouseId,
        customerId: dto.customerId ?? null,
        invoiceDate: dateOnly(new Date(), timezone),
        note: `توصيل: ${dto.recipientName.trim()} — ${dto.phone.trim()}`,
        lines,
      },
      tenantId,
      userId,
      { delivery: true },
    );

    try {
      const id = await this.dataSource.transaction(async (manager) => {
        const number = await nextDocumentNumber(
          manager,
          'delivery_orders',
          ORDER_PREFIX,
          tenantId,
        );
        const codAmount =
          dto.paymentMode === DeliveryPaymentMode.COD ? invoice.total : 0;
        const now = new Date();
        const order = await manager.save(
          manager.create(DeliveryOrder, {
            tenantId,
            number,
            invoiceId: invoice.id,
            warehouseId: dto.warehouseId,
            customerId: dto.customerId ?? null,
            recipientName: dto.recipientName.trim(),
            phone: dto.phone.trim(),
            address: dto.address.trim(),
            ...location,
            zoneId: zone?.id ?? null,
            agentId: agent?.id ?? null,
            status: agent
              ? DeliveryOrderStatus.ASSIGNED
              : DeliveryOrderStatus.NEW,
            paymentMode: dto.paymentMode,
            prepaidMethod,
            codAmount,
            deliveryFee,
            agentFee: agent
              ? (dto.agentFee ??
                (await suggestedAgentFee(manager, agent, codAmount, tenantId)))
              : 0,
            trackingNumber: dto.trackingNumber?.trim() || null,
            trackingToken: newTrackingToken(),
            deliveryCode: newDeliveryCode(),
            promisedAt: dto.promisedAt ? new Date(dto.promisedAt) : null,
            expectedMinutes: zone?.estimatedMinutes ?? null,
            note: dto.note ?? null,
            assignedAt: agent ? now : null,
            createdById: userId ?? null,
          }),
        );
        return order.id;
      });
      return this.findOrder(id, tenantId);
    } catch (error) {
      // الأوردر لم يُحفظ: لا تبقَ فاتورته مسودة يتيمة
      await this.invoices
        .cancel(invoice.id, tenantId, { delivery: true })
        .catch(() => undefined);
      throw error;
    }
  }

  /** إسناد (أو إعادة إسناد) لطيار أو شركة شحن قبل الخروج */
  async assign(
    id: string,
    dto: AssignDeliveryOrderDto,
    tenantId: string,
  ): Promise<DeliveryOrder> {
    const agent = await this.activeAgent(dto.agentId, tenantId);
    await this.dataSource.transaction(async (manager) => {
      const order = await this.lockOrder(manager, id, tenantId);
      assertOrderStatus(
        order,
        [DeliveryOrderStatus.NEW, DeliveryOrderStatus.ASSIGNED],
        'إسناد',
      );
      const agentChanged = order.agentId !== agent.id;
      await manager.update(
        DeliveryOrder,
        { id, tenantId },
        {
          agentId: agent.id,
          status: DeliveryOrderStatus.ASSIGNED,
          agentFee:
            dto.agentFee ??
            (agentChanged
              ? await suggestedAgentFee(
                  manager,
                  agent,
                  order.codAmount,
                  tenantId,
                )
              : order.agentFee),
          ...(dto.trackingNumber !== undefined
            ? { trackingNumber: dto.trackingNumber?.trim() || null }
            : {}),
          ...(agentChanged || !order.assignedAt
            ? { assignedAt: new Date() }
            : {}),
        },
      );
    });
    return this.findOrder(id, tenantId);
  }

  /**
   * خروج الأوردر مع الجهة: تصدر الفاتورة فتخرج البضاعة، ويُسجَّل ثمنها
   * كاملاً — "courier" (على الجهة حتى تسويتها) للتحصيل عند الاستلام، أو
   * طريقة الدفع المقدّم.
   *
   * `at`: متى خرج فعلاً إن سبق التسجيل (طيار استلم بلا إنترنت) — انظر
   * eventTime. الافتراضي الآن.
   */
  async dispatch(
    id: string,
    tenantId: string,
    userId?: string,
    at?: Date,
  ): Promise<DeliveryOrder> {
    await this.dataSource.transaction(async (manager) => {
      const order = await this.lockOrder(manager, id, tenantId);
      assertOrderStatus(order, [DeliveryOrderStatus.ASSIGNED], 'إخراج');
      if (!order.agentId) {
        throw new BadRequestException('أسند الأوردر لطيار أو شركة شحن أولاً');
      }
      const dispatchedAt = eventTime(at, order.assignedAt);
      const invoice = await manager.findOneOrFail(SalesInvoice, {
        where: { id: order.invoiceId, tenantId },
      });
      // أوردر الكاشير: فاتورته صدرت وطُبعت عند البيع — الخروج تغيير حالة فقط
      if (invoice.status === SalesInvoiceStatus.ISSUED) {
        await manager.update(
          DeliveryOrder,
          { id, tenantId },
          { status: DeliveryOrderStatus.OUT, dispatchedAt },
        );
        return;
      }

      await this.invoices.issueWithin(
        manager,
        invoice.id,
        {
          payments:
            invoice.total > 0
              ? [
                  {
                    method:
                      order.paymentMode === DeliveryPaymentMode.COD
                        ? SalesPaymentMethod.COURIER
                        : (order.prepaidMethod as SalesPaymentMethod),
                    amount: invoice.total,
                    reference: order.trackingNumber ?? order.number,
                  },
                ]
              : [],
        },
        tenantId,
        userId,
        { delivery: true, issuedAt: dispatchedAt },
      );

      await manager.update(
        DeliveryOrder,
        { id, tenantId },
        {
          status: DeliveryOrderStatus.OUT,
          dispatchedAt,
          codAmount:
            order.paymentMode === DeliveryPaymentMode.COD ? invoice.total : 0,
        },
      );
    });
    this.emitStatus(tenantId, id, DeliveryOrderStatus.OUT, userId);
    return this.findOrder(id, tenantId);
  }

  /**
   * سُلّم للعميل: المبلغ (للتحصيل عند الاستلام) أصبح مع الجهة. يُسجَّل معه
   * كيف ثبت التسليم (proof):
   * - office: موظف من اللوحة: بلا كود "سجّله المكتب" باسمه، والكود الخاطئ
   *   يُرفض ليصحّحه (لا يُسجَّل تسليم بكود لم يطابق).
   * - driver: شاشة الطيار متصلة — الكود الإلزامي يُطلب، والخطأ يُرفض.
   * - driver_offline: عملية من طابور الجوال — وقعت فعلاً فلا تُرفض بكود؛
   *   الخطأ يُعلَّم code_mismatch للمراجعة.
   * - statement: من كشف شركة الشحن.
   */
  async deliver(
    id: string,
    tenantId: string,
    at?: Date,
    options: DeliverOptions = { via: 'office' },
  ): Promise<DeliveryOrder> {
    const code = normalizeCode(options.code);
    const required =
      options.via === 'driver' && (await this.settings.requiresCode(tenantId));
    await this.dataSource.transaction(async (manager) => {
      const order = await this.lockOrder(manager, id, tenantId);
      assertOrderStatus(order, [DeliveryOrderStatus.OUT], 'تأكيد تسليم');
      const expected = await this.codeOf(manager, id, tenantId);
      // أوردر قديم بلا كود: لا شيء يُطابَق
      const matches = !!code && (!expected || code === expected);
      let proof: DeliveryProof;
      switch (options.via) {
        case 'statement':
          proof = DeliveryProof.STATEMENT;
          break;
        case 'driver_offline':
          proof = matches
            ? DeliveryProof.CODE
            : code
              ? DeliveryProof.CODE_MISMATCH
              : DeliveryProof.NO_CODE;
          break;
        case 'driver':
          if (code && !matches) {
            throw new BadRequestException('كود التسليم غير صحيح');
          }
          if (!code && required && expected) {
            throw new BadRequestException('اطلب كود التسليم من العميل');
          }
          proof = matches ? DeliveryProof.CODE : DeliveryProof.NO_CODE;
          break;
        default:
          if (code && !matches) {
            throw new BadRequestException('كود التسليم غير صحيح');
          }
          proof = matches ? DeliveryProof.CODE : DeliveryProof.OFFICE;
      }
      await manager.update(
        DeliveryOrder,
        { id, tenantId },
        {
          status: DeliveryOrderStatus.DELIVERED,
          deliveredAt: eventTime(at, order.dispatchedAt),
          proof,
          deliveredById:
            options.via === 'office' ? (options.userId ?? null) : null,
        },
      );
    });
    this.emitStatus(
      tenantId,
      id,
      DeliveryOrderStatus.DELIVERED,
      options.userId,
    );
    return this.findOrder(id, tenantId);
  }

  /**
   * شاشة الطيار متصلة: يفحص الكود قبل تسجيل التسليم (كل خطأ يُحتسب، وبعد 5
   * يُقفل الإدخال — لا تخمين لكود من 4 أرقام). الصحيح لا يسجّل التسليم
   * وحده: الشاشة ترفع عملية التسليم بالكود بعدها.
   */
  async verifyDeliveryCode(
    agent: DeliveryAgent,
    orderId: string,
    rawCode: string,
  ): Promise<{ valid: boolean; attemptsLeft: number; locked: boolean }> {
    const { tenantId } = agent;
    const code = normalizeCode(rawCode);
    return this.dataSource.transaction(async (manager) => {
      const order = await this.lockOrder(manager, orderId, tenantId);
      if (order.agentId !== agent.id) {
        throw new NotFoundException(ORDER_NOT_FOUND);
      }
      assertOrderStatus(order, [DeliveryOrderStatus.OUT], 'تأكيد تسليم');
      const expected = await this.codeOf(manager, orderId, tenantId);
      if (!expected) return { valid: true, attemptsLeft: 0, locked: false };
      if (order.codeAttempts >= MAX_CODE_ATTEMPTS) {
        return { valid: false, attemptsLeft: 0, locked: true };
      }
      if (code === expected) {
        return {
          valid: true,
          attemptsLeft: MAX_CODE_ATTEMPTS - order.codeAttempts,
          locked: false,
        };
      }
      const attempts = order.codeAttempts + 1;
      await manager.update(
        DeliveryOrder,
        { id: orderId, tenantId },
        { codeAttempts: attempts },
      );
      return {
        valid: false,
        attemptsLeft: MAX_CODE_ATTEMPTS - attempts,
        locked: attempts >= MAX_CODE_ATTEMPTS,
      };
    });
  }

  /**
   * لم يُسلَّم (رفض، عنوان خطأ، لا يرد…). البضاعة ما زالت مع الجهة: لا تعود
   * للمخزن ولا يُعكس شيء على الفاتورة حتى تُستلم فعلاً (receiveReturn) —
   * فالمخزون لا يُظهر بضاعة ليست على الرف، وذمة الجهة تبقى عليها حتى تعيدها.
   * تكلفة الجهة تبقى (المشوار تم) وتُحسم في التسوية.
   */
  async fail(
    id: string,
    dto: FailDeliveryOrderDto,
    tenantId: string,
    userId?: string,
    at?: Date,
  ): Promise<DeliveryOrder> {
    const reasonCode = knownFailReason(dto.reasonCode);
    const reason =
      dto.reason?.trim() ||
      (reasonCode ? DELIVERY_FAIL_REASON_LABELS[reasonCode] : null);
    if (!reason) throw new BadRequestException('سبب عدم التسليم مطلوب');
    await this.dataSource.transaction(async (manager) => {
      const order = await this.lockOrder(manager, id, tenantId);
      assertOrderStatus(order, [DeliveryOrderStatus.OUT], 'تسجيل عدم تسليم');
      await manager.update(
        DeliveryOrder,
        { id, tenantId },
        {
          status: DeliveryOrderStatus.FAILED,
          failedAt: eventTime(at, order.dispatchedAt),
          failReason: reason.slice(0, 300),
          failReasonCode: reasonCode,
          codAmount: 0,
        },
      );
    });
    this.emitStatus(tenantId, id, DeliveryOrderStatus.FAILED, userId);
    return this.findOrder(id, tenantId);
  }

  /**
   * استلام بضاعة أوردر لم يُسلَّم في المخزن: مرتجع كامل يعيدها (أو يعيدها ثم
   * يخرجها تالفة) ويعكس ما سُجّل على الفاتورة بنفس طريقته — فتسقط ذمة الجهة
   * عن قيمتها. بعدها فقط يدخل الأوردر التسوية.
   */
  async receiveReturn(
    id: string,
    dto: ReceiveDeliveryReturnDto,
    tenantId: string,
    userId?: string,
  ): Promise<DeliveryOrder> {
    await this.dataSource.transaction(async (manager) => {
      const order = await this.lockOrder(manager, id, tenantId);
      assertOrderStatus(order, [DeliveryOrderStatus.FAILED], 'استلام مرتجع');
      if (order.returnId) {
        throw new ConflictException(
          `بضاعة الأوردر ${order.number} استُلمت من قبل`,
        );
      }
      const receivedAt = new Date();
      const returnId = await this.reverseInvoice(
        manager,
        order,
        `أوردر توصيل ${order.number} لم يُسلَّم: ${order.failReason ?? ''}`.trim(),
        tenantId,
        userId,
        receivedAt,
        { reasonCode: 'delivery_failed', condition: dto.condition },
      );
      await manager.update(
        DeliveryOrder,
        { id, tenantId },
        { returnId, returnReceivedAt: receivedAt },
      );
    });
    return this.findOrder(id, tenantId);
  }

  /**
   * مرتجع كامل لفاتورة صادرة: تعود البضاعة للمخزن، ويُعكس ما سُجّل عليها بنفس
   * طريقته (تحصيل الجهة، أو ردّ المدفوع مقدماً للعميل).
   */
  private async reverseInvoice(
    manager: EntityManager,
    order: DeliveryOrder,
    reason: string,
    tenantId: string,
    userId?: string,
    at: Date = new Date(),
    extra: {
      reasonCode?: 'delivery_failed' | 'order_cancelled';
      condition?: ReturnCondition;
    } = {},
  ): Promise<string> {
    const timezone = await tenantTimezoneOf(manager, tenantId);
    const invoice = await this.invoices.lock(
      manager,
      order.invoiceId,
      tenantId,
    );
    return this.returns.returnInFull(
      manager,
      invoice.id,
      {
        returnDate: dateOnly(at, timezone),
        reason: reason.slice(0, 500),
        reasonCode: extra.reasonCode ?? null,
        condition: extra.condition,
        issuedAt: at,
        refund:
          invoice.paidAmount > 0
            ? {
                method:
                  order.paymentMode === DeliveryPaymentMode.COD
                    ? SalesPaymentMethod.COURIER
                    : (order.prepaidMethod as SalesPaymentMethod),
                amount: invoice.paidAmount,
                reference: order.trackingNumber ?? order.number,
              }
            : undefined,
      },
      tenantId,
      userId,
    );
  }

  /**
   * إلغاء قبل الخروج (بسببه من القائمة الثابتة). أوردر لوحة التوصيل: تُلغى
   * مسودة فاتورته. أوردر الكاشير (فاتورته صدرت عند البيع): مرتجع كامل يعيد
   * البضاعة ويعكس المسجَّل. الأوردر وفاتورته في معاملة واحدة.
   */
  async cancel(
    id: string,
    tenantId: string,
    userId?: string,
    dto: CancelDeliveryOrderDto = {},
  ): Promise<DeliveryOrder> {
    const note = dto.note?.trim() || null;
    await this.dataSource.transaction(async (manager) => {
      const order = await this.lockOrder(manager, id, tenantId);
      assertOrderStatus(
        order,
        [DeliveryOrderStatus.NEW, DeliveryOrderStatus.ASSIGNED],
        'إلغاء',
      );
      const invoice = await this.invoices.lock(
        manager,
        order.invoiceId,
        tenantId,
      );
      let returnId: string | null = null;
      if (invoice.status === SalesInvoiceStatus.ISSUED) {
        const why = dto.reason
          ? DELIVERY_CANCEL_REASON_LABELS[dto.reason]
          : note;
        returnId = await this.reverseInvoice(
          manager,
          order,
          `إلغاء أوردر التوصيل ${order.number}${why ? `: ${why}` : ''}`,
          tenantId,
          userId,
          new Date(),
          { reasonCode: 'order_cancelled' },
        );
      } else {
        await this.invoices.cancelWithin(manager, invoice.id, tenantId, {
          delivery: true,
        });
      }
      await manager.update(
        DeliveryOrder,
        { id, tenantId },
        {
          status: DeliveryOrderStatus.CANCELLED,
          cancelledAt: new Date(),
          cancelReason: dto.reason ?? null,
          cancelNote: note,
          ...(returnId ? { returnId, codAmount: 0 } : {}),
        },
      );
    });
    return this.findOrder(id, tenantId);
  }

  // ══════════════════════════ التسويات ══════════════════════════

  async findSettlements(
    tenantId: string,
    query: DeliverySettlementQueryDto,
  ): Promise<Paginated<DeliverySettlement>> {
    const { page, limit, skip } = resolvePagination(query);
    const [data, total] = await this.settlements.findAndCount({
      where: {
        tenantId,
        ...(query.agentId ? { agentId: query.agentId } : {}),
      },
      relations: { agent: true },
      withDeleted: true,
      order: { settledAt: 'DESC' },
      skip,
      take: limit,
    });
    return paginated(data, total, page, limit);
  }

  async findSettlement(
    id: string,
    tenantId: string,
  ): Promise<DeliverySettlement & { orders: DeliveryOrder[] }> {
    const settlement = await this.settlements.findOne({
      where: { id, tenantId },
      relations: { agent: true },
      withDeleted: true,
    });
    if (!settlement) throw new NotFoundException('التسوية غير موجودة');
    const orders = await this.orderQuery(tenantId)
      .andWhere('o.settlementId = :id', { id })
      .orderBy('o.number', 'ASC')
      .getMany();
    return Object.assign(settlement, { orders });
  }

  /**
   * تسوية جهة: تُغلق أوردرات انتهت (سُلّمت، أو رجعت واستُلمت بضاعتها).
   * المتوقع = ما حصّلته من أوردرات التحصيل المسلّمة − رسومها + العجز المرحّل
   * عليها من تسويتها السابقة، والفرق عن المستلم فعلاً يُسجَّل (سالب = عجز).
   * العجز إما يُرحَّل عليها للتسوية القادمة (carry) أو يُشطب (write_off).
   * تسوية بلا أوردرات جائزة لسداد عجز مرحّل وحده.
   */
  async settle(
    dto: CreateDeliverySettlementDto,
    tenantId: string,
    userId?: string,
  ): Promise<DeliverySettlement & { orders: DeliveryOrder[] }> {
    const agent = await this.findAgent(dto.agentId, tenantId);
    const orderIds = [...new Set(dto.orderIds)];
    const decimals = await moneyDecimalsOf(this.dataSource.manager, tenantId);

    const id = await this.dataSource.transaction(async (manager) => {
      // قفل الجهة: تسويتان متزامنتان لا تستهلكان العجز المرحّل نفسه مرتين
      await manager.query(
        `SELECT 1 FROM "delivery_agents" WHERE "id" = $1 AND "tenantId" = $2 FOR UPDATE`,
        [agent.id, tenantId],
      );
      const previousDue = roundMoney(
        (await this.carriedDues(tenantId, agent.id, manager)).get(agent.id) ??
          0,
        decimals,
      );
      if (!orderIds.length && previousDue === 0) {
        throw new BadRequestException('اختر أوردراً واحداً على الأقل');
      }
      const orders = orderIds.length
        ? await manager.find(DeliveryOrder, {
            where: { tenantId, id: In(orderIds) },
            lock: { mode: 'pessimistic_write' },
          })
        : [];
      if (orders.length !== orderIds.length) {
        throw new NotFoundException('بعض الأوردرات غير موجودة');
      }
      for (const order of orders) {
        assertWarehouseVisible(order.warehouseId, ORDER_NOT_FOUND);
        if (order.agentId !== agent.id) {
          throw new BadRequestException(
            `الأوردر ${order.number} ليس مع "${agent.name}"`,
          );
        }
        if (order.settlementId) {
          throw new BadRequestException(`الأوردر ${order.number} سُوّي من قبل`);
        }
        if (!FINISHED_STATUSES.includes(order.status)) {
          throw new BadRequestException(
            `الأوردر ${order.number} حالته "${STATUS_LABEL[order.status]}" — التسوية للمسلَّم أو الراجع فقط`,
          );
        }
        if (order.status === DeliveryOrderStatus.FAILED && !order.returnId) {
          throw new BadRequestException(
            `بضاعة الأوردر ${order.number} ما زالت مع الجهة — استلمها في المخزن أولاً`,
          );
        }
      }

      const collectedTotal = sumMoney(
        orders
          .filter((o) => o.status === DeliveryOrderStatus.DELIVERED)
          .map((o) => o.codAmount),
      );
      const feesTotal = roundMoney(
        dto.feesTotal ?? sumMoney(orders.map((o) => o.agentFee)),
        decimals,
      );
      const expectedAmount = sumMoney([
        collectedTotal,
        -feesTotal,
        previousDue,
      ]);
      const receivedAmount = roundMoney(dto.receivedAmount, decimals);
      const difference = sumMoney([receivedAmount, -expectedAmount]);
      const carriedDue =
        dto.shortageAction === 'carry' && difference < 0 ? -difference : 0;

      const number = await nextDocumentNumber(
        manager,
        'delivery_settlements',
        SETTLEMENT_PREFIX,
        tenantId,
      );
      const settlement = await manager.save(
        manager.create(DeliverySettlement, {
          tenantId,
          number,
          agentId: agent.id,
          settledAt: new Date(),
          ordersCount: orders.length,
          collectedTotal,
          feesTotal,
          previousDue,
          expectedAmount,
          receivedAmount,
          difference,
          carriedDue,
          status: DeliverySettlementStatus.POSTED,
          method: dto.method,
          note: dto.note ?? null,
          createdById: userId ?? null,
        }),
      );
      if (orderIds.length) {
        await manager.update(
          DeliveryOrder,
          { tenantId, id: In(orderIds) },
          { settlementId: settlement.id },
        );
      }
      return settlement.id;
    });

    return this.findSettlement(id, tenantId);
  }

  /**
   * إلغاء تسوية خاطئة (بسببها): أوردراتها تعود غير مسوّاة، والعجز المرحّل
   * يعود كما كان قبلها، وقيدها يُعكس بتاريخ الإلغاء. آخر تسوية سارية للجهة
   * فقط — ما بعدها بُني على مرحّلها.
   */
  async cancelSettlement(
    id: string,
    dto: CancelDeliverySettlementDto,
    tenantId: string,
    userId?: string,
  ): Promise<DeliverySettlement & { orders: DeliveryOrder[] }> {
    await this.dataSource.transaction(async (manager) => {
      const current = await manager.findOne(DeliverySettlement, {
        where: { id, tenantId },
      });
      if (!current) throw new NotFoundException('التسوية غير موجودة');
      await manager.query(
        `SELECT 1 FROM "delivery_agents" WHERE "id" = $1 AND "tenantId" = $2 FOR UPDATE`,
        [current.agentId, tenantId],
      );
      const settlement = await manager.findOne(DeliverySettlement, {
        where: { id, tenantId },
        lock: { mode: 'pessimistic_write' },
      });
      if (settlement?.status !== DeliverySettlementStatus.POSTED) {
        throw new ConflictException('التسوية ملغاة من قبل');
      }
      const [latest] = await manager.query<{ id: string; number: string }[]>(
        `SELECT "id", "number" FROM "delivery_settlements"
          WHERE "tenantId" = $1 AND "agentId" = $2 AND "status" = 'posted'
            AND "deletedAt" IS NULL
          ORDER BY "settledAt" DESC, "createdAt" DESC LIMIT 1`,
        [tenantId, settlement.agentId],
      );
      if (latest && latest.id !== id) {
        throw new BadRequestException(
          `لا تُلغى إلا آخر تسوية للجهة — ألغِ ${latest.number} أولاً`,
        );
      }
      await manager.update(
        DeliveryOrder,
        { tenantId, settlementId: id },
        { settlementId: null },
      );
      await manager.update(
        DeliverySettlement,
        { id, tenantId },
        {
          status: DeliverySettlementStatus.CANCELLED,
          cancelledAt: new Date(),
          cancelledById: userId ?? null,
          cancelReason: dto.reason,
          cancelNote: dto.note?.trim() || null,
        },
      );
    });
    return this.findSettlement(id, tenantId);
  }

  // ══════════════════════════ شاشة الكاشير ══════════════════════════

  /**
   * ما تحتاجه شاشة الكاشير لتبيع "توصيل" بلا إنترنت: صنف رسوم التوصيل
   * والطيارون والشركات النشطة والمناطق.
   */
  async posOptions(tenantId: string): Promise<PosDeliveryOptions> {
    const [feeProduct, agents, zones] = await Promise.all([
      this.deliveryFeeProduct(tenantId),
      this.agents.find({
        where: { tenantId, isActive: true },
        order: { name: 'ASC' },
      }),
      this.zones.find({
        where: { tenantId, isActive: true },
        order: { name: 'ASC' },
      }),
    ]);
    return {
      feeProductId: feeProduct.id,
      agents: agents.map((a) => ({
        id: a.id,
        type: a.type,
        name: a.name,
        defaultFee: a.defaultFee,
        codFeePercent: a.codFeePercent,
      })),
      zones: zones.map((z) => ({
        id: z.id,
        name: z.name,
        fee: z.fee,
        estimatedMinutes: z.estimatedMinutes ?? null,
      })),
    };
  }

  /**
   * أوردر لفاتورة باعها الكاشير "توصيل" (صدرت وطُبعت، ربما بلا إنترنت). البيع
   * وقع فعلاً، فهنا نسجّل ولا نفاوض: جهة أو منطقة لم تعد موجودة تُترك فارغة
   * بدل رفض الأوردر. رفع الفاتورة نفسها مرتين لا يكرر الأوردر.
   *
   * التحصيل عند الاستلام = ما سُجّل على الفاتورة بطريقة courier.
   */
  async recordFromPos(
    input: PosDeliveryRecord,
    tenantId: string,
  ): Promise<{ order: DeliveryOrder; duplicate: boolean }> {
    const existing = await this.orders.findOne({
      where: { tenantId, invoiceId: input.invoice.id },
    });
    if (existing) return { order: existing, duplicate: true };

    const { delivery, invoice } = input;
    const [zone, agent] = await Promise.all([
      delivery.zoneId
        ? this.zones.findOne({ where: { id: delivery.zoneId, tenantId } })
        : null,
      delivery.agentId
        ? this.agents.findOne({ where: { id: delivery.agentId, tenantId } })
        : null,
    ]);

    const codAmount = sumMoney(
      input.payments
        .filter((p) => p.method === SalesPaymentMethod.COURIER)
        .map((p) => p.amount),
    );
    const prepaid = input.payments.find(
      (p) => p.method !== SalesPaymentMethod.COURIER,
    );
    const at = input.issuedAt;
    const dispatched = !!agent && !!delivery.dispatchNow;

    try {
      const order = await this.dataSource.transaction(async (manager) => {
        const number = await nextDocumentNumber(
          manager,
          'delivery_orders',
          ORDER_PREFIX,
          tenantId,
        );
        return manager.save(
          manager.create(DeliveryOrder, {
            tenantId,
            number,
            invoiceId: invoice.id,
            warehouseId: invoice.warehouseId,
            customerId: invoice.customerId ?? null,
            recipientName: delivery.recipientName.trim(),
            phone: delivery.phone.trim(),
            address: delivery.address.trim(),
            // بيع الكاشير وقع فعلاً: موقع غير صالح يُهمل ولا يُرفض به
            ...geoPoint(delivery.latitude, delivery.longitude, false),
            zoneId: zone?.id ?? null,
            agentId: agent?.id ?? null,
            status: dispatched
              ? DeliveryOrderStatus.OUT
              : agent
                ? DeliveryOrderStatus.ASSIGNED
                : DeliveryOrderStatus.NEW,
            paymentMode:
              codAmount > 0
                ? DeliveryPaymentMode.COD
                : DeliveryPaymentMode.PREPAID,
            prepaidMethod:
              codAmount > 0
                ? null
                : (prepaid?.method ?? SalesPaymentMethod.CASH),
            codAmount,
            deliveryFee: delivery.deliveryFee ?? 0,
            agentFee: agent
              ? (delivery.agentFee ??
                (await suggestedAgentFee(manager, agent, codAmount, tenantId)))
              : 0,
            trackingNumber: delivery.trackingNumber?.trim() || null,
            trackingToken: newTrackingToken(),
            deliveryCode: newDeliveryCode(),
            expectedMinutes: zone?.estimatedMinutes ?? null,
            note: delivery.note ?? null,
            assignedAt: agent ? at : null,
            dispatchedAt: dispatched ? at : null,
            source: DeliveryOrderSource.POS,
            deviceId: input.deviceId,
            createdById: input.userId ?? null,
          }),
        );
      });
      if (dispatched) {
        this.emitStatus(tenantId, order.id, DeliveryOrderStatus.OUT);
      }
      return { order, duplicate: false };
    } catch (error) {
      // رفعان متزامنان لنفس الفاتورة: الفهرس الفريد على invoiceId حسمها
      const raced = await this.orders.findOne({
        where: { tenantId, invoiceId: invoice.id },
      });
      if (raced) return { order: raced, duplicate: true };
      throw error;
    }
  }

  // ══════════════════════════ شاشة الطيار ══════════════════════════

  /**
   * رابط شاشة الطيار على جواله: مفتاح عشوائي يُعرض مرة واحدة الآن ولا تُحفظ
   * إلا بصمته. رابط جديد يُبطل القديم (جوال ضاع أو طيار ترك العمل).
   */
  async issueDriverAccess(
    id: string,
    tenantId: string,
  ): Promise<{ agentId: string; key: string }> {
    const agent = await this.findAgent(id, tenantId);
    if (agent.type !== DeliveryAgentType.DRIVER) {
      throw new BadRequestException(
        'شاشة الجوال للطيارين — شركة الشحن تُتابع من لوحة التوصيل',
      );
    }
    const key = generateDeviceKey();
    await this.agents.update(
      { id, tenantId },
      { accessKeyHash: hashDeviceKey(key), accessIssuedAt: new Date() },
    );
    return { agentId: id, key };
  }

  /** إيقاف رابط الطيار: شاشته تتوقف فوراً */
  async revokeDriverAccess(id: string, tenantId: string): Promise<void> {
    await this.findAgent(id, tenantId);
    await this.agents.update(
      { id, tenantId },
      { accessKeyHash: null, accessIssuedAt: null },
    );
  }

  /** يتحقق من مفتاح الطيار. null = رابط غير صالح أو أُبطل */
  async authenticateDriver(
    agentId: string,
    key: string,
  ): Promise<DeliveryAgent | null> {
    const agent = await this.agents
      .createQueryBuilder('agent')
      .addSelect('agent.accessKeyHash')
      .where('agent.id = :agentId', { agentId })
      .getOne();
    if (
      !agent?.accessKeyHash ||
      agent.type !== DeliveryAgentType.DRIVER ||
      !deviceKeyMatches(key, agent.accessKeyHash)
    ) {
      return null;
    }
    delete agent.accessKeyHash;
    await this.agents.update({ id: agent.id }, { lastSeenAt: new Date() });
    return agent;
  }

  /** شاشة الطيار: أوردراته المفتوحة، وما أنهاه اليوم، وما معه من مال */
  async driverBoard(agent: DeliveryAgent): Promise<DriverBoard> {
    const { tenantId } = agent;
    const zone = await tenantTimezoneOf(this.dataSource.manager, tenantId);
    const today = startOfDayInZone(dateOnly(new Date(), zone), zone)!;

    const orders = await this.orderQuery(tenantId)
      .leftJoinAndSelect('invoice.lines', 'line')
      .andWhere('o.agentId = :agentId', { agentId: agent.id })
      .andWhere(
        `(o.status IN (:...open) OR (o.status IN (:...finished)
          AND COALESCE(o.deliveredAt, o.failedAt) >= :today))`,
        {
          open: [DeliveryOrderStatus.ASSIGNED, DeliveryOrderStatus.OUT],
          finished: FINISHED_STATUSES,
          today,
        },
      )
      .orderBy('o.createdAt', 'ASC')
      .addOrderBy('line.sortOrder', 'ASC')
      .getMany();

    const [company] = await this.dataSource.query<
      {
        name: string;
        country: string | null;
        currency: string | null;
        timezone: string | null;
      }[]
    >(
      `SELECT "companyName" AS "name", "country", "currency", "timezone"
         FROM tenants WHERE "id" = $1`,
      [tenantId],
    );
    // نفس قاعدة الكاشير: الدولة تحدد العملة والتوقيت إن لم يُضبطا
    const country = getCountry(company?.country);
    const stats = (await this.agentStats(tenantId, agent.id)).get(agent.id);
    const codeRequired = await this.settings.requiresCode(tenantId);
    return {
      agent: {
        id: agent.id,
        name: agent.name,
        heldAmount: stats?.held ?? 0,
        unsettledCount: stats?.unsettled ?? 0,
        pendingReturnCount: stats?.pendingReturns ?? 0,
      },
      company: company?.name ?? '',
      codeRequired,
      tenant: {
        country: country.code,
        currency: company?.currency ?? country.currency,
        timezone: company?.timezone ?? country.timezone,
      },
      orders,
    };
  }

  /** الطيار يتصرف في أوردراته وحده */
  async assertDriverOrder(
    agent: DeliveryAgent,
    orderId: string,
  ): Promise<void> {
    const owns = await this.orders.exists({
      where: { id: orderId, tenantId: agent.tenantId, agentId: agent.id },
    });
    if (!owns) throw new NotFoundException(ORDER_NOT_FOUND);
  }

  /**
   * يرفع ما سجّله الطيار على جواله بترتيبه (ربما بلا إنترنت لساعات). كل
   * عملية مستقلة: فشل واحدة لا يوقف ما بعدها، والنتيجة تعود لكل عملية
   * بمعرّفها ليحذفها الجوال من طابوره أو يعرض سبب رفضها.
   *
   * العملية تطلب حالة، فإعادة رفعها لا تكررها: أوردر بلغ الحالة المطلوبة (أو
   * ما بعدها للاستلام) ← duplicate. وقت الحدث من الجوال (انظر eventTime).
   * أوردر أُلغي أو أُسند لغيره أثناء انقطاع الجوال يُرفض بسببه — البضاعة مع
   * الطيار، والإدارة تحسم.
   */
  async syncDriver(
    agent: DeliveryAgent,
    operations: DriverOperationDto[],
  ): Promise<{ results: DriverOperationResult[] }> {
    const results: DriverOperationResult[] = [];
    for (const operation of operations) {
      results.push(await this.runDriverOperation(agent, operation));
    }
    return { results };
  }

  private async runDriverOperation(
    agent: DeliveryAgent,
    op: DriverOperationDto,
  ): Promise<DriverOperationResult> {
    const { tenantId } = agent;
    const done = (order: DeliveryOrder | null) =>
      !!order &&
      order.agentId === agent.id &&
      DRIVER_DONE_STATUSES[op.type].includes(order.status);

    const order = await this.orders.findOne({
      where: { id: op.orderId, tenantId },
    });
    if (!order) {
      return { id: op.id, status: 'error', message: ORDER_NOT_FOUND };
    }
    if (order.agentId !== agent.id) {
      return {
        id: op.id,
        status: 'error',
        message: `الأوردر ${order.number} لم يعد مسنداً لك — راجع المدير`,
      };
    }
    if (done(order)) return { id: op.id, status: 'duplicate' };
    if (order.status === DeliveryOrderStatus.CANCELLED) {
      return {
        id: op.id,
        status: 'error',
        message: `أُلغي الأوردر ${order.number} من الإدارة — أعد البضاعة للمحل`,
      };
    }

    const at = new Date(op.occurredAt);
    try {
      switch (op.type) {
        case 'pickup':
          await this.dispatch(order.id, tenantId, undefined, at);
          break;
        case 'deliver':
          await this.deliver(order.id, tenantId, at, {
            via: 'driver_offline',
            code: op.code,
          });
          break;
        case 'fail':
          await this.fail(
            order.id,
            {
              reasonCode: knownFailReason(op.reasonCode) ?? undefined,
              // رمز لا يعرفه السيرفر (جوال أحدث) لا يرفض العملية: يُحفظ نصاً
              reason:
                op.reason ??
                (knownFailReason(op.reasonCode)
                  ? undefined
                  : `لم يُسلَّم (${op.reasonCode})`),
            },
            tenantId,
            undefined,
            at,
          );
          break;
      }
      return { id: op.id, status: 'ok' };
    } catch (error) {
      // رفعان متزامنان لنفس العملية: من سبق نفّذها، والثاني مكرر لا خطأ
      const now = await this.orders.findOne({
        where: { id: order.id, tenantId },
      });
      if (done(now)) return { id: op.id, status: 'duplicate' };
      return {
        id: op.id,
        status: 'error',
        message: error instanceof Error ? error.message : 'خطأ غير متوقع',
      };
    }
  }

  // ══════════════════════════ مساعدات ══════════════════════════

  private orderQuery(tenantId: string) {
    const qb = this.orders
      .createQueryBuilder('o')
      // الجهة أو المنطقة المحذوفة تبقى ظاهرة على أوردراتها القديمة
      .withDeleted()
      .leftJoinAndSelect('o.agent', 'agent')
      .leftJoinAndSelect('o.zone', 'zone')
      .leftJoin('o.invoice', 'invoice')
      .addSelect([
        'invoice.id',
        'invoice.number',
        'invoice.status',
        'invoice.total',
        'invoice.paidAmount',
        'invoice.returnedAmount',
        'invoice.customerId',
      ])
      .where('o.tenantId = :tenantId', { tenantId })
      .andWhere('o.deletedAt IS NULL');
    return restrictToScopedWarehouses(qb, 'o.warehouseId');
  }

  private async lockOrder(
    manager: EntityManager,
    id: string,
    tenantId: string,
  ): Promise<DeliveryOrder> {
    const order = await manager.findOne(DeliveryOrder, {
      where: { id, tenantId },
      lock: { mode: 'pessimistic_write' },
    });
    if (!order) throw new NotFoundException(ORDER_NOT_FOUND);
    assertWarehouseVisible(order.warehouseId, ORDER_NOT_FOUND);
    return order;
  }

  /** كود تسليم الأوردر (عمود لا يُقرأ افتراضياً) */
  private async codeOf(
    manager: EntityManager,
    id: string,
    tenantId: string,
  ): Promise<string | null> {
    const row = await manager
      .createQueryBuilder(DeliveryOrder, 'o')
      .select(['o.id', 'o.deliveryCode'])
      .where('o.id = :id AND o.tenantId = :tenantId', { id, tenantId })
      .getOne();
    return row?.deliveryCode ?? null;
  }

  /** بعد الـ commit: رسالة العميل وغيرها تُقرَّر عند من يستمع */
  private emitStatus(
    tenantId: string,
    orderId: string,
    status:
      | DeliveryOrderStatus.OUT
      | DeliveryOrderStatus.DELIVERED
      | DeliveryOrderStatus.FAILED,
    actorUserId?: string,
  ): void {
    this.events.emit('delivery.status_changed', {
      tenantId,
      actorUserId: actorUserId ?? null,
      orderId,
      status,
    });
  }

  private async activeAgent(
    id: string,
    tenantId: string,
  ): Promise<DeliveryAgent> {
    const agent = await this.agents.findOne({ where: { id, tenantId } });
    if (!agent) throw new NotFoundException('جهة التوصيل غير موجودة');
    if (!agent.isActive) {
      throw new BadRequestException(`"${agent.name}" موقوف`);
    }
    return agent;
  }

  private async activeZone(
    id: string,
    tenantId: string,
  ): Promise<DeliveryZone> {
    const zone = await this.findZone(id, tenantId);
    if (!zone.isActive) {
      throw new BadRequestException(`منطقة "${zone.name}" موقوفة`);
    }
    return zone;
  }

  /**
   * صنف خدمة "رسوم التوصيل" تُفوتر به الرسوم على العميل (بلا مخزون، بضريبة
   * الشركة الافتراضية). يُنشأ تلقائياً أول مرة ويُعاد تفعيله إن أُوقف.
   */
  private async deliveryFeeProduct(tenantId: string): Promise<Product> {
    const existing = await this.dataSource.manager.findOne(Product, {
      where: { tenantId, sku: DELIVERY_FEE_SKU },
    });
    if (existing) {
      if (!existing.isActive) {
        await this.dataSource.manager.update(
          Product,
          { id: existing.id, tenantId },
          { isActive: true },
        );
      }
      return existing;
    }

    // الوحدات الافتراضية تُنشأ عند أول استخدام للأصناف: "قطعة" للخدمة
    await this.catalogSettings.ensureDefaults(tenantId);
    const units = await this.dataSource.manager.find(Unit, {
      where: { tenantId, isActive: true },
      order: { createdAt: 'ASC' },
    });
    const unit =
      units.find((u) => u.name === SERVICE_UNIT_NAME) ??
      units.find((u) => !u.allowsFractions) ??
      units[0];
    if (!unit) {
      throw new BadRequestException(
        'أضف وحدة قياس واحدة على الأقل لتُفوتر رسوم التوصيل',
      );
    }
    try {
      return await this.products.create(
        {
          name: DELIVERY_FEE_NAME,
          sku: DELIVERY_FEE_SKU,
          type: ProductType.SERVICE,
          baseUnitId: unit.id,
          salePrice: 0,
          openPrice: true,
        },
        tenantId,
      );
    } catch (error) {
      // طلبان متزامنان أنشآه معاً: نأخذ ما أنشأه الآخر
      const raced = await this.dataSource.manager.findOne(Product, {
        where: { tenantId, sku: DELIVERY_FEE_SKU },
      });
      if (raced) return raced;
      throw error;
    }
  }
}

/** طريقة الدفع المقدّم: إجبارية للمدفوع مقدماً، ولا معنى لها للتحصيل */
function paymentMethodOf(
  mode: DeliveryPaymentMode,
  method?: SalesPaymentMethod,
): string | null {
  if (mode === DeliveryPaymentMode.COD) return null;
  if (!method) {
    throw new BadRequestException(
      'المدفوع مقدماً: حدّد كيف دُفع (تحويل، بطاقة…)',
    );
  }
  return method;
}

/** تكلفة الجهة المقترحة: أجرتها الثابتة + نسبة التحصيل من المبلغ */
async function suggestedAgentFee(
  manager: EntityManager,
  agent: DeliveryAgent,
  codAmount: number,
  tenantId: string,
): Promise<number> {
  const decimals = await moneyDecimalsOf(manager, tenantId);
  return roundMoney(
    new Decimal(agent.defaultFee).plus(
      new Decimal(codAmount).mul(agent.codFeePercent).div(100),
    ),
    decimals,
  );
}

/**
 * وقت حدث على الأوردر (خروج، تسليم، عدم تسليم). من الجوال قد يسبق التسجيل
 * بساعات؛ ساعة الجوال قد تخطئ، فلا يتجاوز الآن ولا يسبق الحدث السابق.
 */
/**
 * موقع المستلم: الاثنان معاً أو لا شيء. strict (لوحة التحكم) يرفض الناقص
 * والخارج عن النطاق؛ غيره (بيع كاشير وقع فعلاً) يهمله بصمت.
 */
function geoPoint(
  latitude: number | null | undefined,
  longitude: number | null | undefined,
  strict: boolean,
): { latitude: number | null; longitude: number | null } {
  const none = { latitude: null, longitude: null };
  const hasLat = latitude !== null && latitude !== undefined;
  const hasLng = longitude !== null && longitude !== undefined;
  if (!hasLat && !hasLng) return none;

  const valid =
    hasLat &&
    hasLng &&
    Number.isFinite(latitude) &&
    Number.isFinite(longitude) &&
    Math.abs(latitude) <= 90 &&
    Math.abs(longitude) <= 180;
  if (valid) {
    // دقة العمود: 6 خانات (≈ 10 سم)
    return {
      latitude: Math.round(latitude * 1e6) / 1e6,
      longitude: Math.round(longitude * 1e6) / 1e6,
    };
  }
  if (strict) {
    throw new BadRequestException('موقع المستلم: أدخل خطي العرض والطول معاً');
  }
  return none;
}

/** إحصاءات الجهة على حقولها المحسوبة */
function applyAgentStats(agent: DeliveryAgent, stats?: AgentStats): void {
  agent.heldAmount = stats?.held ?? 0;
  agent.outCount = stats?.out ?? 0;
  agent.unsettledCount = stats?.unsettled ?? 0;
  agent.pendingReturnCount = stats?.pendingReturns ?? 0;
  agent.pendingReturnValue = stats?.pendingReturnValue ?? 0;
  agent.carriedDue = stats?.carriedDue ?? 0;
}

/** سبب عدم تسليم معروف، وغيره يُهمل (عمليات الجوال لا تُرفض بحقل خاطئ) */
function knownFailReason(code?: string | null): DeliveryFailReason | null {
  return code && (DELIVERY_FAIL_REASONS as readonly string[]).includes(code)
    ? (code as DeliveryFailReason)
    : null;
}

function eventTime(at: Date | undefined, notBefore?: Date | null): Date {
  const now = new Date();
  if (!at || Number.isNaN(at.getTime()) || at > now) return now;
  if (notBefore && at < notBefore) return notBefore;
  return at;
}

function assertOrderStatus(
  order: DeliveryOrder,
  allowed: DeliveryOrderStatus[],
  action: string,
): void {
  if (!allowed.includes(order.status)) {
    throw new BadRequestException(
      `لا يمكن ${action} أوردر حالته "${STATUS_LABEL[order.status]}"`,
    );
  }
}
