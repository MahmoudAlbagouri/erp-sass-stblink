import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * قرارات المكافآت والخصومات والسلف والقروض:
 * - تسليم مبلغ القرض خطوة مستقلة عن اعتماده. ما اعتُمد قبلها يُعدّ مُسلَّماً يوم
 *   اعتماده (كما قُيِّد)، فلا يتوقف خصم قسط قائم.
 * - وقت الإلغاء بعد الاعتماد، وطريقة تسليم المبلغ وإرجاعه.
 * - صلاحيتا اعتماد المكافآت والخصومات: تأخذهما الأدوار التي كانت تعتمدها.
 * - حد خصم السلف والقروض يتبع دولة الشركة للجديدة؛ القائمة تبقى على نسبتها.
 */
export class HrMoneyDecisions1799500000000 implements MigrationInterface {
  name = 'HrMoneyDecisions1799500000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    for (const table of ['bonuses', 'deductions', 'loans', 'advances']) {
      await queryRunner.query(
        `ALTER TABLE "${table}" ADD "cancelled_at" TIMESTAMP WITH TIME ZONE`,
      );
    }
    // ما أُلغي من قبل لا يُعرف أكان معتمداً: يبقى اسمه «ملغي»
    await queryRunner.query(
      `UPDATE "deductions" SET "cancelled_at" = "updatedAt" WHERE "status" = 'cancelled'`,
    );
    await queryRunner.query(
      `ALTER TABLE "loans" ADD "is_disbursed" boolean NOT NULL DEFAULT false, ADD "disbursed_by_id" uuid, ADD "disbursed_at" TIMESTAMP WITH TIME ZONE, ADD "payout_payment_method" character varying(20), ADD "refund_method" character varying(20)`,
    );
    await queryRunner.query(
      `ALTER TABLE "loans" ADD CONSTRAINT "FK_91e349583ab99ab941d30aade75" FOREIGN KEY ("disbursed_by_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE NO ACTION`,
    );
    await queryRunner.query(
      `UPDATE "loans" SET "is_disbursed" = true, "disbursed_at" = "approvedAt" WHERE "status" IN ('approved', 'completed')`,
    );
    await queryRunner.query(
      `ALTER TABLE "advances" ADD "payout_payment_method" character varying(20), ADD "refund_method" character varying(20), ADD "approved_at" TIMESTAMP WITH TIME ZONE`,
    );

    for (const [name, label, from] of [
      ['approve_bonus', 'اعتماد المكافآت وصرفها', 'update_bonus'],
      ['approve_deduction', 'اعتماد الخصومات وإلغاؤها', 'update_deduction'],
    ]) {
      await queryRunner.query(
        `INSERT INTO "permissions" ("name", "displayNameAr", "scope")
         SELECT $1::varchar, $2::varchar, 'tenant'
          WHERE NOT EXISTS (SELECT 1 FROM "permissions" WHERE "name" = $1::varchar)`,
        [name, label],
      );
      await queryRunner.query(
        `INSERT INTO "roles_permissions_permissions" ("rolesId", "permissionsId")
         SELECT rp."rolesId", n."id" FROM "roles_permissions_permissions" rp
           JOIN "permissions" p ON p."id" = rp."permissionsId" AND p."name" = $2::varchar
           JOIN "permissions" n ON n."name" = $1::varchar
         ON CONFLICT DO NOTHING`,
        [name, from],
      );
    }

    await queryRunner.query(
      `INSERT INTO "hr_settings" ("tenantId") SELECT "id" FROM "tenants" ON CONFLICT DO NOTHING`,
    );
    await queryRunner.query(
      `ALTER TABLE "hr_settings" ALTER COLUMN "debtDeductionPercent" DROP DEFAULT, ALTER COLUMN "debtDeductionPercent" DROP NOT NULL`,
    );
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `UPDATE "hr_settings" SET "debtDeductionPercent" = 25 WHERE "debtDeductionPercent" IS NULL`,
    );
    await queryRunner.query(
      `ALTER TABLE "hr_settings" ALTER COLUMN "debtDeductionPercent" SET NOT NULL, ALTER COLUMN "debtDeductionPercent" SET DEFAULT 25`,
    );
    await queryRunner.query(
      `DELETE FROM "permissions" WHERE "name" IN ('approve_bonus', 'approve_deduction')`,
    );
    await queryRunner.query(
      `ALTER TABLE "advances" DROP COLUMN "approved_at", DROP COLUMN "refund_method", DROP COLUMN "payout_payment_method"`,
    );
    await queryRunner.query(
      `ALTER TABLE "loans" DROP CONSTRAINT "FK_91e349583ab99ab941d30aade75"`,
    );
    await queryRunner.query(
      `ALTER TABLE "loans" DROP COLUMN "refund_method", DROP COLUMN "payout_payment_method", DROP COLUMN "disbursed_at", DROP COLUMN "disbursed_by_id", DROP COLUMN "is_disbursed"`,
    );
    for (const table of ['advances', 'loans', 'deductions', 'bonuses']) {
      await queryRunner.query(
        `ALTER TABLE "${table}" DROP COLUMN "cancelled_at"`,
      );
    }
  }
}
