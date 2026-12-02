import { MigrationInterface, QueryRunner } from 'typeorm';

/** ضريبة الدخل على الرواتب (مصر أولاً)، وأقل قرض تحدده كل شركة. */
export class IncomeTax1796124000000 implements MigrationInterface {
  name = 'IncomeTax1796124000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    for (const sql of [
      `ALTER TABLE "hr_settings" ADD "incomeTaxEnabled" boolean`,
      `ALTER TABLE "hr_settings" ADD "minLoanAmount" numeric(13,3)`,
      `ALTER TABLE "salaries" ADD "tax_category" character varying(12) NOT NULL DEFAULT 'main'`,
      `ALTER TABLE "salaries" ADD "tax_private_insurance" numeric(13,3)`,
      `ALTER TABLE "salaries" ADD "tax_opening" jsonb`,
      `ALTER TABLE "payroll_items" ADD "income_tax" numeric(13,3) NOT NULL DEFAULT '0'`,
      `ALTER TABLE "payroll_items" ADD "income_tax_calc" jsonb`,
      `ALTER TABLE "payroll_items" ADD "levy_lines" jsonb`,
      `ALTER TABLE "payroll_items" ADD "levies_deduction" numeric(13,3) NOT NULL DEFAULT '0'`,
    ]) {
      await queryRunner.query(sql);
    }

    // شركة مصرية صرفت مسيرات بلا ضريبة: تبقى مقفولة حتى تفعّلها بنفسها، فلا
    // يُخصم من راتب أحد شيء لم تقرره (الشركة الجديدة تتبع قانون دولتها)
    const dormant = `
      SELECT t.id FROM tenants t
       WHERE t.country = 'EG'
         AND EXISTS (SELECT 1 FROM payrolls p
                      WHERE p.tenant_id::text = t.id::text AND p.is_disbursed)`;
    await queryRunner.query(
      `INSERT INTO "hr_settings" ("tenantId") (${dormant}) ON CONFLICT DO NOTHING`,
    );
    await queryRunner.query(
      `UPDATE "hr_settings" SET "incomeTaxEnabled" = false
        WHERE "tenantId" IN (${dormant})`,
    );
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    for (const sql of [
      `ALTER TABLE "payroll_items" DROP COLUMN "levies_deduction"`,
      `ALTER TABLE "payroll_items" DROP COLUMN "levy_lines"`,
      `ALTER TABLE "payroll_items" DROP COLUMN "income_tax_calc"`,
      `ALTER TABLE "payroll_items" DROP COLUMN "income_tax"`,
      `ALTER TABLE "salaries" DROP COLUMN "tax_opening"`,
      `ALTER TABLE "salaries" DROP COLUMN "tax_private_insurance"`,
      `ALTER TABLE "salaries" DROP COLUMN "tax_category"`,
      `ALTER TABLE "hr_settings" DROP COLUMN "minLoanAmount"`,
      `ALTER TABLE "hr_settings" DROP COLUMN "incomeTaxEnabled"`,
    ]) {
      await queryRunner.query(sql);
    }
  }
}
