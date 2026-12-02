import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * قانون العمل حسب دولة الشركة: نسب التأمينات من القانون أو مخصصة، نظام الموظف
 * وأجر اشتراكه، فروع التأمين في المسير، وكيف حُسبت نهاية الخدمة.
 */
export class LaborByCountry1796038800000 implements MigrationInterface {
  name = 'LaborByCountry1796038800000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    for (const [from, to] of [
      ['saudiEmployeeRate', 'citizenEmployeeRate'],
      ['saudiEmployerRate', 'citizenEmployerRate'],
      ['nonSaudiEmployeeRate', 'expatEmployeeRate'],
      ['nonSaudiEmployerRate', 'expatEmployerRate'],
    ]) {
      await queryRunner.query(
        `ALTER TABLE "hr_settings" RENAME COLUMN "${from}" TO "${to}"`,
      );
      await queryRunner.query(
        `ALTER TABLE "hr_settings" ALTER COLUMN "${to}" TYPE numeric(6,3)`,
      );
    }
    await queryRunner.query(
      `ALTER TABLE "hr_settings" ADD "insuranceMode" character varying(8) NOT NULL DEFAULT 'law'`,
    );
    await queryRunner.query(
      `ALTER TABLE "hr_settings" ADD "insuranceBase" character varying(16)`,
    );
    await queryRunner.query(
      `ALTER TABLE "salaries" ADD "insurance_cohort" character varying(20)`,
    );
    await queryRunner.query(
      `ALTER TABLE "salaries" ADD "insurance_wage" numeric(13,3)`,
    );
    await queryRunner.query(
      `ALTER TABLE "payroll_items" ADD "insurance_lines" jsonb`,
    );
    await queryRunner.query(
      `ALTER TABLE "end_of_service" ADD "calculated_amount" numeric(13,3)`,
    );
    await queryRunner.query(
      `ALTER TABLE "end_of_service" ADD "calculation" jsonb`,
    );

    // شركة غيّرت النسب بيدها تبقى على نسبها؛ ومن تركها على الأصل تتبع القانون
    await queryRunner.query(`
      UPDATE "hr_settings" SET "insuranceMode" = 'custom',
             "insuranceBase" = 'basic_housing'
       WHERE "citizenEmployeeRate" <> 9.75 OR "citizenEmployerRate" <> 11.75
          OR "expatEmployeeRate" <> 0 OR "expatEmployerRate" <> 2
          OR COALESCE("insuranceMinBase", 0) <> 0
          OR COALESCE("insuranceMaxBase", 45000) <> 45000`);

    // شركات خارج السعودية صرفت مسيرات بلا تأمينات: تبقى مقفولة حتى تفعّلها بنفسها،
    // فلا يُخصم من رواتبها شيء لم تقرره (الشركة الجديدة تتبع قانون دولتها)
    const dormant = `
      SELECT t.id FROM tenants t
       WHERE COALESCE(t.country, 'SA') <> 'SA'
         AND EXISTS (SELECT 1 FROM payrolls p
                      WHERE p.tenant_id::text = t.id::text AND p.is_disbursed)
         AND NOT EXISTS (SELECT 1 FROM payrolls p
                           JOIN payroll_items i ON i.payroll_id = p.id
                          WHERE p.tenant_id::text = t.id::text
                            AND i.insurance_deduction > 0)`;
    await queryRunner.query(
      `INSERT INTO "hr_settings" ("tenantId") (${dormant}) ON CONFLICT DO NOTHING`,
    );
    await queryRunner.query(
      `UPDATE "hr_settings" SET "insuranceEnabled" = false
        WHERE "insuranceEnabled" IS NULL AND "tenantId" IN (${dormant})`,
    );
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TABLE "end_of_service" DROP COLUMN "calculation"`,
    );
    await queryRunner.query(
      `ALTER TABLE "end_of_service" DROP COLUMN "calculated_amount"`,
    );
    await queryRunner.query(
      `ALTER TABLE "payroll_items" DROP COLUMN "insurance_lines"`,
    );
    await queryRunner.query(
      `ALTER TABLE "salaries" DROP COLUMN "insurance_wage"`,
    );
    await queryRunner.query(
      `ALTER TABLE "salaries" DROP COLUMN "insurance_cohort"`,
    );
    await queryRunner.query(
      `ALTER TABLE "hr_settings" DROP COLUMN "insuranceBase"`,
    );
    await queryRunner.query(
      `ALTER TABLE "hr_settings" DROP COLUMN "insuranceMode"`,
    );
    for (const [from, to] of [
      ['citizenEmployeeRate', 'saudiEmployeeRate'],
      ['citizenEmployerRate', 'saudiEmployerRate'],
      ['expatEmployeeRate', 'nonSaudiEmployeeRate'],
      ['expatEmployerRate', 'nonSaudiEmployerRate'],
    ]) {
      await queryRunner.query(
        `ALTER TABLE "hr_settings" RENAME COLUMN "${from}" TO "${to}"`,
      );
      await queryRunner.query(
        `ALTER TABLE "hr_settings" ALTER COLUMN "${to}" TYPE numeric(5,2)`,
      );
    }
  }
}
