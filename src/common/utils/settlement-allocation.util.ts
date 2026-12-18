// src/common/utils/settlement-allocation.util.ts
//
// توزيع المقبوض على الحساب على الفواتير (للعملاء والموردين بنفس المنطق).
//
// السند المرتبط بفاتورة (`invoiceId`) يُحسب على فاتورته مباشرة كما كان. أما
// الدفعة على الحساب فتوزَّع هنا: **الأقدم أولاً** — الرصيد الافتتاحي (دين قديم
// قبل النظام)، ثم الفواتير بتاريخ استحقاقها. ما لم يجد فاتورة مفتوحة يبقى
// «رصيداً له» ويُخصم من أول فاتورة تصدر له بعدها.
//
// الثابت: `paidAmount` على الفاتورة = المقبوض عليها مباشرة (صافي الرد) + ما
// وُزّع عليها. رصيد الطرف وقيوده المحاسبية لا تتغير بالتوزيع: هو توزيع لنفس
// المبلغ على الفواتير فقط (فتصح حالة كل فاتورة والمتأخر).
//
// التوزيع التلقائي **يُعاد حسابه كاملاً** للطرف عند أي تغيير (سند جديد أو
// ملغي، فاتورة تصدر، مرتجع، تعديل الرصيد الافتتاحي) — فلا يخرج عن الحقيقة مهما
// تغيّر الترتيب. التوزيع اليدوي (اختاره المستخدم) يبقى كما هو، ويسبق التلقائي.

import { BadRequestException } from '@nestjs/common';
import Decimal from 'decimal.js';
import { EntityManager } from 'typeorm';

export interface SettlementTables {
  /** جدول الأطراف (فيه `openingBalance`) */
  parties: string;
  /** عمود الطرف في الفواتير والسندات والتوزيع */
  partyColumn: string;
  invoices: string;
  /** حالة الفاتورة التي عليها مستحق (صادرة / معتمدة) */
  openStatus: string;
  /** شرط إضافي على الفواتير الداخلة في التوزيع */
  invoiceFilter: string;
  payments: string;
  /** شرط إضافي على السندات المصدر (القبض فقط، لا الرد) */
  paymentFilter: string;
  allocations: string;
  /** اسم المستند في رسائل الخطأ */
  invoiceLabel: string;
}

export const CUSTOMER_SETTLEMENT: SettlementTables = {
  parties: 'customers',
  partyColumn: 'customerId',
  invoices: 'sales_invoices',
  openStatus: 'issued',
  // فاتورة التوصيل يحصّلها الطيار أو شركة الشحن، ومرتجعها الكامل يردّ ما
  // دُفع عليها — لا يدخلها رصيد العميل
  invoiceFilter: `AND NOT i."isDelivery"
    AND NOT EXISTS (SELECT 1 FROM delivery_orders o WHERE o."invoiceId" = i."id")`,
  payments: 'customer_payments',
  paymentFilter: `AND p."direction" = 'in'`,
  allocations: 'customer_payment_allocations',
  invoiceLabel: 'الفاتورة',
};

export const SUPPLIER_SETTLEMENT: SettlementTables = {
  parties: 'suppliers',
  partyColumn: 'supplierId',
  invoices: 'purchase_invoices',
  openStatus: 'posted',
  invoiceFilter: '',
  payments: 'supplier_payments',
  paymentFilter: '',
  allocations: 'supplier_payment_allocations',
  invoiceLabel: 'فاتورة الشراء',
};

/** توزيع يدوي اختاره المستخدم لسند واحد */
export interface ManualAllocation {
  paymentId: string;
  /** مبلغ السند كله: مجموع التوزيع لا يتجاوزه */
  paymentAmount: number;
  items: { invoiceId: string; amount: number }[];
}

/**
 * يقفل الطرف حتى نهاية المعاملة: كل ما يغيّر مبالغ فواتيره المدفوعة يمر به
 * أولاً (فلا يتسابق قبضان على توزيع واحد).
 */
export async function lockParty(
  manager: EntityManager,
  t: SettlementTables,
  tenantId: string,
  partyId: string,
): Promise<boolean> {
  const rows = await manager.query<{ id: string }[]>(
    `SELECT "id" FROM ${t.parties} WHERE "id" = $1 AND "tenantId" = $2 FOR UPDATE`,
    [partyId, tenantId],
  );
  return rows.length > 0;
}

