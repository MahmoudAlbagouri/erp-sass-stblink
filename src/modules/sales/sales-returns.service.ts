// src/modules/sales/sales-returns.service.ts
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
import {
  CUSTOMER_SETTLEMENT,
  lockParty,
  reallocateParty,
} from '../../common/utils/settlement-allocation.util';
import {
  computeReturnShare,
  sumMoney,
} from '../../common/utils/document-totals.util';
import { randomUUID } from 'crypto';
import {
  SALES_RETURN_REASONS,
  type ReturnCondition,
  type SalesReturnReason,
} from '../../common/constants/commerce-reasons';
import { moneyDecimalsOf } from '../../common/utils/money.util';
import {
  documentMoment,
  tenantTimezoneOf,
} from '../../common/utils/timezone.util';
import {
  assertWarehouseVisible,
  restrictToScopedWarehouses,
} from '../branches/branch-scope';
import {
  StockAdjustmentReason,
  StockMovementType,
} from '../inventory/entities/stock-movement.entity';
import { StockService } from '../inventory/stock.service';
import { trackedProducts } from '../inventory/serial-store';
import { ReturnSerialLine, SerialsService } from '../inventory/serials.service';
import { normalizeSerials } from '../../common/utils/serial.util';
import {
  CreateSalesReturnDto,
  IssueSalesReturnDto,
  SalesReturnQueryDto,
} from './dto/sales.dto';
import {
  PaymentDirection,
  SalesPaymentMethod,
} from './entities/customer-payment.entity';
import {
  SalesInvoice,
  SalesInvoiceLine,
  SalesInvoiceStatus,
} from './entities/sales-invoice.entity';
import {
  SalesReturn,
  SalesReturnLine,
  SalesReturnStatus,
} from './entities/sales-return.entity';
import {
  SALES_INVOICE_REFERENCE,
  SalesInvoicesService,
} from './sales-invoices.service';
import { settleTax } from '../zatca/core';
import {
  type DeviceSignedDocument,
  ZatcaService,
} from '../zatca/zatca.service';
import { dateOnly, recordPayment } from './utils/payment-recorder';

const REFERENCE_TYPE = 'sales_return';
const NUMBER_PREFIX = 'CN-';
/** فرق التقريب المسموح بين حساب الكاشير وحساب السيرفر للمبلغ المردود */
const REFUND_TOLERANCE = 0.02;

/** مرتجع سجّله جهاز كاشير (ربما بلا إنترنت) ويُرفع لاحقاً */
export interface PosReturnInput {
  uuid: string;
  /** رقم الفاتورة المطبوع على إيصال العميل */
  invoiceNumber: string;
  issuedAt: Date;
  deviceId: string;
  shiftId: string;
  /** السطر بترتيبه في الفاتورة (الجهاز لا يعرف معرّفات السيرفر) */
  lines: {
    lineIndex: number;
    quantity: number;
    condition?: string;
    serials?: string[];
  }[];
  refundMethod: SalesPaymentMethod;
  refundAmount: number;
  reason?: string | null;
  /** من الجهاز نصاً: ما لا يعرفه السيرفر يُهمل (العملية وقعت) */
  reasonCode?: string | null;
  /** ما وقّعه الجهاز للهيئة وطبعه */
  zatca?: DeviceSignedDocument | null;
}

export interface ShiftRefunds {
  returnsCount: number;
  returnsTotal: number;
  /** ما رُدّ للعملاء من الوردية حسب الطريقة */
  byMethod: Record<string, number>;
}

interface ReturnLineDraft {
  invoiceLineId: string;
  productId: string;
  productName: string;
  unitName: string;
  quantity: number;
  baseQuantity: number;
  subtotal: number;
  taxAmount: number;
  total: number;
  condition: ReturnCondition;
  serials: string[] | null;
}

