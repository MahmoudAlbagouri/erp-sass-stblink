// src/modules/sales/sales-quotes.service.ts
import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { randomUUID } from 'crypto';
import { DataSource, Repository } from 'typeorm';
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
import { WarehousesService } from '../inventory/warehouses.service';
import { CustomersService } from './customers.service';
import {
  CancelSalesQuoteDto,
  ConvertSalesQuoteDto,
  CreateSalesQuoteDto,
  SalesQuoteQueryDto,
} from './dto/sales.dto';
import { SalesInvoice } from './entities/sales-invoice.entity';
import { SalesOrder } from './entities/sales-order.entity';
import {
  SalesQuote,
  SalesQuoteLine,
  SalesQuoteStatus,
} from './entities/sales-quote.entity';
import { resolvePosOptions } from './entities/sales-settings.entity';
import {
  ComputedLine,
  PosSaleInput,
  SalesInvoicesService,
  totalsOf,
} from './sales-invoices.service';
import { SalesOrdersService } from './sales-orders.service';
import { SalesSettingsService } from './sales-settings.service';

const OFFICE_NUMBER_PREFIX = 'QT-';

/** عرض سعر أصدره جهاز كاشير، كما يرفعه */
export interface PosQuoteInput extends Pick<
  PosSaleInput,
  'uuid' | 'number' | 'issuedAt' | 'pricesIncludeTax' | 'lines'
> {
  validUntil: string;
  warehouseId: string;
  deviceId: string;
  shiftId: string;
  customerId?: string | null;
  customerName?: string | null;
  customerPhone?: string | null;
  customerTaxNumber?: string | null;
  note?: string | null;
  cashierName?: string | null;
  approvedBy?: string | null;
}

/**
 * عروض أسعار العملاء — من الكاشير (QT-POS1-000001) أو من لوحة التحكم
 * (QT-000001). قائم ──بيع──▶ حُوّل لفاتورة أو لأمر بيع، أو ملغي بسبب خسارته.
 * لا يمس المخزون ولا الوردية ولا حساب العميل، وعند التحويل تسري قواعد البيع
 * العادية (الرصيد، الدرج، الترقيم) لأن الفاتورة هي التي تُسجَّل.
 */
@Injectable()
export class SalesQuotesService {
  constructor(
    @InjectRepository(SalesQuote)
    private readonly quotes: Repository<SalesQuote>,
    private readonly invoices: SalesInvoicesService,
    private readonly orders: SalesOrdersService,
    private readonly customers: CustomersService,
    private readonly warehouses: WarehousesService,
    private readonly settings: SalesSettingsService,
    private readonly dataSource: DataSource,
    private readonly priceLists: PriceListsService,
  ) {}

  // ══════════════════════════ القراءة ══════════════════════════

  async findAll(
    tenantId: string,
    query: SalesQuoteQueryDto,
  ): Promise<Paginated<SalesQuote>> {
    const { page, limit, skip } = resolvePagination(query);
    const { today } = await tenantCalendarOf(this.dataSource.manager, tenantId);

    const qb = this.quotes
      .createQueryBuilder('quote')
      .leftJoinAndSelect('quote.warehouse', 'warehouse')
      .leftJoinAndSelect('warehouse.branch', 'branch')
      .where('quote.tenantId = :tenantId', { tenantId });
    restrictToScopedWarehouses(qb, 'quote.warehouseId');

    const search = query.search?.trim();
    if (search) {
      qb.andWhere(
        '(quote.number ILIKE :like OR quote.customerName ILIKE :like OR quote.customerPhone ILIKE :like)',
        { like: `%${search}%` },
      );
    }
    if (query.status === 'open' || query.status === 'expired') {
      qb.andWhere('quote.status = :open', { open: SalesQuoteStatus.OPEN });
      qb.andWhere(
        query.status === 'open'
          ? 'quote.validUntil >= :today'
          : 'quote.validUntil < :today',
        { today },
      );
    } else if (query.status) {
      qb.andWhere('quote.status = :status', { status: query.status });
    }

    const [data, total] = await qb
      .orderBy('quote.issuedAt', 'DESC')
      .addOrderBy('quote.id', 'ASC')
      .skip(skip)
      .take(limit)
      .getManyAndCount();

    data.forEach((quote) => markExpiry(quote, today));
    return paginated(data, total, page, limit);
  }