/**
 * يعيد توزيع ما على الحساب لطرف واحد داخل معاملة المستدعي: يرفع التوزيع
 * التلقائي، يطبّق اليدوي الجديد (إن وُجد)، ثم يوزّع الباقي الأقدم أولاً.
 */
export async function reallocateParty(
  manager: EntityManager,
  t: SettlementTables,
  tenantId: string,
  partyId: string,
  manual?: ManualAllocation,
): Promise<void> {
  if (!(await lockParty(manager, t, tenantId, partyId))) return;
  const args = [tenantId, partyId];

  // الفواتير التي قد يتغير مدفوعها: مفتوحة أو عليها توزيع تلقائي
  await manager.query(
    `SELECT i."id" FROM ${t.invoices} i
      WHERE i."tenantId" = $1 AND i."${t.partyColumn}" = $2
        AND i."status" = '${t.openStatus}'
        AND (i."total" - i."returnedAmount" - i."paidAmount" > 0
             OR EXISTS (SELECT 1 FROM ${t.allocations} a
                         WHERE a."invoiceId" = i."id" AND NOT a."manual"))
      ORDER BY i."id"
        FOR UPDATE`,
    args,
  );

  // ─── رفع التوزيع التلقائي القديم ───
  await manager.query(
    `UPDATE ${t.invoices} i SET "paidAmount" = i."paidAmount" - a."amount"
       FROM (SELECT "invoiceId", SUM("amount") AS "amount" FROM ${t.allocations}
              WHERE "tenantId" = $1 AND "${t.partyColumn}" = $2
                AND NOT "manual" AND "invoiceId" IS NOT NULL
              GROUP BY "invoiceId") a
      WHERE i."id" = a."invoiceId"`,
    args,
  );
  await manager.query(
    `DELETE FROM ${t.allocations}
      WHERE "tenantId" = $1 AND "${t.partyColumn}" = $2 AND NOT "manual"`,
    args,
  );

  if (manual?.items.length) {
    await applyManual(manager, t, tenantId, partyId, manual);
  }

  // ─── الأقدم أولاً: مدى كل دين ومدى كل دفعة بالمجموع التراكمي، وما تقاطع
  // منهما هو ما دفعته هذه الدفعة من ذاك الدين ───
  await manager.query(
    `WITH party AS (
       SELECT "openingBalance" AS "opening" FROM ${t.parties}
        WHERE "id" = $2 AND "tenantId" = $1
     ),
     debits AS (
       SELECT NULL::uuid AS "invoiceId", "opening" AS "amount", 0 AS "g",
              NULL::date AS "k1", NULL::date AS "k2",
              NULL::timestamptz AS "k3", NULL::uuid AS "k4"
         FROM party WHERE "opening" > 0
       UNION ALL
       SELECT i."id", i."total" - i."returnedAmount" - i."paidAmount", 1,
              i."dueDate", i."invoiceDate", i."createdAt", i."id"
         FROM ${t.invoices} i
        WHERE i."tenantId" = $1 AND i."${t.partyColumn}" = $2
          AND i."status" = '${t.openStatus}' AND i."deletedAt" IS NULL
          ${t.invoiceFilter}
          AND i."total" - i."returnedAmount" - i."paidAmount" > 0
     ),
     d AS (
       SELECT *, SUM("amount") OVER (
                   ORDER BY "g", "k1" NULLS LAST, "k2", "k3", "k4"
                   ROWS UNBOUNDED PRECEDING) AS "hi"
         FROM debits
     ),
     credits AS (
       SELECT NULL::uuid AS "paymentId", -"opening" AS "amount", 0 AS "g",
              NULL::date AS "k1", NULL::timestamptz AS "k2", NULL::uuid AS "k3"
         FROM party WHERE "opening" < 0
       UNION ALL
       SELECT p."id",
              p."amount" - COALESCE((SELECT SUM(a."amount") FROM ${t.allocations} a
                                      WHERE a."paymentId" = p."id"), 0),
              1, p."paymentDate", p."createdAt", p."id"
         FROM ${t.payments} p
        WHERE p."tenantId" = $1 AND p."${t.partyColumn}" = $2
          AND p."status" = 'posted' AND p."invoiceId" IS NULL
          AND p."deletedAt" IS NULL ${t.paymentFilter}
     ),
     c AS (
       SELECT *, SUM("amount") OVER (
                   ORDER BY "g", "k1", "k2", "k3"
                   ROWS UNBOUNDED PRECEDING) AS "hi"
         FROM credits WHERE "amount" > 0
     )
     INSERT INTO ${t.allocations}
            ("tenantId", "${t.partyColumn}", "paymentId", "invoiceId", "amount", "manual")
     SELECT $1, $2, c."paymentId", d."invoiceId",
            LEAST(d."hi", c."hi") - GREATEST(d."hi" - d."amount", c."hi" - c."amount"),
            false
       FROM d JOIN c
         ON LEAST(d."hi", c."hi") > GREATEST(d."hi" - d."amount", c."hi" - c."amount")`,
    args,
  );

  await manager.query(
    `UPDATE ${t.invoices} i SET "paidAmount" = i."paidAmount" + a."amount"
       FROM (SELECT "invoiceId", SUM("amount") AS "amount" FROM ${t.allocations}
              WHERE "tenantId" = $1 AND "${t.partyColumn}" = $2
                AND NOT "manual" AND "invoiceId" IS NOT NULL
              GROUP BY "invoiceId") a
      WHERE i."id" = a."invoiceId"`,
    args,
  );
}