/** فروقات المرتجع التالف تُرحَّل كتسوية مخزون (قيد «تسوية مخزون») */
const ADJUSTMENT_REFERENCE = 'adjustment';

/**
 * مرتجعات البيع (إشعارات دائنة): إعادة بضاعة من فاتورة صادرة. المرتجع يرث
 * السعر والضريبة والتكلفة من سطر الفاتورة؛ عند إصداره تعود البضاعة للمخزن
 * وينقص ما على العميل، ويمكن ردّ المدفوع الزائد نقداً.
 */
@Injectable()
export class SalesReturnsService {
  constructor(
    @InjectRepository(SalesReturn)
    private readonly returns: Repository<SalesReturn>,
    private readonly invoices: SalesInvoicesService,
    private readonly stock: StockService,
    private readonly dataSource: DataSource,
    private readonly serials: SerialsService,
    private readonly zatca: ZatcaService,
  ) {}

  async findAll(
    tenantId: string,
    query: SalesReturnQueryDto,
  ): Promise<Paginated<SalesReturn>> {
    const { page, limit, skip } = resolvePagination(query);

    const qb = this.returns
      .createQueryBuilder('ret')
      .leftJoinAndSelect('ret.customer', 'customer')
      .leftJoinAndSelect('ret.invoice', 'invoice')
      .leftJoinAndSelect('ret.warehouse', 'warehouse')
      .loadRelationCountAndMap('ret.linesCount', 'ret.lines')
      .where('ret.tenantId = :tenantId', { tenantId });
    restrictToScopedWarehouses(qb, 'ret.warehouseId');

    if (query.status) {
      qb.andWhere('ret.status = :status', { status: query.status });
    }
    if (query.customerId) {
      qb.andWhere('ret.customerId = :customerId', {
        customerId: query.customerId,
      });
    }
    if (query.invoiceId) {
      qb.andWhere('ret.invoiceId = :invoiceId', {
        invoiceId: query.invoiceId,
      });
    }

    const [data, total] = await qb
      .orderBy('ret.returnDate', 'DESC')
      .addOrderBy('ret.createdAt', 'DESC')
      .addOrderBy('ret.id', 'ASC')
      .skip(skip)
      .take(limit)
      .getManyAndCount();

    return paginated(data, total, page, limit);
  }

  async findOne(id: string, tenantId: string): Promise<SalesReturn> {
    const salesReturn = await this.returns.findOne({
      where: { id, tenantId },
      relations: ['customer', 'invoice', 'warehouse', 'lines'],
    });
    if (!salesReturn) throw new NotFoundException('المرتجع غير موجود');
    assertWarehouseVisible(salesReturn.warehouseId, 'المرتجع غير موجود');
    return salesReturn;
  }

  /** ينشئ مرتجعاً كمسودة (لا أثر له حتى يصدر) */
  async create(
    dto: CreateSalesReturnDto,
    tenantId: string,
    userId?: string,
  ): Promise<SalesReturn> {
    const invoice = await this.invoices.findOne(dto.invoiceId, tenantId);
    const lines = buildLines(
      invoice,
      dto.lines,
      await moneyDecimalsOf(this.dataSource.manager, tenantId),
    );

    const id = await this.dataSource.transaction((manager) =>
      this.persist(manager, invoice, lines, {
        returnDate: dto.returnDate,
        reason: dto.reason,
        reasonCode: dto.reasonCode,
        userId,
      }),
    );

    return this.findOne(id, tenantId);
  }

