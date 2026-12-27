import { MigrationInterface, QueryRunner } from "typeorm";

/**
 * المرحلة 4 (الشحن): رابط تتبع العميل وكود التسليم وطريقة إثباته على
 * الأوردر، والموعد المتفق عليه ووقت المنطقة منسوخاً (المخطط مقابل الفعلي)،
 * وإعدادات التوصيل (كود إلزامي + ربط واتساب)، وسجل رسائل العميل، وكشوف شركات
 * الشحن المستوردة. إضافات فقط؛ الأوردرات القديمة تأخذ رابطها عند أول طلب.
 */

export class DeliveryTracking1798800000000 implements MigrationInterface {
    name = 'DeliveryTracking1798800000000'

    public async up(queryRunner: QueryRunner): Promise<void> {
        await queryRunner.query(`CREATE TABLE "delivery_settings" ("tenantId" uuid NOT NULL, "requireDeliveryCode" boolean NOT NULL DEFAULT false, "whatsappEnabled" boolean NOT NULL DEFAULT false, "whatsappPhoneNumberId" character varying(40), "whatsappToken" text, "whatsappLanguage" character varying(10) NOT NULL DEFAULT 'ar', "whatsappTemplates" jsonb NOT NULL DEFAULT '{}', "updatedAt" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(), CONSTRAINT "PK_529e1c70b102400222fb4ba4a21" PRIMARY KEY ("tenantId"))`);
        await queryRunner.query(`CREATE TABLE "delivery_notifications" ("id" uuid NOT NULL DEFAULT uuid_generate_v4(), "tenantId" uuid NOT NULL, "orderId" uuid, "event" character varying(20) NOT NULL, "channel" character varying(20) NOT NULL DEFAULT 'whatsapp', "phone" character varying(30) NOT NULL, "status" character varying(10) NOT NULL, "providerMessageId" character varying(120), "error" character varying(500), "createdAt" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(), CONSTRAINT "PK_9be4289de360ef2f4ddff05e156" PRIMARY KEY ("id"))`);
        await queryRunner.query(`CREATE UNIQUE INDEX "IDX_6e2363f38082dd1d078a0d8b01" ON "delivery_notifications" ("orderId", "event") WHERE "orderId" IS NOT NULL AND "status" = 'sent'`);
        await queryRunner.query(`CREATE INDEX "IDX_c3902a36eada6e13fad7ec2b9d" ON "delivery_notifications" ("tenantId", "orderId") `);
        await queryRunner.query(`CREATE TABLE "delivery_statement_imports" ("id" uuid NOT NULL DEFAULT uuid_generate_v4(), "tenantId" uuid NOT NULL, "agentId" uuid NOT NULL, "fileName" character varying(200), "rowsCount" integer NOT NULL DEFAULT '0', "matchedCount" integer NOT NULL DEFAULT '0', "unmatchedCount" integer NOT NULL DEFAULT '0', "appliedCount" integer NOT NULL DEFAULT '0', "collectedTotal" numeric(15,3) NOT NULL DEFAULT '0', "expectedCollected" numeric(15,3) NOT NULL DEFAULT '0', "feesTotal" numeric(15,3) NOT NULL DEFAULT '0', "rows" jsonb NOT NULL DEFAULT '[]', "createdById" uuid, "createdAt" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(), CONSTRAINT "PK_3bc589e492ecd535a8ab2fe645f" PRIMARY KEY ("id"))`);
        await queryRunner.query(`CREATE INDEX "IDX_23a91f47f44f11838662808042" ON "delivery_statement_imports" ("tenantId", "agentId") `);
        await queryRunner.query(`ALTER TABLE "delivery_orders" ADD "trackingToken" character varying(32)`);
        await queryRunner.query(`ALTER TABLE "delivery_orders" ADD "deliveryCode" character varying(6)`);
        await queryRunner.query(`ALTER TABLE "delivery_orders" ADD "codeAttempts" integer NOT NULL DEFAULT '0'`);
        await queryRunner.query(`ALTER TABLE "delivery_orders" ADD "proof" character varying(20)`);
        await queryRunner.query(`ALTER TABLE "delivery_orders" ADD "deliveredById" uuid`);
        await queryRunner.query(`ALTER TABLE "delivery_orders" ADD "promisedAt" TIMESTAMP WITH TIME ZONE`);
        await queryRunner.query(`ALTER TABLE "delivery_orders" ADD "expectedMinutes" integer`);
        await queryRunner.query(`CREATE UNIQUE INDEX "IDX_7885c4b0e5a0c77a143bedea57" ON "delivery_orders" ("trackingToken") WHERE "trackingToken" IS NOT NULL`);
        // الأوردرات المفتوحة وحدها تأخذ وقت منطقتها الحالي (وعدها ما زال قائماً)؛
        // المنتهية تبقى بلا "مخطط" بدل نسخ وقت لم يكن وقتها
        await queryRunner.query(`UPDATE "delivery_orders" o SET "expectedMinutes" = z."estimatedMinutes" FROM "delivery_zones" z WHERE z."id" = o."zoneId" AND o."status" IN ('new', 'assigned', 'out_for_delivery')`);
        await queryRunner.query(`ALTER TABLE "delivery_settings" ADD CONSTRAINT "FK_529e1c70b102400222fb4ba4a21" FOREIGN KEY ("tenantId") REFERENCES "tenants"("id") ON DELETE CASCADE ON UPDATE NO ACTION`);
        await queryRunner.query(`ALTER TABLE "delivery_notifications" ADD CONSTRAINT "FK_04f0c23aa20ebf9290907dbfc91" FOREIGN KEY ("tenantId") REFERENCES "tenants"("id") ON DELETE CASCADE ON UPDATE NO ACTION`);
        await queryRunner.query(`ALTER TABLE "delivery_notifications" ADD CONSTRAINT "FK_8da4c09fb319c9b450446af5515" FOREIGN KEY ("orderId") REFERENCES "delivery_orders"("id") ON DELETE CASCADE ON UPDATE NO ACTION`);
        await queryRunner.query(`ALTER TABLE "delivery_statement_imports" ADD CONSTRAINT "FK_24affe3bec32d5f90d1c27cffd3" FOREIGN KEY ("tenantId") REFERENCES "tenants"("id") ON DELETE CASCADE ON UPDATE NO ACTION`);
        await queryRunner.query(`ALTER TABLE "delivery_statement_imports" ADD CONSTRAINT "FK_30c544b141a8b5f86d3076ecb05" FOREIGN KEY ("agentId") REFERENCES "delivery_agents"("id") ON DELETE RESTRICT ON UPDATE NO ACTION`);
    }

