// src/modules/sales/sales-orders.service.ts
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
import { PriceListsService } from '../catalog/price-lists.service';
import { StockService } from '../inventory/stock.service';
import { reservedQuantities } from '../inventory/stock-reservations';
import { WarehousesService } from '../inventory/warehouses.service';
import { CustomersService } from './customers.service';
import {
  CancelSalesOrderDto,
  CloseSalesOrderDto,
  ConfirmSalesOrderDto,
  CreateSalesOrderDto,
  InvoiceSalesOrderDto,
  SalesDocumentLineDto,
  SalesLineDto,
  SalesOrderQueryDto,
  UpdateSalesOrderDto,
} from './dto/sales.dto';
import {
  SalesInvoice,
  SalesInvoiceStatus,
} from './entities/sales-invoice.entity';
import {
  SalesOrder,
  SalesOrderLine,
  SalesOrderStatus,
} from './entities/sales-order.entity';
import {
  ComputedLine,
  SalesInvoicesService,
  totalsOf,
} from './sales-invoices.service';
import {
  reopenQuoteOf,
  SALES_ORDER_STATUS_LABEL,
} from './sales-order-fulfillment';
import { SalesSettingsService } from './sales-settings.service';

const NUMBER_PREFIX = 'SO-';
const EPSILON = new Decimal('0.00005');

interface LineUsage {
  /** في مسودات فواتير لم تصدر (بوحدة السطر) */
  pending: Decimal;
  /** خصم الأسطر المربوطة في فواتير غير ملغاة: الفاتورة الأخيرة تأخذ الباقي */
  discount: Decimal;
}

/** ما ينشئ مسودة أمر من خارج الخدمة (تحويل عرض سعر) */
export interface SalesOrderDraftInput extends CreateSalesOrderDto {
  quoteId?: string;
}

/**
 * أوامر البيع:
 *   مسودة ──تأكيد (يحجز)──▶ مؤكد ──فواتير صادرة (كاملة أو دفعات)──▶ منتهٍ
 *                              └──إغلاق الباقي بسبب──▶ منتهٍ
 *   مسودة/مؤكد بلا فاتورة صادرة ──إلغاء بسبب──▶ ملغى
 *
 * الأمر بلا أثر مالي ولا مخزني: الفاتورة الصادرة وحدها تخرج البضاعة وتسجّل
 * الدين. التأكيد يحجز المتاح فقط (انظر inventory/stock-reservations.ts).
 */
@Injectable()
export class SalesOrdersService {
  constructor(
    @InjectRepository(SalesOrder)
    private readonly orders: Repository<SalesOrder>,
    private readonly invoices: SalesInvoicesService,
    private readonly customers: CustomersService,
    private readonly warehouses: WarehousesService,
    private readonly settings: SalesSettingsService,
    private readonly stock: StockService,
    private readonly dataSource: DataSource,
    private readonly priceLists: PriceListsService,
  ) {}

  // ══════════════════════════ القراءة ══════════════════════════

  async findAll(
    tenantId: string,
    query: SalesOrderQueryDto,
  ): Promise<Paginated<SalesOrder>> {
    const { page, limit, skip } = resolvePagination(query);
    const { today } = await tenantCalendarOf(this.dataSource.manager, tenantId);

    const qb = this.orders
      .createQueryBuilder('so')
      .leftJoinAndSelect('so.customer', 'customer')
      .leftJoinAndSelect('so.warehouse', 'warehouse')
      .where('so.tenantId = :tenantId', { tenantId });
    restrictToScopedWarehouses(qb, 'so.warehouseId');

    const search = query.search?.trim();
    if (search) {
      qb.andWhere(
        '(so.number ILIKE :like OR customer.name ILIKE :like OR so.customerReference ILIKE :like)',
        { like: `%${search}%` },
      );
    }
    if (query.status === 'overdue') {
      qb.andWhere('so.status = :confirmed', {
        confirmed: SalesOrderStatus.CONFIRMED,
      }).andWhere('so.expectedDate < :today', { today });
    } else if (query.status) {
      qb.andWhere('so.status = :status', { status: query.status });
    }
    if (query.customerId) {
      qb.andWhere('so.customerId = :customerId', {
        customerId: query.customerId,
      });
    }
    if (query.from) qb.andWhere('so.orderDate >= :from', { from: query.from });
    if (query.to) qb.andWhere('so.orderDate <= :to', { to: query.to });

    const [data, total] = await qb
      .orderBy('so.orderDate', 'DESC')
      .addOrderBy('so.createdAt', 'DESC')
      .addOrderBy('so.id', 'ASC')
      .skip(skip)
      .take(limit)
      .getManyAndCount();

    await this.attachProgress(data, tenantId);
    data.forEach((order) => markOverdue(order, today));
    return paginated(data, total, page, limit);
  }

