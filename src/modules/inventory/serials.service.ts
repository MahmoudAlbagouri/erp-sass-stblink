// src/modules/inventory/serials.service.ts
import {
  BadRequestException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { DataSource, EntityManager, In, Repository } from 'typeorm';
import {
  paginated,
  Paginated,
  resolvePagination,
} from '../../common/dto/pagination.dto';
import {
  normalizeSerial,
  normalizeSerials,
} from '../../common/utils/serial.util';
import {
  dayKeyInZone,
  tenantCalendarOf,
  tenantTimezoneOf,
} from '../../common/utils/timezone.util';
import {
  assertWarehouseAllowed,
  isWarehouseAllowed,
  scopedWarehouseIds,
} from '../branches/branch-scope';
import { Product, ProductType } from '../catalog/entities/product.entity';
import {
  ProductSerial,
  SerialEvent,
  SerialEventType,
  SerialIssue,
  SerialStatus,
} from './entities/product-serial.entity';
import {
  CheckSerialsDto,
  RegisterSerialsDto,
  SerialQueryDto,
} from './dto/serials.dto';
import {
  lockSerial,
  recordSerialEvent,
  SerialContext,
  serialIssueFor,
  trackedProducts,
  upsertSerial,
} from './serial-store';
import { WarehousesService } from './warehouses.service';

export type { SerialContext } from './serial-store';

/** أسطر مستند بأرقامها التسلسلية */
export interface SerialLine {
  productId: string;
  serials?: string[] | null;
  /** تكلفة الوحدة (للاستلام) */
  unitCost?: number | null;
}

/** سطر مرتجع عميل بأرقامه */
export interface ReturnSerialLine extends SerialLine {
  /** رجع تالفاً: يُشطب بعد عودته (لا يبقى متاحاً للبيع) */
  damaged?: boolean;
  /** الأرقام حُددت تلقائياً (المرتجع كل ما بقي عند العميل من السطر) */
  inferred?: boolean;
}

/** سطر فاتورة بيع: ما بيع عليه من أرقام */
export interface SoldSerialLine {
  id: string;
  productId: string;
  serials?: string[] | null;
}

export interface SerialCheck {
  serial: string;
  /** حالة الرقم (SerialStatus)، أو unknown لم يُسجَّل */
  status: SerialStatus | 'unknown';
  warehouseId: string | null;
  /** في المخزن المطلوب (إن حُدد) */
  available: boolean;
}

export interface SerialDetails extends ProductSerial {
  events: SerialEvent[];
  supplierName: string | null;
  customerName: string | null;
  purchaseInvoiceNumber: string | null;
  salesInvoiceNumber: string | null;
  /** الضمان سارٍ اليوم (بتقويم الشركة) */
  warrantyActive: boolean | null;
}

/**
 * الأرقام التسلسلية (IMEI، السيريال) والضمان: تُكتب عند الشراء (إلزامية
 * لصنف يتتبعها)، وتُختار عند البيع، وتعود بالمرتجع. كل ما يحدث لها يُكتب
 * في serial_events. البيع والمرتجع من الكاشير أو طابور المكتب لا يُرفضان
 * بسببها: ما يخالف يُسجَّل بـ issue. يعمل داخل معاملة المستند. التحويلات
 * والجرد في SerialMovesService.
 */
@Injectable()
export class SerialsService {
  constructor(
    @InjectRepository(ProductSerial)
    private readonly serials: Repository<ProductSerial>,
    private readonly warehouses: WarehousesService,
    private readonly dataSource: DataSource,
  ) {}

  // ══════════════════════════ من المستندات ══════════════════════════

  /**
   * استلام من مورد (اعتماد فاتورة شراء): لصنف يتتبعها عدد الأرقام = الكمية
   * بوحدة الأساس، ورقم موجود في المخزن يُرفض.
   */
  async receive(
    manager: EntityManager,
    tenantId: string,
    lines: (SerialLine & { baseQuantity: number; productName?: string })[],
    context: SerialContext & { supplierId?: string | null },
  ): Promise<void> {
    const tracked = await trackedProducts(
      manager,
      tenantId,
      lines.map((l) => l.productId),
    );
    const at = context.occurredAt ?? new Date();
    for (const line of lines) {
      const product = tracked.get(line.productId);
      if (!product) continue;
      const serials = normalizeSerials(line.serials);
      if (serials.length !== Number(line.baseQuantity)) {
        throw new BadRequestException(
          `الصنف "${product.name}" يتتبع الأرقام التسلسلية: اكتب ${Number(line.baseQuantity)} رقماً (كُتب ${serials.length})`,
        );
      }
      for (const serial of serials) {
        const existing = await lockSerial(
          manager,
          tenantId,
          product.id,
          serial,
        );
        if (existing && !existing.deletedAt) {
          if (existing.status === SerialStatus.IN_STOCK) {
            throw new BadRequestException(
              `الرقم ${serial} للصنف "${product.name}" موجود في المخزن من قبل`,
            );
          }
        }
        const fields = {
          status: SerialStatus.IN_STOCK,
          warehouseId: context.warehouseId ?? null,
          purchaseInvoiceId: context.referenceId,
          supplierId: context.supplierId ?? null,
          receivedAt: at,
          unitCost: line.unitCost ?? null,
          salesInvoiceId: null,
          customerId: null,
          soldAt: null,
          warrantyMonths: null,
          warrantyEndsAt: null,
          deletedAt: null,
        };
        const id = await upsertSerial(
          manager,
          tenantId,
          product.id,
          serial,
          existing,
          fields,
        );
        await recordSerialEvent(
          manager,
          tenantId,
          id,
          SerialEventType.RECEIVED,
          {
            ...context,
            occurredAt: at,
          },
        );
      }
    }
  }

  /**
   * بيع (فاتورة مكتب أو كاشير): لا يُرفض أبداً. رقم لم يُستلم أو بيع قبل ذلك
   * أو من مخزن آخر يُسجَّل بيعاً ومعه issue للمراجعة. الضمان يبدأ يوم البيع.
   */
  async sell(
    manager: EntityManager,
    tenantId: string,
    lines: SerialLine[],
    context: SerialContext & { customerId?: string | null },
  ): Promise<void> {
    const withSerials = lines.filter((l) => l.serials?.length);
    if (!withSerials.length) return;
    const tracked = await trackedProducts(
      manager,
      tenantId,
      withSerials.map((l) => l.productId),
    );
    const at = context.occurredAt ?? new Date();
    const zone = await tenantTimezoneOf(manager, tenantId);
    const saleDay = dayKeyInZone(at, zone);
    for (const line of withSerials) {
      const product = tracked.get(line.productId);
      if (!product) continue;
      for (const serial of normalizeSerials(line.serials)) {
        const existing = await lockSerial(
          manager,
          tenantId,
          product.id,
          serial,
        );
        const issue = serialIssueFor(existing, context.warehouseId);
        const months = product.warrantyMonths ?? null;
        const id = await upsertSerial(
          manager,
          tenantId,
          product.id,
          serial,
          existing,
          {
            status: SerialStatus.SOLD,
            warehouseId: context.warehouseId ?? existing?.warehouseId ?? null,
            salesInvoiceId: context.referenceId,
            customerId: context.customerId ?? null,
            soldAt: at,
            warrantyMonths: months,
            warrantyEndsAt: months ? warrantyEnd(saleDay, months) : null,
            deletedAt: null,
          },
        );
        await recordSerialEvent(manager, tenantId, id, SerialEventType.SOLD, {
          ...context,
          occurredAt: at,
          issue,
        });
      }
    }
  }

  /**
   * مرتجع من عميل: يعود للمخزن ويسقط ضمانه، والتالف يُشطب بعد عودته. لا يُرفض
   * (قد يأتي من الكاشير): رقم غير مسجّل أو ليس مبيعاً على هذه الفاتورة يُكتب
   * issue للمراجعة.
   */
  async customerReturn(
    manager: EntityManager,
    tenantId: string,
    lines: ReturnSerialLine[],
    context: SerialContext & { invoiceId?: string | null },
  ): Promise<void> {
    const withSerials = lines.filter((l) => l.serials?.length);
    if (!withSerials.length) return;
    const tracked = await trackedProducts(
      manager,
      tenantId,
      withSerials.map((l) => l.productId),
    );
    const at = context.occurredAt ?? new Date();
    for (const line of withSerials) {
      const product = tracked.get(line.productId);
      if (!product) continue;
      for (const serial of normalizeSerials(line.serials)) {
        const existing = await lockSerial(
          manager,
          tenantId,
          product.id,
          serial,
        );
        const id = await upsertSerial(
          manager,
          tenantId,
          product.id,
          serial,
          existing,
          {
            status: line.damaged
              ? SerialStatus.WRITTEN_OFF
              : SerialStatus.IN_STOCK,
            warehouseId: context.warehouseId ?? existing?.warehouseId ?? null,
            salesInvoiceId: null,
            customerId: null,
            soldAt: null,
            warrantyEndsAt: null,
            deletedAt: null,
          },
        );
        await recordSerialEvent(
          manager,
          tenantId,
          id,
          SerialEventType.CUSTOMER_RETURNED,
          {
            ...context,
            occurredAt: at,
            issue: returnIssueFor(existing, context.invoiceId),
            note: line.inferred ? INFERRED_NOTE : null,
          },
        );
        if (line.damaged) {
          await recordSerialEvent(
            manager,
            tenantId,
            id,
            SerialEventType.WRITTEN_OFF,
            { ...context, occurredAt: at, note: 'رجع من العميل تالفاً' },
          );
        }
      }
    }
  }

  /**
   * ما زال عند العميل من أرقام كل سطر في فاتورة: ما بيع عليه وما زال مسجّلاً
   * مبيعاً عليها (لم يُرجَع). بترتيبه على السطر.
   */
  async withCustomer(
    manager: EntityManager,
    tenantId: string,
    invoiceId: string,
    lines: SoldSerialLine[],
  ): Promise<Map<string, string[]>> {
    const result = new Map<string, string[]>();
    const sold = lines.filter((line) => line.serials?.length);
    if (!sold.length) return result;
    const rows = await manager.find(ProductSerial, {
      select: { productId: true, serial: true },
      where: {
        tenantId,
        salesInvoiceId: invoiceId,
        status: SerialStatus.SOLD,
        productId: In([...new Set(sold.map((line) => line.productId))]),
      },
    });
    const out = new Set(rows.map((row) => `${row.productId}|${row.serial}`));
    for (const line of sold) {
      result.set(
        line.id,
        normalizeSerials(line.serials).filter((serial) =>
          out.has(`${line.productId}|${serial}`),
        ),
      );
    }
    return result;
  }

  /** مرتجع للمورد (مستند مكتب): الرقم يجب أن يكون في المخزن */
  async supplierReturn(
    manager: EntityManager,
    tenantId: string,
    lines: SerialLine[],
    context: SerialContext,
  ): Promise<void> {
    const withSerials = lines.filter((l) => l.serials?.length);
    if (!withSerials.length) return;
    const tracked = await trackedProducts(
      manager,
      tenantId,
      withSerials.map((l) => l.productId),
    );
    const at = context.occurredAt ?? new Date();
    for (const line of withSerials) {
      const product = tracked.get(line.productId);
      if (!product) continue;
      for (const serial of normalizeSerials(line.serials)) {
        const existing = await lockSerial(
          manager,
          tenantId,
          product.id,
          serial,
        );
        if (
          !existing ||
          existing.deletedAt ||
          existing.status !== SerialStatus.IN_STOCK
        ) {
          throw new BadRequestException(
            `الرقم ${serial} للصنف "${product.name}" ليس في المخزن`,
          );
        }
        await manager.update(
          ProductSerial,
          { id: existing.id },
          { status: SerialStatus.SUPPLIER_RETURNED },
        );
        await recordSerialEvent(
          manager,
          tenantId,
          existing.id,
          SerialEventType.SUPPLIER_RETURNED,
          { ...context, occurredAt: at },
        );
      }
    }
  }

  /** إلغاء فاتورة شراء معتمدة: أرقامها التي ما زالت في المخزن تُشطب */
  async purchaseCancelled(
    manager: EntityManager,
    tenantId: string,
    context: SerialContext,
  ): Promise<void> {
    const rows = await manager.find(ProductSerial, {
      where: {
        tenantId,
        purchaseInvoiceId: context.referenceId,
        status: SerialStatus.IN_STOCK,
      },
      lock: { mode: 'pessimistic_write' },
    });
    for (const row of rows) {
      await recordSerialEvent(
        manager,
        tenantId,
        row.id,
        SerialEventType.PURCHASE_CANCELLED,
        context,
      );
      await manager.softDelete(ProductSerial, { id: row.id });
    }
  }

  // ══════════════════════════ الشاشة ══════════════════════════

  /**
   * تسجيل أرقام بضاعة موجودة فعلاً (رصيد قبل تفعيل التتبع) — لا يغيّر
   * الكميات: الرصيد يُدخل بتسوية أو رصيد افتتاحي كالمعتاد.
   */
  async register(
    dto: RegisterSerialsDto,
    tenantId: string,
    userId?: string,
  ): Promise<ProductSerial[]> {
    const warehouse = await this.warehouses.findOne(dto.warehouseId, tenantId);
    assertWarehouseAllowed(warehouse.id);
    const serials = normalizeSerials(dto.serials);
    if (!serials.length) {
      throw new BadRequestException('اكتب رقماً تسلسلياً واحداً على الأقل');
    }
    const ids = await this.dataSource.transaction(async (manager) => {
      const product = await manager.findOne(Product, {
        where: { id: dto.productId, tenantId },
      });
      if (!product) throw new NotFoundException('الصنف غير موجود');
      if (!product.tracksSerials || product.type !== ProductType.STOCKED) {
        throw new BadRequestException(
          `الصنف "${product.name}" لا يتتبع الأرقام التسلسلية — فعّلها من بطاقة الصنف`,
        );
      }
      const result: string[] = [];
      for (const serial of serials) {
        const existing = await lockSerial(
          manager,
          tenantId,
          product.id,
          serial,
        );
        if (
          existing &&
          !existing.deletedAt &&
          existing.status === SerialStatus.IN_STOCK
        ) {
          throw new BadRequestException(
            `الرقم ${serial} مسجّل في المخزن من قبل`,
          );
        }
        const id = await upsertSerial(
          manager,
          tenantId,
          product.id,
          serial,
          existing,
          {
            status: SerialStatus.IN_STOCK,
            warehouseId: warehouse.id,
            receivedAt: new Date(),
            salesInvoiceId: null,
            customerId: null,
            soldAt: null,
            warrantyEndsAt: null,
            note: dto.note?.trim() || null,
            deletedAt: null,
          },
        );
        await recordSerialEvent(
          manager,
          tenantId,
          id,
          SerialEventType.REGISTERED,
          {
            referenceType: 'manual',
            referenceId: id,
            warehouseId: warehouse.id,
            userId,
            note: dto.note?.trim() || null,
          },
        );
        result.push(id);
      }
      return result;
    });
    return this.serials.find({
      where: { id: In(ids), tenantId },
      relations: ['product', 'warehouse'],
    });
  }

  async findAll(
    tenantId: string,
    query: SerialQueryDto,
  ): Promise<Paginated<ProductSerial>> {
    const { page, limit, skip } = resolvePagination(query);
    const qb = this.serials
      .createQueryBuilder('s')
      .leftJoinAndSelect('s.product', 'product')
      .leftJoinAndSelect('s.warehouse', 'warehouse')
      .where('s.tenantId = :tenantId', { tenantId });
    const scoped = scopedWarehouseIds();
    if (scoped) {
      qb.andWhere('s.warehouseId IN (:...scopedWarehouses)', {
        scopedWarehouses: scoped,
      });
    }
    if (query.productId) {
      qb.andWhere('s.productId = :productId', { productId: query.productId });
    }
    if (query.status)
      qb.andWhere('s.status = :status', { status: query.status });
    if (query.warehouseId) {
      qb.andWhere('s.warehouseId = :warehouseId', {
        warehouseId: query.warehouseId,
      });
    }
    const search = query.search?.trim();
    if (search) {
      qb.andWhere(
        '(s.serial ILIKE :like OR product.name ILIKE :raw OR product.sku ILIKE :raw)',
        { like: `%${normalizeSerial(search)}%`, raw: `%${search}%` },
      );
    }
    const [rows, total] = await qb
      .orderBy('s.updatedAt', 'DESC')
      .skip(skip)
      .take(limit)
      .getManyAndCount();
    return paginated(rows, total, page, limit);
  }

  /** رقم واحد بتاريخه كاملاً ومورده وعميله وضمانه */
  async findOne(id: string, tenantId: string): Promise<SerialDetails> {
    const serial = await this.serials.findOne({
      where: { id, tenantId },
      relations: ['product', 'warehouse'],
    });
    if (!serial) throw new NotFoundException('الرقم التسلسلي غير موجود');
    if (serial.warehouseId && !isWarehouseAllowed(serial.warehouseId)) {
      throw new NotFoundException('الرقم التسلسلي غير موجود');
    }
    const events = await this.dataSource.manager.find(SerialEvent, {
      where: { serialId: id, tenantId },
      order: { occurredAt: 'ASC', createdAt: 'ASC' },
    });
    const [names] = await this.dataSource.query<
      {
        supplierName: string | null;
        customerName: string | null;
        purchaseNumber: string | null;
        salesNumber: string | null;
      }[]
    >(
      `SELECT (SELECT "name" FROM suppliers WHERE "id" = $1) AS "supplierName",
              (SELECT "name" FROM customers WHERE "id" = $2) AS "customerName",
              (SELECT "number" FROM purchase_invoices WHERE "id" = $3) AS "purchaseNumber",
              (SELECT "number" FROM sales_invoices WHERE "id" = $4) AS "salesNumber"`,
      [
        serial.supplierId ?? null,
        serial.customerId ?? null,
        serial.purchaseInvoiceId ?? null,
        serial.salesInvoiceId ?? null,
      ],
    );
    const { today } = await tenantCalendarOf(this.dataSource.manager, tenantId);
    return Object.assign(serial, {
      events,
      supplierName: names?.supplierName ?? null,
      customerName: names?.customerName ?? null,
      purchaseInvoiceNumber: names?.purchaseNumber ?? null,
      salesInvoiceNumber: names?.salesNumber ?? null,
      warrantyActive:
        serial.status === SerialStatus.SOLD && serial.warrantyEndsAt
          ? today <= serial.warrantyEndsAt
          : null,
    });
  }

  /**
   * حالة أرقام قبل البيع أو المرتجع (للتنبيه على الشاشة، لا يمنع شيئاً):
   * غير مسجّل، مباع، أو في مخزن آخر
   */
  async check(dto: CheckSerialsDto, tenantId: string): Promise<SerialCheck[]> {
    const serials = normalizeSerials(dto.serials);
    if (!serials.length) return [];
    const rows = await this.serials.find({
      where: { tenantId, productId: dto.productId, serial: In(serials) },
    });
    const bySerial = new Map(rows.map((r) => [r.serial, r]));
    return serials.map((serial) => {
      const row = bySerial.get(serial);
      return {
        serial,
        status: row?.status ?? 'unknown',
        warehouseId: row?.warehouseId ?? null,
        available:
          row?.status === SerialStatus.IN_STOCK &&
          (!dto.warehouseId || row.warehouseId === dto.warehouseId),
      };
    });
  }
}

const INFERRED_NOTE = 'حُدد تلقائياً: المرتجع كل ما بقي عند العميل من السطر';

/** المتوقع في مرتجع العميل: الرقم مبيع على فاتورة المرتجع نفسها */
function returnIssueFor(
  existing: ProductSerial | null,
  invoiceId?: string | null,
): SerialIssue | null {
  if (!existing || existing.deletedAt) return 'not_received';
  const soldHere =
    existing.status === SerialStatus.SOLD &&
    (!invoiceId || existing.salesInvoiceId === invoiceId);
  return soldHere ? null : 'not_on_invoice';
}

/** آخر يوم في الضمان: يوم البيع + الأشهر − يوم (نهاية الشهر تُقصّ) */
export function warrantyEnd(saleDay: string, months: number): string {
  const [y, m, d] = saleDay.split('-').map(Number);
  const targetMonth = m - 1 + months;
  const year = y + Math.floor(targetMonth / 12);
  const month = targetMonth % 12;
  const lastDay = new Date(Date.UTC(year, month + 1, 0)).getUTCDate();
  const end = new Date(Date.UTC(year, month, Math.min(d, lastDay)));
  end.setUTCDate(end.getUTCDate() - 1);
  return end.toISOString().slice(0, 10);
}
