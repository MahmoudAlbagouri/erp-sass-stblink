import { MigrationInterface, QueryRunner } from "typeorm";

interface Tables {
    parties: string;
    party: string;
    invoices: string;
    openStatus: string;
    invoiceFilter: string;
    payments: string;
    paymentFilter: string;
    allocations: string;
}

/**
 * توزيع المقبوض على الحساب على الفواتير (`settlement-allocation.util.ts`)،
 * وإلغاء السندات وتصحيحها بسبب، وقبض العملاء وسداد الموردين على وردية الكاشير.
 *
 * البيانات القائمة: كل دفعة على الحساب سبقت هذا الإصدار توزَّع الآن على
 * فواتير صاحبها **الأقدم أولاً** (الرصيد الافتتاحي ثم الفواتير بتاريخ
 * استحقاقها) — نفس قاعدة الخدمة. فالفاتورة التي دفعها العميل من صفحته تظهر
 * مدفوعة. رصيد العميل والمورد وقيودهما لا تتغير. والسند الملغي قديماً تاريخ
 * إلغائه آخر تعديل عليه.
 */
function backfill(t: Tables): string {
    return `
      WITH debits AS (
        SELECT p."id" AS "party", p."tenantId", NULL::uuid AS "invoiceId",
               p."openingBalance" AS "amount", 0 AS "g",
               NULL::date AS "k1", NULL::date AS "k2", NULL::timestamptz AS "k3", NULL::uuid AS "k4"
          FROM ${t.parties} p WHERE p."openingBalance" > 0
        UNION ALL
        SELECT i."${t.party}", i."tenantId", i."id",
               i."total" - i."returnedAmount" - i."paidAmount", 1,
               i."dueDate", i."invoiceDate", i."createdAt", i."id"
          FROM ${t.invoices} i
         WHERE i."${t.party}" IS NOT NULL AND i."status" = '${t.openStatus}'
           AND i."deletedAt" IS NULL ${t.invoiceFilter}
           AND i."total" - i."returnedAmount" - i."paidAmount" > 0
      ),
      d AS (
        SELECT *, SUM("amount") OVER (
                    PARTITION BY "party"
                    ORDER BY "g", "k1" NULLS LAST, "k2", "k3", "k4"
                    ROWS UNBOUNDED PRECEDING) AS "hi"
          FROM debits
      ),
      credits AS (
        SELECT p."id" AS "party", NULL::uuid AS "paymentId", -p."openingBalance" AS "amount", 0 AS "g",
               NULL::date AS "k1", NULL::timestamptz AS "k2", NULL::uuid AS "k3"
          FROM ${t.parties} p WHERE p."openingBalance" < 0
        UNION ALL
        SELECT p."${t.party}", p."id", p."amount", 1, p."paymentDate", p."createdAt", p."id"
          FROM ${t.payments} p
         WHERE p."${t.party}" IS NOT NULL AND p."status" = 'posted'
           AND p."invoiceId" IS NULL AND p."deletedAt" IS NULL ${t.paymentFilter}
           AND p."amount" > 0
      ),
      c AS (
        SELECT *, SUM("amount") OVER (
                    PARTITION BY "party"
                    ORDER BY "g", "k1", "k2", "k3"
                    ROWS UNBOUNDED PRECEDING) AS "hi"
          FROM credits
      )
      INSERT INTO ${t.allocations} ("tenantId", "${t.party}", "paymentId", "invoiceId", "amount", "manual")
      SELECT d."tenantId", d."party", c."paymentId", d."invoiceId",
             LEAST(d."hi", c."hi") - GREATEST(d."hi" - d."amount", c."hi" - c."amount"), false
        FROM d JOIN c ON c."party" = d."party"
         AND LEAST(d."hi", c."hi") > GREATEST(d."hi" - d."amount", c."hi" - c."amount")`;
}

