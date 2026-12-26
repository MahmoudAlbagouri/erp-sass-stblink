// src/modules/purchasing/purchase-orders.service.ts
import {
  BadRequestException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import Decimal from 'decimal.js';
import { DataSource, EntityManager, Repository } from 'typeorm';
import {
  paginated,
  Paginated,
  resolvePagination,
} from '../../common/dto/pagination.dto';
import { nextDocumentNumber } from '../../common/utils/document-number.util';
import { moneyDecimalsOf } from '../../common/utils/money.util';
import { tenantCalendarOf } from '../../common/utils/timezone.util';
import {
  assertWarehouseVisible,
  restrictToScopedWarehouses,
} from '../branches/branch-scope';
import { WarehousesService } from '../inventory/warehouses.service';
import {
  CancelPurchaseOrderDto,
  ClosePurchaseOrderDto,
  CreatePurchaseOrderDto,
  PurchaseLineDto,
  PurchaseOrderLineDto,
  PurchaseOrderQueryDto,
  ReceivePurchaseOrderDto,
  UpdatePurchaseOrderDto,
} from './dto/purchasing.dto';
import {
  PurchaseInvoice,
  PurchaseInvoiceStatus,
} from './entities/purchase-invoice.entity';
import {
  PurchaseOrder,
  PurchaseOrderLine,
  PurchaseOrderStatus,
} from './entities/purchase-order.entity';
import { PURCHASE_ORDER_STATUS_LABEL } from './purchase-order-receipts';
import {
  PurchaseComputedLine,
  PurchaseInvoicesService,
  totalsOf,
} from './purchase-invoices.service';
import { SuppliersService } from './suppliers.service';

const NUMBER_PREFIX = 'PO-';
const EPSILON = new Decimal('0.00005');

/** ما في مسودات استلام وما اعتُمد لكل سطر أمر (بوحدة السطر) */
interface LineUsage {
  pending: Decimal;
  /** خصم الأسطر المربوطة في فواتير غير ملغاة: الاستلام الأخير يأخذ الباقي */
  discount: Decimal;
}

/**
 * أوامر الشراء:
 *   مسودة ──اعتماد──▶ معتمد ──استلام (فواتير شراء معتمدة)──▶ منتهٍ
 *                        └──إغلاق الباقي بسبب──▶ منتهٍ
 *   مسودة/معتمد بلا استلام ──إلغاء بسبب──▶ ملغى
 *
 * الأمر بلا أثر: البضاعة تدخل والمبلغ يُستحق بفاتورة الشراء المعتمدة عليه.
 * «استلام» ينشئ مسودة فاتورة بالمتبقي وبأسعار الأمر، تُراجع ثم تُعتمد.
 */
@Injectable()
export class PurchaseOrdersService {
  constructor(
    @InjectRepository(PurchaseOrder)
    private readonly orders: Repository<PurchaseOrder>,
    private readonly invoices: PurchaseInvoicesService,
    private readonly suppliers: SuppliersService,
    private readonly warehouses: WarehousesService,
    private readonly dataSource: DataSource,
  ) {}

  // ══════════════════════════ القراءة ══════════════════════════

  async findAll(
    tenantId: string,
    query: PurchaseOrderQueryDto,
  ): Promise<Paginated<PurchaseOrder>> {
    const { page, limit, skip } = resolvePagination(query);
    const { today } = await tenantCalendarOf(this.dataSource.manager, tenantId);

    const qb = this.orders
      .createQueryBuilder('po')
      .leftJoinAndSelect('po.supplier', 'supplier')
      .leftJoinAndSelect('po.warehouse', 'warehouse')
      .where('po.tenantId = :tenantId', { tenantId });
    restrictToScopedWarehouses(qb, 'po.warehouseId');

    const search = query.search?.trim();
    if (search) {
      qb.andWhere('(po.number ILIKE :like OR supplier.name ILIKE :like)', {
        like: `%${search}%`,
      });
    }
    if (query.status === 'overdue') {
      qb.andWhere('po.status = :approved', {
        approved: PurchaseOrderStatus.APPROVED,
      }).andWhere('po.expectedDate < :today', { today });
    } else if (query.status) {
      qb.andWhere('po.status = :status', { status: query.status });
    }
    if (query.supplierId) {
      qb.andWhere('po.supplierId = :supplierId', {
        supplierId: query.supplierId,
      });
    }
    if (query.from) qb.andWhere('po.orderDate >= :from', { from: query.from });
    if (query.to) qb.andWhere('po.orderDate <= :to', { to: query.to });

    const [data, total] = await qb
      .orderBy('po.orderDate', 'DESC')
      .addOrderBy('po.createdAt', 'DESC')
      .addOrderBy('po.id', 'ASC')
      .skip(skip)
      .take(limit)
      .getManyAndCount();

    await this.attachProgress(data, tenantId);
    data.forEach((order) => markOverdue(order, today));
    return paginated(data, total, page, limit);
  }

  async findOne(id: string, tenantId: string): Promise<PurchaseOrder> {
    const order = await this.orders.findOne({
      where: { id, tenantId },
      relations: [
        'supplier',
        'warehouse',
        'lines',
        'lines.product',
        'lines.product.baseUnit',
        'lines.unit',
      ],
    });
    if (!order) throw new NotFoundException('أمر الشراء غير موجود');
    assertWarehouseVisible(order.warehouseId, 'أمر الشراء غير موجود');

    order.lines?.sort((a, b) => a.sortOrder - b.sortOrder);
    const usage = await this.lineUsage(this.dataSource.manager, order.id);
    for (const line of order.lines ?? []) {
      line.pendingQuantity = (usage.get(line.id)?.pending ?? new Decimal(0))
        .toDecimalPlaces(4)
        .toNumber();
      line.remainingQuantity = Decimal.max(
        new Decimal(line.quantity).minus(line.receivedQuantity),
        0,
      ).toNumber();
    }
    order.invoices = await this.dataSource.query(
      `SELECT "id", "number", "status", "invoiceDate", "total"::float AS "total"
         FROM purchase_invoices
        WHERE "tenantId" = $1 AND "purchaseOrderId" = $2 AND "deletedAt" IS NULL
        ORDER BY "invoiceDate", "createdAt"`,
      [tenantId, order.id],
    );
    order.receivedPercent = percentOf(order.lines ?? []);
    const { today } = await tenantCalendarOf(this.dataSource.manager, tenantId);
    return markOverdue(order, today);
  }

  // ══════════════════════════ المسودة ══════════════════════════

  async create(
    dto: CreatePurchaseOrderDto,
    tenantId: string,
    userId?: string,
  ): Promise<PurchaseOrder> {
    const supplier = await this.suppliers.findActive(dto.supplierId, tenantId);
    await this.warehouses.findActiveByIds([dto.warehouseId], tenantId);
    const expectedDate =
      dto.expectedDate === undefined
        ? supplier.leadTimeDays !== null && supplier.leadTimeDays !== undefined
          ? addDays(dto.orderDate, supplier.leadTimeDays)
          : null
        : dto.expectedDate;
    assertExpectedDate(dto.orderDate, expectedDate);

    const pricesIncludeTax = dto.pricesIncludeTax ?? false;
    const lines = await this.computeLines(
      dto.lines,
      pricesIncludeTax,
      tenantId,
    );

    const id = await this.dataSource.transaction(async (manager) => {
      const order = await manager.save(
        manager.create(PurchaseOrder, {
          tenantId,
          number: null,
          supplierId: supplier.id,
          warehouseId: dto.warehouseId,
          orderDate: dto.orderDate,
          expectedDate,
          pricesIncludeTax,
          note: dto.note ?? null,
          createdById: userId ?? null,
          ...totalsOf(lines, dto.lines),
        }),
      );
      await this.replaceLines(manager, order.id, tenantId, lines);
      return order.id;
    });
    return this.findOne(id, tenantId);
  }

  async update(
    id: string,
    dto: UpdatePurchaseOrderDto,
    tenantId: string,
  ): Promise<PurchaseOrder> {
    const current = await this.findOne(id, tenantId);
    assertStatus(current, PurchaseOrderStatus.DRAFT, 'تعديل');

    const supplierId = dto.supplierId ?? current.supplierId;
    const warehouseId = dto.warehouseId ?? current.warehouseId;
    if (dto.supplierId) await this.suppliers.findActive(supplierId, tenantId);
    if (dto.warehouseId) {
      await this.warehouses.findActiveByIds([warehouseId], tenantId);
    }
    const orderDate = dto.orderDate ?? current.orderDate;
    const expectedDate =
      dto.expectedDate !== undefined
        ? dto.expectedDate
        : (current.expectedDate ?? null);
    assertExpectedDate(orderDate, expectedDate);

    const pricesIncludeTax = dto.pricesIncludeTax ?? current.pricesIncludeTax;
    const lineInputs: PurchaseOrderLineDto[] =
      dto.lines ??
      (current.lines ?? []).map((line) => ({
        productId: line.productId,
        unitId: line.unitId,
        quantity: line.quantity,
        unitPrice: line.unitPrice,
        discount: line.discount,
        taxRateId: line.taxRateId ?? undefined,
      }));
    const lines = await this.computeLines(
      lineInputs,
      pricesIncludeTax,
      tenantId,
    );

    await this.dataSource.transaction(async (manager) => {
      const order = await this.lock(manager, id, tenantId);
      assertStatus(order, PurchaseOrderStatus.DRAFT, 'تعديل');
      await manager.update(
        PurchaseOrder,
        { id, tenantId },
        {
          supplierId,
          warehouseId,
          orderDate,
          expectedDate,
          pricesIncludeTax,
          ...(dto.note !== undefined ? { note: dto.note } : {}),
          ...totalsOf(lines, lineInputs),
        },
      );
      await this.replaceLines(manager, id, tenantId, lines);
    });
    return this.findOne(id, tenantId);
  }

  // ══════════════════════════ الاعتماد والإنهاء ══════════════════════════

  /** اعتماد الأمر (إرساله للمورد): يأخذ رقمه ويصير قابلاً للاستلام */
  async approve(
    id: string,
    tenantId: string,
    userId?: string,
  ): Promise<PurchaseOrder> {
    await this.dataSource.transaction(async (manager) => {
      const order = await this.lock(manager, id, tenantId);
      assertStatus(order, PurchaseOrderStatus.DRAFT, 'اعتماد');
      await this.suppliers.findActive(order.supplierId, tenantId, manager);
      const number = await nextDocumentNumber(
        manager,
        'purchase_orders',
        NUMBER_PREFIX,
        tenantId,
      );
      await manager.update(
        PurchaseOrder,
        { id, tenantId },
        {
          number,
          status: PurchaseOrderStatus.APPROVED,
          approvedAt: new Date(),
          approvedById: userId ?? null,
        },
      );
    });
    return this.findOne(id, tenantId);
  }

  /** إلغاء أمر لم يُستلم عليه شيء (مسودة أو معتمد) بسببه */
  async cancel(
    id: string,
    dto: CancelPurchaseOrderDto,
    tenantId: string,
    userId?: string,
  ): Promise<PurchaseOrder> {
    assertNote(dto.reason, dto.note);
    await this.dataSource.transaction(async (manager) => {
      const order = await this.lock(manager, id, tenantId);
      if (
        order.status !== PurchaseOrderStatus.DRAFT &&
        order.status !== PurchaseOrderStatus.APPROVED
      ) {
        throw new BadRequestException(
          `لا يمكن إلغاء أمر حالته "${PURCHASE_ORDER_STATUS_LABEL[order.status]}"`,
        );
      }
      const lines = await manager.find(PurchaseOrderLine, {
        where: { orderId: id, tenantId },
      });
      if (lines.some((line) => line.receivedQuantity > 0)) {
        throw new BadRequestException(
          'استُلم جزء من الأمر — أغلق الباقي بسببه بدل الإلغاء',
        );
      }
      await this.assertNoPendingReceipts(manager, id, tenantId);
      await manager.update(
        PurchaseOrder,
        { id, tenantId },
        {
          status: PurchaseOrderStatus.CANCELLED,
          cancelReason: dto.reason,
          cancelNote: dto.note?.trim() || null,
          cancelledAt: new Date(),
          cancelledById: userId ?? null,
        },
      );
    });
    return this.findOne(id, tenantId);
  }

  /**
   * إنهاء أمر استُلم جزء منه ولن يصل الباقي، بسببه (المورد لا يملكه، تأخر،
   * رفضناه...) — المطلوب مقابل المستلَم يبقى للتحليل.
   */
  async close(
    id: string,
    dto: ClosePurchaseOrderDto,
    tenantId: string,
    userId?: string,
  ): Promise<PurchaseOrder> {
    assertNote(dto.reason, dto.note);
    await this.dataSource.transaction(async (manager) => {
      const order = await this.lock(manager, id, tenantId);
      assertStatus(order, PurchaseOrderStatus.APPROVED, 'إغلاق');
      const lines = await manager.find(PurchaseOrderLine, {
        where: { orderId: id, tenantId },
      });
      if (!lines.some((line) => line.receivedQuantity > 0)) {
        throw new BadRequestException(
          'لم يُستلم شيء من الأمر بعد — ألغِه بسببه بدل الإغلاق',
        );
      }
      await this.assertNoPendingReceipts(manager, id, tenantId);
      await manager.update(
        PurchaseOrder,
        { id, tenantId },
        {
          status: PurchaseOrderStatus.CLOSED,
          closeReason: dto.reason,
          closeNote: dto.note?.trim() || null,
          closedAt: new Date(),
          closedById: userId ?? null,
        },
      );
    });
    return this.findOne(id, tenantId);
  }

  // ══════════════════════════ الاستلام ══════════════════════════

  /**
   * ينشئ مسودة فاتورة شراء بما وصل (أو كل المتبقي): أسعار الأمر وخصمه
   * بنسبة الكمية، وتاريخ الطلب منه (مدة التوريد الفعلية). اعتمادها يدخل
   * البضاعة ويزيد المستلَم؛ قبل ذلك تُعدَّل كأي مسودة (السعر الفعلي).
   */
  async receive(
    id: string,
    dto: ReceivePurchaseOrderDto,
    tenantId: string,
    userId?: string,
  ): Promise<PurchaseInvoice> {
    const order = await this.findOne(id, tenantId);
    assertStatus(order, PurchaseOrderStatus.APPROVED, 'الاستلام على');
    const lines = order.lines ?? [];
    const usage = await this.lineUsage(this.dataSource.manager, order.id);
    const decimals = await moneyDecimalsOf(this.dataSource.manager, tenantId);

    // المتاح للاستلام = المطلوب − المستلَم − ما في مسودات أخرى
    const open = (line: PurchaseOrderLine): Decimal =>
      Decimal.max(
        new Decimal(line.quantity)
          .minus(line.receivedQuantity)
          .minus(usage.get(line.id)?.pending ?? 0),
        0,
      );

    const requested: { line: PurchaseOrderLine; quantity: Decimal }[] = [];
    if (dto.lines?.length) {
      const byId = new Map(lines.map((line) => [line.id, line]));
      for (const input of dto.lines) {
        const line = byId.get(input.orderLineId);
        if (!line) {
          throw new BadRequestException('سطر ليس من أمر الشراء هذا');
        }
        const quantity = new Decimal(input.quantity);
        if (quantity.minus(open(line)).gt(EPSILON)) {
          throw new BadRequestException(
            `الكمية المستلمة من "${line.product?.name}" أكثر من المتبقي (${open(line).toNumber()}) — سجّل الزيادة سطراً مستقلاً في الفاتورة`,
          );
        }
        requested.push({ line, quantity });
      }
    } else {
      for (const line of lines) {
        const quantity = open(line);
        if (quantity.gt(EPSILON)) requested.push({ line, quantity });
      }
    }
    if (!requested.length) {
      throw new BadRequestException(
        'لا متبقٍ للاستلام في هذا الأمر (أو كله في مسودات استلام قائمة)',
      );
    }

    const invoiceDate =
      dto.invoiceDate ??
      (await tenantCalendarOf(this.dataSource.manager, tenantId)).today;
    if (invoiceDate < order.orderDate) {
      throw new BadRequestException('تاريخ الاستلام لا يسبق تاريخ أمر الشراء');
    }

    const invoiceLines: PurchaseLineDto[] = requested.map(
      ({ line, quantity }) => ({
        productId: line.productId,
        unitId: line.unitId,
        quantity: quantity.toNumber(),
        unitPrice: line.unitPrice,
        discount: discountShare(
          line,
          quantity,
          usage.get(line.id)?.discount ?? new Decimal(0),
          decimals,
        ),
        taxRateId: line.taxRateId ?? undefined,
        purchaseOrderLineId: line.id,
      }),
    );

    return this.invoices.create(
      {
        supplierId: order.supplierId,
        warehouseId: order.warehouseId,
        supplierReference: dto.supplierReference,
        invoiceDate,
        orderDate: order.orderDate,
        pricesIncludeTax: order.pricesIncludeTax,
        note: `استلام على أمر الشراء ${order.number}`,
        lines: invoiceLines,
      },
      tenantId,
      userId,
      { purchaseOrderId: order.id },
    );
  }

  // ══════════════════════════ داخلي ══════════════════════════

  private async lock(
    manager: EntityManager,
    id: string,
    tenantId: string,
  ): Promise<PurchaseOrder> {
    const order = await manager.findOne(PurchaseOrder, {
      where: { id, tenantId },
      lock: { mode: 'pessimistic_write' },
    });
    if (!order) throw new NotFoundException('أمر الشراء غير موجود');
    assertWarehouseVisible(order.warehouseId, 'أمر الشراء غير موجود');
    return order;
  }

  /** أسطر الأمر كأسطر فاتورة شراء محسوبة، بلا دفعة ولا ربط */
  private async computeLines(
    inputs: PurchaseOrderLineDto[],
    pricesIncludeTax: boolean,
    tenantId: string,
  ): Promise<PurchaseComputedLine[]> {
    return this.invoices.computeLines(inputs, pricesIncludeTax, tenantId);
  }

  private async replaceLines(
    manager: EntityManager,
    orderId: string,
    tenantId: string,
    lines: PurchaseComputedLine[],
  ): Promise<void> {
    await manager.delete(PurchaseOrderLine, { orderId, tenantId });
    await manager.save(
      lines.map((line) =>
        manager.create(PurchaseOrderLine, {
          tenantId,
          orderId,
          sortOrder: line.sortOrder,
          productId: line.productId,
          unitId: line.unitId,
          factor: line.factor,
          quantity: line.quantity,
          unitPrice: line.unitPrice,
          discount: line.discount,
          taxRateId: line.taxRateId ?? null,
          taxRate: line.taxRate,
          subtotal: line.subtotal,
          taxAmount: line.taxAmount,
          total: line.total,
          baseQuantity: line.baseQuantity,
        }),
      ),
    );
  }

  /** ما في مسودات الاستلام وخصم الفواتير غير الملغاة لكل سطر */
  private async lineUsage(
    manager: EntityManager,
    orderId: string,
  ): Promise<Map<string, LineUsage>> {
    const rows = await manager.query<
      { lineId: string; pending: string; discount: string }[]
    >(
      `SELECT l."purchaseOrderLineId" AS "lineId",
              COALESCE(SUM(l."quantity") FILTER (WHERE i."status" = $2), 0) AS "pending",
              COALESCE(SUM(l."discount"), 0) AS "discount"
         FROM purchase_invoice_lines l
         JOIN purchase_invoices i ON i."id" = l."invoiceId" AND i."deletedAt" IS NULL
        WHERE i."purchaseOrderId" = $1 AND i."status" <> $3
          AND l."purchaseOrderLineId" IS NOT NULL
        GROUP BY l."purchaseOrderLineId"`,
      [orderId, PurchaseInvoiceStatus.DRAFT, PurchaseInvoiceStatus.CANCELLED],
    );
    return new Map(
      rows.map((row) => [
        row.lineId,
        {
          pending: new Decimal(row.pending),
          discount: new Decimal(row.discount),
        },
      ]),
    );
  }

  private async assertNoPendingReceipts(
    manager: EntityManager,
    orderId: string,
    tenantId: string,
  ): Promise<void> {
    const [row] = await manager.query<{ count: number }[]>(
      `SELECT COUNT(*)::int AS "count" FROM purchase_invoices
        WHERE "tenantId" = $1 AND "purchaseOrderId" = $2
          AND "status" = $3 AND "deletedAt" IS NULL`,
      [tenantId, orderId, PurchaseInvoiceStatus.DRAFT],
    );
    if (row.count > 0) {
      throw new BadRequestException(
        'على الأمر مسودات استلام لم تُعتمد — اعتمدها أو ألغها أولاً',
      );
    }
  }

  /** نسبة الاستلام لكل أمر في القائمة (استعلام واحد) */
  private async attachProgress(
    orders: PurchaseOrder[],
    tenantId: string,
  ): Promise<void> {
    if (!orders.length) return;
    const rows = await this.dataSource.query<
      { orderId: string; ordered: string; received: string }[]
    >(
      `SELECT "orderId", SUM("baseQuantity") AS "ordered",
              SUM(LEAST("receivedQuantity", "quantity") * "factor") AS "received"
         FROM purchase_order_lines
        WHERE "tenantId" = $1 AND "orderId" = ANY($2::uuid[])
        GROUP BY "orderId"`,
      [tenantId, orders.map((order) => order.id)],
    );
    const byOrder = new Map(rows.map((row) => [row.orderId, row]));
    for (const order of orders) {
      const row = byOrder.get(order.id);
      order.receivedPercent =
        row && Number(row.ordered) > 0
          ? new Decimal(row.received)
              .div(row.ordered)
              .mul(100)
              .toDecimalPlaces(0)
              .toNumber()
          : 0;
    }
  }
}

/**
 * خصم كمية مستلمة: بنسبتها من خصم السطر، والاستلام الذي يُكمل السطر يأخذ
 * الباقي بالضبط (فلا يضيع فرق تقريب بين الدفعات).
 */
function discountShare(
  line: PurchaseOrderLine,
  quantity: Decimal,
  usedDiscount: Decimal,
  decimals: number,
): number {
  if (!line.discount) return 0;
  const done = new Decimal(line.receivedQuantity).plus(quantity);
  const pending = line.pendingQuantity ?? 0;
  if (done.plus(pending).minus(line.quantity).abs().lte(EPSILON)) {
    return Decimal.max(new Decimal(line.discount).minus(usedDiscount), 0)
      .toDecimalPlaces(decimals)
      .toNumber();
  }
  return new Decimal(line.discount)
    .mul(quantity)
    .div(line.quantity)
    .toDecimalPlaces(decimals)
    .toNumber();
}

function percentOf(lines: PurchaseOrderLine[]): number {
  const ordered = lines.reduce(
    (sum, line) => sum.plus(line.baseQuantity),
    new Decimal(0),
  );
  if (ordered.isZero()) return 0;
  const received = lines.reduce(
    (sum, line) =>
      sum.plus(
        Decimal.min(line.receivedQuantity, line.quantity).mul(line.factor),
      ),
    new Decimal(0),
  );
  return received.div(ordered).mul(100).toDecimalPlaces(0).toNumber();
}

function markOverdue(order: PurchaseOrder, today: string): PurchaseOrder {
  order.overdue =
    order.status === PurchaseOrderStatus.APPROVED &&
    !!order.expectedDate &&
    order.expectedDate < today;
  return order;
}

function addDays(date: string, days: number): string {
  const result = new Date(`${date}T00:00:00Z`);
  result.setUTCDate(result.getUTCDate() + days);
  return result.toISOString().slice(0, 10);
}

function assertExpectedDate(
  orderDate: string,
  expectedDate: string | null | undefined,
): void {
  if (expectedDate && expectedDate < orderDate) {
    throw new BadRequestException('موعد الوصول المتوقع لا يسبق تاريخ الطلب');
  }
}

function assertNote(reason: string, note?: string): void {
  if (reason === 'other' && !note?.trim()) {
    throw new BadRequestException('اكتب السبب في الملاحظة');
  }
}

function assertStatus(
  order: PurchaseOrder,
  expected: PurchaseOrderStatus,
  action: string,
): void {
  if (order.status !== expected) {
    throw new BadRequestException(
      `لا يمكن ${action} أمر حالته "${PURCHASE_ORDER_STATUS_LABEL[order.status]}"`,
    );
  }
}
