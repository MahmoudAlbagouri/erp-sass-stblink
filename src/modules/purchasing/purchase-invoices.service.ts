// src/modules/purchasing/purchase-invoices.service.ts
import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import {
  assertWarehouseVisible,
  restrictToScopedWarehouses,
} from '../branches/branch-scope';
import { DataSource, EntityManager, Repository } from 'typeorm';
import {
  paginated,
  Paginated,
  resolvePagination,
} from '../../common/dto/pagination.dto';
import { nextDocumentNumber } from '../../common/utils/document-number.util';
import {
  invoiceSettlements,
  lockParty,
  reallocateParty,
  releaseInvoiceAuto,
  SUPPLIER_SETTLEMENT,
} from '../../common/utils/settlement-allocation.util';
import { CatalogSettingsService } from '../catalog/catalog-settings.service';
import { ProductType } from '../catalog/entities/product.entity';
import { ProductsService } from '../catalog/products.service';
import { StockMovementType } from '../inventory/entities/stock-movement.entity';
import { StockLotSource } from '../inventory/entities/stock-lot.entity';
import { StockService } from '../inventory/stock.service';
import { SerialsService } from '../inventory/serials.service';
import { FilesService } from '../files/files.service';
import { normalizeSerials } from '../../common/utils/serial.util';
import { WarehousesService } from '../inventory/warehouses.service';
import {
  CreatePurchaseInvoiceDto,
  PurchaseInvoiceQueryDto,
  PurchaseLineDto,
  UpdatePurchaseInvoiceDto,
} from './dto/purchasing.dto';
import {
  PurchaseInvoice,
  PurchaseInvoiceLine,
  PurchaseInvoiceStatus,
} from './entities/purchase-invoice.entity';
import { applyOrderReceipt, assertOrderLinks } from './purchase-order-receipts';
import { SuppliersService } from './suppliers.service';
import { computeLine, sumMoney } from '../../common/utils/document-totals.util';
import { moneyDecimalsOf } from '../../common/utils/money.util';
import {
  documentMoment,
  tenantCalendarOf,
  tenantTimezoneOf,
} from '../../common/utils/timezone.util';
import { vatRegisteredOf } from '../../common/utils/vat.util';
import Decimal from 'decimal.js';

export const PURCHASE_INVOICE_REFERENCE = 'purchase_invoice';
const NUMBER_PREFIX = 'PI-';

/** سطر محسوب جاهز للحفظ */
export type PurchaseComputedLine = Pick<
  PurchaseInvoiceLine,
  | 'sortOrder'
  | 'productId'
  | 'unitId'
  | 'factor'
  | 'quantity'
  | 'unitPrice'
  | 'discount'
  | 'taxRateId'
  | 'taxRate'
  | 'subtotal'
  | 'taxAmount'
  | 'total'
  | 'baseQuantity'
  | 'unitCost'
  | 'lotNumber'
  | 'expiryDate'
  | 'manufactureDate'
  | 'purchaseOrderLineId'
  | 'serials'
>;
type ComputedLine = PurchaseComputedLine;

/** فاتورة قائمة تحمل نفس رقم فاتورة المورد */
export interface PurchaseReferenceMatch {
  id: string;
  number: string | null;
  status: PurchaseInvoiceStatus;
  reference: string;
  invoiceDate: string;
  total: number;
}

interface Totals {
  subtotal: number;
  discountTotal: number;
  taxTotal: number;
  total: number;
}

/**
 * فواتير الشراء:
 *   مسودة ──اعتماد──▶ معتمدة   (تدخل البضاعة المخزن بتكلفتها ويُستحق المبلغ للمورد)
 * المسودة تصلح كأمر شراء: تُعدَّل بحرية ولا أثر لها حتى تُعتمد.
 */
@Injectable()
export class PurchaseInvoicesService {
  constructor(
    @InjectRepository(PurchaseInvoice)
    private readonly invoices: Repository<PurchaseInvoice>,
    private readonly suppliers: SuppliersService,
    private readonly warehouses: WarehousesService,
    private readonly products: ProductsService,
    private readonly settings: CatalogSettingsService,
    private readonly stock: StockService,
    private readonly dataSource: DataSource,
    private readonly serials: SerialsService,
    private readonly files: FilesService,
  ) {}

