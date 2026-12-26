// src/modules/purchasing/purchase-order-receipts.ts
//
// ربط فاتورة الشراء بأمرها: الاستلام = اعتماد فاتورة على أمر شراء. دوال بلا
// حالة تعمل داخل معاملة المستدعي (اعتماد الفاتورة أو إلغاؤها)، فلا تعتمد
// خدمة الفواتير على خدمة الأوامر (التي تعتمد هي عليها لإنشاء المسودات).
import { BadRequestException } from '@nestjs/common';
import Decimal from 'decimal.js';
import { EntityManager } from 'typeorm';
import {
  PurchaseOrder,
  PurchaseOrderLine,
  PurchaseOrderStatus,
} from './entities/purchase-order.entity';

/** فرق كميات يُهمل (ضجيج تقريب 4 خانات) */
const EPSILON = new Decimal('0.00005');

export const PURCHASE_ORDER_STATUS_LABEL: Record<PurchaseOrderStatus, string> =
  {
    [PurchaseOrderStatus.DRAFT]: 'مسودة',
    [PurchaseOrderStatus.APPROVED]: 'معتمد',
    [PurchaseOrderStatus.CLOSED]: 'منتهٍ',
    [PurchaseOrderStatus.CANCELLED]: 'ملغى',
  };

interface LinkedLine {
  productId: string;
  unitId: string;
  quantity: number;
  purchaseOrderLineId?: string | null;
}

/**
 * أسطر الفاتورة المربوطة بأمر شراء تخص أسطره هو، بنفس الصنف والوحدة (الكمية
 * تُقارن بوحدة سطر الأمر). فاتورة بلا أمر لا تحمل سطراً مربوطاً.
 */
export async function assertOrderLinks(
  manager: EntityManager,
  tenantId: string,
  purchaseOrderId: string | null | undefined,
  lines: LinkedLine[],
): Promise<void> {
  const linked = lines.filter((line) => line.purchaseOrderLineId);
  if (!linked.length) return;
  if (!purchaseOrderId) {
    throw new BadRequestException(
      'سطر من أمر شراء على فاتورة ليست عليه — استلم من شاشة أمر الشراء',
    );
  }
  const orderLines = await manager.find(PurchaseOrderLine, {
    where: { tenantId, orderId: purchaseOrderId },
  });
  const byId = new Map(orderLines.map((line) => [line.id, line]));
  for (const line of linked) {
    const orderLine = byId.get(line.purchaseOrderLineId!);
    if (!orderLine) {
      throw new BadRequestException('سطر ليس من أمر الشراء المستلَم عليه');
    }
    if (
      orderLine.productId !== line.productId ||
      orderLine.unitId !== line.unitId
    ) {
      throw new BadRequestException(
        'سطر الاستلام يجب أن يكون بنفس صنف ووحدة سطر أمر الشراء — أضف المختلف سطراً مستقلاً',
      );
    }
  }
}

/**
 * يسجّل استلام فاتورة معتمدة على أمرها (sign = 1) أو يعكسه عند إلغائها
 * (sign = −1)، تحت قفل الأمر. الاستلام لا يتجاوز المطلوب، والأمر ينتهي حين
 * يُستلم كله ويعود مفتوحاً إن أُلغيت فاتورة أنهته.
 */
export async function applyOrderReceipt(
  manager: EntityManager,
  tenantId: string,
  purchaseOrderId: string | null | undefined,
  lines: LinkedLine[],
  sign: 1 | -1,
): Promise<void> {
  if (!purchaseOrderId) return;
  const order = await manager.findOne(PurchaseOrder, {
    where: { id: purchaseOrderId, tenantId },
    lock: { mode: 'pessimistic_write' },
  });
  if (!order) return;
  if (sign === 1 && order.status !== PurchaseOrderStatus.APPROVED) {
    throw new BadRequestException(
      `أمر الشراء ${order.number ?? ''} ${PURCHASE_ORDER_STATUS_LABEL[order.status]} — لا يُستلم عليه`,
    );
  }

  const orderLines = await manager.find(PurchaseOrderLine, {
    where: { tenantId, orderId: order.id },
    relations: ['product'],
  });
  const received = new Map(
    orderLines.map((line) => [line.id, new Decimal(line.receivedQuantity)]),
  );
  for (const line of lines) {
    if (!line.purchaseOrderLineId) continue;
    const current = received.get(line.purchaseOrderLineId);
    if (!current) continue;
    received.set(
      line.purchaseOrderLineId,
      current.plus(new Decimal(line.quantity).mul(sign)),
    );
  }

  for (const orderLine of orderLines) {
    let next = received.get(orderLine.id)!;
    if (next.minus(orderLine.receivedQuantity).abs().lte(EPSILON)) continue;
    if (sign === 1 && next.minus(orderLine.quantity).gt(EPSILON)) {
      throw new BadRequestException(
        `المستلَم من "${orderLine.product?.name ?? 'صنف'}" أكثر من المطلوب في أمر الشراء (${orderLine.quantity}) — سجّل الزيادة سطراً مستقلاً`,
      );
    }
    if (next.lt(0)) next = new Decimal(0);
    await manager.update(
      PurchaseOrderLine,
      { id: orderLine.id },
      { receivedQuantity: next.toDecimalPlaces(4).toNumber() },
    );
    orderLine.receivedQuantity = next.toNumber();
  }

  const complete = orderLines.every((line) =>
    new Decimal(line.quantity).minus(line.receivedQuantity).lte(EPSILON),
  );
  if (sign === 1 && complete) {
    await manager.update(
      PurchaseOrder,
      { id: order.id, tenantId },
      { status: PurchaseOrderStatus.CLOSED, closedAt: new Date() },
    );
  } else if (
    sign === -1 &&
    order.status === PurchaseOrderStatus.CLOSED &&
    !order.closeReason
  ) {
    // أنهته فاتورة أُلغيت الآن: يعود مفتوحاً ينتظر الباقي
    await manager.update(
      PurchaseOrder,
      { id: order.id, tenantId },
      { status: PurchaseOrderStatus.APPROVED, closedAt: null },
    );
  }
}