  private async persist(
    manager: EntityManager,
    invoice: SalesInvoice,
    lines: ReturnLineDraft[],
    fields: {
      returnDate: string;
      reason?: string | null;
      reasonCode?: SalesReturnReason | null;
      userId?: string;
      uuid?: string;
      deviceId?: string;
      shiftId?: string;
    },
  ): Promise<string> {
    const salesReturn = await manager.save(
      manager.create(SalesReturn, {
        tenantId: invoice.tenantId,
        invoiceId: invoice.id,
        customerId: invoice.customerId ?? null,
        warehouseId: invoice.warehouseId,
        returnDate: fields.returnDate,
        reason: fields.reason ?? null,
        reasonCode: fields.reasonCode ?? null,
        createdById: fields.userId ?? null,
        uuid: fields.uuid ?? null,
        deviceId: fields.deviceId ?? null,
        shiftId: fields.shiftId ?? null,
        subtotal: sumMoney(lines.map((l) => l.subtotal)),
        taxTotal: sumMoney(lines.map((l) => l.taxAmount)),
        total: sumMoney(lines.map((l) => l.total)),
      }),
    );
    await manager.save(
      lines.map((line) =>
        manager.create(SalesReturnLine, {
          ...line,
          returnId: salesReturn.id,
          tenantId: invoice.tenantId,
        }),
      ),
    );
    return salesReturn.id;
  }

  /**
   * مرتجع من شاشة الكاشير: يُنشأ ويصدر في معاملة واحدة (لا مسودة)، والمبلغ
   * يُردّ من درج الوردية الحالية. إعادة رفع نفس المرتجع لا تكرّره.
   */
  async recordPosReturn(
    input: PosReturnInput,
    tenantId: string,
    userId?: string,
  ): Promise<{ id: string; duplicate: boolean }> {
    const existing = await this.returns.findOne({
      where: { tenantId, uuid: input.uuid },
    });
    if (existing) return { id: existing.id, duplicate: true };

    const invoice = await this.invoices.findByNumber(
      input.invoiceNumber,
      tenantId,
    );
    const byIndex = new Map(
      (invoice.lines ?? []).map((line) => [line.sortOrder, line]),
    );
    const lines = buildLines(
      invoice,
      input.lines.map((line) => {
        const source = byIndex.get(line.lineIndex);
        if (!source) throw new BadRequestException('سطر ليس ضمن هذه الفاتورة');
        return {
          invoiceLineId: source.id,
          quantity: line.quantity,
          // قيمة لا يعرفها السيرفر = سليمة (لا تُرفض عملية وقعت)
          condition: line.condition === 'damaged' ? 'damaged' : 'sellable',
          serials: line.serials,
        };
      }),
      await moneyDecimalsOf(this.dataSource.manager, tenantId),
    );
    const zone = await tenantTimezoneOf(this.dataSource.manager, tenantId);

    const id = await this.dataSource.transaction(async (manager) => {
      const returnId = await this.persist(manager, invoice, lines, {
        // يوم المرتجع بتوقيت الشركة، لا بساعة السيرفر
        returnDate: dateOnly(input.issuedAt, zone),
        reason: input.reason,
        reasonCode: knownReturnReason(input.reasonCode),
        userId,
        uuid: input.uuid,
        deviceId: input.deviceId,
        shiftId: input.shiftId,
      });
      await this.issueWithin(
        manager,
        returnId,
        input.refundAmount > 0
          ? {
              refund: {
                method: input.refundMethod,
                amount: input.refundAmount,
              },
            }
          : {},
        tenantId,
        userId,
        {
          issuedAt: input.issuedAt,
          snapRefund: true,
          fromPos: true,
          zatcaSigned: input.zatca,
        },
      );
      return returnId;
    });

    return { id, duplicate: false };
  }