  async findOne(id: string, tenantId: string): Promise<SalesOrder> {
    const order = await this.orders.findOne({
      where: { id, tenantId },
      relations: ['customer', 'warehouse', 'lines', 'lines.unit'],
    });
    if (!order) throw new NotFoundException('أمر البيع غير موجود');
    assertWarehouseVisible(order.warehouseId, 'أمر البيع غير موجود');

    order.lines?.sort((a, b) => a.sortOrder - b.sortOrder);
    const usage = await this.lineUsage(this.dataSource.manager, order.id);
    for (const line of order.lines ?? []) {
      line.pendingQuantity = (usage.get(line.id)?.pending ?? new Decimal(0))
        .toDecimalPlaces(4)
        .toNumber();
      line.remainingQuantity = Decimal.max(
        new Decimal(line.quantity).minus(line.invoicedQuantity),
        0,
      ).toNumber();
    }
    order.invoices = await this.dataSource.query(
      `SELECT "id", "number", "status", "invoiceDate", "total"::float AS "total"
         FROM sales_invoices
        WHERE "tenantId" = $1 AND "salesOrderId" = $2 AND "deletedAt" IS NULL
        ORDER BY "invoiceDate", "createdAt"`,
      [tenantId, order.id],
    );
    order.fulfilledPercent = percentOf(order.lines ?? []);
    const { today } = await tenantCalendarOf(this.dataSource.manager, tenantId);
    return markOverdue(order, today);
  }

  // ══════════════════════════ المسودة ══════════════════════════

  async create(
    dto: SalesOrderDraftInput,
    tenantId: string,
    userId?: string,
  ): Promise<SalesOrder> {
    await this.customers.findActive(dto.customerId, tenantId);
    await this.warehouses.findActiveByIds([dto.warehouseId], tenantId);
    assertExpectedDate(dto.orderDate, dto.expectedDate);
    await this.priceLists.assertBelongs(tenantId, dto.priceListId, {
      includeDeleted: true,
    });

    const seller = await this.settings.get(tenantId);
    const pricesIncludeTax = dto.pricesIncludeTax ?? seller.pricesIncludeTax;
    const lines = await this.invoices.computeLines(
      dto.lines,
      pricesIncludeTax,
      tenantId,
      seller.vatRegistered,
    );

    const id = await this.dataSource.transaction(async (manager) => {
      const order = await manager.save(
        manager.create(SalesOrder, {
          tenantId,
          number: null,
          customerId: dto.customerId,
          warehouseId: dto.warehouseId,
          orderDate: dto.orderDate,
          expectedDate: dto.expectedDate ?? null,
          customerReference: dto.customerReference?.trim() || null,
          pricesIncludeTax,
          note: dto.note ?? null,
          quoteId: dto.quoteId ?? null,
          priceListId: dto.priceListId ?? null,
          createdById: userId ?? null,
          ...totalsOf(lines),
        }),
      );
      await this.replaceLines(manager, order.id, tenantId, lines);
      return order.id;
    });
    return this.findOne(id, tenantId);
  }

