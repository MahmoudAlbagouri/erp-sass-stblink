/**
 * المرحلة الخامسة من المبيعات والمشتريات:
 * - التكاليف الإضافية للمشتريات (landed_costs وبنودها وفواتيرها وتوزيعها)،
 *   ودفتر تعديلات قيمة المخزون بلا كمية (stock_cost_adjustments)، و
 *   purchase_invoice_lines.landedUnitCost لخروج المرتجع بالتكلفة الكاملة.
 * - الأرقام التسلسلية والضمان: products.tracksSerials / warrantyMonths،
 *   product_serials وserial_events، وعمود serials على أسطر الشراء والبيع
 *   ومرتجعاتهما.
 * كل الأعمدة الجديدة اختيارية أو بقيمة افتراضية: لا تمس بيانات قائمة.
 */
import { MigrationInterface, QueryRunner } from "typeorm";

export class LandedCostsSerials1798900000000 implements MigrationInterface {
    name = 'LandedCostsSerials1798900000000'

    public async up(queryRunner: QueryRunner): Promise<void> {
        await queryRunner.query(`CREATE TABLE "landed_costs" ("id" uuid NOT NULL DEFAULT uuid_generate_v4(), "tenantId" uuid NOT NULL, "createdAt" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(), "updatedAt" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(), "deletedAt" TIMESTAMP WITH TIME ZONE, "number" character varying(20), "date" date NOT NULL, "method" character varying(20) NOT NULL DEFAULT 'value', "status" character varying(20) NOT NULL DEFAULT 'draft', "note" character varying(500), "chargesTotal" numeric(15,3) NOT NULL DEFAULT '0', "taxTotal" numeric(15,3) NOT NULL DEFAULT '0', "allocatedTotal" numeric(15,3) NOT NULL DEFAULT '0', "capitalizedTotal" numeric(15,3) NOT NULL DEFAULT '0', "expensedTotal" numeric(15,3) NOT NULL DEFAULT '0', "taxRecoverable" boolean NOT NULL DEFAULT true, "createdById" uuid, "postedAt" TIMESTAMP WITH TIME ZONE, "postedById" uuid, "cancelReason" character varying(30), "cancelNote" character varying(300), "cancelledAt" TIMESTAMP WITH TIME ZONE, "cancelledById" uuid, CONSTRAINT "PK_ec31473d4a7b3dab090875c7a75" PRIMARY KEY ("id"))`);
        await queryRunner.query(`CREATE INDEX "IDX_5aacf1fe27a3aee582e06c635c" ON "landed_costs" ("tenantId") `);
        await queryRunner.query(`CREATE INDEX "IDX_6da9d605ab80a1ee279db3bf69" ON "landed_costs" ("tenantId", "status", "date") `);
        await queryRunner.query(`CREATE UNIQUE INDEX "IDX_8d33e8b4d4ec7a18d37132bd7c" ON "landed_costs" ("tenantId", "number") `);
        await queryRunner.query(`CREATE TABLE "landed_cost_charges" ("id" uuid NOT NULL DEFAULT uuid_generate_v4(), "tenantId" uuid NOT NULL, "landedCostId" uuid NOT NULL, "sortOrder" integer NOT NULL DEFAULT '0', "type" character varying(30) NOT NULL, "description" character varying(200), "amount" numeric(15,3) NOT NULL DEFAULT '0', "taxRate" numeric(5,2) NOT NULL DEFAULT '0', "taxAmount" numeric(15,3) NOT NULL DEFAULT '0', "supplierId" uuid, "paymentMethod" character varying(20), "reference" character varying(80), CONSTRAINT "PK_ef4fa473637b42131ba1dfdf7c4" PRIMARY KEY ("id"))`);
        await queryRunner.query(`CREATE INDEX "IDX_81b584fc4091f18e6651efeeeb" ON "landed_cost_charges" ("tenantId", "supplierId") `);
        await queryRunner.query(`CREATE INDEX "IDX_ca227a1a52bc5ac16e42dd7689" ON "landed_cost_charges" ("landedCostId") `);
        await queryRunner.query(`CREATE TABLE "landed_cost_invoices" ("id" uuid NOT NULL DEFAULT uuid_generate_v4(), "tenantId" uuid NOT NULL, "landedCostId" uuid NOT NULL, "invoiceId" uuid NOT NULL, CONSTRAINT "PK_9fb2edefb40332c6ba0d995b37c" PRIMARY KEY ("id"))`);
        await queryRunner.query(`CREATE INDEX "IDX_1b0279e9d5ac7c4e3fd568ceba" ON "landed_cost_invoices" ("invoiceId") `);
        await queryRunner.query(`CREATE UNIQUE INDEX "IDX_7108a295c22a8795f88be25f48" ON "landed_cost_invoices" ("landedCostId", "invoiceId") `);
        await queryRunner.query(`CREATE TABLE "landed_cost_allocations" ("id" uuid NOT NULL DEFAULT uuid_generate_v4(), "tenantId" uuid NOT NULL, "landedCostId" uuid NOT NULL, "invoiceId" uuid NOT NULL, "invoiceLineId" uuid NOT NULL, "productId" uuid NOT NULL, "warehouseId" uuid NOT NULL, "quantity" numeric(14,4) NOT NULL DEFAULT '0', "lineValue" numeric(15,3) NOT NULL DEFAULT '0', "amount" numeric(15,3) NOT NULL DEFAULT '0', "unitAmount" numeric(14,4) NOT NULL DEFAULT '0', "capitalized" numeric(15,3) NOT NULL DEFAULT '0', "expensed" numeric(15,3) NOT NULL DEFAULT '0', "reversedCapitalized" numeric(15,3) NOT NULL DEFAULT '0', "reversedExpensed" numeric(15,3) NOT NULL DEFAULT '0', CONSTRAINT "PK_5f26bd6ee024abe53e40c42f68c" PRIMARY KEY ("id"))`);
        await queryRunner.query(`CREATE INDEX "IDX_431280e22ca75358d0879c15cf" ON "landed_cost_allocations" ("invoiceLineId") `);
        await queryRunner.query(`CREATE INDEX "IDX_1a1703e9925a83f7b4735bcadb" ON "landed_cost_allocations" ("landedCostId") `);
        await queryRunner.query(`CREATE TABLE "stock_cost_adjustments" ("id" uuid NOT NULL DEFAULT uuid_generate_v4(), "tenantId" uuid NOT NULL, "productId" uuid NOT NULL, "referenceType" character varying(40) NOT NULL, "referenceId" uuid NOT NULL, "quantity" numeric(16,4) NOT NULL DEFAULT '0', "onHand" numeric(16,4) NOT NULL DEFAULT '0', "amount" numeric(16,4) NOT NULL DEFAULT '0', "capitalized" numeric(16,4) NOT NULL DEFAULT '0', "expensed" numeric(16,4) NOT NULL DEFAULT '0', "avgCostBefore" numeric(14,4) NOT NULL, "avgCostAfter" numeric(14,4) NOT NULL, "occurredAt" TIMESTAMP WITH TIME ZONE NOT NULL, "createdById" uuid, "createdAt" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(), CONSTRAINT "PK_8129f2c281a59d3c794feec875f" PRIMARY KEY ("id"))`);
        await queryRunner.query(`CREATE INDEX "IDX_bfec9939e7a013403545536159" ON "stock_cost_adjustments" ("tenantId", "referenceType", "referenceId") `);
        await queryRunner.query(`CREATE INDEX "IDX_3380c327ce1b6231ccd3a164f9" ON "stock_cost_adjustments" ("tenantId", "productId", "occurredAt") `);
        await queryRunner.query(`CREATE TABLE "product_serials" ("id" uuid NOT NULL DEFAULT uuid_generate_v4(), "tenantId" uuid NOT NULL, "createdAt" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(), "updatedAt" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(), "deletedAt" TIMESTAMP WITH TIME ZONE, "productId" uuid NOT NULL, "serial" character varying(100) NOT NULL, "status" character varying(30) NOT NULL DEFAULT 'in_stock', "warehouseId" uuid, "purchaseInvoiceId" uuid, "supplierId" uuid, "receivedAt" TIMESTAMP WITH TIME ZONE, "unitCost" numeric(14,4), "salesInvoiceId" uuid, "customerId" uuid, "soldAt" TIMESTAMP WITH TIME ZONE, "warrantyMonths" integer, "warrantyEndsAt" date, "note" character varying(300), CONSTRAINT "PK_37833362dcb4f82757734a1965a" PRIMARY KEY ("id"))`);
        await queryRunner.query(`CREATE INDEX "IDX_a7c3fe482b32b8d2f27eee2065" ON "product_serials" ("tenantId") `);
        await queryRunner.query(`CREATE INDEX "IDX_bfdf4ddab325d64fcb6219c28a" ON "product_serials" ("tenantId", "status") `);
        await queryRunner.query(`CREATE INDEX "IDX_aad2ef4d0cec57498a23e0f0ea" ON "product_serials" ("tenantId", "serial") `);
        await queryRunner.query(`CREATE UNIQUE INDEX "IDX_e0c2560ce6e88df1eadb2f5143" ON "product_serials" ("tenantId", "productId", "serial") `);
        await queryRunner.query(`CREATE TABLE "serial_events" ("id" uuid NOT NULL DEFAULT uuid_generate_v4(), "tenantId" uuid NOT NULL, "serialId" uuid NOT NULL, "event" character varying(30) NOT NULL, "referenceType" character varying(40), "referenceId" uuid, "referenceNumber" character varying(40), "warehouseId" uuid, "issue" character varying(30), "note" character varying(300), "occurredAt" TIMESTAMP WITH TIME ZONE NOT NULL, "createdById" uuid, "createdAt" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(), CONSTRAINT "PK_f8f7c57d6f0f647bbb9cd9e75da" PRIMARY KEY ("id"))`);
        await queryRunner.query(`CREATE INDEX "IDX_54ce99ebd3770a21da7f9fd4de" ON "serial_events" ("tenantId", "referenceType", "referenceId") `);
        await queryRunner.query(`CREATE INDEX "IDX_524364fa0b108da035fd22c5bf" ON "serial_events" ("serialId", "occurredAt") `);
        await queryRunner.query(`ALTER TABLE "products" ADD "tracksSerials" boolean NOT NULL DEFAULT false`);
        await queryRunner.query(`ALTER TABLE "products" ADD "warrantyMonths" integer`);
        await queryRunner.query(`ALTER TABLE "sales_invoice_lines" ADD "serials" jsonb`);
        await queryRunner.query(`ALTER TABLE "sales_return_lines" ADD "serials" jsonb`);
        await queryRunner.query(`ALTER TABLE "purchase_invoice_lines" ADD "landedUnitCost" numeric(14,4) NOT NULL DEFAULT '0'`);
        await queryRunner.query(`ALTER TABLE "purchase_invoice_lines" ADD "serials" jsonb`);
        await queryRunner.query(`ALTER TABLE "purchase_return_lines" ADD "serials" jsonb`);
        await queryRunner.query(`ALTER TABLE "landed_costs" ADD CONSTRAINT "FK_5aacf1fe27a3aee582e06c635ca" FOREIGN KEY ("tenantId") REFERENCES "tenants"("id") ON DELETE CASCADE ON UPDATE NO ACTION`);
        await queryRunner.query(`ALTER TABLE "landed_cost_charges" ADD CONSTRAINT "FK_ca227a1a52bc5ac16e42dd76892" FOREIGN KEY ("landedCostId") REFERENCES "landed_costs"("id") ON DELETE CASCADE ON UPDATE NO ACTION`);
        await queryRunner.query(`ALTER TABLE "landed_cost_charges" ADD CONSTRAINT "FK_cdfaf2db0b7c1c8988563610312" FOREIGN KEY ("supplierId") REFERENCES "suppliers"("id") ON DELETE RESTRICT ON UPDATE NO ACTION`);
        await queryRunner.query(`ALTER TABLE "landed_cost_invoices" ADD CONSTRAINT "FK_e3336a83e0ceb3ca2b6bb55a83e" FOREIGN KEY ("landedCostId") REFERENCES "landed_costs"("id") ON DELETE CASCADE ON UPDATE NO ACTION`);
        await queryRunner.query(`ALTER TABLE "landed_cost_invoices" ADD CONSTRAINT "FK_1b0279e9d5ac7c4e3fd568ceba8" FOREIGN KEY ("invoiceId") REFERENCES "purchase_invoices"("id") ON DELETE RESTRICT ON UPDATE NO ACTION`);
        await queryRunner.query(`ALTER TABLE "landed_cost_allocations" ADD CONSTRAINT "FK_1a1703e9925a83f7b4735bcadbc" FOREIGN KEY ("landedCostId") REFERENCES "landed_costs"("id") ON DELETE CASCADE ON UPDATE NO ACTION`);
        await queryRunner.query(`ALTER TABLE "landed_cost_allocations" ADD CONSTRAINT "FK_431280e22ca75358d0879c15cf8" FOREIGN KEY ("invoiceLineId") REFERENCES "purchase_invoice_lines"("id") ON DELETE RESTRICT ON UPDATE NO ACTION`);
        await queryRunner.query(`ALTER TABLE "landed_cost_allocations" ADD CONSTRAINT "FK_5fdd69c6363a50c8f4a2d42ab97" FOREIGN KEY ("productId") REFERENCES "products"("id") ON DELETE RESTRICT ON UPDATE NO ACTION`);
        await queryRunner.query(`ALTER TABLE "landed_cost_allocations" ADD CONSTRAINT "FK_7048269fb5c0b9766eb5c2a5f8b" FOREIGN KEY ("warehouseId") REFERENCES "warehouses"("id") ON DELETE RESTRICT ON UPDATE NO ACTION`);
        await queryRunner.query(`ALTER TABLE "stock_cost_adjustments" ADD CONSTRAINT "FK_d5005977362e2ed461a05b8c3d2" FOREIGN KEY ("tenantId") REFERENCES "tenants"("id") ON DELETE CASCADE ON UPDATE NO ACTION`);
        await queryRunner.query(`ALTER TABLE "stock_cost_adjustments" ADD CONSTRAINT "FK_f869d3773b4dc86ae78b1e150fb" FOREIGN KEY ("productId") REFERENCES "products"("id") ON DELETE RESTRICT ON UPDATE NO ACTION`);
        await queryRunner.query(`ALTER TABLE "product_serials" ADD CONSTRAINT "FK_a7c3fe482b32b8d2f27eee20654" FOREIGN KEY ("tenantId") REFERENCES "tenants"("id") ON DELETE CASCADE ON UPDATE NO ACTION`);
        await queryRunner.query(`ALTER TABLE "product_serials" ADD CONSTRAINT "FK_0e1f8081e25bc19ddda59fbffac" FOREIGN KEY ("productId") REFERENCES "products"("id") ON DELETE RESTRICT ON UPDATE NO ACTION`);
        await queryRunner.query(`ALTER TABLE "product_serials" ADD CONSTRAINT "FK_723e7b4ee558059098f03ba3464" FOREIGN KEY ("warehouseId") REFERENCES "warehouses"("id") ON DELETE SET NULL ON UPDATE NO ACTION`);
        await queryRunner.query(`ALTER TABLE "serial_events" ADD CONSTRAINT "FK_9473542276927dc40343c9a1431" FOREIGN KEY ("tenantId") REFERENCES "tenants"("id") ON DELETE CASCADE ON UPDATE NO ACTION`);
        await queryRunner.query(`ALTER TABLE "serial_events" ADD CONSTRAINT "FK_8da11de17991d5c17ac0ed26185" FOREIGN KEY ("serialId") REFERENCES "product_serials"("id") ON DELETE CASCADE ON UPDATE NO ACTION`);
    }

