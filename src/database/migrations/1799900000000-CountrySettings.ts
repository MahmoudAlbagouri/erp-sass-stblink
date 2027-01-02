import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * - إعدادات الدول التي يعدّلها مالك المنصة.
 * - عملة ونسبة ضريبة لكل عرض سعر من عروض المنصة (القديم: ريال و15%).
 * - لا شركة بلا دولة: القديمة تأخذ دولة عملتها — نفس ما كانت تُعامل به في صمت،
 *   لكنه يظهر الآن لمالك المنصة ويمكن تصحيحه.
 */
export class CountrySettings1799900000000 implements MigrationInterface {
  name = 'CountrySettings1799900000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `CREATE TABLE "country_settings" ("code" character varying(2) NOT NULL, "isOpen" boolean NOT NULL DEFAULT true, "eInvoicingOpen" boolean NOT NULL DEFAULT true, "taxNumber" jsonb, "vatRates" jsonb, "invoiceTitles" jsonb, "weeklyOffDays" smallint array, "updatedById" uuid, "updatedAt" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(), CONSTRAINT "PK_country_settings" PRIMARY KEY ("code"))`,
    );
    await queryRunner.query(
      `ALTER TABLE "quotations" ADD "currency" character varying(3) NOT NULL DEFAULT 'SAR', ADD "taxRate" numeric(5,2) NOT NULL DEFAULT '15'`,
    );
    for (const column of ['subTotal', 'taxAmount', 'grandTotal']) {
      await queryRunner.query(
        `ALTER TABLE "quotations" ALTER COLUMN "${column}" TYPE numeric(14,3)`,
      );
    }
    const currencies: [string, string][] = [
      ['EGP', 'EG'],
      ['AED', 'AE'],
      ['KWD', 'KW'],
      ['QAR', 'QA'],
      ['BHD', 'BH'],
      ['OMR', 'OM'],
      ['JOD', 'JO'],
      ['IQD', 'IQ'],
      ['LBP', 'LB'],
      ['SYP', 'SY'],
      ['YER', 'YE'],
      ['ILS', 'PS'],
      ['LYD', 'LY'],
      ['TND', 'TN'],
      ['DZD', 'DZ'],
      ['MAD', 'MA'],
      ['SDG', 'SD'],
    ];
    for (const [currency, country] of currencies) {
      await queryRunner.query(
        `UPDATE "tenants" SET "country" = $2 WHERE COALESCE("country", '') = '' AND "currency" = $1`,
        [currency, country],
      );
    }
    await queryRunner.query(
      `UPDATE "tenants" SET "country" = 'SA' WHERE COALESCE("country", '') = ''`,
    );
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    for (const column of ['subTotal', 'taxAmount', 'grandTotal']) {
      await queryRunner.query(
        `ALTER TABLE "quotations" ALTER COLUMN "${column}" TYPE numeric(10,2)`,
      );
    }
    await queryRunner.query(
      `ALTER TABLE "quotations" DROP COLUMN "taxRate", DROP COLUMN "currency"`,
    );
    await queryRunner.query(`DROP TABLE "country_settings"`);
  }
}
