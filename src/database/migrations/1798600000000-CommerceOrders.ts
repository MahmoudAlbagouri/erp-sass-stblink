import { MigrationInterface, QueryRunner } from "typeorm";

/**
 * المرحلة الثانية (B2B): أوامر البيع بحجز المخزون، وأوامر الشراء والاستلام
 * عليها بفواتير الشراء، وتحويل عرض السعر لأمر بيع.
 *
 * جداول وأعمدة جديدة فقط (كلها اختيارية على الجداول القائمة): لا تغيير لأي
 * مستند قديم ولا لأي رقم.
 */
export class CommerceOrders1798600000000 implements MigrationInterface {
    name = 'CommerceOrders1798600000000'

    public async up(queryRunner: QueryRunner): Promise<void> {
        await queryRunner.query(`CREATE TYPE "public"."sales_orders_status_enum" AS ENUM('draft', 'confirmed', 'completed', 'cancelled')`);
        await queryRunner.query(`CREATE TABLE "sales_orders" ("id" uuid NOT NULL DEFAULT uuid_generate_v4(), "tenantId" uuid NOT NULL, "createdAt" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(), "updatedAt" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(), "deletedAt" TIMESTAMP WITH TIME ZONE, "number" character varying(20), "status" "public"."sales_orders_status_enum" NOT NULL DEFAULT 'draft', "customerId" uuid NOT NULL, "warehouseId" uuid NOT NULL, "orderDate" date NOT NULL, "expectedDate" date, "customerReference" character varying(60), "pricesIncludeTax" boolean NOT NULL DEFAULT true, "subtotal" numeric(15,3) NOT NULL DEFAULT '0', "discountTotal" numeric(15,3) NOT NULL DEFAULT '0', "taxTotal" numeric(15,3) NOT NULL DEFAULT '0', "total" numeric(15,3) NOT NULL DEFAULT '0', "note" character varying(500), "quoteId" uuid, "createdById" uuid, "confirmedAt" TIMESTAMP WITH TIME ZONE, "confirmedById" uuid, "completedAt" TIMESTAMP WITH TIME ZONE, "cancelReason" character varying(30), "cancelNote" character varying(300), "cancelledAt" TIMESTAMP WITH TIME ZONE, "cancelledById" uuid, "closeReason" character varying(30), "closeNote" character varying(300), "closedById" uuid, CONSTRAINT "PK_5328297e067ca929fbe7cf989dd" PRIMARY KEY ("id"))`);
        await queryRunner.query(`CREATE INDEX "IDX_3db73b0047aeef4c291e1d7e76" ON "sales_orders" ("tenantId") `);
        await queryRunner.query(`CREATE INDEX "IDX_5bda7fa1317671fef571acaddb" ON "sales_orders" ("tenantId", "status", "orderDate") `);
        await queryRunner.query(`CREATE INDEX "IDX_0fbfebb6e5201782aeb953b95c" ON "sales_orders" ("tenantId", "customerId") `);
        await queryRunner.query(`CREATE UNIQUE INDEX "IDX_6433c8bb49f0222adea080ccd0" ON "sales_orders" ("tenantId", "number") WHERE "number" IS NOT NULL`);
        await queryRunner.query(`CREATE TABLE "sales_order_lines" ("id" uuid NOT NULL DEFAULT uuid_generate_v4(), "tenantId" uuid NOT NULL, "orderId" uuid NOT NULL, "sortOrder" integer NOT NULL DEFAULT '0', "productId" uuid NOT NULL, "productName" character varying NOT NULL, "sku" character varying(60) NOT NULL, "isStocked" boolean NOT NULL DEFAULT true, "unitId" uuid NOT NULL, "unitName" character varying(60) NOT NULL, "factor" numeric(12,4) NOT NULL DEFAULT '1', "quantity" numeric(14,4) NOT NULL, "unitPrice" numeric(14,4) NOT NULL, "discount" numeric(15,3) NOT NULL DEFAULT '0', "taxRate" numeric(5,2) NOT NULL DEFAULT '0', "subtotal" numeric(15,3) NOT NULL DEFAULT '0', "taxAmount" numeric(15,3) NOT NULL DEFAULT '0', "total" numeric(15,3) NOT NULL DEFAULT '0', "baseQuantity" numeric(14,4) NOT NULL, "invoicedQuantity" numeric(14,4) NOT NULL DEFAULT '0', CONSTRAINT "PK_91a9fd0ffdb8572374cf89df4da" PRIMARY KEY ("id"))`);
        await queryRunner.query(`CREATE INDEX "IDX_144b49f75beb487e992723a63c" ON "sales_order_lines" ("tenantId", "productId") `);
        await queryRunner.query(`CREATE INDEX "IDX_9433c7f9b5e285772b5a3b6dba" ON "sales_order_lines" ("orderId") `);
        await queryRunner.query(`CREATE TYPE "public"."purchase_orders_status_enum" AS ENUM('draft', 'approved', 'closed', 'cancelled')`);
        await queryRunner.query(`CREATE TABLE "purchase_orders" ("id" uuid NOT NULL DEFAULT uuid_generate_v4(), "tenantId" uuid NOT NULL, "createdAt" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(), "updatedAt" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(), "deletedAt" TIMESTAMP WITH TIME ZONE, "number" character varying(20), "status" "public"."purchase_orders_status_enum" NOT NULL DEFAULT 'draft', "supplierId" uuid NOT NULL, "warehouseId" uuid NOT NULL, "orderDate" date NOT NULL, "expectedDate" date, "pricesIncludeTax" boolean NOT NULL DEFAULT false, "subtotal" numeric(15,3) NOT NULL DEFAULT '0', "discountTotal" numeric(15,3) NOT NULL DEFAULT '0', "taxTotal" numeric(15,3) NOT NULL DEFAULT '0', "total" numeric(15,3) NOT NULL DEFAULT '0', "note" character varying(500), "createdById" uuid, "approvedAt" TIMESTAMP WITH TIME ZONE, "approvedById" uuid, "closedAt" TIMESTAMP WITH TIME ZONE, "cancelReason" character varying(30), "cancelNote" character varying(300), "cancelledAt" TIMESTAMP WITH TIME ZONE, "cancelledById" uuid, "closeReason" character varying(30), "closeNote" character varying(300), "closedById" uuid, CONSTRAINT "PK_05148947415204a897e8beb2553" PRIMARY KEY ("id"))`);
        await queryRunner.query(`CREATE INDEX "IDX_299ed1b81cad44317acbf02bab" ON "purchase_orders" ("tenantId") `);
        await queryRunner.query(`CREATE INDEX "IDX_21dd370ddc5607b6930d5b38db" ON "purchase_orders" ("tenantId", "status", "orderDate") `);
        await queryRunner.query(`CREATE INDEX "IDX_6bca2a868718a9857852427f68" ON "purchase_orders" ("tenantId", "supplierId") `);
        await queryRunner.query(`CREATE UNIQUE INDEX "IDX_c502364f82a180305a9be4a8b4" ON "purchase_orders" ("tenantId", "number") WHERE "number" IS NOT NULL`);
        await queryRunner.query(`CREATE TABLE "purchase_order_lines" ("id" uuid NOT NULL DEFAULT uuid_generate_v4(), "tenantId" uuid NOT NULL, "orderId" uuid NOT NULL, "sortOrder" integer NOT NULL DEFAULT '0', "productId" uuid NOT NULL, "unitId" uuid NOT NULL, "factor" numeric(12,4) NOT NULL DEFAULT '1', "quantity" numeric(14,4) NOT NULL, "unitPrice" numeric(14,4) NOT NULL, "discount" numeric(15,3) NOT NULL DEFAULT '0', "taxRateId" uuid, "taxRate" numeric(5,2) NOT NULL DEFAULT '0', "subtotal" numeric(15,3) NOT NULL DEFAULT '0', "taxAmount" numeric(15,3) NOT NULL DEFAULT '0', "total" numeric(15,3) NOT NULL DEFAULT '0', "baseQuantity" numeric(14,4) NOT NULL, "receivedQuantity" numeric(14,4) NOT NULL DEFAULT '0', CONSTRAINT "PK_34a2082d2abb10c5d8713bc19b8" PRIMARY KEY ("id"))`);
        await queryRunner.query(`CREATE INDEX "IDX_bdf66d7b044a54be8bb9e1cdd6" ON "purchase_order_lines" ("tenantId", "productId") `);
        await queryRunner.query(`CREATE INDEX "IDX_05209d4e9633b8725cdc1b1097" ON "purchase_order_lines" ("orderId") `);
        await queryRunner.query(`ALTER TABLE "sales_invoices" ADD "salesOrderId" uuid`);
        await queryRunner.query(`ALTER TABLE "sales_invoice_lines" ADD "salesOrderLineId" uuid`);
        await queryRunner.query(`ALTER TABLE "sales_quotes" ADD "convertedOrderId" uuid`);
        await queryRunner.query(`ALTER TABLE "purchase_invoices" ADD "purchaseOrderId" uuid`);
        await queryRunner.query(`ALTER TABLE "purchase_invoice_lines" ADD "purchaseOrderLineId" uuid`);
        await queryRunner.query(`CREATE INDEX "IDX_e6b8b386c13e618212099be436" ON "sales_invoices" ("salesOrderId") `);
        await queryRunner.query(`CREATE INDEX "IDX_b79b09141a6c75bfc97355ad43" ON "purchase_invoices" ("purchaseOrderId") `);
        await queryRunner.query(`ALTER TABLE "sales_orders" ADD CONSTRAINT "FK_3db73b0047aeef4c291e1d7e762" FOREIGN KEY ("tenantId") REFERENCES "tenants"("id") ON DELETE CASCADE ON UPDATE NO ACTION`);
        await queryRunner.query(`ALTER TABLE "sales_orders" ADD CONSTRAINT "FK_9978ca165b4c0f27571f3d1d924" FOREIGN KEY ("customerId") REFERENCES "customers"("id") ON DELETE RESTRICT ON UPDATE NO ACTION`);
        await queryRunner.query(`ALTER TABLE "sales_orders" ADD CONSTRAINT "FK_af0493fedf0df7b40f38ec0ec6b" FOREIGN KEY ("warehouseId") REFERENCES "warehouses"("id") ON DELETE RESTRICT ON UPDATE NO ACTION`);
        await queryRunner.query(`ALTER TABLE "sales_order_lines" ADD CONSTRAINT "FK_9433c7f9b5e285772b5a3b6dbab" FOREIGN KEY ("orderId") REFERENCES "sales_orders"("id") ON DELETE CASCADE ON UPDATE NO ACTION`);
        await queryRunner.query(`ALTER TABLE "sales_order_lines" ADD CONSTRAINT "FK_45f26c0adba749544cd43c56ff0" FOREIGN KEY ("productId") REFERENCES "products"("id") ON DELETE RESTRICT ON UPDATE NO ACTION`);
        await queryRunner.query(`ALTER TABLE "sales_order_lines" ADD CONSTRAINT "FK_5e367e1e561d2b6668fdf6bea06" FOREIGN KEY ("unitId") REFERENCES "units"("id") ON DELETE RESTRICT ON UPDATE NO ACTION`);
        await queryRunner.query(`ALTER TABLE "purchase_orders" ADD CONSTRAINT "FK_299ed1b81cad44317acbf02bab9" FOREIGN KEY ("tenantId") REFERENCES "tenants"("id") ON DELETE CASCADE ON UPDATE NO ACTION`);
        await queryRunner.query(`ALTER TABLE "purchase_orders" ADD CONSTRAINT "FK_0c3ff892a9f2ed16f59d31cccae" FOREIGN KEY ("supplierId") REFERENCES "suppliers"("id") ON DELETE RESTRICT ON UPDATE NO ACTION`);
        await queryRunner.query(`ALTER TABLE "purchase_orders" ADD CONSTRAINT "FK_f52c798da22c916be5a9e7ac152" FOREIGN KEY ("warehouseId") REFERENCES "warehouses"("id") ON DELETE RESTRICT ON UPDATE NO ACTION`);
        await queryRunner.query(`ALTER TABLE "purchase_order_lines" ADD CONSTRAINT "FK_05209d4e9633b8725cdc1b1097e" FOREIGN KEY ("orderId") REFERENCES "purchase_orders"("id") ON DELETE CASCADE ON UPDATE NO ACTION`);
        await queryRunner.query(`ALTER TABLE "purchase_order_lines" ADD CONSTRAINT "FK_d96db03df749514dd9b5f36ad2b" FOREIGN KEY ("productId") REFERENCES "products"("id") ON DELETE RESTRICT ON UPDATE NO ACTION`);
        await queryRunner.query(`ALTER TABLE "purchase_order_lines" ADD CONSTRAINT "FK_90e45256d8e7a24fcbad8ad2d46" FOREIGN KEY ("unitId") REFERENCES "units"("id") ON DELETE RESTRICT ON UPDATE NO ACTION`);
    }

