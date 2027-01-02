import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * - ما زاد من الأقساط على الحد الشهري: يُرحَّل (كما كان، لكل الشركات) أو يُخصم
 *   كاملاً، وما خُصم فوق الحد محفوظ على كل قسيمة.
 * - الخصم يُسدَّد بمبلغه لا بعدد دفعاته: ما لم يتسع له الراتب يُرحَّل ولا يُعدّ
 *   مسدَّداً. ما خُصم قبلها يُحسب من دفعاته.
 */
export class DebtExcessMode1799600000000 implements MigrationInterface {
  name = 'DebtExcessMode1799600000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TABLE "hr_settings" ADD "debt_excess" character varying(10) NOT NULL DEFAULT 'defer'`,
    );
    await queryRunner.query(
      `ALTER TABLE "payroll_items" ADD "debt_over_limit" numeric(13,3) NOT NULL DEFAULT '0'`,
    );
    await queryRunner.query(
      `ALTER TABLE "deductions" ADD "paid_amount" numeric(13,3) NOT NULL DEFAULT '0'`,
    );
    await queryRunner.query(
      `UPDATE "deductions" SET "paid_amount" = CASE
         WHEN "status" = 'completed' OR "paidInstallments" >= "installmentsCount" THEN "totalAmount"
         ELSE LEAST("totalAmount", "monthlyAmount" * "paidInstallments") END`,
    );
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TABLE "deductions" DROP COLUMN "paid_amount"`,
    );
    await queryRunner.query(
      `ALTER TABLE "payroll_items" DROP COLUMN "debt_over_limit"`,
    );
    await queryRunner.query(
      `ALTER TABLE "hr_settings" DROP COLUMN "debt_excess"`,
    );
  }
}