function applyToInvoices(t: Tables): string {
    return `
      UPDATE ${t.invoices} i SET "paidAmount" = i."paidAmount" + a."amount"
        FROM (SELECT "invoiceId", SUM("amount") AS "amount" FROM ${t.allocations}
               WHERE "invoiceId" IS NOT NULL GROUP BY "invoiceId") a
       WHERE i."id" = a."invoiceId"`;
}

const CUSTOMERS: Tables = {
    parties: 'customers',
    party: 'customerId',
    invoices: 'sales_invoices',
    openStatus: 'issued',
    invoiceFilter: `AND NOT i."isDelivery" AND NOT EXISTS (SELECT 1 FROM delivery_orders o WHERE o."invoiceId" = i."id")`,
    payments: 'customer_payments',
    paymentFilter: `AND p."direction" = 'in'`,
    allocations: 'customer_payment_allocations',
};

const SUPPLIERS: Tables = {
    parties: 'suppliers',
    party: 'supplierId',
    invoices: 'purchase_invoices',
    openStatus: 'posted',
    invoiceFilter: '',
    payments: 'supplier_payments',
    paymentFilter: '',
    allocations: 'supplier_payment_allocations',
};

export class PaymentSettlements1797553343669 implements MigrationInterface {
    name = 'PaymentSettlements1797553343669'