  /**
   * مرتجع كامل لما بقي من الفاتورة، يُنشأ ويصدر داخل معاملة المستدعي (أوردر
   * توصيل لم يُسلَّم: تعود بضاعته كلها ويُردّ ما سُجّل عليه بنفس طريقته).
   */
  async returnInFull(
    manager: EntityManager,
    invoiceId: string,
    fields: {
      returnDate: string;
      reason?: string | null;
      reasonCode?: SalesReturnReason | null;
      /** حالة البضاعة كلها (أوردر عاد تالفاً) — الافتراضي سليمة */
      condition?: ReturnCondition;
      refund?: IssueSalesReturnDto['refund'];
      /** لحظة المرتجع الفعلية (الافتراضي الآن) */
      issuedAt?: Date;
    },
    tenantId: string,
    userId?: string,
  ): Promise<string> {
    const invoice = await this.invoices.findOne(invoiceId, tenantId);
    const lines = buildLines(
      invoice,
      (invoice.lines ?? [])
        .map((line) => ({
          invoiceLineId: line.id,
          quantity: new Decimal(line.quantity)
            .minus(line.returnedQuantity)
            .toNumber(),
          condition: fields.condition,
          // مرتجع كامل: أرقام الوحدات المبيعة تعود معه
          serials: line.serials ?? undefined,
        }))
        .filter((line) => line.quantity > 0),
      await moneyDecimalsOf(manager, tenantId),
    );
    if (!lines.length) {
      throw new BadRequestException('الفاتورة مُرجعة بالكامل من قبل');
    }

    const returnId = await this.persist(manager, invoice, lines, {
      returnDate: fields.returnDate,
      reason: fields.reason,
      reasonCode: fields.reasonCode,
      userId,
    });
    await this.issueWithin(
      manager,
      returnId,
      fields.refund && fields.refund.amount > 0
        ? { refund: fields.refund }
        : {},
      tenantId,
      userId,
      { snapRefund: true, issuedAt: fields.issuedAt, fromPos: true },
    );
    return returnId;
  }

  /** مرتجعات ورديات كاشير وما رُدّ من أدراجها (استعلامان لكل الورديات) */
  async shiftRefunds(
    tenantId: string,
    shiftIds: string[],
  ): Promise<Map<string, ShiftRefunds>> {
    const result = new Map<string, ShiftRefunds>();
    if (shiftIds.length === 0) return result;

    const totals = await this.returns.query<
      { shiftId: string; count: number; total: string }[]
    >(
      `SELECT "shiftId", COUNT(*)::int AS "count", COALESCE(SUM("total"), 0) AS "total"
         FROM sales_returns
        WHERE "tenantId" = $1 AND "shiftId" = ANY($2::uuid[]) AND "status" = 'issued'
        GROUP BY "shiftId"`,
      [tenantId, shiftIds],
    );
    const methods = await this.returns.query<
      { shiftId: string; method: string; amount: string }[]
    >(
      `SELECT r."shiftId", p."method", SUM(p."amount") AS "amount"
         FROM customer_payments p
         JOIN sales_returns r ON r."id" = p."salesReturnId"
        WHERE r."tenantId" = $1 AND r."shiftId" = ANY($2::uuid[])
          AND p."status" = 'posted' AND p."direction" = 'out'
        GROUP BY r."shiftId", p."method"`,
      [tenantId, shiftIds],
    );

    for (const shiftId of shiftIds) {
      const row = totals.find((t) => t.shiftId === shiftId);
      result.set(shiftId, {
        returnsCount: row?.count ?? 0,
        returnsTotal: Number(row?.total ?? 0),
        byMethod: Object.fromEntries(
          methods
            .filter((m) => m.shiftId === shiftId)
            .map((m) => [m.method, Number(m.amount)]),
        ),
      });
    }
    return result;
  }

  /**
   * إصدار المرتجع: عودة البضاعة للمخزن بتكلفتها الأصلية، تخفيض ما على
   * العميل، وردّ المدفوع الزائد إن طُلب.
   */
  async issue(
    id: string,
    dto: IssueSalesReturnDto,
    tenantId: string,
    userId?: string,
  ): Promise<SalesReturn> {
    await this.dataSource.transaction((manager) =>
      this.issueWithin(manager, id, dto, tenantId, userId),
    );
    await this.zatca.submitSource('return', id);
    return this.findOne(id, tenantId);
  }

