import { MigrationInterface, QueryRunner } from "typeorm";

/**
 * المرحلة 3 (التجزئة): خصائص الأصناف وقيمها، عائلات المتغيرات (كل متغير صنف
 * كامل: products.familyId + variantKey + product_variant_values)، وقوائم
 * الأسعار بشرائح الكمية (price_lists / price_list_items) مربوطة بالعميل،
 * ومسجّلة على مستندات البيع (priceListId). إضافات فقط: لا يتغير شيء موجود.
 */

export class RetailCatalog1798700000000 implements MigrationInterface {
    name = 'RetailCatalog1798700000000'

    public async up(queryRunner: QueryRunner): Promise<void> {
        await queryRunner.query(`CREATE TABLE "product_attributes" ("id" uuid NOT NULL DEFAULT uuid_generate_v4(), "tenantId" uuid NOT NULL, "createdAt" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(), "updatedAt" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(), "deletedAt" TIMESTAMP WITH TIME ZONE, "name" character varying(60) NOT NULL, "sortOrder" integer NOT NULL DEFAULT '0', CONSTRAINT "PK_4fa18fc5c893cb9894fc40ca921" PRIMARY KEY ("id"))`);
        await queryRunner.query(`CREATE INDEX "IDX_f9b64413b72163c70c027444b5" ON "product_attributes" ("tenantId") `);
        await queryRunner.query(`CREATE UNIQUE INDEX "IDX_2f30ed5c1c601367121a474ab7" ON "product_attributes" ("tenantId", "name") WHERE "deletedAt" IS NULL`);
        await queryRunner.query(`CREATE TABLE "product_attribute_values" ("id" uuid NOT NULL DEFAULT uuid_generate_v4(), "tenantId" uuid NOT NULL, "attributeId" uuid NOT NULL, "value" character varying(60) NOT NULL, "code" character varying(12), "sortOrder" integer NOT NULL DEFAULT '0', CONSTRAINT "PK_b124baf1272037deac1c21cffe1" PRIMARY KEY ("id"))`);
        await queryRunner.query(`CREATE UNIQUE INDEX "IDX_d4f86dff51206f98d8116d14c5" ON "product_attribute_values" ("attributeId", "value") `);
        await queryRunner.query(`CREATE TABLE "product_families" ("id" uuid NOT NULL DEFAULT uuid_generate_v4(), "tenantId" uuid NOT NULL, "createdAt" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(), "updatedAt" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(), "deletedAt" TIMESTAMP WITH TIME ZONE, "name" character varying(200) NOT NULL, "skuBase" character varying(30) NOT NULL, "attributeIds" uuid array NOT NULL, CONSTRAINT "PK_75f2c625b29b72a3fa025af057b" PRIMARY KEY ("id"))`);
        await queryRunner.query(`CREATE INDEX "IDX_b7de5f3d2bd74e1a40d2b36d3c" ON "product_families" ("tenantId") `);
        await queryRunner.query(`CREATE INDEX "IDX_a42de22063810a7f5a72c8834e" ON "product_families" ("tenantId", "name") `);
        await queryRunner.query(`CREATE TABLE "product_variant_values" ("id" uuid NOT NULL DEFAULT uuid_generate_v4(), "tenantId" uuid NOT NULL, "productId" uuid NOT NULL, "attributeId" uuid NOT NULL, "valueId" uuid NOT NULL, CONSTRAINT "PK_0985fc3dd1c18b70f0edff039f6" PRIMARY KEY ("id"))`);
        await queryRunner.query(`CREATE INDEX "IDX_3337bc8162461f5d3f203ffd31" ON "product_variant_values" ("valueId") `);
        await queryRunner.query(`CREATE UNIQUE INDEX "IDX_fb9c82469f9b4739308863f726" ON "product_variant_values" ("productId", "attributeId") `);
        await queryRunner.query(`CREATE TABLE "price_lists" ("id" uuid NOT NULL DEFAULT uuid_generate_v4(), "tenantId" uuid NOT NULL, "createdAt" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(), "updatedAt" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(), "deletedAt" TIMESTAMP WITH TIME ZONE, "name" character varying(100) NOT NULL, "adjustmentPercent" numeric(7,3), "validFrom" date, "validTo" date, "isActive" boolean NOT NULL DEFAULT true, "note" character varying(500), CONSTRAINT "PK_fd66ee20b065696da25c97fa45a" PRIMARY KEY ("id"))`);
        await queryRunner.query(`CREATE INDEX "IDX_02d8838ac5cd6133a7fff466f4" ON "price_lists" ("tenantId") `);
        await queryRunner.query(`CREATE UNIQUE INDEX "IDX_26e3ac1e91f51100d26dc81d5a" ON "price_lists" ("tenantId", "name") WHERE "deletedAt" IS NULL`);
        await queryRunner.query(`CREATE TABLE "price_list_items" ("id" uuid NOT NULL DEFAULT uuid_generate_v4(), "tenantId" uuid NOT NULL, "priceListId" uuid NOT NULL, "productId" uuid NOT NULL, "unitId" uuid NOT NULL, "minQuantity" numeric(14,4) NOT NULL DEFAULT '1', "price" numeric(13,3) NOT NULL, CONSTRAINT "PK_cdb44449658589feac39de86695" PRIMARY KEY ("id"))`);
        await queryRunner.query(`CREATE INDEX "IDX_f4460b6ee8677a87247e107e2b" ON "price_list_items" ("productId") `);
        await queryRunner.query(`CREATE UNIQUE INDEX "IDX_bc1eedb80de0599fbd23d5f315" ON "price_list_items" ("priceListId", "productId", "unitId", "minQuantity") `);
        await queryRunner.query(`ALTER TABLE "products" ADD "familyId" uuid`);
        await queryRunner.query(`ALTER TABLE "products" ADD "variantKey" character varying(400)`);
        await queryRunner.query(`ALTER TABLE "customers" ADD "priceListId" uuid`);
        await queryRunner.query(`ALTER TABLE "sales_invoices" ADD "priceListId" uuid`);
        await queryRunner.query(`ALTER TABLE "sales_quotes" ADD "priceListId" uuid`);
        await queryRunner.query(`ALTER TABLE "sales_orders" ADD "priceListId" uuid`);
        await queryRunner.query(`CREATE UNIQUE INDEX "IDX_8f59ee6283a37597c89eeb5c26" ON "products" ("familyId", "variantKey") WHERE "deletedAt" IS NULL AND "familyId" IS NOT NULL`);
        await queryRunner.query(`ALTER TABLE "product_attributes" ADD CONSTRAINT "FK_f9b64413b72163c70c027444b51" FOREIGN KEY ("tenantId") REFERENCES "tenants"("id") ON DELETE CASCADE ON UPDATE NO ACTION`);
        await queryRunner.query(`ALTER TABLE "product_attribute_values" ADD CONSTRAINT "FK_155f225a411a7955058946be337" FOREIGN KEY ("attributeId") REFERENCES "product_attributes"("id") ON DELETE CASCADE ON UPDATE NO ACTION`);
        await queryRunner.query(`ALTER TABLE "product_families" ADD CONSTRAINT "FK_b7de5f3d2bd74e1a40d2b36d3c7" FOREIGN KEY ("tenantId") REFERENCES "tenants"("id") ON DELETE CASCADE ON UPDATE NO ACTION`);
        await queryRunner.query(`ALTER TABLE "product_variant_values" ADD CONSTRAINT "FK_abcaf2b3103bca604e3c165c827" FOREIGN KEY ("productId") REFERENCES "products"("id") ON DELETE CASCADE ON UPDATE NO ACTION`);
        await queryRunner.query(`ALTER TABLE "product_variant_values" ADD CONSTRAINT "FK_ee9431ac9f42d639e85c70b3885" FOREIGN KEY ("attributeId") REFERENCES "product_attributes"("id") ON DELETE RESTRICT ON UPDATE NO ACTION`);
        await queryRunner.query(`ALTER TABLE "product_variant_values" ADD CONSTRAINT "FK_3337bc8162461f5d3f203ffd314" FOREIGN KEY ("valueId") REFERENCES "product_attribute_values"("id") ON DELETE RESTRICT ON UPDATE NO ACTION`);
        await queryRunner.query(`ALTER TABLE "products" ADD CONSTRAINT "FK_456fa32e57822edf6d7631ff50d" FOREIGN KEY ("familyId") REFERENCES "product_families"("id") ON DELETE SET NULL ON UPDATE NO ACTION`);
        await queryRunner.query(`ALTER TABLE "price_lists" ADD CONSTRAINT "FK_02d8838ac5cd6133a7fff466f43" FOREIGN KEY ("tenantId") REFERENCES "tenants"("id") ON DELETE CASCADE ON UPDATE NO ACTION`);
        await queryRunner.query(`ALTER TABLE "price_list_items" ADD CONSTRAINT "FK_97f080960141255e54eecb9bdbd" FOREIGN KEY ("priceListId") REFERENCES "price_lists"("id") ON DELETE CASCADE ON UPDATE NO ACTION`);
        await queryRunner.query(`ALTER TABLE "price_list_items" ADD CONSTRAINT "FK_f4460b6ee8677a87247e107e2b7" FOREIGN KEY ("productId") REFERENCES "products"("id") ON DELETE CASCADE ON UPDATE NO ACTION`);
        await queryRunner.query(`ALTER TABLE "price_list_items" ADD CONSTRAINT "FK_2600145fd1a927c3349635c89a1" FOREIGN KEY ("unitId") REFERENCES "units"("id") ON DELETE RESTRICT ON UPDATE NO ACTION`);
        await queryRunner.query(`ALTER TABLE "customers" ADD CONSTRAINT "FK_73ebdf90f8ae51734cddc69aec7" FOREIGN KEY ("priceListId") REFERENCES "price_lists"("id") ON DELETE SET NULL ON UPDATE NO ACTION`);
    }

