import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * إنهاء الخدمة كإجراء (آخر يوم عمل وسببه وتنفيذه) على ملف الموظف، وما صُرف عنه في
 * المسير (أول وآخر يوم، الأيام، وأجزاء الشهر بفترات الراتب)، وأساس أجر اليوم في
 * إعدادات الموارد البشرية.
 *
 * منتهو الخدمة قبل اليوم: آخر يوم عمل من آخر نهاية خدمة سُجّلت لهم (إن وُجدت)،
 * ويُعدّ الإنهاء منفّذاً — فلا تعيد المهمة تنفيذه.
 */
export class OffboardingProration1797600000000 implements MigrationInterface {
  name = 'OffboardingProration1797600000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TABLE "employees" ADD "termination_date" date`,
    );
    await queryRunner.query(
      `ALTER TABLE "employees" ADD "termination_reason" character varying(20)`,
    );
    await queryRunner.query(`ALTER TABLE "employees" ADD "termination_note" text`);
    await queryRunner.query(
      `ALTER TABLE "employees" ADD "terminated_at" TIMESTAMP WITH TIME ZONE`,
    );
    await queryRunner.query(`ALTER TABLE "employees" ADD "terminated_by_id" uuid`);
    await queryRunner.query(
      `ALTER TABLE "employees" ADD "terminated_by_name" character varying(150)`,
    );
    await queryRunner.query(
      `ALTER TABLE "employees" ADD "termination_keep_account" boolean NOT NULL DEFAULT false`,
    );
    await queryRunner.query(
      `ALTER TABLE "employees" ADD "termination_applied_at" TIMESTAMP WITH TIME ZONE`,
    );

    await queryRunner.query(
      `ALTER TABLE "payrolls" ADD "scope" character varying(10) NOT NULL DEFAULT 'company'`,
    );
    await queryRunner.query(`ALTER TABLE "payrolls" ADD "branch_id" uuid`);
    await queryRunner.query(`ALTER TABLE "payroll_items" ADD "paid_from" date`);
    await queryRunner.query(`ALTER TABLE "payroll_items" ADD "paid_to" date`);
    await queryRunner.query(`ALTER TABLE "payroll_items" ADD "paid_days" integer`);
    await queryRunner.query(`ALTER TABLE "payroll_items" ADD "salary_pieces" jsonb`);

    await queryRunner.query(
      `ALTER TABLE "hr_settings" ADD "dayRateWage" character varying(8) NOT NULL DEFAULT 'basic'`,
    );
    await queryRunner.query(
      `ALTER TABLE "hr_settings" ADD "dayRateDivisor" character varying(10) NOT NULL DEFAULT 'thirty'`,
    );

    // منتهو الخدمة: آخر يوم عمل من آخر نهاية خدمة، والإنهاء منفّذ
    await queryRunner.query(`
      UPDATE "employees" e
         SET "termination_date" = x."terminationDate",
             "termination_reason" = 'other',
             "termination_applied_at" = now()
        FROM (
          SELECT DISTINCT ON (eos."employee_id") eos."employee_id", eos."terminationDate"
            FROM "end_of_service" eos
           ORDER BY eos."employee_id", eos."terminationDate" DESC
        ) x
       WHERE x."employee_id" = e."id" AND e."status" = 'terminated'
    `);
    await queryRunner.query(`
      UPDATE "employees" SET "termination_applied_at" = now()
       WHERE "status" = 'terminated' AND "termination_applied_at" IS NULL
    `);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`ALTER TABLE "hr_settings" DROP COLUMN "dayRateDivisor"`);
    await queryRunner.query(`ALTER TABLE "hr_settings" DROP COLUMN "dayRateWage"`);
    await queryRunner.query(`ALTER TABLE "payrolls" DROP COLUMN "branch_id"`);
    await queryRunner.query(`ALTER TABLE "payrolls" DROP COLUMN "scope"`);
    await queryRunner.query(`ALTER TABLE "payroll_items" DROP COLUMN "salary_pieces"`);
    await queryRunner.query(`ALTER TABLE "payroll_items" DROP COLUMN "paid_days"`);
    await queryRunner.query(`ALTER TABLE "payroll_items" DROP COLUMN "paid_to"`);
    await queryRunner.query(`ALTER TABLE "payroll_items" DROP COLUMN "paid_from"`);
    for (const column of [
      'termination_applied_at',
      'termination_keep_account',
      'terminated_by_name',
      'terminated_by_id',
      'terminated_at',
      'termination_note',
      'termination_reason',
      'termination_date',
    ]) {
      await queryRunner.query(`ALTER TABLE "employees" DROP COLUMN "${column}"`);
    }
  }
}