  // ══════════════════════════ القراءة ══════════════════════════

  async findAll(
    tenantId: string,
    query: PurchaseInvoiceQueryDto,
  ): Promise<Paginated<PurchaseInvoice>> {
    const { page, limit, skip } = resolvePagination(query);

    const qb = this.invoices
      .createQueryBuilder('invoice')
      .leftJoinAndSelect('invoice.supplier', 'supplier')
      .leftJoinAndSelect('invoice.warehouse', 'warehouse')
      .loadRelationCountAndMap('invoice.linesCount', 'invoice.lines')
      .where('invoice.tenantId = :tenantId', { tenantId });
    restrictToScopedWarehouses(qb, 'invoice.warehouseId');

    const search = query.search?.trim();
    if (search) {
      qb.andWhere(
        `(invoice.number ILIKE :like OR invoice.supplierReference ILIKE :like
          OR supplier.name ILIKE :like)`,
        { like: `%${search}%` },
      );
    }
    if (query.status) {
      qb.andWhere('invoice.status = :status', { status: query.status });
    }
    if (query.supplierId) {
      qb.andWhere('invoice.supplierId = :supplierId', {
        supplierId: query.supplierId,
      });
    }
    if (query.payment) {
      qb.andWhere('invoice.status = :posted', {
        posted: PurchaseInvoiceStatus.POSTED,
      }).andWhere(
        'invoice.total - invoice.returnedAmount - invoice.paidAmount > 0',
      );
      if (query.payment === 'overdue') {
        const { today } = await tenantCalendarOf(
          this.invoices.manager,
          tenantId,
        );
        qb.andWhere('invoice.dueDate < :today', { today });
      }
    }
    if (query.from) {
      qb.andWhere('invoice.invoiceDate >= :from', { from: query.from });
    }
    if (query.to) {
      qb.andWhere('invoice.invoiceDate <= :to', { to: query.to });
    }

    const [data, total] = await qb
      .orderBy('invoice.invoiceDate', 'DESC')
      .addOrderBy('invoice.createdAt', 'DESC')
      .addOrderBy('invoice.id', 'ASC')
      .skip(skip)
      .take(limit)
      .getManyAndCount();

    return paginated(data, total, page, limit);
  }