  private async issueWithin(
    manager: EntityManager,
    id: string,
    dto: IssueSalesReturnDto,
    tenantId: string,
    userId?: string,
    options: {
      issuedAt?: Date;
      snapRefund?: boolean;
      /** من الكاشير: المرتجع وقع، فلا يُرفض لنقص بيان */
      fromPos?: boolean;
      zatcaSigned?: DeviceSignedDocument | null;
    } = {},
  ): Promise<void> {
    {
      const salesReturn = await this.lock(manager, id, tenantId);
      assertDraft(salesReturn, 'إصدار');
      // العميل قبل الفاتورة: نفس ترتيب الأقفال في القبض والتوزيع
      if (salesReturn.customerId) {
        await lockParty(
          manager,
          CUSTOMER_SETTLEMENT,
          tenantId,
          salesReturn.customerId,
        );
      }

      // قفل الفاتورة: مرتجعان متزامنان لا يُرجعان معاً أكثر من المباع
      const invoice = await this.invoices.lock(
        manager,
        salesReturn.invoiceId,
        tenantId,
      );
      assertReturnable(invoice);

      const lines = await manager.find(SalesReturnLine, {
        where: { returnId: id },
      });
      const invoiceLines = new Map(
        (
          await manager.find(SalesInvoiceLine, {
            where: { invoiceId: invoice.id },
          })
        ).map((l) => [l.id, l]),
      );

      for (const line of lines) {
        const source = invoiceLines.get(line.invoiceLineId)!;
        assertWithinRemaining(source, line.quantity);
        await manager.update(
          SalesInvoiceLine,
          { id: source.id },
          {
            returnedQuantity: new Decimal(source.returnedQuantity)
              .plus(line.quantity)
              .toNumber(),
          },
        );
      }

      const issuedAt = options.issuedAt ?? new Date();
      const zone = await tenantTimezoneOf(manager, tenantId);
      // حركة المرتجع في يومه: مرتجع مكتب مؤرَّخ للخلف ← بداية يومه، كقيده
      const occurredAt =
        options.issuedAt ?? documentMoment(salesReturn.returnDate, zone);
      const ownCost = await this.ownCosts(
        manager,
        tenantId,
        salesReturn.invoiceId,
        [...invoiceLines.values()],
      );
      await this.stock.apply(
        manager,
        tenantId,
        lines
          .filter((line) => invoiceLines.get(line.invoiceLineId)!.isStocked)
          .map((line) => ({
            warehouseId: salesReturn.warehouseId,
            productId: line.productId,
            type: StockMovementType.SALE_RETURN,
            quantity: line.baseQuantity,
            // تعود بالتكلفة التي خرجت بها، فلا يتشوّه متوسط التكلفة
            unitCost: ownCost(invoiceLines.get(line.invoiceLineId)!),
            // وإلى الدفعات التي خرجت منها
            lotsFrom: {
              referenceType: SALES_INVOICE_REFERENCE,
              referenceId: salesReturn.invoiceId,
            },
          })),
        {
          referenceType: REFERENCE_TYPE,
          referenceId: id,
          userId,
          occurredAt,
        },
      );
      // الأرقام التسلسلية تعود للمخزن ويسقط ضمانها، والتالف يُشطب (لا يُرفض
      // بها مرتجع)
      await this.serials.customerReturn(
        manager,
        tenantId,
        await this.returnSerials(manager, tenantId, invoice.id, lines, [
          ...invoiceLines.values(),
        ]),
        {
          referenceType: REFERENCE_TYPE,
          referenceId: id,
          referenceNumber: salesReturn.number,
          warehouseId: salesReturn.warehouseId,
          occurredAt,
          userId,
          invoiceId: invoice.id,
        },
      );

      // ─── المبالغ: صافي الفاتورة ينقص، وما دُفع زائداً يُردّ ───
      const returnedAmount = sumMoney([
        invoice.returnedAmount,
        salesReturn.total,
      ]);
      const net = sumMoney([invoice.total, -returnedAmount]);
      const overpaid = Math.max(sumMoney([invoice.paidAmount, -net]), 0);
      let refund = dto.refund?.amount ?? 0;
      // الكاشير حسب المبلغ على جهازه: فرق تقريب بسيط يُعتمد فيه حساب السيرفر
      if (
        options.snapRefund &&
        Math.abs(refund - overpaid) <= REFUND_TOLERANCE
      ) {
        refund = overpaid;
      }

      if (refund > overpaid) {
        throw new BadRequestException(
          `المبلغ المردود (${refund}) أكبر من المدفوع الزائد بعد المرتجع (${overpaid})`,
        );
      }
      if (!invoice.customerId && refund < overpaid) {
        // عميل عابر بلا حساب: لا مكان يُحفظ فيه رصيده
        throw new BadRequestException(
          `فاتورة نقدية بلا عميل: يجب ردّ ${overpaid} للعميل عند المرتجع`,
        );
      }

      const number = await nextDocumentNumber(
        manager,
        'sales_returns',
        NUMBER_PREFIX,
        tenantId,
      );

      // ─── التالف: دخل بتكلفته ودفعاته، ثم يُشطب بتسوية «تالف» ───
      const damaged = lines.filter(
        (line) =>
          line.condition === 'damaged' &&
          invoiceLines.get(line.invoiceLineId)!.isStocked,
      );
      if (damaged.length) {
        await this.stock.apply(
          manager,
          tenantId,
          damaged.map((line) => ({
            warehouseId: salesReturn.warehouseId,
            productId: line.productId,
            type: StockMovementType.ADJUSTMENT,
            quantity: -line.baseQuantity,
            reason: StockAdjustmentReason.DAMAGE,
            note: `مرتجع تالف ${number}`,
            // من الدفعات التي عاد إليها المرتجع نفسه
            lotsFrom: { referenceType: REFERENCE_TYPE, referenceId: id },
          })),
          {
            referenceType: ADJUSTMENT_REFERENCE,
            referenceId: randomUUID(),
            userId,
            occurredAt,
            // دخل للتو: صافيه على الرصيد صفر، فلا يُرفض لرصيد سالب سابق
            allowNegative: true,
          },
        );
      }

      if (dto.refund && refund > 0) {
        await recordPayment(manager, tenantId, {
          customerId: invoice.customerId,
          invoiceId: invoice.id,
          salesReturnId: id,
          direction: PaymentDirection.OUT,
          paymentDate: dateOnly(issuedAt, zone),
          amount: refund,
          method: dto.refund.method,
          reference: dto.refund.reference,
          note: `ردّ مبلغ المرتجع ${number}`,
          createdById: userId,
        });
      }

      await manager.update(
        SalesInvoice,
        { id: invoice.id, tenantId },
        {
          returnedAmount,
          paidAmount: sumMoney([invoice.paidAmount, -refund]),
        },
      );
      await manager.update(
        SalesReturn,
        { id, tenantId },
        {
          number,
          status: SalesReturnStatus.ISSUED,
          refundedAmount: refund,
          issuedAt,
          issuedById: userId ?? null,
        },
      );

      // إشعار دائن لدى الهيئة — لفاتورة ضريبية أو مبسطة من منشأة مسجّلة
      if (invoice.qrCode || invoice.zatcaStatus) {
        await this.zatca.enqueue(manager, tenantId, 'return', id, {
          strict: !options.fromPos,
          signed: options.zatcaSigned,
        });
      }

      // صافي الفاتورة نقص: ما وُزّع عليها زائداً يعود على الحساب لغيرها
      if (invoice.customerId) {
        await reallocateParty(
          manager,
          CUSTOMER_SETTLEMENT,
          tenantId,
          invoice.customerId,
        );
      }
    }
  }

