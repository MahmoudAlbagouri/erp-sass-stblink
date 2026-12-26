// src/modules/inventory/stock-reservations.ts
//
// الحجز: ما وعدنا به عملاء بأوامر بيع مؤكدة ولم تصدر فواتيره بعد. يُحسب من
// الأوامر نفسها (لا عمود يُحدَّث فينحرف): المحجوز لصنف في مخزن = مجموع
// (المطلوب − المفوتر) × المعامل لأسطر الأوامر المؤكدة المخزنية.
//
// المتاح = الرصيد − المحجوز. الحجز لا يحرّك المخزون ولا يمس دفتر الحركات:
// يمنع فقط أن تخرج البضاعة الموعودة لغير صاحبها (فاتورة مكتب أو أوردر
// توصيل). بيع الكاشير لا يُرفض أبداً (البيع وقع)، فقد يأكل المحجوز ويظهر
// النقص على الأمر.
//
// الأولوية بترتيب التأكيد: الأمر المؤكد أولاً يُخدم أولاً. أمر أُكِّد بنقص
// (طلب مسبق) لا يمنع أمراً سبقه من استلام بضاعته.

import { BadRequestException } from '@nestjs/common';
import Decimal from 'decimal.js';
import { EntityManager } from 'typeorm';

const EPSILON = new Decimal('0.00005');

/**
 * المحجوز لأصناف في مخزن. `exclude`: ما عدا أمراً بعينه (الأمر الجاري
 * تأكيده). `priorTo`: الأوامر التي أُكِّدت قبل أمر بعينه فقط (أمر الفاتورة
 * الجارية: لا يقيّده إلا من سبقه).
 */
export async function reservedQuantities(
  manager: EntityManager,
  tenantId: string,
  warehouseId: string,
  productIds: string[],
  scope: { exclude?: string | null; priorTo?: string | null } = {},
): Promise<Map<string, Decimal>> {
  if (!productIds.length) return new Map();
  const rows = await manager.query<{ productId: string; reserved: string }[]>(
    `SELECT l."productId",
            SUM((l."quantity" - l."invoicedQuantity") * l."factor") AS "reserved"
       FROM sales_order_lines l
       JOIN sales_orders o ON o."id" = l."orderId" AND o."deletedAt" IS NULL
      WHERE o."tenantId" = $1 AND o."warehouseId" = $2 AND o."status" = 'confirmed'
        AND l."isStocked" AND l."quantity" > l."invoicedQuantity"
        AND l."productId" = ANY($3::uuid[])
        AND ($4::uuid IS NULL OR o."id" <> $4::uuid)
        AND ($5::uuid IS NULL OR (o."confirmedAt", o."id") <
             (SELECT p."confirmedAt", p."id" FROM sales_orders p WHERE p."id" = $5::uuid))
      GROUP BY l."productId"`,
    [
      tenantId,
      warehouseId,
      productIds,
      scope.exclude ?? null,
      scope.priorTo ?? null,
    ],
  );
  return new Map(rows.map((row) => [row.productId, new Decimal(row.reserved)]));
}

/** المحجوز لكل (مخزن، صنف) من قائمة — لشاشة الأرصدة */
export async function reservedByLevel(
  manager: EntityManager,
  tenantId: string,
  pairs: { warehouseId: string; productId: string }[],
): Promise<Map<string, number>> {
  if (!pairs.length) return new Map();
  const rows = await manager.query<
    { warehouseId: string; productId: string; reserved: string }[]
  >(
    `SELECT o."warehouseId", l."productId",
            SUM((l."quantity" - l."invoicedQuantity") * l."factor") AS "reserved"
       FROM sales_order_lines l
       JOIN sales_orders o ON o."id" = l."orderId" AND o."deletedAt" IS NULL
      WHERE o."tenantId" = $1 AND o."status" = 'confirmed'
        AND l."isStocked" AND l."quantity" > l."invoicedQuantity"
        AND o."warehouseId" = ANY($2::uuid[]) AND l."productId" = ANY($3::uuid[])
      GROUP BY o."warehouseId", l."productId"`,
    [
      tenantId,
      [...new Set(pairs.map((p) => p.warehouseId))],
      [...new Set(pairs.map((p) => p.productId))],
    ],
  );
  return new Map(
    rows.map((row) => [
      reservationKey(row.warehouseId, row.productId),
      new Decimal(row.reserved).toDecimalPlaces(4).toNumber(),
    ]),
  );
}

export const reservationKey = (warehouseId: string, productId: string) =>
  `${warehouseId}:${productId}`;

/**
 * بعد خروج بضاعة فاتورة (والأصناف مقفلة بحركتها): الرصيد الباقي لا ينزل تحت
 * ما حجزته الأوامر المؤكدة — كلها لفاتورة عادية، ومن أُكِّد قبل أمر الفاتورة
 * لفاتورة على أمر (تسلّم حجزه، والأسبق أولى منه).
 * المخزن الذي يسمح بالرصيد السالب لا يُفحص.
 */
export async function assertReservationsRespected(
  manager: EntityManager,
  tenantId: string,
  warehouseId: string,
  sold: { productId: string; productName: string; baseQuantity: number }[],
  salesOrderId?: string | null,
): Promise<void> {
  if (!sold.length) return;
  const [warehouse] = await manager.query<{ allowNegativeStock: boolean }[]>(
    `SELECT "allowNegativeStock" FROM warehouses WHERE "id" = $1`,
    [warehouseId],
  );
  if (warehouse?.allowNegativeStock) return;

  const productIds = [...new Set(sold.map((line) => line.productId))];
  const reserved = await reservedQuantities(
    manager,
    tenantId,
    warehouseId,
    productIds,
    { exclude: salesOrderId, priorTo: salesOrderId },
  );
  if (!reserved.size) return;

  const levels = await manager.query<{ productId: string; quantity: string }[]>(
    `SELECT "productId", "quantity" FROM stock_levels
      WHERE "warehouseId" = $1 AND "productId" = ANY($2::uuid[])`,
    [warehouseId, productIds],
  );
  const onHand = new Map(
    levels.map((row) => [row.productId, new Decimal(row.quantity)]),
  );

  const blocked: string[] = [];
  for (const productId of productIds) {
    const held = reserved.get(productId);
    if (!held) continue;
    const after = onHand.get(productId) ?? new Decimal(0);
    if (after.plus(EPSILON).gte(held)) continue;
    const lines = sold.filter((line) => line.productId === productId);
    const before = after.plus(
      lines.reduce((sum, line) => sum.plus(line.baseQuantity), new Decimal(0)),
    );
    const free = Decimal.max(before.minus(held), 0);
    blocked.push(
      `"${lines[0].productName}": المتاح ${free.toNumber()} والباقي (${held.toNumber()}) محجوز لأوامر بيع مؤكدة`,
    );
  }
  if (blocked.length) {
    throw new BadRequestException(`لا يكفي المتاح — ${blocked.join('، ')}`);
  }
}