    public async down(queryRunner: QueryRunner): Promise<void> {
        await queryRunner.query(`ALTER TABLE "purchase_order_lines" DROP CONSTRAINT "FK_90e45256d8e7a24fcbad8ad2d46"`);
        await queryRunner.query(`ALTER TABLE "purchase_order_lines" DROP CONSTRAINT "FK_d96db03df749514dd9b5f36ad2b"`);
        await queryRunner.query(`ALTER TABLE "purchase_order_lines" DROP CONSTRAINT "FK_05209d4e9633b8725cdc1b1097e"`);
        await queryRunner.query(`ALTER TABLE "purchase_orders" DROP CONSTRAINT "FK_f52c798da22c916be5a9e7ac152"`);
        await queryRunner.query(`ALTER TABLE "purchase_orders" DROP CONSTRAINT "FK_0c3ff892a9f2ed16f59d31cccae"`);
        await queryRunner.query(`ALTER TABLE "purchase_orders" DROP CONSTRAINT "FK_299ed1b81cad44317acbf02bab9"`);
        await queryRunner.query(`ALTER TABLE "sales_order_lines" DROP CONSTRAINT "FK_5e367e1e561d2b6668fdf6bea06"`);
        await queryRunner.query(`ALTER TABLE "sales_order_lines" DROP CONSTRAINT "FK_45f26c0adba749544cd43c56ff0"`);
        await queryRunner.query(`ALTER TABLE "sales_order_lines" DROP CONSTRAINT "FK_9433c7f9b5e285772b5a3b6dbab"`);
        await queryRunner.query(`ALTER TABLE "sales_orders" DROP CONSTRAINT "FK_af0493fedf0df7b40f38ec0ec6b"`);
        await queryRunner.query(`ALTER TABLE "sales_orders" DROP CONSTRAINT "FK_9978ca165b4c0f27571f3d1d924"`);
        await queryRunner.query(`ALTER TABLE "sales_orders" DROP CONSTRAINT "FK_3db73b0047aeef4c291e1d7e762"`);
        await queryRunner.query(`DROP INDEX "public"."IDX_b79b09141a6c75bfc97355ad43"`);
        await queryRunner.query(`DROP INDEX "public"."IDX_e6b8b386c13e618212099be436"`);
        await queryRunner.query(`ALTER TABLE "purchase_invoice_lines" DROP COLUMN "purchaseOrderLineId"`);
        await queryRunner.query(`ALTER TABLE "purchase_invoices" DROP COLUMN "purchaseOrderId"`);
        await queryRunner.query(`ALTER TABLE "sales_quotes" DROP COLUMN "convertedOrderId"`);
        await queryRunner.query(`ALTER TABLE "sales_invoice_lines" DROP COLUMN "salesOrderLineId"`);
        await queryRunner.query(`ALTER TABLE "sales_invoices" DROP COLUMN "salesOrderId"`);
        await queryRunner.query(`DROP INDEX "public"."IDX_05209d4e9633b8725cdc1b1097"`);
        await queryRunner.query(`DROP INDEX "public"."IDX_bdf66d7b044a54be8bb9e1cdd6"`);
        await queryRunner.query(`DROP TABLE "purchase_order_lines"`);
        await queryRunner.query(`DROP INDEX "public"."IDX_c502364f82a180305a9be4a8b4"`);
        await queryRunner.query(`DROP INDEX "public"."IDX_6bca2a868718a9857852427f68"`);
        await queryRunner.query(`DROP INDEX "public"."IDX_21dd370ddc5607b6930d5b38db"`);
        await queryRunner.query(`DROP INDEX "public"."IDX_299ed1b81cad44317acbf02bab"`);
        await queryRunner.query(`DROP TABLE "purchase_orders"`);
        await queryRunner.query(`DROP TYPE "public"."purchase_orders_status_enum"`);
        await queryRunner.query(`DROP INDEX "public"."IDX_9433c7f9b5e285772b5a3b6dba"`);
        await queryRunner.query(`DROP INDEX "public"."IDX_144b49f75beb487e992723a63c"`);
        await queryRunner.query(`DROP TABLE "sales_order_lines"`);
        await queryRunner.query(`DROP INDEX "public"."IDX_6433c8bb49f0222adea080ccd0"`);
        await queryRunner.query(`DROP INDEX "public"."IDX_0fbfebb6e5201782aeb953b95c"`);
        await queryRunner.query(`DROP INDEX "public"."IDX_5bda7fa1317671fef571acaddb"`);
        await queryRunner.query(`DROP INDEX "public"."IDX_3db73b0047aeef4c291e1d7e76"`);
        await queryRunner.query(`DROP TABLE "sales_orders"`);
        await queryRunner.query(`DROP TYPE "public"."sales_orders_status_enum"`);
    }

}