  /**
   * أرقام أسطر المرتجع عند إصداره: المكتوبة لصنف يتتبعها (وتُمحى عن غيره).
   * سطر بلا أرقام يأخذ ما بقي عند العميل منه إن كان المرتجع كله — لا لبس في
   * أي وحدة رجعت؛ وإلا يبقى بلا أرقام (يحسمه الجرد). ما تقرر يُحفظ على السطر.
   */
  private async returnSerials(
    manager: EntityManager,
    tenantId: string,
    invoiceId: string,
    lines: SalesReturnLine[],
    invoiceLines: SalesInvoiceLine[],
  ): Promise<ReturnSerialLine[]> {
    const tracked = await trackedProducts(
      manager,
      tenantId,
      lines.map((line) => line.productId),
    );
    const bare = new Set(
      lines
        .filter((line) => tracked.has(line.productId) && !line.serials?.length)
        .map((line) => line.invoiceLineId),
    );
    const withCustomer = await this.serials.withCustomer(
      manager,
      tenantId,
      invoiceId,
      invoiceLines.filter((line) => bare.has(line.id)),
    );
    const result: ReturnSerialLine[] = [];
    for (const line of lines) {
      let serials = tracked.has(line.productId) ? (line.serials ?? null) : null;
      let inferred = false;
      if (tracked.has(line.productId) && !serials?.length) {
        const left = withCustomer.get(line.invoiceLineId) ?? [];
        inferred =
          left.length > 0 && new Decimal(line.baseQuantity).eq(left.length);
        serials = inferred ? left : null;
      }
      if (JSON.stringify(serials) !== JSON.stringify(line.serials ?? null)) {
        await manager.update(SalesReturnLine, { id: line.id }, { serials });
      }
      result.push({
        productId: line.productId,
        serials,
        inferred,
        damaged: line.condition === 'damaged',
      });
    }
    return result;
  }