  async findOne(id: string, tenantId: string): Promise<PurchaseInvoice> {
    const invoice = await this.invoices.findOne({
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
    if (!invoice) throw new NotFoundException('فاتورة الشراء غير موجودة');
    assertWarehouseVisible(invoice.warehouseId, 'فاتورة الشراء غير موجودة');

    invoice.lines?.sort((a, b) => a.sortOrder - b.sortOrder);
    if (invoice.purchaseOrderId) {
      const [order] = await this.dataSource.query<{ number: string | null }[]>(
        `SELECT "number" FROM purchase_orders WHERE "id" = $1 AND "tenantId" = $2`,
        [invoice.purchaseOrderId, tenantId],
      );
      invoice.purchaseOrderNumber = order?.number ?? null;
    }
    invoice.settlements = await invoiceSettlements(
      this.dataSource.manager,
      SUPPLIER_SETTLEMENT,
      tenantId,
      id,
    );
    // استعلام مستقل: مع الأسطر في استعلام واحد تتضاعف الصفوف
    invoice.attachments = await this.dataSource
      .createQueryBuilder()
      .relation(PurchaseInvoice, 'attachments')
      .of(id)
      .loadMany();
    return invoice;
  }

  /** مرفقات الفاتورة في أي حالة: لا تمس مبالغها ولا مخزونها */
  async setAttachments(
    id: string,
    fileIds: string[],
    tenantId: string,
  ): Promise<PurchaseInvoice> {
    await this.dataSource.transaction(async (manager) => {
      await this.lock(manager, id, tenantId);
      await this.replaceAttachments(manager, id, fileIds, tenantId);
    });
    return this.findOne(id, tenantId);
  }

  /**
   * يقفل الفاتورة حتى نهاية المعاملة — للاعتماد/الإلغاء هنا، وللسداد
   * والمرتجع اللذين يعدّلان مبالغها (فلا يُدفع أو يُرجَع أكثر من المتبقي
   * بطلبين متزامنين).
   */
  async lock(
    manager: EntityManager,
    id: string,
    tenantId: string,
  ): Promise<PurchaseInvoice> {
    const invoice = await manager.findOne(PurchaseInvoice, {
      where: { id, tenantId },
      lock: { mode: 'pessimistic_write' },
    });
    if (!invoice) throw new NotFoundException('فاتورة الشراء غير موجودة');
    assertWarehouseVisible(invoice.warehouseId, 'فاتورة الشراء غير موجودة');
    return invoice;
  }

  // ══════════════════════════ المسودة ══════════════════════════

  /**
   * `link.purchaseOrderId`: مسودة استلام على أمر شراء (ينشئها الأمر نفسه):
   * أسطرها المربوطة تُحسب على الأمر عند الاعتماد.
   */
  async create(
    dto: CreatePurchaseInvoiceDto,
    tenantId: string,
    userId?: string,
    link: { purchaseOrderId?: string } = {},
  ): Promise<PurchaseInvoice> {
    const supplier = await this.suppliers.findActive(dto.supplierId, tenantId);
    await this.warehouses.findActiveByIds([dto.warehouseId], tenantId);
    assertOrderDate(dto.orderDate, dto.invoiceDate);
    await this.assertSupplierReferenceFree(
      this.dataSource.manager,
      tenantId,
      supplier.id,
      dto.supplierReference,
    );

    const pricesIncludeTax = dto.pricesIncludeTax ?? false;
    const lines = await this.computeLines(
      dto.lines,
      pricesIncludeTax,
      tenantId,
    );
    await assertOrderLinks(
      this.dataSource.manager,
      tenantId,
      link.purchaseOrderId,
      lines,
    );

    const id = await this.dataSource.transaction(async (manager) => {
      const invoice = await manager.save(
        manager.create(PurchaseInvoice, {
          tenantId,
          // الرقم عند الاعتماد: المسودة الملغاة لا تترك فجوة في التسلسل
          number: null,
          supplierId: supplier.id,
          warehouseId: dto.warehouseId,
          supplierReference: dto.supplierReference ?? null,
          invoiceDate: dto.invoiceDate,
          dueDate:
            dto.dueDate ?? addDays(dto.invoiceDate, supplier.paymentTermsDays),
          orderDate: dto.orderDate ?? null,
          purchaseOrderId: link.purchaseOrderId ?? null,
          pricesIncludeTax,
          note: dto.note ?? null,
          supplierTotal: dto.supplierTotal ?? null,
          createdById: userId ?? null,
          ...totalsOf(lines, dto.lines),
        }),
      );
      await this.replaceLines(manager, invoice.id, tenantId, lines);
      if (dto.attachmentFileIds?.length) {
        await this.replaceAttachments(
          manager,
          invoice.id,
          dto.attachmentFileIds,
          tenantId,
        );
      }
      return invoice.id;
    });

    return this.findOne(id, tenantId);
  }

  async update(
    id: string,
    dto: UpdatePurchaseInvoiceDto,
    tenantId: string,
  ): Promise<PurchaseInvoice> {
    const current = await this.findOne(id, tenantId);
    assertStatus(current, PurchaseInvoiceStatus.DRAFT, 'تعديل');

    const supplierId = dto.supplierId ?? current.supplierId;
    const warehouseId = dto.warehouseId ?? current.warehouseId;
    if (current.purchaseOrderId && supplierId !== current.supplierId) {
      throw new BadRequestException(
        'فاتورة استلام على أمر شراء: المورد هو مورد الأمر ولا يتغير',
      );
    }
    assertOrderDate(
      dto.orderDate !== undefined ? dto.orderDate : current.orderDate,
      dto.invoiceDate ?? current.invoiceDate,
    );
    if (dto.supplierId) await this.suppliers.findActive(supplierId, tenantId);
    if (dto.warehouseId) {
      await this.warehouses.findActiveByIds([warehouseId], tenantId);
    }
    await this.assertSupplierReferenceFree(
      this.dataSource.manager,
      tenantId,
      supplierId,
      dto.supplierReference !== undefined
        ? dto.supplierReference
        : current.supplierReference,
      id,
    );

    // الأسطر تُعاد حسابها دائماً: تغيير "شامل الضريبة" وحده يغيّر كل المبالغ
    const pricesIncludeTax = dto.pricesIncludeTax ?? current.pricesIncludeTax;
    const lineInputs: PurchaseLineDto[] =
      dto.lines ??
      (current.lines ?? []).map((line) => ({
        productId: line.productId,
        unitId: line.unitId,
        quantity: line.quantity,
        unitPrice: line.unitPrice,
        discount: line.discount,
        taxRateId: line.taxRateId ?? undefined,
        lotNumber: line.lotNumber ?? undefined,
        expiryDate: line.expiryDate ?? undefined,
        manufactureDate: line.manufactureDate ?? undefined,
        purchaseOrderLineId: line.purchaseOrderLineId ?? undefined,
        serials: line.serials ?? undefined,
      }));
    const lines = await this.computeLines(
      lineInputs,
      pricesIncludeTax,
      tenantId,
    );
    await assertOrderLinks(
      this.dataSource.manager,
      tenantId,
      current.purchaseOrderId,
      lines,
    );

    await this.dataSource.transaction(async (manager) => {
      const invoice = await this.lock(manager, id, tenantId);
      assertStatus(invoice, PurchaseInvoiceStatus.DRAFT, 'تعديل');

      await manager.update(
        PurchaseInvoice,
        { id, tenantId },
        {
          supplierId,
          warehouseId,
          pricesIncludeTax,
          invoiceDate: dto.invoiceDate ?? current.invoiceDate,
          ...(dto.dueDate !== undefined ? { dueDate: dto.dueDate } : {}),
          ...(dto.orderDate !== undefined ? { orderDate: dto.orderDate } : {}),
          ...(dto.supplierReference !== undefined
            ? { supplierReference: dto.supplierReference }
            : {}),
          ...(dto.note !== undefined ? { note: dto.note } : {}),
          ...(dto.supplierTotal !== undefined
            ? { supplierTotal: dto.supplierTotal }
            : {}),
          ...totalsOf(lines, lineInputs),
        },
      );
      await this.replaceLines(manager, id, tenantId, lines);
      if (dto.attachmentFileIds) {
        await this.replaceAttachments(
          manager,
          id,
          dto.attachmentFileIds,
          tenantId,
        );
      }
    });

    return this.findOne(id, tenantId);
  }

  // ══════════════════════════ الاعتماد والإلغاء ══════════════════════════

  /** اعتماد الفاتورة: إدخال البضاعة المخزن بتكلفتها (تدخل في المتوسط المرجّح) */
  async post(
    id: string,
    tenantId: string,
    userId?: string,
  ): Promise<PurchaseInvoice> {
    await this.dataSource.transaction(async (manager) => {
      const invoice = await this.lock(manager, id, tenantId);
      assertStatus(invoice, PurchaseInvoiceStatus.DRAFT, 'اعتماد');
      await this.suppliers.findActive(invoice.supplierId, tenantId, manager);
      // مسودتان بنفس رقم فاتورة المورد: الأولى تُعتمد والثانية تُرفض هنا
      await this.assertSupplierReferenceFree(
        manager,
        tenantId,
        invoice.supplierId,
        invoice.supplierReference,
        id,
      );
      const number =
        invoice.number ??
        (await nextDocumentNumber(
          manager,
          'purchase_invoices',
          NUMBER_PREFIX,
          tenantId,
        ));
      const zone = await tenantTimezoneOf(manager, tenantId);

      const lines = await manager.find(PurchaseInvoiceLine, {
        where: { invoiceId: id },
        order: { sortOrder: 'ASC' },
      });

      // منشأة غير مسجّلة في الضريبة لا تسترد ضريبة مشترياتها: هي جزء من تكلفة
      // البضاعة (الإجمالي ÷ الكمية)، وإلا ظهر الربح أعلى من حقيقته. التكلفة
      // المعتمدة تُحفظ على السطر كما دخلت المتوسط
      if (!(await vatRegisteredOf(manager, tenantId))) {
        for (const line of lines) {
          if (!line.taxAmount || !line.baseQuantity) continue;
          line.unitCost = new Decimal(line.total)
            .div(line.baseQuantity)
            .toDecimalPlaces(4)
            .toNumber();
          await manager.update(
            PurchaseInvoiceLine,
            { id: line.id },
            { unitCost: line.unitCost },
          );
        }
      }

      await this.stock.apply(
        manager,
        tenantId,
        lines.map((line) => ({
          warehouseId: invoice.warehouseId,
          productId: line.productId,
          type: StockMovementType.PURCHASE,
          quantity: line.baseQuantity,
          unitCost: line.unitCost,
          note: `فاتورة شراء ${number}`,
          // صنف يتتبع دفعاته: دفعة السطر، أو رقم الفاتورة إن لم تُكتب
          lot: {
            lotNumber: line.lotNumber ?? number,
            expiryDate: line.expiryDate ?? null,
            manufactureDate: line.manufactureDate ?? null,
            source: StockLotSource.PURCHASE,
            sourceType: PURCHASE_INVOICE_REFERENCE,
            sourceId: id,
            supplierId: invoice.supplierId,
          },
        })),
        {
          referenceType: PURCHASE_INVOICE_REFERENCE,
          referenceId: id,
          userId,
          // حركة الشراء في يوم الفاتورة (المؤرَّخة للخلف: بداية يومها) كقيدها،
          // فيتطابق تقرير حركة المخزون مع الحسابات
          occurredAt: documentMoment(invoice.invoiceDate, zone),
        },
      );

      // الأرقام التسلسلية: لصنف يتتبعها عددها = الكمية، ورقم في المخزن يُرفض
      await this.serials.receive(
        manager,
        tenantId,
        lines.map((line) => ({
          productId: line.productId,
          serials: line.serials,
          baseQuantity: line.baseQuantity,
          unitCost: line.unitCost,
        })),
        {
          referenceType: PURCHASE_INVOICE_REFERENCE,
          referenceId: id,
          referenceNumber: number,
          warehouseId: invoice.warehouseId,
          supplierId: invoice.supplierId,
          userId,
          occurredAt: documentMoment(invoice.invoiceDate, zone),
        },
      );

      // استلام على أمر شراء: المستلَم يزيد على أسطره (ولا يتجاوز المطلوب)
      await applyOrderReceipt(
        manager,
        tenantId,
        invoice.purchaseOrderId,
        lines,
        1,
      );

      await manager.update(
        PurchaseInvoice,
        { id, tenantId },
        {
          number,
          status: PurchaseInvoiceStatus.POSTED,
          postedAt: new Date(),
          postedById: userId ?? null,
        },
      );
      // سداد على الحساب سبق الفاتورة (دفعة مقدمة للمورد) يغطيها
      await reallocateParty(
        manager,
        SUPPLIER_SETTLEMENT,
        tenantId,
        invoice.supplierId,
      );
    });

    return this.findOne(id, tenantId);
  }

  /**
   * إلغاء مسودة، أو إلغاء فاتورة معتمدة لم يُدفع منها ولم يُرجَع منها شيء
   * (تخرج بضاعتها من المخزن). ما عدا ذلك يُعالَج بمرتجع شراء.
   */
  async cancel(
    id: string,
    tenantId: string,
    userId?: string,
  ): Promise<PurchaseInvoice> {
    await this.dataSource.transaction(async (manager) => {
      // المورد قبل الفاتورة: نفس ترتيب الأقفال في السداد والتوزيع
      const owner = await manager.findOne(PurchaseInvoice, {
        where: { id, tenantId },
        select: ['id', 'supplierId'],
      });
      if (owner) {
        await lockParty(
          manager,
          SUPPLIER_SETTLEMENT,
          tenantId,
          owner.supplierId,
        );
      }
      let invoice = await this.lock(manager, id, tenantId);

      if (invoice.status === PurchaseInvoiceStatus.POSTED) {
        // ما وُزّع عليها تلقائياً من سداد على الحساب يعود رصيداً للتوزيع على
        // غيرها؛ السداد عليها مباشرة أو المختار لها يدوياً يُلغى أولاً
        await releaseInvoiceAuto(manager, SUPPLIER_SETTLEMENT, tenantId, id);
        invoice = await this.lock(manager, id, tenantId);
        if (invoice.paidAmount > 0 || invoice.returnedAmount > 0) {
          throw new BadRequestException(
            'لا يمكن إلغاء فاتورة عليها سداد أو مرتجع — ألغِ السداد أولاً أو سجّل مرتجع شراء',
          );
        }
        // تكاليف إضافية معتمدة رفعت تكلفة بضاعتها: تُلغى قبلها
        const [landed] = await manager.query<{ number: string }[]>(
          `SELECT l."number" FROM landed_cost_invoices li
             JOIN landed_costs l ON l."id" = li."landedCostId"
            WHERE li."invoiceId" = $1 AND l."status" = 'posted'
            LIMIT 1`,
          [id],
        );
        if (landed) {
          throw new BadRequestException(
            `عليها تكاليف إضافية معتمدة (${landed.number}) — ألغِها أولاً`,
          );
        }
        const lines = await manager.find(PurchaseInvoiceLine, {
          where: { invoiceId: id },
        });
        await this.stock.apply(
          manager,
          tenantId,
          lines.map((line) => ({
            warehouseId: invoice.warehouseId,
            productId: line.productId,
            type: StockMovementType.PURCHASE_RETURN,
            quantity: -line.baseQuantity,
            // تخرج بتكلفة دخولها ويعود متوسط التكلفة لما كان قبل الفاتورة
            reverseCost: line.unitCost,
            note: `إلغاء فاتورة شراء ${invoice.number}`,
            lotsFrom: {
              referenceType: PURCHASE_INVOICE_REFERENCE,
              referenceId: id,
            },
          })),
          {
            referenceType: PURCHASE_INVOICE_REFERENCE,
            referenceId: id,
            userId,
          },
        );
        // أرقامها التسلسلية التي ما زالت في المخزن تُشطب
        await this.serials.purchaseCancelled(manager, tenantId, {
          referenceType: PURCHASE_INVOICE_REFERENCE,
          referenceId: id,
          referenceNumber: invoice.number,
          warehouseId: invoice.warehouseId,
          userId,
        });
        // ما استُلم بها على أمر شراء يعود منتظراً
        await applyOrderReceipt(
          manager,
          tenantId,
          invoice.purchaseOrderId,
          lines,
          -1,
        );
      } else {
        assertStatus(invoice, PurchaseInvoiceStatus.DRAFT, 'إلغاء');
      }

      await manager.update(
        PurchaseInvoice,
        { id, tenantId },
        { status: PurchaseInvoiceStatus.CANCELLED },
      );
      if (invoice.postedAt) {
        await reallocateParty(
          manager,
          SUPPLIER_SETTLEMENT,
          tenantId,
          invoice.supplierId,
        );
      }
    });

    return this.findOne(id, tenantId);
  }

  // ══════════════════════════ داخلي ══════════════════════════

  /**
   * رقم فاتورة المورد لا يتكرر لنفس المورد (بين غير الملغاة): أشهر خطأ إدخال،
   * ونهايته سداد الفاتورة مرتين. المقارنة بلا مسافات ولا حالة أحرف.
   */
  private async assertSupplierReferenceFree(
    manager: EntityManager,
    tenantId: string,
    supplierId: string,
    reference: string | null | undefined,
    excludeId?: string,
  ): Promise<void> {
    const duplicate = await this.findByReference(
      tenantId,
      supplierId,
      reference,
      excludeId,
      manager,
    );
    if (duplicate) {
      throw new ConflictException(
        `فاتورة المورد رقم "${duplicate.reference}" مسجّلة من قبل${
          duplicate.number ? ` (${duplicate.number})` : ' (مسودة)'
        } — راجعها بدل تسجيلها مرة أخرى`,
      );
    }
  }

  /** الفاتورة القائمة (غير الملغاة) بنفس رقم فاتورة هذا المورد، أو null */
  async findByReference(
    tenantId: string,
    supplierId: string,
    reference: string | null | undefined,
    excludeId?: string,
    manager: EntityManager = this.dataSource.manager,
  ): Promise<PurchaseReferenceMatch | null> {
    const normalized = reference?.trim();
    if (!normalized) return null;
    const [duplicate] = await manager.query<PurchaseReferenceMatch[]>(
      `SELECT "id", "number", "status", "supplierReference" AS "reference",
              "invoiceDate"::text AS "invoiceDate", "total"::float8 AS "total"
         FROM purchase_invoices
        WHERE "tenantId" = $1 AND "supplierId" = $2 AND "deletedAt" IS NULL
          AND "status" <> $3 AND LOWER(TRIM("supplierReference")) = LOWER($4)
          AND ($5::uuid IS NULL OR "id" <> $5::uuid)
        LIMIT 1`,
      [
        tenantId,
        supplierId,
        PurchaseInvoiceStatus.CANCELLED,
        normalized,
        excludeId ?? null,
      ],
    );
    return duplicate ?? null;
  }

  /** يتحقق من الأصناف والوحدات والضرائب ويحسب مبالغ كل سطر */
  async computeLines(
    inputs: PurchaseLineDto[],
    pricesIncludeTax: boolean,
    tenantId: string,
  ): Promise<ComputedLine[]> {
    const decimals = await moneyDecimalsOf(this.dataSource.manager, tenantId);
    const productIds = [...new Set(inputs.map((l) => l.productId))];
    const found = await this.products.findByIds(
      productIds,
      tenantId,
      undefined,
      ['baseUnit', 'units', 'taxRate'],
    );
    if (found.length !== productIds.length) {
      throw new NotFoundException('الصنف غير موجود');
    }
    const products = new Map(found.map((p) => [p.id, p]));

    // الضرائب المحددة يدوياً على الأسطر (غير ضريبة الصنف)
    const taxRateIds = [
      ...new Set(inputs.map((l) => l.taxRateId).filter((id) => !!id)),
    ] as string[];
    const taxRates = new Map(
      await Promise.all(
        taxRateIds.map(
          async (id) =>
            [id, (await this.settings.findTaxRate(id, tenantId)).rate] as const,
        ),
      ),
    );

    return inputs.map((input, index) => {
      const product = products.get(input.productId)!;
      if (product.type !== ProductType.STOCKED) {
        throw new BadRequestException(
          `الصنف "${product.name}" خدمة وليس له مخزون`,
        );
      }

      const unitId = input.unitId ?? product.baseUnitId;
      let factor = 1;
      if (unitId !== product.baseUnitId) {
        const productUnit = product.units?.find((u) => u.unitId === unitId);
        if (!productUnit) {
          throw new BadRequestException(
            `الوحدة المختارة ليست من وحدات الصنف "${product.name}"`,
          );
        }
        factor = productUnit.factor;
      }

      const discount = input.discount ?? 0;
      if (discount > input.quantity * input.unitPrice) {
        throw new BadRequestException(
          `خصم الصنف "${product.name}" أكبر من قيمته`,
        );
      }

      const taxRate = input.taxRateId
        ? taxRates.get(input.taxRateId)!
        : (product.taxRate?.rate ?? 0);

      // الأرقام التسلسلية لصنف يتتبعها فقط (وتكتمل عند الاعتماد)
      const serials = product.tracksSerials
        ? normalizeSerials(input.serials)
        : [];
      if (serials.length > input.quantity * factor) {
        throw new BadRequestException(
          `الأرقام التسلسلية للصنف "${product.name}" (${serials.length}) أكثر من الكمية`,
        );
      }

      return {
        sortOrder: index,
        productId: product.id,
        unitId,
        factor,
        quantity: input.quantity,
        unitPrice: input.unitPrice,
        discount,
        taxRateId: input.taxRateId ?? null,
        taxRate,
        // الدفعة (تُهمل لصنف لا يتتبع دفعاته)
        lotNumber: input.lotNumber?.trim() || null,
        expiryDate: input.expiryDate ?? null,
        manufactureDate: input.manufactureDate ?? null,
        purchaseOrderLineId: input.purchaseOrderLineId ?? null,
        serials: serials.length ? serials : null,
        ...computeLine({
          quantity: input.quantity,
          unitPrice: input.unitPrice,
          discount,
          taxRate,
          pricesIncludeTax,
          factor,
          decimals,
        }),
      };
    });
  }

  /** الملفات لهذه الشركة وحدها (وإلا 400) */
  private async replaceAttachments(
    manager: EntityManager,
    invoiceId: string,
    fileIds: string[],
    tenantId: string,
  ): Promise<void> {
    const files = await this.files.resolve(fileIds, tenantId, manager);
    await manager.query(
      `DELETE FROM purchase_invoice_attachments WHERE "invoiceId" = $1`,
      [invoiceId],
    );
    if (files.length) {
      await manager
        .createQueryBuilder()
        .relation(PurchaseInvoice, 'attachments')
        .of(invoiceId)
        .add(files.map((file) => file.id));
    }
  }

  private async replaceLines(
    manager: EntityManager,
    invoiceId: string,
    tenantId: string,
    lines: ComputedLine[],
  ): Promise<void> {
    await manager.delete(PurchaseInvoiceLine, { invoiceId, tenantId });
    await manager.save(
      lines.map((line) =>
        manager.create(PurchaseInvoiceLine, { ...line, invoiceId, tenantId }),
      ),
    );
  }
}

export function totalsOf(
  lines: ComputedLine[],
  inputs: { discount?: number }[],
): Totals {
  return {
    subtotal: sumMoney(lines.map((l) => l.subtotal)),
    discountTotal: sumMoney(inputs.map((l) => l.discount ?? 0)),
    taxTotal: sumMoney(lines.map((l) => l.taxAmount)),
    total: sumMoney(lines.map((l) => l.total)),
  };
}

/** تاريخ (YYYY-MM-DD) + أيام، بلا تأثر بالمنطقة الزمنية */
function addDays(date: string, days: number): string {
  const result = new Date(`${date}T00:00:00Z`);
  result.setUTCDate(result.getUTCDate() + days);
  return result.toISOString().slice(0, 10);
}

/** البضاعة لا تصل قبل طلبها: تاريخ الطلب لا يتأخر عن تاريخ الفاتورة */
function assertOrderDate(
  orderDate: string | null | undefined,
  invoiceDate: string,
): void {
  if (orderDate && orderDate > invoiceDate) {
    throw new BadRequestException(
      'تاريخ الطلب من المورد لا يمكن أن يكون بعد تاريخ الفاتورة',
    );
  }
}

const STATUS_LABEL: Record<PurchaseInvoiceStatus, string> = {
  [PurchaseInvoiceStatus.DRAFT]: 'مسودة',
  [PurchaseInvoiceStatus.POSTED]: 'معتمدة',
  [PurchaseInvoiceStatus.CANCELLED]: 'ملغاة',
};

function assertStatus(
  invoice: PurchaseInvoice,
  expected: PurchaseInvoiceStatus,
  action: string,
): void {
  if (invoice.status !== expected) {
    throw new BadRequestException(
      `لا يمكن ${action} فاتورة حالتها "${STATUS_LABEL[invoice.status]}"`,
    );
  }
}