/**
 * التوزيع الذي اختاره المستخدم: كل فاتورة للطرف ومفتوحة، والمبلغ لا يتجاوز
 * المتبقي عليها (بعد رفع التلقائي: اليدوي يسبقه) ولا مجموعه مبلغ السند.
 */
async function applyManual(
  manager: EntityManager,
  t: SettlementTables,
  tenantId: string,
  partyId: string,
  manual: ManualAllocation,
): Promise<void> {
  const merged = new Map<string, Decimal>();
  for (const item of manual.items) {
    merged.set(
      item.invoiceId,
      (merged.get(item.invoiceId) ?? new Decimal(0)).plus(item.amount),
    );
  }
  const total = [...merged.values()].reduce(
    (sum, amount) => sum.plus(amount),
    new Decimal(0),
  );
  if (total.gt(manual.paymentAmount)) {
    throw new BadRequestException(
      `مجموع التوزيع (${total.toNumber()}) أكبر من مبلغ السند (${manual.paymentAmount})`,
    );
  }

  const ids = [...merged.keys()];
  const rows = await manager.query<
    { id: string; number: string | null; remaining: string }[]
  >(
    `SELECT i."id", i."number",
            i."total" - i."returnedAmount" - i."paidAmount" AS "remaining"
       FROM ${t.invoices} i
      WHERE i."tenantId" = $1 AND i."${t.partyColumn}" = $2
        AND i."id" = ANY($3::uuid[]) AND i."status" = '${t.openStatus}'
        AND i."deletedAt" IS NULL ${t.invoiceFilter}
      ORDER BY i."id"
        FOR UPDATE`,
    [tenantId, partyId, ids],
  );
  if (rows.length !== ids.length) {
    throw new BadRequestException(
      `${t.invoiceLabel} المختارة ليست لهذا الطرف أو ليس عليها مستحق`,
    );
  }
  for (const row of rows) {
    const amount = merged.get(row.id)!;
    if (amount.gt(row.remaining)) {
      throw new BadRequestException(
        `المبلغ على ${t.invoiceLabel} ${row.number ?? ''} أكبر من المتبقي عليها (${Number(row.remaining)})`,
      );
    }
  }

  for (const [invoiceId, amount] of merged) {
    if (amount.lte(0)) continue;
    await manager.query(
      `INSERT INTO ${t.allocations}
              ("tenantId", "${t.partyColumn}", "paymentId", "invoiceId", "amount", "manual")
       VALUES ($1, $2, $3, $4, $5, true)`,
      [tenantId, partyId, manual.paymentId, invoiceId, amount.toString()],
    );
    await manager.query(
      `UPDATE ${t.invoices} SET "paidAmount" = "paidAmount" + $3
        WHERE "id" = $1 AND "tenantId" = $2`,
      [invoiceId, tenantId, amount.toString()],
    );
  }
}