    public async down(queryRunner: QueryRunner): Promise<void> {
        await queryRunner.query(`ALTER TABLE "delivery_statement_imports" DROP CONSTRAINT "FK_30c544b141a8b5f86d3076ecb05"`);
        await queryRunner.query(`ALTER TABLE "delivery_statement_imports" DROP CONSTRAINT "FK_24affe3bec32d5f90d1c27cffd3"`);
        await queryRunner.query(`ALTER TABLE "delivery_notifications" DROP CONSTRAINT "FK_8da4c09fb319c9b450446af5515"`);
        await queryRunner.query(`ALTER TABLE "delivery_notifications" DROP CONSTRAINT "FK_04f0c23aa20ebf9290907dbfc91"`);
        await queryRunner.query(`ALTER TABLE "delivery_settings" DROP CONSTRAINT "FK_529e1c70b102400222fb4ba4a21"`);
        await queryRunner.query(`DROP INDEX "public"."IDX_7885c4b0e5a0c77a143bedea57"`);
        await queryRunner.query(`ALTER TABLE "delivery_orders" DROP COLUMN "expectedMinutes"`);
        await queryRunner.query(`ALTER TABLE "delivery_orders" DROP COLUMN "promisedAt"`);
        await queryRunner.query(`ALTER TABLE "delivery_orders" DROP COLUMN "deliveredById"`);
        await queryRunner.query(`ALTER TABLE "delivery_orders" DROP COLUMN "proof"`);
        await queryRunner.query(`ALTER TABLE "delivery_orders" DROP COLUMN "codeAttempts"`);
        await queryRunner.query(`ALTER TABLE "delivery_orders" DROP COLUMN "deliveryCode"`);
        await queryRunner.query(`ALTER TABLE "delivery_orders" DROP COLUMN "trackingToken"`);
        await queryRunner.query(`DROP INDEX "public"."IDX_23a91f47f44f11838662808042"`);
        await queryRunner.query(`DROP TABLE "delivery_statement_imports"`);
        await queryRunner.query(`DROP INDEX "public"."IDX_c3902a36eada6e13fad7ec2b9d"`);
        await queryRunner.query(`DROP INDEX "public"."IDX_6e2363f38082dd1d078a0d8b01"`);
        await queryRunner.query(`DROP TABLE "delivery_notifications"`);
        await queryRunner.query(`DROP TABLE "delivery_settings"`);
    }

}