    public async up(queryRunner: QueryRunner): Promise<void> {
        await queryRunner.query(`CREATE TABLE "customer_payment_allocations" ("id" uuid NOT NULL DEFAULT uuid_generate_v4(), "tenantId" uuid NOT NULL, "customerId" uuid NOT NULL, "paymentId" uuid, "invoiceId" uuid, "amount" numeric(15,3) NOT NULL, "manual" boolean NOT NULL DEFAULT false, "createdAt" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(), CONSTRAINT "CHK_27e289fafa10fdfc21fc8540c3" CHECK ("paymentId" IS NOT NULL OR "invoiceId" IS NOT NULL), CONSTRAINT "PK_df937c280a4467526e3083aa296" PRIMARY KEY ("id"))`);
        await queryRunner.query(`CREATE INDEX "IDX_8eb125c1becbb7015f4aca5865" ON "customer_payment_allocations" ("invoiceId") `);
        await queryRunner.query(`CREATE INDEX "IDX_e6400574f266dc024ed6f7d01e" ON "customer_payment_allocations" ("paymentId") `);
        await queryRunner.query(`CREATE INDEX "IDX_60e3f8aab330e61a5ad7584572" ON "customer_payment_allocations" ("tenantId", "customerId") `);
        await queryRunner.query(`CREATE TABLE "supplier_payment_allocations" ("id" uuid NOT NULL DEFAULT uuid_generate_v4(), "tenantId" uuid NOT NULL, "supplierId" uuid NOT NULL, "paymentId" uuid, "invoiceId" uuid, "amount" numeric(15,3) NOT NULL, "manual" boolean NOT NULL DEFAULT false, "createdAt" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(), CONSTRAINT "CHK_160a8b89b59ff80172e92e4a99" CHECK ("paymentId" IS NOT NULL OR "invoiceId" IS NOT NULL), CONSTRAINT "PK_6b8f3bbd46a51d5f53fa7df22ab" PRIMARY KEY ("id"))`);
        await queryRunner.query(`CREATE INDEX "IDX_42b4ab580953493d53bab578ad" ON "supplier_payment_allocations" ("invoiceId") `);
        await queryRunner.query(`CREATE INDEX "IDX_31e8aaad11562c1e6c0e02b232" ON "supplier_payment_allocations" ("paymentId") `);
        await queryRunner.query(`CREATE INDEX "IDX_e7e4da588c453f69c82dc3628e" ON "supplier_payment_allocations" ("tenantId", "supplierId") `);
        await queryRunner.query(`ALTER TABLE "customer_payments" ADD "cancelReason" character varying(30)`);
        await queryRunner.query(`ALTER TABLE "customer_payments" ADD "cancelNote" character varying(300)`);
        await queryRunner.query(`ALTER TABLE "customer_payments" ADD "cancelledAt" TIMESTAMP WITH TIME ZONE`);
        await queryRunner.query(`ALTER TABLE "customer_payments" ADD "cancelledById" uuid`);
        await queryRunner.query(`ALTER TABLE "customer_payments" ADD "replacesPaymentId" uuid`);
        await queryRunner.query(`ALTER TABLE "customer_payments" ADD "replacedById" uuid`);
        await queryRunner.query(`ALTER TABLE "supplier_payments" ADD "branchId" uuid`);
        await queryRunner.query(`ALTER TABLE "supplier_payments" ADD "shiftId" uuid`);
        await queryRunner.query(`ALTER TABLE "supplier_payments" ADD "cancelReason" character varying(30)`);
        await queryRunner.query(`ALTER TABLE "supplier_payments" ADD "cancelNote" character varying(300)`);
        await queryRunner.query(`ALTER TABLE "supplier_payments" ADD "cancelledAt" TIMESTAMP WITH TIME ZONE`);
        await queryRunner.query(`ALTER TABLE "supplier_payments" ADD "cancelledById" uuid`);
        await queryRunner.query(`ALTER TABLE "supplier_payments" ADD "replacesPaymentId" uuid`);
        await queryRunner.query(`ALTER TABLE "supplier_payments" ADD "replacedById" uuid`);
        await queryRunner.query(`ALTER TABLE "pos_shifts" ADD "customerReceiptsCash" numeric(15,3) NOT NULL DEFAULT '0'`);
        await queryRunner.query(`ALTER TABLE "pos_shifts" ADD "customerReceiptsCard" numeric(15,3) NOT NULL DEFAULT '0'`);
        await queryRunner.query(`ALTER TABLE "pos_shifts" ADD "supplierPaidCash" numeric(15,3) NOT NULL DEFAULT '0'`);
        await queryRunner.query(`CREATE INDEX "IDX_b13ed35e946cfc02a0d0b17706" ON "supplier_payments" ("shiftId") `);
        await queryRunner.query(`ALTER TABLE "customer_payments" ADD CONSTRAINT "FK_dcb6922ad5770d73c5860612730" FOREIGN KEY ("replacesPaymentId") REFERENCES "customer_payments"("id") ON DELETE SET NULL ON UPDATE NO ACTION`);
        await queryRunner.query(`ALTER TABLE "customer_payments" ADD CONSTRAINT "FK_417f7b0f5f3f0b1b63031d33c8d" FOREIGN KEY ("replacedById") REFERENCES "customer_payments"("id") ON DELETE SET NULL ON UPDATE NO ACTION`);
        await queryRunner.query(`ALTER TABLE "customer_payment_allocations" ADD CONSTRAINT "FK_1fc215f55523332947c325d0464" FOREIGN KEY ("tenantId") REFERENCES "tenants"("id") ON DELETE CASCADE ON UPDATE NO ACTION`);
        await queryRunner.query(`ALTER TABLE "customer_payment_allocations" ADD CONSTRAINT "FK_b6706424f8e41b872ec184e8dea" FOREIGN KEY ("customerId") REFERENCES "customers"("id") ON DELETE CASCADE ON UPDATE NO ACTION`);
        await queryRunner.query(`ALTER TABLE "customer_payment_allocations" ADD CONSTRAINT "FK_e6400574f266dc024ed6f7d01e6" FOREIGN KEY ("paymentId") REFERENCES "customer_payments"("id") ON DELETE CASCADE ON UPDATE NO ACTION`);
        await queryRunner.query(`ALTER TABLE "customer_payment_allocations" ADD CONSTRAINT "FK_8eb125c1becbb7015f4aca58658" FOREIGN KEY ("invoiceId") REFERENCES "sales_invoices"("id") ON DELETE CASCADE ON UPDATE NO ACTION`);
        await queryRunner.query(`ALTER TABLE "supplier_payments" ADD CONSTRAINT "FK_a572b128daef9308fcb60d22722" FOREIGN KEY ("replacesPaymentId") REFERENCES "supplier_payments"("id") ON DELETE SET NULL ON UPDATE NO ACTION`);
        await queryRunner.query(`ALTER TABLE "supplier_payments" ADD CONSTRAINT "FK_982e84c4fb4aa75ed620c934fdd" FOREIGN KEY ("replacedById") REFERENCES "supplier_payments"("id") ON DELETE SET NULL ON UPDATE NO ACTION`);
        await queryRunner.query(`ALTER TABLE "supplier_payment_allocations" ADD CONSTRAINT "FK_4ba61cfc72f3d001a563f0690ef" FOREIGN KEY ("tenantId") REFERENCES "tenants"("id") ON DELETE CASCADE ON UPDATE NO ACTION`);
        await queryRunner.query(`ALTER TABLE "supplier_payment_allocations" ADD CONSTRAINT "FK_57ffaa02e28afb3353383c89ca3" FOREIGN KEY ("supplierId") REFERENCES "suppliers"("id") ON DELETE CASCADE ON UPDATE NO ACTION`);
        await queryRunner.query(`ALTER TABLE "supplier_payment_allocations" ADD CONSTRAINT "FK_31e8aaad11562c1e6c0e02b2323" FOREIGN KEY ("paymentId") REFERENCES "supplier_payments"("id") ON DELETE CASCADE ON UPDATE NO ACTION`);
        await queryRunner.query(`ALTER TABLE "supplier_payment_allocations" ADD CONSTRAINT "FK_42b4ab580953493d53bab578ad6" FOREIGN KEY ("invoiceId") REFERENCES "purchase_invoices"("id") ON DELETE CASCADE ON UPDATE NO ACTION`);

        // ─── البيانات القائمة ───
        for (const tables of [CUSTOMERS, SUPPLIERS]) {
            await queryRunner.query(backfill(tables));
            await queryRunner.query(applyToInvoices(tables));
        }
        await queryRunner.query(`UPDATE "customer_payments" SET "cancelledAt" = "updatedAt" WHERE "status" = 'cancelled'`);
        await queryRunner.query(`UPDATE "supplier_payments" SET "cancelledAt" = "updatedAt" WHERE "status" = 'cancelled'`);
    }