  async findOne(id: string, tenantId: string): Promise<SalesQuote> {
    const quote = await this.quotes.findOne({
      where: { id, tenantId },
      relations: ['warehouse', 'warehouse.branch'],
    });
    if (!quote) throw new NotFoundException('عرض السعر غير موجود');
    assertWarehouseVisible(quote.warehouseId, 'عرض السعر غير موجود');
    return this.withExpiry(quote);
  }

  /** عرض برقمه المطبوع (أي عرض للشركة، من أي شاشة) */
  async findByNumber(number: string, tenantId: string): Promise<SalesQuote> {
    const quote = await this.quotes.findOne({
      // الأرقام تُولَّد بحروف كبيرة؛ الكاشير قد يكتبها صغيرة
      where: { number: number.trim().toUpperCase(), tenantId },
    });
    if (!quote) {
      throw new NotFoundException(`لا يوجد عرض سعر برقم "${number}"`);
    }
    return this.withExpiry(quote);
  }

  private async withExpiry(quote: SalesQuote): Promise<SalesQuote> {
    const { today } = await tenantCalendarOf(
      this.dataSource.manager,
      quote.tenantId,
    );
    return markExpiry(quote, today);
  }

  // ══════════════════════════ من الجهاز ══════════════════════════

  /**
   * يسجّل عرضاً أصدره جهاز كاشير. الورقة في يد العميل: المبالغ تُعتمد كما
   * طُبعت بعد التحقق من اتساقها، والأسعار والموافقات فُحصت على الجهاز.
   *
   * @returns duplicate: true إذا كان العرض مسجّلاً من قبل (رفع مكرر)
   */
  async recordPosQuote(
    input: PosQuoteInput,
    tenantId: string,
    userId?: string,
  ): Promise<{ duplicate: boolean }> {
    if (await this.existsByUuid(input.uuid, tenantId)) {
      return { duplicate: true };
    }

    const [decimals, seller] = await Promise.all([
      moneyDecimalsOf(this.dataSource.manager, tenantId),
      this.settings.get(tenantId),
    ]);
    const { lines } = await this.invoices.posLines(
      input,
      tenantId,
      decimals,
      seller.vatRegistered,
    );

    try {
      await this.quotes.insert({
        tenantId,
        uuid: input.uuid,
        number: input.number,
        warehouseId: input.warehouseId,
        deviceId: input.deviceId,
        shiftId: input.shiftId,
        customerId: input.customerId ?? null,
        customerName: input.customerName ?? null,
        customerPhone: input.customerPhone ?? null,
        customerTaxNumber: input.customerTaxNumber ?? null,
        cashierName: input.cashierName ?? null,
        approvedBy: input.approvedBy ?? null,
        createdById: userId ?? null,
        issuedAt: input.issuedAt,
        validUntil: input.validUntil,
        pricesIncludeTax: input.pricesIncludeTax,
        note: input.note ?? null,
        ...totalsOf(lines),
        lines: lines.map(quoteLineOf),
      });
    } catch (error) {
      if ((error as { code?: string } | null)?.code !== '23505') throw error;
      // طلب مزامنة آخر سبقنا بنفس العرض ← رفع مكرر. غير ذلك: الرقم مأخوذ
      if (await this.existsByUuid(input.uuid, tenantId)) {
        return { duplicate: true };
      }
      throw new ConflictException(`رقم عرض السعر "${input.number}" مستخدم`);
    }
    return { duplicate: false };
  }

  private existsByUuid(uuid: string, tenantId: string): Promise<boolean> {
    return this.quotes.existsBy({ tenantId, uuid });
  }

  /**
   * عرض تحوّل لفاتورة. لا يرمي أبداً: البيع وقع، ولا يُرفض لأن عرضه لم يصل أو
   * سبق تحويله من شاشة أخرى بلا إنترنت (الأول يبقى هو المسجّل). الرفع المكرر
   * لا يغيّر شيئاً.
   */
  async markConverted(
    uuid: string,
    invoice: SalesInvoice,
    tenantId: string,
  ): Promise<void> {
    await this.quotes.update(
      { tenantId, uuid, status: SalesQuoteStatus.OPEN },
      {
        status: SalesQuoteStatus.CONVERTED,
        convertedInvoiceId: invoice.id,
        convertedInvoiceNumber: invoice.number ?? null,
        convertedAt: invoice.issuedAt ?? new Date(),
      },
    );
  }

