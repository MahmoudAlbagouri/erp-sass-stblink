import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * الربط مع هيئة الزكاة والضريبة (المرحلة الثانية):
 * - وحدات الإصدار (سيرفر الشركة وأجهزة الكاشير) ومستنداتها الموقّعة وحالتها.
 * - العنوان الوطني للمنشأة والفرع والعميل، وهوية العميل غير المسجّل، وسبب
 *   الإعفاء على نسبة الضريبة وعلى سطر الفاتورة وقت إصدارها.
 * كلها أعمدة اختيارية: القديم يبقى كما هو.
 */
export class ZatcaIntegration1799800000000 implements MigrationInterface {
  name = 'ZatcaIntegration1799800000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `CREATE TABLE "zatca_units" ("id" uuid NOT NULL DEFAULT uuid_generate_v4(), "tenantId" uuid NOT NULL, "createdAt" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(), "updatedAt" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(), "deletedAt" TIMESTAMP WITH TIME ZONE, "deviceId" uuid, "name" character varying(120) NOT NULL, "serialNumber" character varying(120) NOT NULL, "environment" character varying(12) NOT NULL, "taxNumber" character varying(20) NOT NULL, "status" character varying(10) NOT NULL DEFAULT 'pending', "privateKeyEnc" text, "token" text, "secretEnc" text, "requestId" character varying(60), "activatedAt" TIMESTAMP WITH TIME ZONE, "expiresAt" TIMESTAMP WITH TIME ZONE, "lastCounter" integer NOT NULL DEFAULT '0', "lastHash" character varying(100) NOT NULL, CONSTRAINT "PK_7871c3aab2e98f4a61cc4e76a2e" PRIMARY KEY ("id"))`,
    );
    await queryRunner.query(
      `CREATE INDEX "IDX_c1340c594aa35ea21155d155c0" ON "zatca_units" ("tenantId")`,
    );
    await queryRunner.query(
      `CREATE UNIQUE INDEX "UQ_zatca_units_device" ON "zatca_units" ("deviceId") WHERE "deviceId" IS NOT NULL AND "status" = 'active'`,
    );
    await queryRunner.query(
      `CREATE UNIQUE INDEX "UQ_zatca_units_server" ON "zatca_units" ("tenantId") WHERE "deviceId" IS NULL AND "status" = 'active'`,
    );
    await queryRunner.query(
      `CREATE INDEX "IDX_e9a998141634bdc3e167fc24f7" ON "zatca_units" ("tenantId", "deviceId")`,
    );
    await queryRunner.query(
      `CREATE TABLE "zatca_documents" ("id" uuid NOT NULL DEFAULT uuid_generate_v4(), "tenantId" uuid NOT NULL, "createdAt" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(), "updatedAt" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(), "deletedAt" TIMESTAMP WITH TIME ZONE, "unitId" uuid NOT NULL, "sourceType" character varying(10) NOT NULL, "sourceId" uuid NOT NULL, "number" character varying(30) NOT NULL, "standard" boolean NOT NULL DEFAULT false, "uuid" uuid NOT NULL, "counter" integer, "previousHash" character varying(100), "hash" character varying(100), "xml" text, "clearedXml" text, "qrCode" text, "status" character varying(12) NOT NULL DEFAULT 'pending', "messages" jsonb NOT NULL DEFAULT '[]', "attempts" integer NOT NULL DEFAULT '0', "nextAttemptAt" TIMESTAMP WITH TIME ZONE, "issuedAt" TIMESTAMP WITH TIME ZONE NOT NULL, "decidedAt" TIMESTAMP WITH TIME ZONE, CONSTRAINT "PK_dc0b2ca4776b7376b073cdd2536" PRIMARY KEY ("id"))`,
    );
    await queryRunner.query(
      `CREATE INDEX "IDX_a4526f9529448bd57e7bcb0df5" ON "zatca_documents" ("tenantId")`,
    );
    await queryRunner.query(
      `CREATE UNIQUE INDEX "UQ_zatca_documents_source" ON "zatca_documents" ("sourceType", "sourceId") WHERE "status" <> 'superseded'`,
    );
    await queryRunner.query(
      `CREATE UNIQUE INDEX "IDX_39effae476d9ff007b2b953c3c" ON "zatca_documents" ("unitId", "counter") WHERE "counter" IS NOT NULL`,
    );
    await queryRunner.query(
      `CREATE INDEX "IDX_2f93fe790b6391f45df314869a" ON "zatca_documents" ("status", "nextAttemptAt")`,
    );
    await queryRunner.query(
      `CREATE INDEX "IDX_b4ad72f05f052a3a84ecf71dbf" ON "zatca_documents" ("tenantId", "status")`,
    );
    await queryRunner.query(
      `CREATE INDEX "IDX_2a612b2940d524e7453758f5aa" ON "zatca_documents" ("tenantId", "sourceType", "sourceId")`,
    );
    await queryRunner.query(
      `ALTER TABLE "branches" ADD "nationalAddress" jsonb`,
    );
    await queryRunner.query(
      `ALTER TABLE "sales_settings" ADD "nationalAddress" jsonb`,
    );
    await queryRunner.query(
      `ALTER TABLE "sales_settings" ADD "industry" character varying(100)`,
    );
    await queryRunner.query(
      `ALTER TABLE "tax_rates" ADD "exemptionCode" character varying(20)`,
    );
    await queryRunner.query(
      `ALTER TABLE "customers" ADD "nationalAddress" jsonb`,
    );
    await queryRunner.query(
      `ALTER TABLE "customers" ADD "idScheme" character varying(3)`,
    );
    await queryRunner.query(
      `ALTER TABLE "customers" ADD "idNumber" character varying(30)`,
    );
    await queryRunner.query(
      `ALTER TABLE "sales_invoices" ADD "zatcaStatus" character varying(12)`,
    );
    await queryRunner.query(
      `ALTER TABLE "sales_invoice_lines" ADD "exemptionCode" character varying(20)`,
    );
    await queryRunner.query(
      `ALTER TABLE "sales_returns" ADD "zatcaStatus" character varying(12)`,
    );
    await queryRunner.query(
      `ALTER TABLE "sales_returns" ADD "qrCode" text`,
    );
    await queryRunner.query(
      `ALTER TABLE "zatca_units" ADD CONSTRAINT "FK_c1340c594aa35ea21155d155c07" FOREIGN KEY ("tenantId") REFERENCES "tenants"("id") ON DELETE CASCADE ON UPDATE NO ACTION`,
    );
    await queryRunner.query(
      `ALTER TABLE "zatca_documents" ADD CONSTRAINT "FK_a4526f9529448bd57e7bcb0df5c" FOREIGN KEY ("tenantId") REFERENCES "tenants"("id") ON DELETE CASCADE ON UPDATE NO ACTION`,
    );
    await queryRunner.query(
      `ALTER TABLE "zatca_documents" ADD CONSTRAINT "FK_31144f52e91bed0edd43e1924ed" FOREIGN KEY ("unitId") REFERENCES "zatca_units"("id") ON DELETE NO ACTION ON UPDATE NO ACTION`,
    );
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TABLE "zatca_documents" DROP CONSTRAINT "FK_31144f52e91bed0edd43e1924ed"`,
    );
    await queryRunner.query(
      `ALTER TABLE "zatca_documents" DROP CONSTRAINT "FK_a4526f9529448bd57e7bcb0df5c"`,
    );
    await queryRunner.query(
      `ALTER TABLE "zatca_units" DROP CONSTRAINT "FK_c1340c594aa35ea21155d155c07"`,
    );
    await queryRunner.query(
      `ALTER TABLE "sales_returns" DROP COLUMN "qrCode"`,
    );
    await queryRunner.query(
      `ALTER TABLE "sales_returns" DROP COLUMN "zatcaStatus"`,
    );
    await queryRunner.query(
      `ALTER TABLE "sales_invoice_lines" DROP COLUMN "exemptionCode"`,
    );
    await queryRunner.query(
      `ALTER TABLE "sales_invoices" DROP COLUMN "zatcaStatus"`,
    );
    await queryRunner.query(
      `ALTER TABLE "customers" DROP COLUMN "idNumber"`,
    );
    await queryRunner.query(
      `ALTER TABLE "customers" DROP COLUMN "idScheme"`,
    );
    await queryRunner.query(
      `ALTER TABLE "customers" DROP COLUMN "nationalAddress"`,
    );
    await queryRunner.query(
      `ALTER TABLE "tax_rates" DROP COLUMN "exemptionCode"`,
    );
    await queryRunner.query(
      `ALTER TABLE "sales_settings" DROP COLUMN "industry"`,
    );
    await queryRunner.query(
      `ALTER TABLE "sales_settings" DROP COLUMN "nationalAddress"`,
    );
    await queryRunner.query(
      `ALTER TABLE "branches" DROP COLUMN "nationalAddress"`,
    );
    await queryRunner.query(
      `DROP TABLE "zatca_documents"`,
    );
    await queryRunner.query(
      `DROP TABLE "zatca_units"`,
    );
  }
}
