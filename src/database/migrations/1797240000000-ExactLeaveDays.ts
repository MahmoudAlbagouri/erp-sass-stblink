import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * بدل الإجازة بالأيام الفعلية بكسورها (38.301 يوماً لا 39): الأيام المدفوعة
 * والمخصومة من الرصيد تُحفظ بثلاث خانات. القديم يبقى كما دُفع.
 */
export class ExactLeaveDays1797240000000 implements MigrationInterface {
  name = 'ExactLeaveDays1797240000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TABLE "settlements" ALTER COLUMN "unused_leave_days" TYPE numeric(10,3)`,
    );
    await queryRunner.query(
      `ALTER TABLE "leave_balances" ALTER COLUMN "consumedDays" TYPE numeric(10,3)`,
    );
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TABLE "leave_balances" ALTER COLUMN "consumedDays" TYPE integer USING ceil("consumedDays")::integer`,
    );
    await queryRunner.query(
      `ALTER TABLE "settlements" ALTER COLUMN "unused_leave_days" TYPE integer USING ceil("unused_leave_days")::integer`,
    );
  }
}
