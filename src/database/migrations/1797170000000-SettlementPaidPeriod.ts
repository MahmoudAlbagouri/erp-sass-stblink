import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * التسوية تعرف نوعها والمدة التي دفعت أيامها: التسوية الكاملة تُحسب من آخر
 * تسوية كاملة قبلها (لا من رصيد قصّه سقف الترحيل)، فلا بد أن يُعرف آخر يوم دُفع.
 *
 * القديم: نوعه من سجل الحركات الذي كُتب معه، والكاملة كانت تدفع حتى يوم التسوية.
 */
export class SettlementPaidPeriod1797170000000 implements MigrationInterface {
  name = 'SettlementPaidPeriod1797170000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TABLE "settlements" ADD "settlement_type" character varying(10)`,
    );
    await queryRunner.query(`ALTER TABLE "settlements" ADD "paid_from" date`);
    await queryRunner.query(`ALTER TABLE "settlements" ADD "paid_until" date`);
    await queryRunner.query(
      `ALTER TABLE "settlements" ADD "reserved_leave_days" integer NOT NULL DEFAULT 0`,
    );

    await queryRunner.query(`
      UPDATE settlements s
         SET settlement_type = CASE
               WHEN s.notes LIKE 'تسوية كاملة%' OR EXISTS (
                 SELECT 1 FROM leave_balance_history h
                  WHERE h.reference_id = s.id AND h.action = 'SETTLEMENT'
                    AND h.notes LIKE 'تسوية كاملة%')
               THEN 'FULL' ELSE 'PARTIAL' END`);
    await queryRunner.query(
      `UPDATE settlements SET paid_until = settlement_date
        WHERE settlement_type = 'FULL'`,
    );

    await queryRunner.query(
      `ALTER TABLE "settlements" ALTER COLUMN "settlement_type" SET NOT NULL`,
    );
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TABLE "settlements" DROP COLUMN "reserved_leave_days"`,
    );
    await queryRunner.query(`ALTER TABLE "settlements" DROP COLUMN "paid_until"`);
    await queryRunner.query(`ALTER TABLE "settlements" DROP COLUMN "paid_from"`);
    await queryRunner.query(
      `ALTER TABLE "settlements" DROP COLUMN "settlement_type"`,
    );
  }
}
