import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * إصلاحات التجارة (المبيعات والتوصيل والمشتريات والمخزون):
 *
 * - رقم فاتورة/مرتجع الشراء يُعطى عند الاعتماد: المسودة بلا رقم (null).
 * - أسباب من قوائم ثابتة: مرتجع البيع والشراء، خسارة عرض السعر، عجز التحويل،
 *   فرق الجرد، عدم التسليم وإلغاء الأوردر، إلغاء التسوية.
 * - حالة البضاعة على سطر مرتجع البيع (سليمة/تالفة).
 * - أوردر لم يُسلَّم: بضاعته تبقى مع الجهة حتى تُستلم (returnReceivedAt).
 *   القديم استُلم عند تسجيله (مرتجعه أُنشئ وقتها) فيُملأ من failedAt.
 * - تسوية التوصيل: العجز المرحّل (previousDue/carriedDue) والإلغاء.
 *
 * كل الأعمدة الجديدة اختيارية أو بقيمة افتراضية: لا يتغير معنى أي سجل قائم.
 */
export class CommerceFixes1798500000000 implements MigrationInterface {
  name = 'CommerceFixes1798500000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    // ─── المشتريات ───
    await queryRunner.query(
      `ALTER TABLE "purchase_invoices" ALTER COLUMN "number" DROP NOT NULL`,
    );
    await queryRunner.query(
      `ALTER TABLE "purchase_returns" ALTER COLUMN "number" DROP NOT NULL`,
    );
    await queryRunner.query(
      `ALTER TABLE "purchase_returns" ADD "reasonCode" character varying(30)`,
    );

    // ─── المبيعات ───
    await queryRunner.query(
      `ALTER TABLE "sales_returns" ADD "reasonCode" character varying(30)`,
    );
    await queryRunner.query(
      `ALTER TABLE "sales_return_lines" ADD "condition" character varying(20) NOT NULL DEFAULT 'sellable'`,
    );
    await queryRunner.query(
      `ALTER TABLE "sales_quotes"
         ADD "cancelReason" character varying(30),
         ADD "cancelNote" character varying(300),
         ADD "cancelledAt" TIMESTAMP WITH TIME ZONE,
         ADD "cancelledById" uuid`,
    );

    // ─── المخزون ───
    await queryRunner.query(
      `ALTER TABLE "stocktake_lines" ADD "reason" character varying(30)`,
    );
    await queryRunner.query(
      `ALTER TABLE "stock_transfer_lines" ADD "shortageReason" character varying(30)`,
    );

    // ─── التوصيل ───
    await queryRunner.query(
      `ALTER TABLE "delivery_orders"
         ADD "failReasonCode" character varying(30),
         ADD "returnReceivedAt" TIMESTAMP WITH TIME ZONE,
         ADD "cancelReason" character varying(30),
         ADD "cancelNote" character varying(300)`,
    );
    await queryRunner.query(
      `UPDATE "delivery_orders" SET "returnReceivedAt" = "failedAt"
        WHERE "status" = 'failed' AND "returnId" IS NOT NULL`,
    );
    await queryRunner.query(
      `ALTER TABLE "delivery_settlements"
         ADD "previousDue" numeric(15,3) NOT NULL DEFAULT '0',
         ADD "carriedDue" numeric(15,3) NOT NULL DEFAULT '0',
         ADD "status" character varying(20) NOT NULL DEFAULT 'posted',
         ADD "cancelledAt" TIMESTAMP WITH TIME ZONE,
         ADD "cancelledById" uuid,
         ADD "cancelReason" character varying(30),
         ADD "cancelNote" character varying(300)`,
    );
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TABLE "delivery_settlements"
         DROP COLUMN "cancelNote", DROP COLUMN "cancelReason",
         DROP COLUMN "cancelledById", DROP COLUMN "cancelledAt",
         DROP COLUMN "status", DROP COLUMN "carriedDue", DROP COLUMN "previousDue"`,
    );
    await queryRunner.query(
      `ALTER TABLE "delivery_orders"
         DROP COLUMN "cancelNote", DROP COLUMN "cancelReason",
         DROP COLUMN "returnReceivedAt", DROP COLUMN "failReasonCode"`,
    );
    await queryRunner.query(
      `ALTER TABLE "stock_transfer_lines" DROP COLUMN "shortageReason"`,
    );
    await queryRunner.query(`ALTER TABLE "stocktake_lines" DROP COLUMN "reason"`);
    await queryRunner.query(
      `ALTER TABLE "sales_quotes"
         DROP COLUMN "cancelledById", DROP COLUMN "cancelledAt",
         DROP COLUMN "cancelNote", DROP COLUMN "cancelReason"`,
    );
    await queryRunner.query(
      `ALTER TABLE "sales_return_lines" DROP COLUMN "condition"`,
    );
    await queryRunner.query(`ALTER TABLE "sales_returns" DROP COLUMN "reasonCode"`);
    await queryRunner.query(
      `ALTER TABLE "purchase_returns" DROP COLUMN "reasonCode"`,
    );
    // المسودات بلا رقم تأخذ رقماً مؤقتاً قبل إعادة الإلزام
    await queryRunner.query(
      `UPDATE "purchase_returns" SET "number" = 'DRAFT-' || left("id"::text, 8) WHERE "number" IS NULL`,
    );
    await queryRunner.query(
      `UPDATE "purchase_invoices" SET "number" = 'DRAFT-' || left("id"::text, 8) WHERE "number" IS NULL`,
    );
    await queryRunner.query(
      `ALTER TABLE "purchase_returns" ALTER COLUMN "number" SET NOT NULL`,
    );
    await queryRunner.query(
      `ALTER TABLE "purchase_invoices" ALTER COLUMN "number" SET NOT NULL`,
    );
  }
}