  // ══════════════════════════ من لوحة التحكم ══════════════════════════

  /**
   * عرض سعر من المكتب: نفس حساب أسطر الفاتورة وقواعد التسعير، ورقم تسلسلي
   * QT-000001. عميل مسجّل تُنسخ بياناته، أو تُكتب بيانات عميل عابر.
   */
  async create(
    dto: CreateSalesQuoteDto,
    tenantId: string,
    userId?: string,
  ): Promise<SalesQuote> {
    const customer = dto.customerId
      ? await this.customers.findActive(dto.customerId, tenantId)
      : null;
    if (!customer && !dto.customerName?.trim()) {
      throw new BadRequestException('اختر العميل أو اكتب اسمه');
    }
    await this.warehouses.findActiveByIds([dto.warehouseId], tenantId);
    await this.priceLists.assertBelongs(tenantId, dto.priceListId, {
      includeDeleted: true,
    });

    const seller = await this.settings.get(tenantId);
    const { today } = await tenantCalendarOf(this.dataSource.manager, tenantId);
    const validUntil =
      dto.validUntil ??
      addDays(today, resolvePosOptions(seller.posOptions).quoteValidityDays);
    if (validUntil < today) {
      throw new BadRequestException('آخر يوم صلاحية لا يسبق اليوم');
    }
    const pricesIncludeTax = dto.pricesIncludeTax ?? seller.pricesIncludeTax;
    const lines = await this.invoices.computeLines(
      dto.lines,
      pricesIncludeTax,
      tenantId,
      seller.vatRegistered,
    );

    const id = await this.dataSource.transaction(async (manager) => {
      const number = await nextDocumentNumber(
        manager,
        'sales_quotes',
        OFFICE_NUMBER_PREFIX,
        tenantId,
      );
      const saved = await manager.save(
        manager.create(SalesQuote, {
          tenantId,
          uuid: randomUUID(),
          number,
          warehouseId: dto.warehouseId,
          customerId: customer?.id ?? null,
          customerName: customer?.name ?? dto.customerName?.trim() ?? null,
          customerPhone: customer?.phone ?? dto.customerPhone ?? null,
          customerTaxNumber:
            customer?.taxNumber ?? dto.customerTaxNumber ?? null,
          createdById: userId ?? null,
          issuedAt: new Date(),
          validUntil,
          pricesIncludeTax,
          priceListId: dto.priceListId ?? null,
          note: dto.note ?? null,
          ...totalsOf(lines),
          lines: lines.map(quoteLineOf),
        }),
      );
      return saved.id;
    });
    return this.findOne(id, tenantId);
  }

  /**
   * يحوّل عرضاً قائماً (غير منتهٍ) لمسودة فاتورة أو مسودة أمر بيع بأسعاره
   * كما عُرضت (تُفحص قواعد التسعير الحالية). مسودة أُلغيت قبل أن يقع شيء
   * تعيد العرض قائماً.
   */
  async convert(
    id: string,
    dto: ConvertSalesQuoteDto,
    tenantId: string,
    userId?: string,
  ): Promise<{
    quote: SalesQuote;
    invoice?: SalesInvoice;
    order?: SalesOrder;
  }> {
    const quote = await this.findOne(id, tenantId);
    if (quote.status !== SalesQuoteStatus.OPEN) {
      throw new BadRequestException(
        quote.status === SalesQuoteStatus.CONVERTED
          ? 'تحوّل العرض من قبل'
          : 'العرض ملغى ولا يتحول',
      );
    }
    if (quote.expired) {
      throw new BadRequestException(
        'انتهت صلاحية العرض — أصدر عرضاً جديداً بالأسعار الحالية',
      );
    }
    const customerId = quote.customerId ?? dto.customerId ?? null;
    if (dto.target === 'order' && !customerId) {
      throw new BadRequestException(
        'أمر البيع لعميل مسجّل — اختر العميل الذي يُنسب له العرض',
      );
    }
    const date =
      dto.date ??
      (await tenantCalendarOf(this.dataSource.manager, tenantId)).today;
    const lines = quote.lines.map((line) => ({
      productId: line.productId,
      unitId: line.unitId,
      quantity: line.quantity,
      unitPrice: line.unitPrice,
      discount: line.discount,
    }));
    const note = `من عرض السعر ${quote.number}`;

    if (dto.target === 'order') {
      const order = await this.orders.create(
        {
          customerId: customerId!,
          warehouseId: quote.warehouseId,
          orderDate: date,
          pricesIncludeTax: quote.pricesIncludeTax,
          priceListId: quote.priceListId ?? null,
          note,
          lines,
          quoteId: quote.id,
        },
        tenantId,
        userId,
      );
      await this.markConvertedTo(quote, tenantId, { orderId: order.id });
      return { quote: await this.findOne(id, tenantId), order };
    }

    const invoice = await this.invoices.create(
      {
        customerId: customerId ?? undefined,
        warehouseId: quote.warehouseId,
        invoiceDate: date,
        pricesIncludeTax: quote.pricesIncludeTax,
        priceListId: quote.priceListId ?? null,
        note,
        lines,
      },
      tenantId,
      userId,
    );
    await this.markConvertedTo(quote, tenantId, { invoiceId: invoice.id });
    return { quote: await this.findOne(id, tenantId), invoice };
  }