    public async down(queryRunner: QueryRunner): Promise<void> {
        // يعود المدفوع على كل فاتورة لما قُبض عليها مباشرة
        await queryRunner.query(`UPDATE "sales_invoices" i SET "paidAmount" = i."paidAmount" - a."amount" FROM (SELECT "invoiceId", SUM("amount") AS "amount" FROM "customer_payment_allocations" WHERE "invoiceId" IS NOT NULL GROUP BY "invoiceId") a WHERE i."id" = a."invoiceId"`);
        await queryRunner.query(`UPDATE "purchase_invoices" i SET "paidAmount" = i."paidAmount" - a."amount" FROM (SELECT "invoiceId", SUM("amount") AS "amount" FROM "supplier_payment_allocations" WHERE "invoiceId" IS NOT NULL GROUP BY "invoiceId") a WHERE i."id" = a."invoiceId"`);
        await queryRunner.query(`ALTER TABLE "supplier_payment_allocations" DROP CONSTRAINT "FK_42b4ab580953493d53bab578ad6"`);
        await queryRunner.query(`ALTER TABLE "supplier_payment_allocations" DROP CONSTRAINT "FK_31e8aaad11562c1e6c0e02b2323"`);
        await queryRunner.query(`ALTER TABLE "supplier_payment_allocations" DROP CONSTRAINT "FK_57ffaa02e28afb3353383c89ca3"`);
        await queryRunner.query(`ALTER TABLE "supplier_payment_allocations" DROP CONSTRAINT "FK_4ba61cfc72f3d001a563f0690ef"`);
        await queryRunner.query(`ALTER TABLE "supplier_payments" DROP CONSTRAINT "FK_982e84c4fb4aa75ed620c934fdd"`);
        await queryRunner.query(`ALTER TABLE "supplier_payments" DROP CONSTRAINT "FK_a572b128daef9308fcb60d22722"`);
        await queryRunner.query(`ALTER TABLE "customer_payment_allocations" DROP CONSTRAINT "FK_8eb125c1becbb7015f4aca58658"`);
        await queryRunner.query(`ALTER TABLE "customer_payment_allocations" DROP CONSTRAINT "FK_e6400574f266dc024ed6f7d01e6"`);
        await queryRunner.query(`ALTER TABLE "customer_payment_allocations" DROP CONSTRAINT "FK_b6706424f8e41b872ec184e8dea"`);
        await queryRunner.query(`ALTER TABLE "customer_payment_allocations" DROP CONSTRAINT "FK_1fc215f55523332947c325d0464"`);
        await queryRunner.query(`ALTER TABLE "customer_payments" DROP CONSTRAINT "FK_417f7b0f5f3f0b1b63031d33c8d"`);
        await queryRunner.query(`ALTER TABLE "customer_payments" DROP CONSTRAINT "FK_dcb6922ad5770d73c5860612730"`);
        await queryRunner.query(`DROP INDEX "public"."IDX_b13ed35e946cfc02a0d0b17706"`);
        await queryRunner.query(`ALTER TABLE "pos_shifts" DROP COLUMN "supplierPaidCash"`);
        await queryRunner.query(`ALTER TABLE "pos_shifts" DROP COLUMN "customerReceiptsCard"`);
        await queryRunner.query(`ALTER TABLE "pos_shifts" DROP COLUMN "customerReceiptsCash"`);
        await queryRunner.query(`ALTER TABLE "supplier_payments" DROP COLUMN "replacedById"`);
        await queryRunner.query(`ALTER TABLE "supplier_payments" DROP COLUMN "replacesPaymentId"`);
        await queryRunner.query(`ALTER TABLE "supplier_payments" DROP COLUMN "cancelledById"`);
        await queryRunner.query(`ALTER TABLE "supplier_payments" DROP COLUMN "cancelledAt"`);
        await queryRunner.query(`ALTER TABLE "supplier_payments" DROP COLUMN "cancelNote"`);
        await queryRunner.query(`ALTER TABLE "supplier_payments" DROP COLUMN "cancelReason"`);
        await queryRunner.query(`ALTER TABLE "supplier_payments" DROP COLUMN "shiftId"`);
        await queryRunner.query(`ALTER TABLE "supplier_payments" DROP COLUMN "branchId"`);
        await queryRunner.query(`ALTER TABLE "customer_payments" DROP COLUMN "replacedById"`);
        await queryRunner.query(`ALTER TABLE "customer_payments" DROP COLUMN "replacesPaymentId"`);
        await queryRunner.query(`ALTER TABLE "customer_payments" DROP COLUMN "cancelledById"`);
        await queryRunner.query(`ALTER TABLE "customer_payments" DROP COLUMN "cancelledAt"`);
        await queryRunner.query(`ALTER TABLE "customer_payments" DROP COLUMN "cancelNote"`);
        await queryRunner.query(`ALTER TABLE "customer_payments" DROP COLUMN "cancelReason"`);
        await queryRunner.query(`DROP INDEX "public"."IDX_e7e4da588c453f69c82dc3628e"`);
        await queryRunner.query(`DROP INDEX "public"."IDX_31e8aaad11562c1e6c0e02b232"`);
        await queryRunner.query(`DROP INDEX "public"."IDX_42b4ab580953493d53bab578ad"`);
        await queryRunner.query(`DROP TABLE "supplier_payment_allocations"`);
        await queryRunner.query(`DROP INDEX "public"."IDX_60e3f8aab330e61a5ad7584572"`);
        await queryRunner.query(`DROP INDEX "public"."IDX_e6400574f266dc024ed6f7d01e"`);
        await queryRunner.query(`DROP INDEX "public"."IDX_8eb125c1becbb7015f4aca5865"`);
        await queryRunner.query(`DROP TABLE "customer_payment_allocations"`);
    }

}
