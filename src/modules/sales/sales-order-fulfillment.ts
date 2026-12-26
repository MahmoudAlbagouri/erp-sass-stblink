// src/modules/sales/sales-order-fulfillment.ts
//
// ربط فاتورة البيع بأمرها وبعرض سعرها: دوال بلا حالة تعمل داخل معاملة
// الفاتورة (إنشاء، إصدار، إلغاء مسودة)، فلا تعتمد خدمة الفواتير على خدمتي
// الأوامر والعروض (اللتين تعتمدان عليها لإنشاء المسودات).
import { BadRequestException } from '@nestjs/common';
import Decimal from 'decimal.js';
import { EntityManager } from 'typeorm';
import {
  SalesOrder,
  SalesOrderLine,
  SalesOrderStatus,
} from './entities/sales-order.entity';
import { SalesQuote, SalesQuoteStatus } from './entities/sales-quote.entity';

const EPSILON = new Decimal('0.00005');

export const SALES_ORDER_STATUS_LABEL: Record<SalesOrderStatus, string> = {
  [SalesOrderStatus.DRAFT]: 'مسودة',
  [SalesOrderStatus.CONFIRMED]: 'مؤكد',
  [SalesOrderStatus.COMPLETED]: 'منتهٍ',
  [SalesOrderStatus.CANCELLED]: 'ملغى',
};

interface LinkedLine {
  productId: string;
  unitId: string;
  quantity: number;
  salesOrderLineId?: string | null;
}

/**
 * أسطر الفاتورة المربوطة بأمر بيع تخص أسطره هو، بنفس الصنف والوحدة. فاتورة
 * بلا أمر لا تحمل سطراً مربوطاً.
 */
export async function assertSalesOrderLinks(
  manager: EntityManager,
  tenantId: string,
  salesOrderId: string | null | undefined,
  lines: LinkedLine[],
): Promise<void> {
  const linked = lines.filter((line) => line.salesOrderLineId);
  if (!linked.length) return;
  if (!salesOrderId) {
    throw new BadRequestException(
      'سطر من أمر بيع على فاتورة ليست عليه — أنشئ الفاتورة من شاشة أمر البيع',
    );
  }
  const orderLines = await manager.find(SalesOrderLine, {
    where: { tenantId, orderId: salesOrderId },
  });
  const byId = new Map(orderLines.map((line) => [line.id, line]));
  for (const line of linked) {
    const orderLine = byId.get(line.salesOrderLineId!);
    if (!orderLine) {
      throw new BadRequestException(
        'سطر ليس من أمر البيع الذي تسلّمه الفاتورة',
      );
    }
    if (
      orderLine.productId !== line.productId ||
      orderLine.unitId !== line.unitId
    ) {
      throw new BadRequestException(
        'سطر الفاتورة يجب أن يكون بنفس صنف ووحدة سطر أمر البيع — أضف المختلف سطراً مستقلاً',
      );
    }
  }
}

/**
 * عند إصدار فاتورة على أمر: المفوتر يزيد على أسطره (فينقص حجزها بنفس
 * الكمية)، ولا يتجاوز المطلوب، والأمر ينتهي حين يُفوتر كله. تحت قفل الأمر.
 */
export async function applyOrderDelivery(
  manager: EntityManager,
  tenantId: string,
  salesOrderId: string | null | undefined,
  lines: LinkedLine[],
): Promise<void> {
  if (!salesOrderId) return;
  const order = await manager.findOne(SalesOrder, {
    where: { id: salesOrderId, tenantId },
    lock: { mode: 'pessimistic_write' },
  });
  if (!order) return;
  if (order.status !== SalesOrderStatus.CONFIRMED) {
    throw new BadRequestException(
      `أمر البيع ${order.number ?? ''} ${SALES_ORDER_STATUS_LABEL[order.status]} — لا تصدر فاتورة عليه`,
    );
  }

  const orderLines = await manager.find(SalesOrderLine, {
    where: { tenantId, orderId: order.id },
  });
  const invoiced = new Map(
    orderLines.map((line) => [line.id, new Decimal(line.invoicedQuantity)]),
  );
  for (const line of lines) {
    if (!line.salesOrderLineId) continue;
    const current = invoiced.get(line.salesOrderLineId);
    if (current) {
      invoiced.set(line.salesOrderLineId, current.plus(line.quantity));
    }
  }

  for (const orderLine of orderLines) {
    const next = invoiced.get(orderLine.id)!;
    if (next.minus(orderLine.invoicedQuantity).abs().lte(EPSILON)) continue;
    if (next.minus(orderLine.quantity).gt(EPSILON)) {
      throw new BadRequestException(
        `المفوتر من "${orderLine.productName}" أكثر من المطلوب في أمر البيع (${orderLine.quantity})`,
      );
    }
    await manager.update(
      SalesOrderLine,
      { id: orderLine.id },
      { invoicedQuantity: next.toDecimalPlaces(4).toNumber() },
    );
    orderLine.invoicedQuantity = next.toNumber();
  }

  const complete = orderLines.every((line) =>
    new Decimal(line.quantity).minus(line.invoicedQuantity).lte(EPSILON),
  );
  if (complete) {
    await manager.update(
      SalesOrder,
      { id: order.id, tenantId },
      { status: SalesOrderStatus.COMPLETED, completedAt: new Date() },
    );
  }
}

/** فاتورة تحوّل إليها عرض صدرت: رقمها يظهر على العرض */
export async function stampQuoteInvoiceNumber(
  manager: EntityManager,
  tenantId: string,
  invoiceId: string,
  number: string,
): Promise<void> {
  await manager.update(
    SalesQuote,
    { tenantId, convertedInvoiceId: invoiceId },
    { convertedInvoiceNumber: number },
  );
}

/**
 * مسودة (فاتورة أو أمر بيع) تحوّل إليها عرض أُلغيت قبل أن يقع شيء: العرض
 * يعود قائماً، فلا يبقى «محوّلاً» لمستند ميت.
 */
export async function reopenQuoteOf(
  manager: EntityManager,
  tenantId: string,
  target: { invoiceId: string } | { orderId: string },
): Promise<void> {
  await manager.update(
    SalesQuote,
    {
      tenantId,
      status: SalesQuoteStatus.CONVERTED,
      ...('invoiceId' in target
        ? { convertedInvoiceId: target.invoiceId }
        : { convertedOrderId: target.orderId }),
    },
    {
      status: SalesQuoteStatus.OPEN,
      convertedInvoiceId: null,
      convertedInvoiceNumber: null,
      convertedOrderId: null,
      convertedAt: null,
    },
  );
}