  private async markConvertedTo(
    quote: SalesQuote,
    tenantId: string,
    target: { invoiceId: string } | { orderId: string },
  ): Promise<void> {
    const result = await this.quotes.update(
      { id: quote.id, tenantId, status: SalesQuoteStatus.OPEN },
      {
        status: SalesQuoteStatus.CONVERTED,
        convertedAt: new Date(),
        ...('invoiceId' in target
          ? { convertedInvoiceId: target.invoiceId }
          : { convertedOrderId: target.orderId }),
      },
    );
    if (!result.affected) {
      throw new BadRequestException('تحوّل العرض أو أُلغي للتو من شاشة أخرى');
    }
  }

  /**
   * إلغاء عرض قائم (أو إغلاق عرض منتهٍ) بسبب خسارته: السبب والملاحظة ومن ألغى
   * ومتى تُحفظ — منها معدّل الفوز وأسباب الخسارة.
   */
  async cancel(
    id: string,
    tenantId: string,
    dto: CancelSalesQuoteDto = {},
    userId?: string,
  ): Promise<SalesQuote> {
    const quote = await this.findOne(id, tenantId);
    if (quote.status === SalesQuoteStatus.CONVERTED) {
      throw new BadRequestException(
        `تحوّل العرض لفاتورة ${quote.convertedInvoiceNumber ?? ''} ولا يُلغى`.trim(),
      );
    }
    if (quote.status === SalesQuoteStatus.CANCELLED) return quote;
    if (dto.reason === 'other' && !dto.note?.trim()) {
      throw new BadRequestException('اكتب سبب خسارة العرض في الملاحظة');
    }
    await this.quotes.update(
      { id, tenantId, status: SalesQuoteStatus.OPEN },
      {
        status: SalesQuoteStatus.CANCELLED,
        cancelReason: dto.reason ?? null,
        cancelNote: dto.note?.trim() || null,
        cancelledAt: new Date(),
        cancelledById: userId ?? null,
      },
    );
    return this.findOne(id, tenantId);
  }
}

function markExpiry(quote: SalesQuote, today: string): SalesQuote {
  quote.expired =
    quote.status === SalesQuoteStatus.OPEN && quote.validUntil < today;
  quote.source = quote.deviceId ? 'pos' : 'office';
  return quote;
}

function quoteLineOf(line: ComputedLine): SalesQuoteLine {
  return {
    productId: line.productId,
    productName: line.productName,
    sku: line.sku,
    unitId: line.unitId,
    unitName: line.unitName,
    factor: line.factor,
    quantity: line.quantity,
    unitPrice: line.unitPrice,
    listPrice: line.listPrice ?? null,
    priceReason: line.priceReason ?? null,
    discount: line.discount,
    taxRate: line.taxRate,
    subtotal: line.subtotal,
    taxAmount: line.taxAmount,
    total: line.total,
  };
}

function addDays(date: string, days: number): string {
  const result = new Date(`${date}T00:00:00Z`);
  result.setUTCDate(result.getUTCDate() + days);
  return result.toISOString().slice(0, 10);
}