  async update(
    id: string,
    dto: UpdateSalesOrderDto,
    tenantId: string,
  ): Promise<SalesOrder> {
    const current = await this.findOne(id, tenantId);
    assertStatus(current, SalesOrderStatus.DRAFT, 'تعديل');

    const customerId = dto.customerId ?? current.customerId;
    const warehouseId = dto.warehouseId ?? current.warehouseId;
    if (dto.customerId) await this.customers.findActive(customerId, tenantId);
    if (dto.warehouseId) {
      await this.warehouses.findActiveByIds([warehouseId], tenantId);
    }
    const orderDate = dto.orderDate ?? current.orderDate;
    const expectedDate =
      dto.expectedDate !== undefined
        ? dto.expectedDate
        : (current.expectedDate ?? null);
    assertExpectedDate(orderDate, expectedDate);
    await this.priceLists.assertBelongs(tenantId, dto.priceListId, {
      includeDeleted: true,
    });

    const pricesIncludeTax = dto.pricesIncludeTax ?? current.pricesIncludeTax;
    const lineInputs: SalesDocumentLineDto[] =
      dto.lines ??
      (current.lines ?? []).map((line) => ({
        productId: line.productId,
        unitId: line.unitId,
        quantity: line.quantity,
        unitPrice: line.unitPrice,
        discount: line.discount,
      }));
    const lines = await this.invoices.computeLines(
      lineInputs,
      pricesIncludeTax,
      tenantId,
      (await this.settings.get(tenantId)).vatRegistered,
    );

    await this.dataSource.transaction(async (manager) => {
      const order = await this.lock(manager, id, tenantId);
      assertStatus(order, SalesOrderStatus.DRAFT, 'تعديل');
      await manager.update(
        SalesOrder,
        { id, tenantId },
        {
          customerId,
          warehouseId,
          orderDate,
          expectedDate,
          pricesIncludeTax,
          ...(dto.customerReference !== undefined
            ? { customerReference: dto.customerReference?.trim() || null }
            : {}),
          ...(dto.note !== undefined ? { note: dto.note } : {}),
          ...(dto.priceListId !== undefined
            ? { priceListId: dto.priceListId }
            : {}),
          ...totalsOf(lines),
        },
      );
      await this.replaceLines(manager, id, tenantId, lines);
    });
    return this.findOne(id, tenantId);
  }

  // ══════════════════════════ التأكيد والإنهاء ══════════════════════════

  /**
   * تأكيد الأمر: رقمه، وحجز كمياته من المتاح (الرصيد − ما حجزته أوامر
   * أخرى). نقص المتاح يرفض التأكيد بقائمته، إلا مع allowShortage (طلب مسبق:
   * يُحجز المطلوب كله والمتاح يصير سالباً حتى تصل البضاعة).
   */
  async confirm(
    id: string,
    dto: ConfirmSalesOrderDto,
    tenantId: string,
    userId?: string,
  ): Promise<SalesOrder> {
    await this.dataSource.transaction(async (manager) => {
      const order = await this.lock(manager, id, tenantId);
      assertStatus(order, SalesOrderStatus.DRAFT, 'تأكيد');
      await this.customers.findActive(order.customerId, tenantId, manager);

      const lines = await manager.find(SalesOrderLine, {
        where: { orderId: id, tenantId },
      });
      const stocked = lines.filter((line) => line.isStocked);
      if (stocked.length) {
        const productIds = [...new Set(stocked.map((l) => l.productId))];
        // نفس قفل حركات المخزون: لا تخرج بضاعة بين قراءة المتاح والحجز
        await this.stock.lockProducts(manager, tenantId, productIds);
        const shortages = await this.shortagesOf(
          manager,
          tenantId,
          order.warehouseId,
          stocked,
          order.id,
        );
        if (shortages.length && !dto.allowShortage) {
          throw new BadRequestException(
            `لا يكفي المتاح — ${shortages.join('، ')}. أكّد مع السماح بالنقص لحجز ما سيصل لاحقاً`,
          );
        }
      }

      const number = await nextDocumentNumber(
        manager,
        'sales_orders',
        NUMBER_PREFIX,
        tenantId,
      );
      await manager.update(
        SalesOrder,
        { id, tenantId },
        {
          number,
          status: SalesOrderStatus.CONFIRMED,
          confirmedAt: new Date(),
          confirmedById: userId ?? null,
        },
      );
    });
    return this.findOne(id, tenantId);
  }