  async cancel(id: string, tenantId: string): Promise<SalesReturn> {
    await this.dataSource.transaction(async (manager) => {
      assertDraft(await this.lock(manager, id, tenantId), 'إلغاء');
      await manager.update(
        SalesReturn,
        { id, tenantId },
        { status: SalesReturnStatus.CANCELLED },
      );
    });

    return this.findOne(id, tenantId);
  }

  private async lock(
    manager: EntityManager,
    id: string,
    tenantId: string,
  ): Promise<SalesReturn> {
    const salesReturn = await manager.findOne(SalesReturn, {
      where: { id, tenantId },
      lock: { mode: 'pessimistic_write' },
    });
    if (!salesReturn) throw new NotFoundException('المرتجع غير موجود');
    assertWarehouseVisible(salesReturn.warehouseId, 'المرتجع غير موجود');
    return salesReturn;
  }

  /**
   * تكلفة الصنف نفسه حين خرج. تكلفة السطر تشمل ما استهلكته إضافاته (جبنة
   * زيادة) لهامش صحيح، لكن الإضافة لا تعود للمخزن مع الصنف: سطر بإضافات يعود
   * بتكلفة حركة بيعه، وغيره بتكلفة سطره.
   */
  private async ownCosts(
    manager: EntityManager,
    tenantId: string,
    invoiceId: string,
    invoiceLines: SalesInvoiceLine[],
  ): Promise<(line: SalesInvoiceLine) => number> {
    const withModifiers = invoiceLines.some(
      (line) => line.isStocked && (line.modifiers?.length ?? 0) > 0,
    );
    if (!withModifiers) return (line) => line.unitCost;
    const rows = await manager.query<{ productId: string; unitCost: string }[]>(
      `SELECT DISTINCT ON ("productId") "productId", "unitCost"
         FROM stock_movements
        WHERE "tenantId" = $1 AND "referenceType" = $2 AND "referenceId" = $3
          AND "type" = $4
        ORDER BY "productId", "occurredAt"`,
      [tenantId, SALES_INVOICE_REFERENCE, invoiceId, StockMovementType.SALE],
    );
    const saleCost = new Map(
      rows.map((r) => [r.productId, Number(r.unitCost)]),
    );
    return (line) =>
      line.modifiers?.length
        ? (saleCost.get(line.productId) ?? line.unitCost)
        : line.unitCost;
  }
}

