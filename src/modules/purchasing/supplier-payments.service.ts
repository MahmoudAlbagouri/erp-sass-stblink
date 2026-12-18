// src/modules/purchasing/supplier-payments.service.ts
import {
  BadRequestException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import Decimal from 'decimal.js';
import { DataSource, EntityManager, Repository } from 'typeorm';
import type { PaymentCancelReason } from '../../common/constants/payment-cancel-reasons';
import {
  paginated,
  Paginated,
  resolvePagination,
} from '../../common/dto/pagination.dto';
import { CancelPaymentDto } from '../../common/dto/payment-settlement.dto';
import { DomainEvents } from '../../common/events/domain-events';
import { nextDocumentNumber } from '../../common/utils/document-number.util';
import { sumMoney } from '../../common/utils/document-totals.util';
import {
  lockParty,
  reallocateParty,
  releasePayment,
  SUPPLIER_SETTLEMENT,
} from '../../common/utils/settlement-allocation.util';
import {
  OpenShiftOption,
  openShifts,
  shiftForPayment,
} from '../../common/utils/shift-lookup.util';
import { scopedWarehouseIds } from '../branches/branch-scope';
import {
  CorrectSupplierPaymentDto,
  CreateSupplierPaymentDto,
  SupplierPaymentQueryDto,
} from './dto/purchasing.dto';
import {
  PurchaseInvoice,
  PurchaseInvoiceStatus,
} from './entities/purchase-invoice.entity';
import {
  PaymentMethod,
  SupplierPayment,
  SupplierPaymentStatus,
} from './entities/supplier-payment.entity';
import { PurchaseInvoicesService } from './purchase-invoices.service';
import { SuppliersService } from './suppliers.service';

const NUMBER_PREFIX = 'SP-';

/** ما يُكتب به سداد — من لوحة التحكم أو من درج الكاشير أو تصحيحاً */
interface PaymentInput {
  id?: string;
  number?: string | null;
  supplierId: string;
  invoiceId?: string | null;
  branchId?: string | null;
  paymentDate: string;
  amount: number;
  method: PaymentMethod;
  reference?: string | null;
  note?: string | null;
  allocations?: { invoiceId: string; amount: number }[];
  shiftId?: string | null;
  /** الوردية مُتحقَّق منها (جهازها، أو سداد قديم يُصحَّح) */
  trustedShift?: boolean;
  replacesPaymentId?: string | null;
}

/** سداد لمورد من درج الكاشير (بعد التحقق من الجهاز والوردية) */
export interface PosSupplierPaymentInput {
  id: string;
  number?: string | null;
  supplierId: string;
  shiftId: string;
  branchId: string;
  paymentDate: string;
  amount: number;
  reference?: string | null;
  note?: string | null;
}

/** وردية لها سداد من درجها: نقدي خرج منه */
export interface ShiftSupplierPayments {
  cash: number;
  count: number;
}

/**
 * سداد الموردين: على فاتورة محددة (يُخصم من المتبقي عليها)، أو سداد على
 * الحساب يوزَّع على فواتير المورد (يدوياً أو الأقدم أولاً — انظر
 * `settlement-allocation.util.ts`). ومن درج الكاشير حين يأخذ مندوب المورد
 * فلوسه من المحل.
 *
 * السداد لا يُعدَّل: يُلغى بسببه، والتصحيح = إلغاء + سداد جديد مرتبط به.
 */
@Injectable()
export class SupplierPaymentsService {
  constructor(
    @InjectRepository(SupplierPayment)
    private readonly payments: Repository<SupplierPayment>,
    private readonly suppliers: SuppliersService,
    private readonly invoices: PurchaseInvoicesService,
    private readonly dataSource: DataSource,
    private readonly events: DomainEvents,
  ) {}

  async findAll(
    tenantId: string,
    query: SupplierPaymentQueryDto,
  ): Promise<Paginated<SupplierPayment>> {
    const { page, limit, skip } = resolvePagination(query);

    const qb = this.payments
      .createQueryBuilder('payment')
      .leftJoinAndSelect('payment.supplier', 'supplier')
      .leftJoinAndSelect('payment.invoice', 'invoice')
      .where('payment.tenantId = :tenantId', { tenantId });

    // سداد فاتورة فرع آخر لا يظهر؛ الدفعة على الحساب (بلا فاتورة) للشركة كلها
    const allowed = scopedWarehouseIds();
    if (allowed) {
      qb.andWhere(
        '(payment.invoiceId IS NULL OR invoice.warehouseId IN (:...allowed))',
        { allowed },
      );
    }

    if (query.supplierId) {
      qb.andWhere('payment.supplierId = :supplierId', {
        supplierId: query.supplierId,
      });
    }
    if (query.invoiceId) {
      qb.andWhere('payment.invoiceId = :invoiceId', {
        invoiceId: query.invoiceId,
      });
    }
    if (query.status) {
      qb.andWhere('payment.status = :status', { status: query.status });
    }
    if (query.shiftId) {
      qb.andWhere('payment.shiftId = :shiftId', { shiftId: query.shiftId });
    }

    const [data, total] = await qb
      .orderBy('payment.paymentDate', 'DESC')
      .addOrderBy('payment.createdAt', 'DESC')
      .addOrderBy('payment.id', 'ASC')
      .skip(skip)
      .take(limit)
      .getManyAndCount();

    await this.attachSettlement(data, tenantId);
    return paginated(data, total, page, limit);
  }

  async findOne(id: string, tenantId: string): Promise<SupplierPayment> {
    const payment = await this.payments.findOne({
      where: { id, tenantId },
      relations: ['supplier', 'invoice'],
    });
    if (!payment) throw new NotFoundException('السداد غير موجود');
    await this.attachSettlement([payment], tenantId);
    return payment;
  }

  /** الورديات المفتوحة لاختيار درج خرج منه المبلغ */
  openShifts(tenantId: string): Promise<OpenShiftOption[]> {
    return openShifts(this.dataSource.manager, tenantId);
  }

  async create(
    dto: CreateSupplierPaymentDto,
    tenantId: string,
    userId?: string,
  ): Promise<SupplierPayment> {
    await this.suppliers.findActive(dto.supplierId, tenantId);
    if (
      dto.shiftId &&
      (dto.method ?? PaymentMethod.CASH) !== PaymentMethod.CASH
    ) {
      throw new BadRequestException('السداد من درج وردية يكون نقدياً');
    }

    const id = await this.dataSource.transaction((manager) =>
      this.createWithin(
        manager,
        { ...dto, method: dto.method ?? PaymentMethod.CASH },
        tenantId,
        userId,
      ),
    );
    return this.findOne(id, tenantId);
  }

  /**
   * سداد من درج الكاشير (عملية `supplier.payment` في الطابور). **لا يُرفض**:
   * النقد خرج من الدرج والإيصال طُبع — مورد أوقف بعدها يُقبل.
   * @returns true إذا كان مسجّلاً من قبل (رفع مكرر)
   */
  async recordFromPos(
    input: PosSupplierPaymentInput,
    tenantId: string,
  ): Promise<boolean> {
    const existing = await this.payments.findOne({
      where: { id: input.id },
      withDeleted: true,
    });
    if (existing) {
      if (existing.tenantId !== tenantId) {
        throw new NotFoundException('السداد غير موجود');
      }
      return true;
    }

    await this.dataSource.transaction(async (manager) => {
      const numberTaken =
        !!input.number &&
        (await manager.exists(SupplierPayment, {
          where: { tenantId, number: input.number },
          withDeleted: true,
        }));
      await this.createWithin(
        manager,
        {
          ...input,
          method: PaymentMethod.CASH,
          number: numberTaken ? null : input.number,
          reference: numberTaken
            ? (input.reference ?? input.number)
            : input.reference,
          trustedShift: true,
        },
        tenantId,
        undefined,
      );
    });
    return false;
  }

  /** إلغاء سداد بسببه: يعود المبلغ مستحقاً (وما وُزّع منه يُرفع ويُعاد التوزيع) */
  async cancel(
    id: string,
    tenantId: string,
    userId?: string,
    dto: CancelPaymentDto = {},
  ): Promise<SupplierPayment> {
    const cancelled = await this.dataSource.transaction((manager) =>
      this.cancelWithin(manager, id, tenantId, userId, dto),
    );
    this.announceShiftChange(
      tenantId,
      cancelled.shiftId,
      userId,
      cancelled.number,
    );
    return this.findOne(id, tenantId);
  }

  /** تصحيح سداد: يُلغى بسببه ويصدر بدله سداد مرتبط به بالبيانات الصحيحة */
  async correct(
    id: string,
    dto: CorrectSupplierPaymentDto,
    tenantId: string,
    userId?: string,
  ): Promise<SupplierPayment> {
    if (dto.supplierId) {
      await this.suppliers.findActive(dto.supplierId, tenantId);
    }

    const { newId, old } = await this.dataSource.transaction(
      async (manager) => {
        const old = await this.cancelWithin(manager, id, tenantId, userId, {
          reason: dto.reason,
          note: dto.reasonNote,
        });
        const supplierId = dto.supplierId ?? old.supplierId;
        const invoiceId =
          supplierId === old.supplierId ? (old.invoiceId ?? null) : null;
        if (invoiceId && dto.allocations?.length) {
          throw new BadRequestException(
            'السداد على فاتورة: التوزيع لسداد على الحساب فقط',
          );
        }
        const method = dto.method ?? old.method;
        if (old.shiftId && method !== PaymentMethod.CASH) {
          throw new BadRequestException('السداد من درج وردية يكون نقدياً');
        }

        const newId = await this.createWithin(
          manager,
          {
            supplierId,
            invoiceId,
            branchId: old.branchId,
            paymentDate: dto.paymentDate ?? old.paymentDate,
            amount: dto.amount,
            method,
            reference:
              dto.reference !== undefined ? dto.reference : old.reference,
            note: dto.note !== undefined ? dto.note : old.note,
            allocations: dto.allocations,
            shiftId: old.shiftId,
            trustedShift: true,
            replacesPaymentId: old.id,
          },
          tenantId,
          userId,
        );
        await manager.update(
          SupplierPayment,
          { id: old.id, tenantId },
          { replacedById: newId },
        );
        return { newId, old };
      },
    );

    this.announceShiftChange(tenantId, old.shiftId, userId, old.number);
    return this.findOne(newId, tenantId);
  }

  /** ما دُفع لموردين من أدراج ورديات (للتقفيل): استعلام واحد لكل الورديات */
  async shiftPayments(
    tenantId: string,
    shiftIds: string[],
  ): Promise<Map<string, ShiftSupplierPayments>> {
    const result = new Map<string, ShiftSupplierPayments>();
    if (shiftIds.length === 0) return result;
    const rows = await this.payments.query<
      { shiftId: string; cash: string; count: number }[]
    >(
      `SELECT "shiftId", COALESCE(SUM("amount"), 0) AS "cash", COUNT(*)::int AS "count"
         FROM supplier_payments
        WHERE "tenantId" = $1 AND "shiftId" = ANY($2::uuid[])
          AND "status" = 'posted' AND "method" = 'cash'
        GROUP BY "shiftId"`,
      [tenantId, shiftIds],
    );
    for (const shiftId of shiftIds) {
      const row = rows.find((r) => r.shiftId === shiftId);
      result.set(shiftId, {
        cash: Number(row?.cash ?? 0),
        count: row?.count ?? 0,
      });
    }
    return result;
  }

  // ══════════════════════════ داخلي ══════════════════════════

  private async createWithin(
    manager: EntityManager,
    input: PaymentInput,
    tenantId: string,
    userId: string | undefined,
  ): Promise<string> {
    let branchId = input.branchId ?? null;
    if (input.allocations?.length && input.invoiceId) {
      throw new BadRequestException(
        'السداد على فاتورة: التوزيع لسداد على الحساب فقط',
      );
    }
    if (input.shiftId && !input.trustedShift) {
      branchId = await shiftForPayment(
        manager,
        tenantId,
        input.shiftId,
        input.method,
      );
    }

    // المورد قبل الفاتورة: نفس ترتيب الأقفال في كل ما يغيّر مدفوع فواتيره
    await lockParty(manager, SUPPLIER_SETTLEMENT, tenantId, input.supplierId);

    if (input.invoiceId) {
      // القفل يمنع سدادين متزامنين من تجاوز المتبقي على الفاتورة
      const invoice = await this.invoices.lock(
        manager,
        input.invoiceId,
        tenantId,
      );
      if (invoice.supplierId !== input.supplierId) {
        throw new BadRequestException('الفاتورة ليست لهذا المورد');
      }
      if (invoice.status !== PurchaseInvoiceStatus.POSTED) {
        throw new BadRequestException('السداد يكون على فاتورة معتمدة فقط');
      }
      const remaining = invoice.remaining ?? 0;
      if (input.amount > remaining) {
        throw new BadRequestException(
          `المبلغ أكبر من المتبقي على الفاتورة (${remaining})`,
        );
      }
      await manager.update(
        PurchaseInvoice,
        { id: invoice.id, tenantId },
        { paidAmount: sumMoney([invoice.paidAmount, input.amount]) },
      );
    }

    const payment = await manager.save(
      manager.create(SupplierPayment, {
        ...(input.id ? { id: input.id } : {}),
        tenantId,
        number:
          input.number ??
          (await nextDocumentNumber(
            manager,
            'supplier_payments',
            NUMBER_PREFIX,
            tenantId,
          )),
        supplierId: input.supplierId,
        invoiceId: input.invoiceId ?? null,
        branchId,
        shiftId: input.shiftId ?? null,
        paymentDate: input.paymentDate,
        amount: input.amount,
        method: input.method,
        reference: input.reference ?? null,
        note: input.note ?? null,
        createdById: userId ?? null,
        replacesPaymentId: input.replacesPaymentId ?? null,
      }),
    );

    if (!input.invoiceId) {
      await reallocateParty(
        manager,
        SUPPLIER_SETTLEMENT,
        tenantId,
        input.supplierId,
        input.allocations?.length
          ? {
              paymentId: payment.id,
              paymentAmount: input.amount,
              items: input.allocations,
            }
          : undefined,
      );
    }
    return payment.id;
  }

  private async cancelWithin(
    manager: EntityManager,
    id: string,
    tenantId: string,
    userId: string | undefined,
    dto: { reason?: PaymentCancelReason; note?: string },
  ): Promise<SupplierPayment> {
    const payment = await manager.findOne(SupplierPayment, {
      where: { id, tenantId },
      lock: { mode: 'pessimistic_write' },
    });
    if (!payment) throw new NotFoundException('السداد غير موجود');
    if (payment.status !== SupplierPaymentStatus.POSTED) {
      throw new BadRequestException('هذا السداد ملغي بالفعل');
    }

    await lockParty(manager, SUPPLIER_SETTLEMENT, tenantId, payment.supplierId);
    if (payment.invoiceId) {
      const invoice = await this.invoices.lock(
        manager,
        payment.invoiceId,
        tenantId,
      );
      await manager.update(
        PurchaseInvoice,
        { id: invoice.id, tenantId },
        {
          paidAmount: Math.max(
            sumMoney([invoice.paidAmount, -payment.amount]),
            0,
          ),
        },
      );
    }
    await releasePayment(manager, SUPPLIER_SETTLEMENT, tenantId, payment.id);

    await manager.update(
      SupplierPayment,
      { id, tenantId },
      {
        status: SupplierPaymentStatus.CANCELLED,
        cancelReason: dto.reason ?? null,
        cancelNote: dto.note ?? null,
        cancelledAt: new Date(),
        cancelledById: userId ?? null,
      },
    );
    await reallocateParty(
      manager,
      SUPPLIER_SETTLEMENT,
      tenantId,
      payment.supplierId,
    );
    return payment;
  }

  private announceShiftChange(
    tenantId: string,
    shiftId: string | null | undefined,
    userId: string | undefined,
    number: string,
  ): void {
    if (!shiftId) return;
    this.events.emit('pos.shift_payments_changed', {
      tenantId,
      actorUserId: userId ?? null,
      shiftId,
      details: `سداد المورد ${number} أُلغي أو صُحّح`,
    });
  }

  /** توزيع كل سداد على الفواتير، وما بقي منه على الحساب */
  private async attachSettlement(
    payments: SupplierPayment[],
    tenantId: string,
  ): Promise<void> {
    if (payments.length === 0) return;
    const rows = await this.dataSource.manager.query<
      {
        paymentId: string;
        invoiceId: string | null;
        invoiceNumber: string | null;
        amount: string;
        manual: boolean;
      }[]
    >(
      `SELECT a."paymentId", a."invoiceId", i."number" AS "invoiceNumber",
              a."amount", a."manual"
         FROM supplier_payment_allocations a
         LEFT JOIN purchase_invoices i ON i."id" = a."invoiceId"
        WHERE a."tenantId" = $1 AND a."paymentId" = ANY($2::uuid[])
        ORDER BY i."invoiceDate" NULLS FIRST, i."number"`,
      [tenantId, payments.map((p) => p.id)],
    );
    const links = await this.dataSource.manager.query<
      { id: string; number: string }[]
    >(
      `SELECT "id", "number" FROM supplier_payments
        WHERE "tenantId" = $1 AND "id" = ANY($2::uuid[])`,
      [
        tenantId,
        payments
          .flatMap((p) => [p.replacesPaymentId, p.replacedById])
          .filter((value): value is string => !!value),
      ],
    );
    const numberOf = new Map(links.map((row) => [row.id, row.number]));

    for (const payment of payments) {
      const own = rows.filter((row) => row.paymentId === payment.id);
      payment.allocations = own.map(
        (row) =>
          ({
            invoiceId: row.invoiceId,
            invoice: row.invoiceId
              ? ({
                  id: row.invoiceId,
                  number: row.invoiceNumber,
                } as PurchaseInvoice)
              : null,
            amount: Number(row.amount),
            manual: row.manual,
          }) as never,
      );
      payment.unallocated =
        payment.invoiceId || payment.status !== SupplierPaymentStatus.POSTED
          ? 0
          : new Decimal(payment.amount)
              .minus(
                own.reduce((sum, row) => sum.plus(row.amount), new Decimal(0)),
              )
              .toNumber();
      payment.replacesPayment = payment.replacesPaymentId
        ? ({
            id: payment.replacesPaymentId,
            number: numberOf.get(payment.replacesPaymentId) ?? '',
          } as SupplierPayment)
        : null;
      payment.replacedBy = payment.replacedById
        ? ({
            id: payment.replacedById,
            number: numberOf.get(payment.replacedById) ?? '',
          } as SupplierPayment)
        : null;
    }
  }
}