    public async down(queryRunner: QueryRunner): Promise<void> {
        await queryRunner.query(`ALTER TABLE "customers" DROP CONSTRAINT "FK_73ebdf90f8ae51734cddc69aec7"`);
        await queryRunner.query(`ALTER TABLE "price_list_items" DROP CONSTRAINT "FK_2600145fd1a927c3349635c89a1"`);
        await queryRunner.query(`ALTER TABLE "price_list_items" DROP CONSTRAINT "FK_f4460b6ee8677a87247e107e2b7"`);
        await queryRunner.query(`ALTER TABLE "price_list_items" DROP CONSTRAINT "FK_97f080960141255e54eecb9bdbd"`);
        await queryRunner.query(`ALTER TABLE "price_lists" DROP CONSTRAINT "FK_02d8838ac5cd6133a7fff466f43"`);
        await queryRunner.query(`ALTER TABLE "products" DROP CONSTRAINT "FK_456fa32e57822edf6d7631ff50d"`);
        await queryRunner.query(`ALTER TABLE "product_variant_values" DROP CONSTRAINT "FK_3337bc8162461f5d3f203ffd314"`);
        await queryRunner.query(`ALTER TABLE "product_variant_values" DROP CONSTRAINT "FK_ee9431ac9f42d639e85c70b3885"`);
        await queryRunner.query(`ALTER TABLE "product_variant_values" DROP CONSTRAINT "FK_abcaf2b3103bca604e3c165c827"`);
        await queryRunner.query(`ALTER TABLE "product_families" DROP CONSTRAINT "FK_b7de5f3d2bd74e1a40d2b36d3c7"`);
        await queryRunner.query(`ALTER TABLE "product_attribute_values" DROP CONSTRAINT "FK_155f225a411a7955058946be337"`);
        await queryRunner.query(`ALTER TABLE "product_attributes" DROP CONSTRAINT "FK_f9b64413b72163c70c027444b51"`);
        await queryRunner.query(`DROP INDEX "public"."IDX_8f59ee6283a37597c89eeb5c26"`);
        await queryRunner.query(`ALTER TABLE "sales_orders" DROP COLUMN "priceListId"`);
        await queryRunner.query(`ALTER TABLE "sales_quotes" DROP COLUMN "priceListId"`);
        await queryRunner.query(`ALTER TABLE "sales_invoices" DROP COLUMN "priceListId"`);
        await queryRunner.query(`ALTER TABLE "customers" DROP COLUMN "priceListId"`);
        await queryRunner.query(`ALTER TABLE "products" DROP COLUMN "variantKey"`);
        await queryRunner.query(`ALTER TABLE "products" DROP COLUMN "familyId"`);
        await queryRunner.query(`DROP INDEX "public"."IDX_bc1eedb80de0599fbd23d5f315"`);
        await queryRunner.query(`DROP INDEX "public"."IDX_f4460b6ee8677a87247e107e2b"`);
        await queryRunner.query(`DROP TABLE "price_list_items"`);
        await queryRunner.query(`DROP INDEX "public"."IDX_26e3ac1e91f51100d26dc81d5a"`);
        await queryRunner.query(`DROP INDEX "public"."IDX_02d8838ac5cd6133a7fff466f4"`);
        await queryRunner.query(`DROP TABLE "price_lists"`);
        await queryRunner.query(`DROP INDEX "public"."IDX_fb9c82469f9b4739308863f726"`);
        await queryRunner.query(`DROP INDEX "public"."IDX_3337bc8162461f5d3f203ffd31"`);
        await queryRunner.query(`DROP TABLE "product_variant_values"`);
        await queryRunner.query(`DROP INDEX "public"."IDX_a42de22063810a7f5a72c8834e"`);
        await queryRunner.query(`DROP INDEX "public"."IDX_b7de5f3d2bd74e1a40d2b36d3c"`);
        await queryRunner.query(`DROP TABLE "product_families"`);
        await queryRunner.query(`DROP INDEX "public"."IDX_d4f86dff51206f98d8116d14c5"`);
        await queryRunner.query(`DROP TABLE "product_attribute_values"`);
        await queryRunner.query(`DROP INDEX "public"."IDX_2f30ed5c1c601367121a474ab7"`);
        await queryRunner.query(`DROP INDEX "public"."IDX_f9b64413b72163c70c027444b5"`);
        await queryRunner.query(`DROP TABLE "product_attributes"`);
    }

}