/**
 * يرفع كل توزيع سند (يدوياً كان أو تلقائياً) عند إلغائه: يعود ما دفعه على
 * فواتيره. المستدعي يعيد التوزيع للطرف بعدها.
 */
export async function releasePayment(
  manager: EntityManager,
  t: SettlementTables,
  tenantId: string,
  paymentId: string,
): Promise<void> {
  await manager.query(
    `UPDATE ${t.invoices} i SET "paidAmount" = GREATEST(i."paidAmount" - a."amount", 0)
       FROM (SELECT "invoiceId", SUM("amount") AS "amount" FROM ${t.allocations}
              WHERE "tenantId" = $1 AND "paymentId" = $2 AND "invoiceId" IS NOT NULL
              GROUP BY "invoiceId") a
      WHERE i."id" = a."invoiceId"`,
    [tenantId, paymentId],
  );
  await manager.query(
    `DELETE FROM ${t.allocations} WHERE "tenantId" = $1 AND "paymentId" = $2`,
    [tenantId, paymentId],
  );
}

/**
 * يرفع التوزيع التلقائي عن فاتورة واحدة (قبل إلغاء فاتورة شراء معتمدة): ما
 * كان عليها يعود رصيداً على الحساب ويُعاد توزيعه. اليدوي لا يُرفع (اختاره
 * المستخدم لهذه الفاتورة: يُلغى سنده أولاً).
 * @returns مجموع اليدوي الباقي عليها
 */
export async function releaseInvoiceAuto(
  manager: EntityManager,
  t: SettlementTables,
  tenantId: string,
  invoiceId: string,
): Promise<number> {
  const [row] = await manager.query<{ auto: string; manual: string }[]>(
    `SELECT COALESCE(SUM("amount") FILTER (WHERE NOT "manual"), 0) AS "auto",
            COALESCE(SUM("amount") FILTER (WHERE "manual"), 0) AS "manual"
       FROM ${t.allocations} WHERE "tenantId" = $1 AND "invoiceId" = $2`,
    [tenantId, invoiceId],
  );
  if (Number(row.auto) > 0) {
    await manager.query(
      `UPDATE ${t.invoices} SET "paidAmount" = GREATEST("paidAmount" - $3, 0)
        WHERE "id" = $1 AND "tenantId" = $2`,
      [invoiceId, tenantId, row.auto],
    );
    await manager.query(
      `DELETE FROM ${t.allocations}
        WHERE "tenantId" = $1 AND "invoiceId" = $2 AND NOT "manual"`,
      [tenantId, invoiceId],
    );
  }
  return Number(row.manual);
}

/** ما سدّد فاتورة: سنداتها المباشرة وما وُزّع عليها من دفعات على الحساب */
export interface InvoiceSettlement {
  paymentId: string;
  number: string;
  paymentDate: string;
  method: string;
  amount: number;
  /** direct = سند على الفاتورة نفسها، allocated = جزء من دفعة على الحساب */
  kind: 'direct' | 'allocated';
}

export async function invoiceSettlements(
  manager: EntityManager,
  t: SettlementTables,
  tenantId: string,
  invoiceId: string,
): Promise<InvoiceSettlement[]> {
  const rows = await manager.query<
    {
      paymentId: string;
      number: string;
      paymentDate: string;
      method: string;
      amount: string;
      kind: 'direct' | 'allocated';
    }[]
  >(
    `SELECT p."id" AS "paymentId", p."number", p."paymentDate"::text AS "paymentDate",
            p."method"::text AS "method", p."amount", 'direct' AS "kind"
       FROM ${t.payments} p
      WHERE p."tenantId" = $1 AND p."invoiceId" = $2 AND p."status" = 'posted'
        ${t.paymentFilter}
     UNION ALL
     SELECT p."id", p."number", p."paymentDate"::text, p."method"::text, a."amount", 'allocated'
       FROM ${t.allocations} a
       JOIN ${t.payments} p ON p."id" = a."paymentId"
      WHERE a."tenantId" = $1 AND a."invoiceId" = $2
     ORDER BY "paymentDate", "number"`,
    [tenantId, invoiceId],
  );
  return rows.map((row) => ({ ...row, amount: Number(row.amount) }));
}