  /** إلغاء أمر لم تصدر عليه فاتورة (مسودة أو مؤكد) بسببه: يفك حجزه */
  async cancel(
    id: string,
    dto: CancelSalesOrderDto,
    tenantId: string,
    userId?: string,
  ): Promise<SalesOrder> {
    assertNote(dto.reason, dto.note);
    await this.dataSource.transaction(async (manager) => {
      const order = await this.lock(manager, id, tenantId);
      if (
        order.status !== SalesOrderStatus.DRAFT &&
        order.status !== SalesOrderStatus.CONFIRMED
      ) {
        throw new BadRequestException(
          `لا يمكن إلغاء أمر حالته "${SALES_ORDER_STATUS_LABEL[order.status]}"`,
        );
      }
      const lines = await manager.find(SalesOrderLine, {
        where: { orderId: id, tenantId },
      });
      if (lines.some((line) => line.invoicedQuantity > 0)) {
        throw new BadRequestException(
          'صدرت فاتورة على الأمر — أغلق الباقي بسببه بدل الإلغاء',
        );
      }
      await this.assertNoPendingInvoices(manager, id, tenantId);
      await manager.update(
        SalesOrder,
        { id, tenantId },
        {
          status: SalesOrderStatus.CANCELLED,
          cancelReason: dto.reason,
          cancelNote: dto.note?.trim() || null,
          cancelledAt: new Date(),
          cancelledById: userId ?? null,
        },
      );
      // مسودة لم تُؤكَّد قط: عرض السعر الذي تحوّل إليها يعود قائماً. المؤكد
      // وصل العميل، وسبب إلغائه على الأمر
      if (order.status === SalesOrderStatus.DRAFT) {
        await reopenQuoteOf(manager, tenantId, { orderId: id });
      }
    });
    return this.findOne(id, tenantId);
  }

  /**
   * إنهاء أمر فُوتر جزء منه ولن يُسلَّم الباقي، بسببه — يفك حجز الباقي،
   * والمطلوب مقابل المسلَّم يبقى (طلب لم يُلبَّ).
   */
  async close(
    id: string,
    dto: CloseSalesOrderDto,
    tenantId: string,
    userId?: string,
  ): Promise<SalesOrder> {
    assertNote(dto.reason, dto.note);
    await this.dataSource.transaction(async (manager) => {
      const order = await this.lock(manager, id, tenantId);
      assertStatus(order, SalesOrderStatus.CONFIRMED, 'إغلاق');
      const lines = await manager.find(SalesOrderLine, {
        where: { orderId: id, tenantId },
      });
      if (!lines.some((line) => line.invoicedQuantity > 0)) {
        throw new BadRequestException(
          'لم تصدر فاتورة على الأمر بعد — ألغِه بسببه بدل الإغلاق',
        );
      }
      await this.assertNoPendingInvoices(manager, id, tenantId);
      await manager.update(
        SalesOrder,
        { id, tenantId },
        {
          status: SalesOrderStatus.COMPLETED,
          closeReason: dto.reason,
          closeNote: dto.note?.trim() || null,
          completedAt: new Date(),
          closedById: userId ?? null,
        },
      );
    });
    return this.findOne(id, tenantId);
  }

  // ══════════════════════════ الفوترة ══════════════════════════

  /**
   * مسودة فاتورة بما يُسلَّم الآن (أو كل المتبقي): أسعار الأمر وخصمه بنسبة
   * الكمية، لعميل الأمر ومن مخزنه. إصدارها يخرج البضاعة ويفك حجزها.
   */
  async invoice(
    id: string,
    dto: InvoiceSalesOrderDto,
    tenantId: string,
    userId?: string,
  ): Promise<SalesInvoice> {
    const order = await this.findOne(id, tenantId);
    assertStatus(order, SalesOrderStatus.CONFIRMED, 'الفوترة على');
    const lines = order.lines ?? [];
    const usage = await this.lineUsage(this.dataSource.manager, order.id);
    const decimals = await moneyDecimalsOf(this.dataSource.manager, tenantId);

    const open = (line: SalesOrderLine): Decimal =>
      Decimal.max(
        new Decimal(line.quantity)
          .minus(line.invoicedQuantity)
          .minus(usage.get(line.id)?.pending ?? 0),
        0,
      );

    const requested: { line: SalesOrderLine; quantity: Decimal }[] = [];
    if (dto.lines?.length) {
      const byId = new Map(lines.map((line) => [line.id, line]));
      for (const input of dto.lines) {
        const line = byId.get(input.orderLineId);
        if (!line) throw new BadRequestException('سطر ليس من أمر البيع هذا');
        const quantity = new Decimal(input.quantity);
        if (quantity.minus(open(line)).gt(EPSILON)) {
          throw new BadRequestException(
            `كمية "${line.productName}" أكثر من المتبقي في الأمر (${open(line).toNumber()})`,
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
        'لا متبقٍ للفوترة في هذا الأمر (أو كله في مسودات فواتير قائمة)',
      );
    }

    const invoiceDate =
      dto.invoiceDate ??
      (await tenantCalendarOf(this.dataSource.manager, tenantId)).today;
    if (invoiceDate < order.orderDate) {
      throw new BadRequestException('تاريخ الفاتورة لا يسبق تاريخ أمر البيع');
    }

    const invoiceLines: SalesLineDto[] = requested.map(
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
        salesOrderLineId: line.id,
      }),
    );

    const reference = order.customerReference
      ? ` (أمر العميل ${order.customerReference})`
      : '';
    return this.invoices.create(
      {
        customerId: order.customerId,
        warehouseId: order.warehouseId,
        invoiceDate,
        pricesIncludeTax: order.pricesIncludeTax,
        priceListId: order.priceListId ?? null,
        note: `تسليم على أمر البيع ${order.number}${reference}`,
        lines: invoiceLines,
      },
      tenantId,
      userId,
      { salesOrderId: order.id },
    );
  }

