// src/modules/purchasing/landed-costs.service.ts
import {
  BadRequestException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import Decimal from 'decimal.js';
import { DataSource, EntityManager, In, Repository } from 'typeorm';
import {
  paginated,
  Paginated,
  resolvePagination,
} from '../../common/dto/pagination.dto';
import { nextDocumentNumber } from '../../common/utils/document-number.util';
import {
  moneyDecimalsOf,
  roundMoney,
  roundMoneyParts,
} from '../../common/utils/money.util';
import {
  documentMoment,
  tenantTimezoneOf,
} from '../../common/utils/timezone.util';
import { vatRegisteredOf } from '../../common/utils/vat.util';
import {
  assertWarehouseVisible,
  isWarehouseAllowed,
  scopedWarehouseIds,
} from '../branches/branch-scope';
import { StockService } from '../inventory/stock.service';
import {
  CancelLandedCostDto,
  CreateLandedCostDto,
  LandedChargeDto,
  LandedCostQueryDto,
  ManualAllocationDto,
  UpdateLandedCostDto,
} from './dto/landed-cost.dto';
import {
  LandedCost,
  LandedCostAllocation,
  LandedCostCharge,
  LandedCostInvoice,
  LandedCostMethod,
  LandedCostStatus,
} from './entities/landed-cost.entity';
import {
  PurchaseInvoice,
  PurchaseInvoiceLine,
  PurchaseInvoiceStatus,
} from './entities/purchase-invoice.entity';
import { SuppliersService } from './suppliers.service';

export const LANDED_COST_REFERENCE = 'landed_cost';
export const LANDED_COST_CANCEL_REFERENCE = 'landed_cost_cancel';
const NUMBER_PREFIX = 'LC-';
const NOT_FOUND = 'التكاليف الإضافية غير موجودة';

const STATUS_LABEL: Record<LandedCostStatus, string> = {
  [LandedCostStatus.DRAFT]: 'مسودة',
  [LandedCostStatus.POSTED]: 'معتمدة',
  [LandedCostStatus.CANCELLED]: 'ملغاة',
};

/** محتوى المسودة كاملاً (من الطلب أو المحفوظ) */
interface DraftInput {
  method: LandedCostMethod;
  invoiceIds: string[];
  charges: LandedChargeDto[];
  allocations?: ManualAllocationDto[];
}

/**
 * التكاليف الإضافية على المشتريات (شحن، جمارك، تخليص، تأمين…):
 *   مسودة ──اعتماد──▶ معتمدة ──إلغاء──▶ ملغاة
 *
 * تُوزَّع على أسطر فواتير شراء معتمدة (بالقيمة أو الكمية أو يدوياً)،
 * وعند الاعتماد ترفع متوسط تكلفة الأصناف عبر StockService.revalue بقدر ما
 * بقي منها؛ نصيب ما بيع يذهب لتكلفة المبيعات. البند على الحساب يزيد
 * المستحق لمورد الخدمة، والمدفوع فوراً يُقيَّد على حساب طريقة الدفع.
 */
@Injectable()
export class LandedCostsService {
  constructor(
    @InjectRepository(LandedCost)
    private readonly landed: Repository<LandedCost>,
    private readonly suppliers: SuppliersService,
    private readonly stock: StockService,
    private readonly dataSource: DataSource,
  ) {}

  // ══════════════════════════ القراءة ══════════════════════════

  async findAll(
    tenantId: string,
    query: LandedCostQueryDto,
  ): Promise<Paginated<LandedCost>> {
    const { page, limit, skip } = resolvePagination(query);
    const qb = this.landed
      .createQueryBuilder('lc')
      .leftJoinAndSelect('lc.invoices', 'link')
      .leftJoin('link.invoice', 'invoice')
      .addSelect([
        'invoice.id',
        'invoice.number',
        'invoice.supplierReference',
        'invoice.warehouseId',
        'invoice.supplierId',
      ])
      .leftJoin('invoice.supplier', 'supplier')
      .addSelect(['supplier.id', 'supplier.name'])
      .where('lc.tenantId = :tenantId', { tenantId });

    // مقيَّد بفروع: ما يمس فاتورة في مخازنه
    const scoped = scopedWarehouseIds();
    if (scoped) {
      qb.andWhere(
        `EXISTS (SELECT 1 FROM landed_cost_invoices li
                   JOIN purchase_invoices pi ON pi."id" = li."invoiceId"
                  WHERE li."landedCostId" = lc.id
                    AND pi."warehouseId" IN (:...scopedWarehouses))`,
        { scopedWarehouses: scoped },
      );
    }
    if (query.status) {
      qb.andWhere('lc.status = :status', { status: query.status });
    }
    if (query.invoiceId) {
      qb.andWhere(
        `EXISTS (SELECT 1 FROM landed_cost_invoices li
                  WHERE li."landedCostId" = lc.id AND li."invoiceId" = :invoiceId)`,
        { invoiceId: query.invoiceId },
      );
    }
    const search = query.search?.trim();
    if (search) {
      qb.andWhere(
        `(lc.number ILIKE :like OR EXISTS (
            SELECT 1 FROM landed_cost_invoices li
              JOIN purchase_invoices pi ON pi."id" = li."invoiceId"
             WHERE li."landedCostId" = lc.id
               AND (pi."number" ILIKE :like OR pi."supplierReference" ILIKE :like)))`,
        { like: `%${search}%` },
      );
    }

    const [rows, total] = await qb
      .orderBy('lc.createdAt', 'DESC')
      .skip(skip)
      .take(limit)
      .getManyAndCount();
    return paginated(rows, total, page, limit);
  }

  async findOne(id: string, tenantId: string): Promise<LandedCost> {
    const lc = await this.landed.findOne({
      where: { id, tenantId },
      relations: [
        'charges',
        'charges.supplier',
        'invoices',
        'invoices.invoice',
        'invoices.invoice.supplier',
        'invoices.invoice.warehouse',
        'allocations',
        'allocations.product',
        'allocations.invoiceLine',
      ],
    });
    if (!lc) throw new NotFoundException(NOT_FOUND);
    this.assertVisible(lc.invoices?.map((l) => l.invoice?.warehouseId));
    lc.charges?.sort((a, b) => a.sortOrder - b.sortOrder);
    const invoiceOrder = new Map(
      (lc.invoices ?? []).map((l, i) => [l.invoiceId, i]),
    );
    lc.allocations?.sort(
      (a, b) =>
        (invoiceOrder.get(a.invoiceId) ?? 0) -
          (invoiceOrder.get(b.invoiceId) ?? 0) ||
        (a.invoiceLine?.sortOrder ?? 0) - (b.invoiceLine?.sortOrder ?? 0),
    );
    return lc;
  }

  // ══════════════════════════ المسودة ══════════════════════════

  async create(
    dto: CreateLandedCostDto,
    tenantId: string,
    userId?: string,
  ): Promise<LandedCost> {
    const id = await this.dataSource.transaction(async (manager) => {
      const lc = await manager.save(
        manager.create(LandedCost, {
          tenantId,
          date: dto.date,
          method: dto.method ?? LandedCostMethod.VALUE,
          note: dto.note?.trim() || null,
          createdById: userId ?? null,
        }),
      );
      await this.writeDraft(manager, tenantId, lc.id, {
        method: lc.method,
        invoiceIds: dto.invoiceIds,
        charges: dto.charges,
        allocations: dto.allocations,
      });
      return lc.id;
    });
    return this.findOne(id, tenantId);
  }

  async update(
    id: string,
    dto: UpdateLandedCostDto,
    tenantId: string,
  ): Promise<LandedCost> {
    await this.dataSource.transaction(async (manager) => {
      const lc = await this.lock(manager, id, tenantId);
      assertStatus(lc, LandedCostStatus.DRAFT, 'تعديل');
      const stored = await this.storedInput(manager, lc);
      const method = dto.method ?? lc.method;
      await manager.update(
        LandedCost,
        { id, tenantId },
        {
          date: dto.date ?? lc.date,
          method,
          ...(dto.note !== undefined ? { note: dto.note?.trim() || null } : {}),
        },
      );
      await this.writeDraft(manager, tenantId, id, {
        method,
        invoiceIds: dto.invoiceIds ?? stored.invoiceIds,
        charges: dto.charges ?? stored.charges,
        allocations:
          dto.allocations ??
          (method === LandedCostMethod.MANUAL &&
          !dto.invoiceIds &&
          lc.method === LandedCostMethod.MANUAL
            ? stored.allocations
            : undefined),
      });
    });
    return this.findOne(id, tenantId);
  }

  // ══════════════════════════ الاعتماد والإلغاء ══════════════════════════

  /** اعتماد: التوزيع يُعاد بأحدث بيانات، ثم يرتفع متوسط تكلفة الأصناف */
  async post(
    id: string,
    tenantId: string,
    userId?: string,
  ): Promise<LandedCost> {
    await this.dataSource.transaction(async (manager) => {
      const lc = await this.lock(manager, id, tenantId);
      assertStatus(lc, LandedCostStatus.DRAFT, 'اعتماد');
      const input = await this.storedInput(manager, lc);
      // الفواتير مقفولة بترتيب ثابت: إلغاء فاتورة لا يتداخل مع الاعتماد
      for (const invoiceId of [...input.invoiceIds].sort()) {
        await manager.findOne(PurchaseInvoice, {
          where: { id: invoiceId, tenantId },
          lock: { mode: 'pessimistic_write' },
        });
      }
      await this.writeDraft(manager, tenantId, id, input);
      const allocations = await manager.find(LandedCostAllocation, {
        where: { landedCostId: id },
      });
      if (!allocations.some((a) => Number(a.amount) > 0)) {
        throw new BadRequestException('لا شيء يُوزَّع على الأصناف');
      }

      const number = await nextDocumentNumber(
        manager,
        'landed_costs',
        NUMBER_PREFIX,
        tenantId,
      );
      const zone = await tenantTimezoneOf(manager, tenantId);
      const header = await manager.findOneOrFail(LandedCost, {
        where: { id, tenantId },
      });
      const split = await this.applyToStock(manager, tenantId, allocations, 1, {
        referenceType: LANDED_COST_REFERENCE,
        referenceId: id,
        userId,
        occurredAt: documentMoment(header.date, zone),
      });

      for (const allocation of allocations) {
        const part = split.get(allocation.id)!;
        await manager.update(
          LandedCostAllocation,
          { id: allocation.id },
          { capitalized: part.capitalized, expensed: part.expensed },
        );
        await manager.query(
          `UPDATE purchase_invoice_lines
              SET "landedUnitCost" = "landedUnitCost" + $2
            WHERE "id" = $1`,
          [allocation.invoiceLineId, allocation.unitAmount],
        );
      }
      const parts = [...split.values()];
      await manager.update(
        LandedCost,
        { id, tenantId },
        {
          number,
          status: LandedCostStatus.POSTED,
          postedAt: new Date(),
          postedById: userId ?? null,
          capitalizedTotal: sum(parts.map((p) => p.capitalized)).toNumber(),
          expensedTotal: sum(parts.map((p) => p.expensed)).toNumber(),
        },
      );
    });
    return this.findOne(id, tenantId);
  }

  /**
   * إلغاء بسببه. المعتمدة يُعكس أثرها على متوسط التكلفة بنفس القاعدة على
   * الرصيد الآن (ما بقي من البضاعة)، والباقي يعود من تكلفة المبيعات.
   */
  async cancel(
    id: string,
    dto: CancelLandedCostDto,
    tenantId: string,
    userId?: string,
  ): Promise<LandedCost> {
    if (dto.reason === 'other' && !dto.note?.trim()) {
      throw new BadRequestException('اكتب سبب الإلغاء');
    }
    await this.dataSource.transaction(async (manager) => {
      const lc = await this.lock(manager, id, tenantId);
      if (lc.status === LandedCostStatus.POSTED) {
        const allocations = await manager.find(LandedCostAllocation, {
          where: { landedCostId: id },
        });
        const split = await this.applyToStock(
          manager,
          tenantId,
          allocations,
          -1,
          {
            referenceType: LANDED_COST_CANCEL_REFERENCE,
            referenceId: id,
            userId,
          },
        );
        for (const allocation of allocations) {
          const part = split.get(allocation.id)!;
          await manager.update(
            LandedCostAllocation,
            { id: allocation.id },
            {
              reversedCapitalized: part.capitalized,
              reversedExpensed: part.expensed,
            },
          );
          await manager.query(
            `UPDATE purchase_invoice_lines
                SET "landedUnitCost" = GREATEST("landedUnitCost" - $2, 0)
              WHERE "id" = $1`,
            [allocation.invoiceLineId, allocation.unitAmount],
          );
        }
      } else {
        assertStatus(lc, LandedCostStatus.DRAFT, 'إلغاء');
      }
      await manager.update(
        LandedCost,
        { id, tenantId },
        {
          status: LandedCostStatus.CANCELLED,
          cancelReason: dto.reason,
          cancelNote: dto.note?.trim() || null,
          cancelledAt: new Date(),
          cancelledById: userId ?? null,
        },
      );
    });
    return this.findOne(id, tenantId);
  }

  // ══════════════════════════ داخلي ══════════════════════════

  private async lock(
    manager: EntityManager,
    id: string,
    tenantId: string,
  ): Promise<LandedCost> {
    const lc = await manager.findOne(LandedCost, {
      where: { id, tenantId },
      lock: { mode: 'pessimistic_write' },
    });
    if (!lc) throw new NotFoundException(NOT_FOUND);
    const links = await manager.find(LandedCostInvoice, {
      where: { landedCostId: id },
      relations: ['invoice'],
    });
    this.assertVisible(links.map((l) => l.invoice?.warehouseId));
    return lc;
  }

  /** مقيَّد بفروع: يكفي أن تمس فاتورة واحدة في مخازنه، وإلا "غير موجودة" */
  private assertVisible(warehouseIds?: (string | undefined)[]): void {
    if (!scopedWarehouseIds()) return;
    if (!(warehouseIds ?? []).some((w) => w && isWarehouseAllowed(w))) {
      throw new NotFoundException(NOT_FOUND);
    }
  }

  /** محتوى المسودة المحفوظ (لإعادة الحساب عند التعديل الجزئي والاعتماد) */
  private async storedInput(
    manager: EntityManager,
    lc: LandedCost,
  ): Promise<DraftInput> {
    const [links, charges, allocations] = await Promise.all([
      manager.find(LandedCostInvoice, { where: { landedCostId: lc.id } }),
      manager.find(LandedCostCharge, {
        where: { landedCostId: lc.id },
        order: { sortOrder: 'ASC' },
      }),
      manager.find(LandedCostAllocation, { where: { landedCostId: lc.id } }),
    ]);
    return {
      method: lc.method,
      invoiceIds: links.map((l) => l.invoiceId),
      charges: charges.map((c) => ({
        type: c.type,
        description: c.description ?? undefined,
        amount: Number(c.amount),
        taxRate: Number(c.taxRate),
        taxAmount: Number(c.taxAmount),
        supplierId: c.supplierId ?? undefined,
        paymentMethod: (c.paymentMethod ??
          undefined) as LandedChargeDto['paymentMethod'],
        reference: c.reference ?? undefined,
      })),
      allocations:
        lc.method === LandedCostMethod.MANUAL
          ? allocations.map((a) => ({
              invoiceLineId: a.invoiceLineId,
              amount: Number(a.amount),
            }))
          : undefined,
    };
  }

  /**
   * يتحقق من المسودة ويحسبها ويستبدل بنودها وفواتيرها وتوزيعها: الفواتير
   * معتمدة وفي فروع المستخدم، وكل بند إما على حساب مورد نشط أو بطريقة دفع.
   */
  private async writeDraft(
    manager: EntityManager,
    tenantId: string,
    id: string,
    input: DraftInput,
  ): Promise<void> {
    const decimals = await moneyDecimalsOf(manager, tenantId);
    const invoiceIds = [...new Set(input.invoiceIds)];
    if (!invoiceIds.length) {
      throw new BadRequestException('اختر فاتورة شراء واحدة على الأقل');
    }
    const invoices = await manager.find(PurchaseInvoice, {
      where: { id: In(invoiceIds), tenantId },
    });
    if (invoices.length !== invoiceIds.length) {
      throw new NotFoundException('فاتورة الشراء غير موجودة');
    }
    for (const invoice of invoices) {
      assertWarehouseVisible(invoice.warehouseId, 'فاتورة الشراء غير موجودة');
      if (invoice.status !== PurchaseInvoiceStatus.POSTED) {
        throw new BadRequestException(
          `الفاتورة ${invoice.number ?? ''} غير معتمدة — التكاليف تُحمَّل على فواتير معتمدة فقط`,
        );
      }
    }

    if (!input.charges.length) {
      throw new BadRequestException('أضف تكلفة واحدة على الأقل');
    }
    const charges: Partial<LandedCostCharge>[] = [];
    for (const [index, charge] of input.charges.entries()) {
      if (!!charge.supplierId === !!charge.paymentMethod) {
        throw new BadRequestException(
          'كل تكلفة إما على حساب مورد الخدمة أو مدفوعة بطريقة دفع — اختر واحداً',
        );
      }
      if (charge.supplierId) {
        await this.suppliers.findActive(charge.supplierId, tenantId, manager);
      }
      const taxRate = charge.taxRate ?? 0;
      const taxAmount =
        charge.taxAmount ??
        roundMoney(new Decimal(charge.amount).mul(taxRate).div(100), decimals);
      charges.push({
        tenantId,
        landedCostId: id,
        sortOrder: index,
        type: charge.type,
        description: charge.description?.trim() || null,
        amount: roundMoney(charge.amount, decimals),
        taxRate,
        taxAmount: roundMoney(taxAmount, decimals),
        supplierId: charge.supplierId ?? null,
        paymentMethod: charge.paymentMethod ?? null,
        reference: charge.reference?.trim() || null,
      });
    }

    // منشأة غير مسجّلة في الضريبة لا تستردها: تُوزَّع مع التكلفة
    const taxRecoverable = await vatRegisteredOf(manager, tenantId);
    const chargesTotal = sum(charges.map((c) => c.amount!));
    const taxTotal = sum(charges.map((c) => c.taxAmount!));
    const allocatedTotal = taxRecoverable
      ? chargesTotal
      : chargesTotal.plus(taxTotal);

    const lines = await manager.find(PurchaseInvoiceLine, {
      where: { invoiceId: In(invoiceIds) },
      order: { sortOrder: 'ASC' },
    });
    const byId = new Map(invoices.map((i) => [i.id, i]));
    const amounts = allocate(
      lines,
      allocatedTotal,
      input.method,
      input.allocations,
      decimals,
    );

    await manager.delete(LandedCostAllocation, { landedCostId: id });
    await manager.delete(LandedCostCharge, { landedCostId: id });
    await manager.delete(LandedCostInvoice, { landedCostId: id });
    await manager.insert(LandedCostCharge, charges);
    await manager.insert(
      LandedCostInvoice,
      invoiceIds.map((invoiceId) => ({
        tenantId,
        landedCostId: id,
        invoiceId,
      })),
    );
    const allocations = lines
      .map((line, index) => ({ line, amount: amounts[index] }))
      .filter(({ amount }) => amount > 0)
      .map(({ line, amount }) => ({
        tenantId,
        landedCostId: id,
        invoiceId: line.invoiceId,
        invoiceLineId: line.id,
        productId: line.productId,
        warehouseId: byId.get(line.invoiceId)!.warehouseId,
        quantity: Number(line.baseQuantity),
        lineValue: roundMoney(lineValueOf(line), decimals),
        amount,
        unitAmount: new Decimal(amount)
          .div(line.baseQuantity)
          .toDecimalPlaces(4)
          .toNumber(),
      }));
    if (allocations.length) {
      await manager.insert(LandedCostAllocation, allocations);
    }
    await manager.update(
      LandedCost,
      { id, tenantId },
      {
        method: input.method,
        chargesTotal: chargesTotal.toNumber(),
        taxTotal: taxTotal.toNumber(),
        allocatedTotal: roundMoney(allocatedTotal, decimals),
        taxRecoverable,
      },
    );
  }

  /**
   * يطبّق التوزيع على متوسط التكلفة (sign = 1 اعتماد، −1 إلغاء): صنف واحد
   * مرة واحدة بكل كميته ومبلغه، ثم يُقسَم ما دخل المخزون وما ذهب لتكلفة
   * المبيعات على أسطره بنسبة مبالغها.
   */
  private async applyToStock(
    manager: EntityManager,
    tenantId: string,
    allocations: LandedCostAllocation[],
    sign: 1 | -1,
    context: {
      referenceType: string;
      referenceId: string;
      userId?: string;
      occurredAt?: Date;
    },
  ): Promise<Map<string, { capitalized: number; expensed: number }>> {
    const decimals = await moneyDecimalsOf(manager, tenantId);
    const groups = new Map<string, LandedCostAllocation[]>();
    for (const allocation of allocations) {
      const list = groups.get(allocation.productId) ?? [];
      list.push(allocation);
      groups.set(allocation.productId, list);
    }
    const results = await this.stock.revalue(
      manager,
      tenantId,
      [...groups.entries()].map(([productId, list]) => ({
        productId,
        amount: sum(list.map((a) => a.amount)).mul(sign),
        quantity: sum(list.map((a) => a.quantity)),
      })),
      context,
    );

    const split = new Map<string, { capitalized: number; expensed: number }>();
    for (const result of results) {
      const list = groups.get(result.productId)!;
      const total = sum(list.map((a) => a.amount));
      const capitalized = roundMoneyParts(
        list.map((a) =>
          total.isZero() ? 0 : result.capitalized.mul(a.amount).div(total),
        ),
        decimals,
      );
      list.forEach((allocation, index) => {
        split.set(allocation.id, {
          capitalized: capitalized[index],
          expensed: roundMoney(
            new Decimal(allocation.amount).mul(sign).minus(capitalized[index]),
            decimals,
          ),
        });
      });
    }
    return split;
  }
}

// ══════════════════════════ أدوات ══════════════════════════

/** قيمة السطر بتكلفته (قبل الضريبة للمسجّل) — أساس التوزيع بالقيمة */
function lineValueOf(line: PurchaseInvoiceLine): Decimal {
  return new Decimal(line.baseQuantity).mul(line.unitCost);
}

/**
 * نصيب كل سطر (بنفس ترتيب الأسطر) مقرَّباً ومجموعه = المُوزَّع. بالقيمة
 * لأسطر كلها بلا قيمة (هدايا) يرجع للكمية. اليدوي يُطابَق على المُوزَّع.
 */
function allocate(
  lines: PurchaseInvoiceLine[],
  total: Decimal,
  method: LandedCostMethod,
  manual: ManualAllocationDto[] | undefined,
  decimals: number,
): number[] {
  if (method === LandedCostMethod.MANUAL) {
    const amounts = new Map<string, number>();
    const ids = new Set(lines.map((l) => l.id));
    for (const item of manual ?? []) {
      if (!ids.has(item.invoiceLineId)) {
        throw new BadRequestException(
          'في التوزيع سطر ليس من الفواتير المختارة',
        );
      }
      if (amounts.has(item.invoiceLineId)) {
        throw new BadRequestException('سطر مكرر في التوزيع');
      }
      amounts.set(item.invoiceLineId, roundMoney(item.amount, decimals));
    }
    const result = lines.map((l) => amounts.get(l.id) ?? 0);
    const given = roundMoney(sum(result), decimals);
    const expected = roundMoney(total, decimals);
    if (given !== expected) {
      throw new BadRequestException(
        `مجموع التوزيع اليدوي (${given}) لا يساوي التكاليف المُوزَّعة (${expected})`,
      );
    }
    return result;
  }

  let weights = lines.map((l) =>
    method === LandedCostMethod.QUANTITY
      ? new Decimal(l.baseQuantity)
      : lineValueOf(l),
  );
  if (sum(weights).isZero()) {
    weights = lines.map((l) => new Decimal(l.baseQuantity));
  }
  const totalWeight = sum(weights);
  if (totalWeight.isZero()) return lines.map(() => 0);
  return roundMoneyParts(
    weights.map((w) => total.mul(w).div(totalWeight)),
    decimals,
  );
}

function sum(values: Decimal.Value[]): Decimal {
  return values.reduce<Decimal>((total, v) => total.plus(v), new Decimal(0));
}

function assertStatus(
  lc: LandedCost,
  expected: LandedCostStatus,
  action: string,
): void {
  if (lc.status !== expected) {
    throw new BadRequestException(
      `لا يمكن ${action} تكاليف حالتها "${STATUS_LABEL[lc.status]}"`,
    );
  }
}