    public async down(queryRunner: QueryRunner): Promise<void> {
        await queryRunner.query(`ALTER TABLE "serial_events" DROP CONSTRAINT "FK_8da11de17991d5c17ac0ed26185"`);
        await queryRunner.query(`ALTER TABLE "serial_events" DROP CONSTRAINT "FK_9473542276927dc40343c9a1431"`);
        await queryRunner.query(`ALTER TABLE "product_serials" DROP CONSTRAINT "FK_723e7b4ee558059098f03ba3464"`);
        await queryRunner.query(`ALTER TABLE "product_serials" DROP CONSTRAINT "FK_0e1f8081e25bc19ddda59fbffac"`);
        await queryRunner.query(`ALTER TABLE "product_serials" DROP CONSTRAINT "FK_a7c3fe482b32b8d2f27eee20654"`);
        await queryRunner.query(`ALTER TABLE "stock_cost_adjustments" DROP CONSTRAINT "FK_f869d3773b4dc86ae78b1e150fb"`);
        await queryRunner.query(`ALTER TABLE "stock_cost_adjustments" DROP CONSTRAINT "FK_d5005977362e2ed461a05b8c3d2"`);
        await queryRunner.query(`ALTER TABLE "landed_cost_allocations" DROP CONSTRAINT "FK_7048269fb5c0b9766eb5c2a5f8b"`);
        await queryRunner.query(`ALTER TABLE "landed_cost_allocations" DROP CONSTRAINT "FK_5fdd69c6363a50c8f4a2d42ab97"`);
        await queryRunner.query(`ALTER TABLE "landed_cost_allocations" DROP CONSTRAINT "FK_431280e22ca75358d0879c15cf8"`);
        await queryRunner.query(`ALTER TABLE "landed_cost_allocations" DROP CONSTRAINT "FK_1a1703e9925a83f7b4735bcadbc"`);
        await queryRunner.query(`ALTER TABLE "landed_cost_invoices" DROP CONSTRAINT "FK_1b0279e9d5ac7c4e3fd568ceba8"`);
        await queryRunner.query(`ALTER TABLE "landed_cost_invoices" DROP CONSTRAINT "FK_e3336a83e0ceb3ca2b6bb55a83e"`);
        await queryRunner.query(`ALTER TABLE "landed_cost_charges" DROP CONSTRAINT "FK_cdfaf2db0b7c1c8988563610312"`);
        await queryRunner.query(`ALTER TABLE "landed_cost_charges" DROP CONSTRAINT "FK_ca227a1a52bc5ac16e42dd76892"`);
        await queryRunner.query(`ALTER TABLE "landed_costs" DROP CONSTRAINT "FK_5aacf1fe27a3aee582e06c635ca"`);
        await queryRunner.query(`ALTER TABLE "purchase_return_lines" DROP COLUMN "serials"`);
        await queryRunner.query(`ALTER TABLE "purchase_invoice_lines" DROP COLUMN "serials"`);
        await queryRunner.query(`ALTER TABLE "purchase_invoice_lines" DROP COLUMN "landedUnitCost"`);
        await queryRunner.query(`ALTER TABLE "sales_return_lines" DROP COLUMN "serials"`);
        await queryRunner.query(`ALTER TABLE "sales_invoice_lines" DROP COLUMN "serials"`);
        await queryRunner.query(`ALTER TABLE "products" DROP COLUMN "warrantyMonths"`);
        await queryRunner.query(`ALTER TABLE "products" DROP COLUMN "tracksSerials"`);
        await queryRunner.query(`DROP INDEX "public"."IDX_524364fa0b108da035fd22c5bf"`);
        await queryRunner.query(`DROP INDEX "public"."IDX_54ce99ebd3770a21da7f9fd4de"`);
        await queryRunner.query(`DROP TABLE "serial_events"`);
        await queryRunner.query(`DROP INDEX "public"."IDX_e0c2560ce6e88df1eadb2f5143"`);
        await queryRunner.query(`DROP INDEX "public"."IDX_aad2ef4d0cec57498a23e0f0ea"`);
        await queryRunner.query(`DROP INDEX "public"."IDX_bfdf4ddab325d64fcb6219c28a"`);
        await queryRunner.query(`DROP INDEX "public"."IDX_a7c3fe482b32b8d2f27eee2065"`);
        await queryRunner.query(`DROP TABLE "product_serials"`);
        await queryRunner.query(`DROP INDEX "public"."IDX_3380c327ce1b6231ccd3a164f9"`);
        await queryRunner.query(`DROP INDEX "public"."IDX_bfec9939e7a013403545536159"`);
        await queryRunner.query(`DROP TABLE "stock_cost_adjustments"`);
        await queryRunner.query(`DROP INDEX "public"."IDX_1a1703e9925a83f7b4735bcadb"`);
        await queryRunner.query(`DROP INDEX "public"."IDX_431280e22ca75358d0879c15cf"`);
        await queryRunner.query(`DROP TABLE "landed_cost_allocations"`);
        await queryRunner.query(`DROP INDEX "public"."IDX_7108a295c22a8795f88be25f48"`);
        await queryRunner.query(`DROP INDEX "public"."IDX_1b0279e9d5ac7c4e3fd568ceba"`);
        await queryRunner.query(`DROP TABLE "landed_cost_invoices"`);
        await queryRunner.query(`DROP INDEX "public"."IDX_ca227a1a52bc5ac16e42dd7689"`);
        await queryRunner.query(`DROP INDEX "public"."IDX_81b584fc4091f18e6651efeeeb"`);
        await queryRunner.query(`DROP TABLE "landed_cost_charges"`);
        await queryRunner.query(`DROP INDEX "public"."IDX_8d33e8b4d4ec7a18d37132bd7c"`);
        await queryRunner.query(`DROP INDEX "public"."IDX_6da9d605ab80a1ee279db3bf69"`);
        await queryRunner.query(`DROP INDEX "public"."IDX_5aacf1fe27a3aee582e06c635c"`);
        await queryRunner.query(`DROP TABLE "landed_costs"`);
    }

}
