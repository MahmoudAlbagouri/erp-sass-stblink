// src/modules/sales/customer-payments.service.ts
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
import { sumMoney } from '../../common/utils/document-totals.util';
import {
  CUSTOMER_SETTLEMENT,
  lockParty,
  reallocateParty,
  releasePayment,
} from '../../common/utils/settlement-allocation.util';
import {
  OpenShiftOption,
  openShifts,
  shiftForPayment,
} from '../../common/utils/shift-lookup.util';
import {
  assertBranchAllowed,
  assertBranchVisible,
  restrictToScopedBranches,
} from '../branches/branch-scope';
import { CustomersService } from './customers.service';
import {
  CorrectCustomerPaymentDto,
  CreateCustomerPaymentDto,
  CustomerPaymentQueryDto,
} from './dto/sales.dto';
import {
  CustomerPayment,
  CustomerPaymentStatus,
  PaymentDirection,
  SalesPaymentMethod,
} from './entities/customer-payment.entity';
import {
  SalesInvoice,
  SalesInvoiceStatus,
} from './entities/sales-invoice.entity';
import { SalesInvoicesService } from './sales-invoices.service';
import { recordPayment } from './utils/payment-recorder';

/** ما يُكتب به سند قبض — من لوحة التحكم أو من شاشة الكاشير أو تصحيحاً */
interface PaymentInput {
  id?: string;
  number?: string | null;
  customerId?: string | null;
  invoiceId?: string | null;
  branchId?: string | null;
  paymentDate: string;
  amount: number;
  method: SalesPaymentMethod;
  reference?: string | null;
  note?: string | null;
  allocations?: { invoiceId: string; amount: number }[];
  shiftId?: string | null;
  /** الوردية مُتحقَّق منها (جهازها، أو سند قديم يُصحَّح) فلا تُشترط مفتوحة */
  trustedShift?: boolean;
  replacesPaymentId?: string | null;
}

/** سند قبض من شاشة الكاشير (بعد التحقق من الجهاز والوردية) */
export interface PosCustomerPaymentInput {
  id: string;
  number?: string | null;
  customerId: string | null;
  shiftId: string;
  branchId: string;
  paymentDate: string;
  amount: number;
  method: SalesPaymentMethod;
  reference?: string | null;
  note?: string | null;
}

/**
 * مقبوضات العملاء: قبض على فاتورة (يُخصم من المتبقي عليها)، أو دفعة على
 * الحساب توزَّع على فواتير العميل (يدوياً أو الأقدم أولاً — انظر
 * `settlement-allocation.util.ts`). ما يُقبض لحظة إصدار الفاتورة يُسجَّل من
 * خدمة الفواتير نفسها.
 *
 * السند لا يُعدَّل: يُلغى بسببه، والتصحيح = إلغاء + سند جديد مرتبط به.
 */
@Injectable()
export class CustomerPaymentsService {
  constructor(
    @InjectRepository(CustomerPayment)
    private readonly payments: Repository<CustomerPayment>,
    private readonly customers: CustomersService,
    private readonly invoices: SalesInvoicesService,
    private readonly dataSource: DataSource,
    private readonly events: DomainEvents,
  ) {}