  // ══════════════════════════ داخلي ══════════════════════════

  private async lock(
    manager: EntityManager,
    id: string,
    tenantId: string,
  ): Promise<SalesOrder> {
    const order = await manager.findOne(SalesOrder, {
      where: { id, tenantId },
      lock: { mode: 'pessimistic_write' },
    });
    if (!order) throw new NotFoundException('أمر البيع غير موجود');
    assertWarehouseVisible(order.warehouseId, 'أمر البيع غير موجود');
    return order;
  }

  private async replaceLines(
    manager: EntityManager,
    orderId: string,
    tenantId: string,
    lines: ComputedLine[],
  ): Promise<void> {
    await manager.delete(SalesOrderLine, { orderId, tenantId });
    await manager.save(
      lines.map((line) =>
        manager.create(SalesOrderLine, {
          tenantId,
          orderId,
          sortOrder: line.sortOrder,
          productId: line.productId,
          productName: line.productName,
          sku: line.sku,
          isStocked: line.isStocked,
          unitId: line.unitId,
          unitName: line.unitName,
          factor: line.factor,
          quantity: line.quantity,
          unitPrice: line.unitPrice,
          discount: line.discount,
          taxRate: line.taxRate,
          subtotal: line.subtotal,
          taxAmount: line.taxAmount,
          total: line.total,
          baseQuantity: line.baseQuantity,
        }),
      ),
    );
  }

  /** أصناف لا يكفيها المتاح في المخزن (بعد حجوزات الأوامر الأخرى) */
  private async shortagesOf(
    manager: EntityManager,
    tenantId: string,
    warehouseId: string,
    lines: SalesOrderLine[],
    orderId: string,
  ): Promise<string[]> {
    const needed = new Map<string, { name: string; quantity: Decimal }>();
    for (const line of lines) {
      const current = needed.get(line.productId);
      needed.set(line.productId, {
        name: line.productName,
        quantity: (current?.quantity ?? new Decimal(0)).plus(line.baseQuantity),
      });
    }
    const productIds = [...needed.keys()];
    const reserved = await reservedQuantities(
      manager,
      tenantId,
      warehouseId,
      productIds,
      { exclude: orderId },
    );
    const levels = await manager.query<
      { productId: string; quantity: string }[]
    >(
      `SELECT "productId", "quantity" FROM stock_levels
        WHERE "warehouseId" = $1 AND "productId" = ANY($2::uuid[])`,
      [warehouseId, productIds],
    );
    const onHand = new Map(
      levels.map((row) => [row.productId, new Decimal(row.quantity)]),
    );

    const shortages: string[] = [];
    for (const [productId, { name, quantity }] of needed) {
      const available = (onHand.get(productId) ?? new Decimal(0)).minus(
        reserved.get(productId) ?? 0,
      );
      if (available.plus(EPSILON).lt(quantity)) {
        shortages.push(
          `"${name}": المتاح ${Decimal.max(available, 0).toNumber()} والمطلوب ${quantity.toNumber()}`,
        );
      }
    }
    return shortages;
  }