/** أسطر المرتجع من أسطر الفاتورة: السعر والضريبة بنسبة الكمية المُرجعة */
function buildLines(
  invoice: SalesInvoice,
  inputs: {
    invoiceLineId: string;
    quantity: number;
    condition?: ReturnCondition;
    serials?: string[];
  }[],
  decimals: number,
): ReturnLineDraft[] {
  assertReturnable(invoice);

  const lineIds = inputs.map((l) => l.invoiceLineId);
  if (new Set(lineIds).size !== lineIds.length) {
    throw new BadRequestException('لا يمكن تكرار نفس السطر في المرتجع');
  }

  const invoiceLines = new Map((invoice.lines ?? []).map((l) => [l.id, l]));
  const lines = inputs.map((input): ReturnLineDraft => {
    const source = invoiceLines.get(input.invoiceLineId);
    if (!source) {
      throw new BadRequestException('سطر ليس ضمن هذه الفاتورة');
    }
    assertWithinRemaining(source, input.quantity);

    return {
      invoiceLineId: source.id,
      productId: source.productId,
      productName: source.productName,
      unitName: source.unitName,
      quantity: input.quantity,
      baseQuantity: new Decimal(input.quantity)
        .mul(source.factor)
        .toDecimalPlaces(4)
        .toNumber(),
      ...computeReturnShare(source, input.quantity, decimals),
      condition: input.condition ?? 'sellable',
      serials: normalizeSerials(input.serials).length
        ? normalizeSerials(input.serials)
        : null,
    };
  });
  if (!invoice.zatcaStatus) return lines;
  // فاتورة لدى الهيئة: ضريبة المرتجع على مجموع أسطره، والمردود لا يتغير
  const settled = settleTax(
    lines.map((line) => {
      const { taxRate, taxCategory } = invoiceLines.get(line.invoiceLineId)!;
      const { subtotal, taxAmount, total } = line;
      return { taxRate, taxCategory, subtotal, taxAmount, total };
    }),
    true,
  );
  return lines.map((line, index) => ({
    ...line,
    subtotal: settled[index].subtotal,
    taxAmount: settled[index].taxAmount,
  }));
}

/** سبب من الجهاز نصاً: المعروف يُحفظ، وغيره يُهمل */
function knownReturnReason(
  code: string | null | undefined,
): SalesReturnReason | null {
  return SALES_RETURN_REASONS.includes(code as SalesReturnReason)
    ? (code as SalesReturnReason)
    : null;
}

function assertReturnable(invoice: SalesInvoice): void {
  if (invoice.status !== SalesInvoiceStatus.ISSUED) {
    throw new BadRequestException('المرتجع يكون من فاتورة بيع صادرة فقط');
  }
}

function assertWithinRemaining(line: SalesInvoiceLine, quantity: number): void {
  const remaining = new Decimal(line.quantity).minus(line.returnedQuantity);
  if (remaining.lt(quantity)) {
    throw new BadRequestException(
      `الكمية المُرجعة أكبر من المتاح للإرجاع (${remaining.toNumber()})`,
    );
  }
}

const STATUS_LABEL: Record<SalesReturnStatus, string> = {
  [SalesReturnStatus.DRAFT]: 'مسودة',
  [SalesReturnStatus.ISSUED]: 'صادر',
  [SalesReturnStatus.CANCELLED]: 'ملغي',
};

function assertDraft(salesReturn: SalesReturn, action: string): void {
  if (salesReturn.status !== SalesReturnStatus.DRAFT) {
    throw new BadRequestException(
      `لا يمكن ${action} مرتجع حالته "${STATUS_LABEL[salesReturn.status]}"`,
    );
  }
}