  async findAll(
    tenantId: string,
    query: CustomerPaymentQueryDto,
  ): Promise<Paginated<CustomerPayment>> {
    const { page, limit, skip } = resolvePagination(query);

    const qb = this.payments
      .createQueryBuilder('payment')
      .leftJoinAndSelect('payment.customer', 'customer')
      .leftJoinAndSelect('payment.invoice', 'invoice')
      .where('payment.tenantId = :tenantId', { tenantId });
    restrictToScopedBranches(qb, 'payment.branchId');

    if (query.branchId) {
      qb.andWhere('payment.branchId = :branchId', { branchId: query.branchId });
    }

    if (query.customerId) {
      qb.andWhere('payment.customerId = :customerId', {
        customerId: query.customerId,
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
    if (query.direction) {
      qb.andWhere('payment.direction = :direction', {
        direction: query.direction,
      });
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

  async findOne(id: string, tenantId: string): Promise<CustomerPayment> {
    const payment = await this.payments.findOne({
      where: { id, tenantId },
      relations: ['customer', 'invoice'],
    });
    if (!payment) throw new NotFoundException('سند القبض غير موجود');
    assertBranchVisible(payment.branchId, 'سند القبض غير موجود');
    await this.attachSettlement([payment], tenantId);
    return payment;
  }

  /** الورديات المفتوحة لاختيار درج يدخله المبلغ */
  openShifts(tenantId: string): Promise<OpenShiftOption[]> {
    return openShifts(this.dataSource.manager, tenantId);
  }

  async create(
    dto: CreateCustomerPaymentDto,
    tenantId: string,
    userId?: string,
  ): Promise<CustomerPayment> {
    if (!dto.invoiceId && !dto.customerId) {
      throw new BadRequestException('اختر العميل أو الفاتورة');
    }
    if (dto.branchId) assertBranchAllowed(dto.branchId);
    if (dto.customerId) {
      await this.customers.findActive(dto.customerId, tenantId);
    }

    const id = await this.dataSource.transaction((manager) =>
      this.createWithin(
        manager,
        { ...dto, method: dto.method ?? SalesPaymentMethod.CASH },
        tenantId,
        userId,
      ),
    );
    return this.findOne(id, tenantId);
  }

  /**
   * قبض من شاشة الكاشير (عملية `customer.payment` في الطابور). **لا يُرفض**:
   * الإيصال طُبع والنقد في الدرج — عميل أوقف بعدها يُقبل، والمبلغ الزائد عما
   * عليه يبقى رصيداً له.
   * @returns true إذا كان مسجّلاً من قبل (رفع مكرر)
   */
  async recordFromPos(
    input: PosCustomerPaymentInput,
    tenantId: string,
  ): Promise<boolean> {
    const existing = await this.payments.findOne({
      where: { id: input.id },
      withDeleted: true,
    });
    if (existing) {
      if (existing.tenantId !== tenantId) {
        throw new NotFoundException('سند القبض غير موجود');
      }
      return true;
    }

    await this.dataSource.transaction(async (manager) => {
      const numberTaken =
        !!input.number &&
        (await manager.exists(CustomerPayment, {
          where: { tenantId, number: input.number },
          withDeleted: true,
        }));
      await this.createWithin(
        manager,
        {
          ...input,
          number: numberTaken ? null : input.number,
          // رقم الجهاز تكرّر (أعيد تثبيته): رقم من السيرفر، ورقم الإيصال مرجعه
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

  /**
   * إلغاء قبض: يعود المبلغ على العميل (وعلى الفاتورة إن كان مرتبطاً بها، وما
   * وُزّع منه يُرفع ويُعاد التوزيع). سند على وردية مقفّلة يعيد حساب درجها.
   */
  async cancel(
    id: string,
    tenantId: string,
    userId?: string,
    dto: CancelPaymentDto = {},
  ): Promise<CustomerPayment> {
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

  /**
   * تصحيح سند: يُلغى بسببه ويصدر بدله سند بالبيانات الصحيحة، كل منهما يشير
   * للآخر — في معاملة واحدة. يبقى على وردية السند القديم (المبلغ كان في
   * درجها) فيُعاد حسابها إن كانت مقفّلة.
   */
  async correct(
    id: string,
    dto: CorrectCustomerPaymentDto,
    tenantId: string,
    userId?: string,
  ): Promise<CustomerPayment> {
    if (dto.customerId) {
      await this.customers.findActive(dto.customerId, tenantId);
    }

    const { newId, old } = await this.dataSource.transaction(
      async (manager) => {
        const old = await this.cancelWithin(manager, id, tenantId, userId, {
          reason: dto.reason,
          note: dto.reasonNote,
        });
        const customerId = dto.customerId ?? old.customerId;
        const invoiceId =
          customerId === old.customerId ? (old.invoiceId ?? null) : null;
        if (invoiceId && dto.allocations?.length) {
          throw new BadRequestException(
            'السند على فاتورة: التوزيع لدفعة على الحساب فقط',
          );
        }
        const method = dto.method ?? old.method;
        if (
          old.shiftId &&
          method !== SalesPaymentMethod.CASH &&
          method !== SalesPaymentMethod.CARD
        ) {
          throw new BadRequestException(
            'القبض على درج وردية يكون نقداً أو بالشبكة',
          );
        }

        const newId = await this.createWithin(
          manager,
          {
            customerId,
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
          CustomerPayment,
          { id: old.id, tenantId },
          { replacedById: newId },
        );
        return { newId, old };
      },
    );

    this.announceShiftChange(tenantId, old.shiftId, userId, old.number);
    return this.findOne(newId, tenantId);
  }

  // ══════════════════════════ داخلي ══════════════════════════

  private async createWithin(
    manager: EntityManager,
    input: PaymentInput,
    tenantId: string,
    userId: string | undefined,
  ): Promise<string> {
    let customerId = input.customerId ?? null;
    let branchId = input.branchId ?? null;

    if (input.allocations?.length && input.invoiceId) {
      throw new BadRequestException(
        'السند على فاتورة: التوزيع لدفعة على الحساب فقط',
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

    if (input.invoiceId) {
      // الطرف قبل الفاتورة: نفس ترتيب الأقفال في كل ما يغيّر مدفوع فواتيره
      const owner = await manager.findOne(SalesInvoice, {
        where: { id: input.invoiceId, tenantId },
        select: ['id', 'customerId'],
      });
      if (owner?.customerId) {
        await lockParty(
          manager,
          CUSTOMER_SETTLEMENT,
          tenantId,
          owner.customerId,
        );
      }
      // القفل يمنع قبضين متزامنين من تجاوز المتبقي على الفاتورة
      const invoice = await this.invoices.lock(
        manager,
        input.invoiceId,
        tenantId,
      );
      if (input.customerId && invoice.customerId !== input.customerId) {
        throw new BadRequestException('الفاتورة ليست لهذا العميل');
      }
      if (invoice.status !== SalesInvoiceStatus.ISSUED) {
        throw new BadRequestException('القبض يكون على فاتورة صادرة فقط');
      }
      const remaining = invoice.remaining ?? 0;
      if (input.amount > remaining) {
        throw new BadRequestException(
          `المبلغ أكبر من المتبقي على الفاتورة (${remaining})`,
        );
      }
      customerId = invoice.customerId ?? null;
      await manager.update(
        SalesInvoice,
        { id: invoice.id, tenantId },
        { paidAmount: sumMoney([invoice.paidAmount, input.amount]) },
      );
    } else if (customerId) {
      await lockParty(manager, CUSTOMER_SETTLEMENT, tenantId, customerId);
    }

    const payment = await recordPayment(manager, tenantId, {
      id: input.id,
      number: input.number,
      customerId,
      invoiceId: input.invoiceId ?? null,
      branchId,
      direction: PaymentDirection.IN,
      paymentDate: input.paymentDate,
      amount: input.amount,
      method: input.method,
      reference: input.reference,
      note: input.note,
      createdById: userId,
      shiftId: input.shiftId ?? null,
      replacesPaymentId: input.replacesPaymentId,
    });

    if (!input.invoiceId && customerId) {
      await reallocateParty(
        manager,
        CUSTOMER_SETTLEMENT,
        tenantId,
        customerId,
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
  ): Promise<CustomerPayment> {
    const payment = await manager.findOne(CustomerPayment, {
      where: { id, tenantId },
      lock: { mode: 'pessimistic_write' },
    });
    if (!payment) throw new NotFoundException('سند القبض غير موجود');
    assertBranchVisible(payment.branchId, 'سند القبض غير موجود');
    if (payment.status !== CustomerPaymentStatus.POSTED) {
      throw new BadRequestException('هذا السند ملغي بالفعل');
    }
    if (payment.direction === PaymentDirection.OUT) {
      throw new BadRequestException(
        'مبلغ رُدّ للعميل عند مرتجع لا يُلغى من هنا',
      );
    }
    if (!payment.customerId) {
      // فاتورة نقدية لعميل عابر: إلغاء قبضها يتركها آجلة بلا عميل يُطالَب
      throw new BadRequestException(
        'لا يمكن إلغاء قبض فاتورة نقدية بلا عميل — سجّل مرتجع بيع',
      );
    }

    await lockParty(manager, CUSTOMER_SETTLEMENT, tenantId, payment.customerId);
    if (payment.invoiceId) {
      const invoice = await this.invoices.lock(
        manager,
        payment.invoiceId,
        tenantId,
      );
      await manager.update(
        SalesInvoice,
        { id: invoice.id, tenantId },
        {
          paidAmount: Math.max(
            sumMoney([invoice.paidAmount, -payment.amount]),
            0,
          ),
        },
      );
    }
    await releasePayment(manager, CUSTOMER_SETTLEMENT, tenantId, payment.id);

    await manager.update(
      CustomerPayment,
      { id, tenantId },
      {
        status: CustomerPaymentStatus.CANCELLED,
        cancelReason: dto.reason ?? null,
        cancelNote: dto.note ?? null,
        cancelledAt: new Date(),
        cancelledById: userId ?? null,
      },
    );
    // ما كان على الحساب يتحرك: دفعات أخرى تغطي ما فتحه الإلغاء
    await reallocateParty(
      manager,
      CUSTOMER_SETTLEMENT,
      tenantId,
      payment.customerId,
    );
    return payment;
  }

  /** وردية تغيّر ما قُبض عليها بعد تقفيلها: يعيد موديول الكاشير حسابها */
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
      details: `سند القبض ${number} أُلغي أو صُحّح`,
    });
  }

  /** توزيع كل سند على الفواتير، وما بقي منه على الحساب */
  private async attachSettlement(
    payments: CustomerPayment[],
    tenantId: string,
  ): Promise<void> {
    if (payments.length === 0) return;
    const ids = payments.map((p) => p.id);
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
         FROM customer_payment_allocations a
         LEFT JOIN sales_invoices i ON i."id" = a."invoiceId"
        WHERE a."tenantId" = $1 AND a."paymentId" = ANY($2::uuid[])
        ORDER BY i."invoiceDate" NULLS FIRST, i."number"`,
      [tenantId, ids],
    );
    const links = await this.dataSource.manager.query<
      { id: string; number: string }[]
    >(
      `SELECT "id", "number" FROM customer_payments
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
                } as SalesInvoice)
              : null,
            amount: Number(row.amount),
            manual: row.manual,
          }) as never,
      );
      payment.unallocated =
        payment.invoiceId ||
        payment.direction !== PaymentDirection.IN ||
        payment.status !== CustomerPaymentStatus.POSTED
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
          } as CustomerPayment)
        : null;
      payment.replacedBy = payment.replacedById
        ? ({
            id: payment.replacedById,
            number: numberOf.get(payment.replacedById) ?? '',
          } as CustomerPayment)
        : null;
    }
  }
}