  private async lineUsage(
    manager: EntityManager,
    orderId: string,
  ): Promise<Map<string, LineUsage>> {
    const rows = await manager.query<
      { lineId: string; pending: string; discount: string }[]
    >(
      `SELECT l."salesOrderLineId" AS "lineId",
              COALESCE(SUM(l."quantity") FILTER (WHERE i."status" = $2), 0) AS "pending",
              COALESCE(SUM(l."discount"), 0) AS "discount"
         FROM sales_invoice_lines l
         JOIN sales_invoices i ON i."id" = l."invoiceId" AND i."deletedAt" IS NULL
        WHERE i."salesOrderId" = $1 AND i."status" <> $3
          AND l."salesOrderLineId" IS NOT NULL
        GROUP BY l."salesOrderLineId"`,
      [orderId, SalesInvoiceStatus.DRAFT, SalesInvoiceStatus.CANCELLED],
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

  private async assertNoPendingInvoices(
    manager: EntityManager,
    orderId: string,
    tenantId: string,
  ): Promise<void> {
    const [row] = await manager.query<{ count: number }[]>(
      `SELECT COUNT(*)::int AS "count" FROM sales_invoices
        WHERE "tenantId" = $1 AND "salesOrderId" = $2
          AND "status" = $3 AND "deletedAt" IS NULL`,
      [tenantId, orderId, SalesInvoiceStatus.DRAFT],
    );
    if (row.count > 0) {
      throw new BadRequestException(
        'على الأمر مسودات فواتير لم تصدر — أصدرها أو ألغها أولاً',
      );
    }
  }

  private async attachProgress(
    orders: SalesOrder[],
    tenantId: string,
  ): Promise<void> {
    if (!orders.length) return;
    const rows = await this.dataSource.query<
      { orderId: string; ordered: string; invoiced: string }[]
    >(
      `SELECT "orderId", SUM("baseQuantity") AS "ordered",
              SUM(LEAST("invoicedQuantity", "quantity") * "factor") AS "invoiced"
         FROM sales_order_lines
        WHERE "tenantId" = $1 AND "orderId" = ANY($2::uuid[])
        GROUP BY "orderId"`,
      [tenantId, orders.map((order) => order.id)],
    );
    const byOrder = new Map(rows.map((row) => [row.orderId, row]));
    for (const order of orders) {
      const row = byOrder.get(order.id);
      order.fulfilledPercent =
        row && Number(row.ordered) > 0
          ? new Decimal(row.invoiced)
              .div(row.ordered)
              .mul(100)
              .toDecimalPlaces(0)
              .toNumber()
          : 0;
    }
  }
}

/**
 * خصم كمية تُفوتر: بنسبتها من خصم السطر، والفاتورة التي تُكمل السطر تأخذ
 * الباقي بالضبط (فلا يضيع فرق تقريب بين الدفعات).
 */
function discountShare(
  line: SalesOrderLine,
  quantity: Decimal,
  usedDiscount: Decimal,
  decimals: number,
): number {
  if (!line.discount) return 0;
  const done = new Decimal(line.invoicedQuantity)
    .plus(quantity)
    .plus(line.pendingQuantity ?? 0);
  if (done.minus(line.quantity).abs().lte(EPSILON)) {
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

function percentOf(lines: SalesOrderLine[]): number {
  const ordered = lines.reduce(
    (sum, line) => sum.plus(line.baseQuantity),
    new Decimal(0),
  );
  if (ordered.isZero()) return 0;
  const invoiced = lines.reduce(
    (sum, line) =>
      sum.plus(
        Decimal.min(line.invoicedQuantity, line.quantity).mul(line.factor),
      ),
    new Decimal(0),
  );
  return invoiced.div(ordered).mul(100).toDecimalPlaces(0).toNumber();
}

function markOverdue(order: SalesOrder, today: string): SalesOrder {
  order.overdue =
    order.status === SalesOrderStatus.CONFIRMED &&
    !!order.expectedDate &&
    order.expectedDate < today;
  return order;
}

function assertExpectedDate(
  orderDate: string,
  expectedDate: string | null | undefined,
): void {
  if (expectedDate && expectedDate < orderDate) {
    throw new BadRequestException('موعد التسليم لا يسبق تاريخ الأمر');
  }
}

function assertNote(reason: string, note?: string): void {
  if (reason === 'other' && !note?.trim()) {
    throw new BadRequestException('اكتب السبب في الملاحظة');
  }
}

function assertStatus(
  order: SalesOrder,
  expected: SalesOrderStatus,
  action: string,
): void {
  if (order.status !== expected) {
    throw new BadRequestException(
      `لا يمكن ${action} أمر حالته "${SALES_ORDER_STATUS_LABEL[order.status]}"`,
    );
  }
}
