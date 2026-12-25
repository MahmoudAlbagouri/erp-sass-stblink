import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * سعر الإضافي بقانون دولة الشركة أو بنسبها: الوضع وأساس الأجر ونسب الليل والراحة
 * والعطلة ونافذة الليل في إعدادات الحضور، وتفصيل الإضافي بنوعه على سطر المسير.
 *
 * شركة كانت تصرف الإضافي قبل هذا: تبقى على نسبتها (الوضع المخصص، والنسب الجديدة
 * فارغة = كنسبة يوم العمل) — فلا يتغير مسيرها بصمت. غيرها يتبع القانون.
 */
export class OvertimeByLaw1797700000000 implements MigrationInterface {
  name = 'OvertimeByLaw1797700000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TABLE "attendance_settings" ADD "overtime_mode" character varying(8) NOT NULL DEFAULT 'law'`,
    );
    await queryRunner.query(
      `ALTER TABLE "attendance_settings" ADD "overtime_basis" character varying(8) NOT NULL DEFAULT 'basic'`,
    );
    await queryRunner.query(
      `ALTER TABLE "attendance_settings" ADD "overtime_night_percent" smallint`,
    );
    await queryRunner.query(
      `ALTER TABLE "attendance_settings" ADD "overtime_rest_day_percent" smallint`,
    );
    await queryRunner.query(
      `ALTER TABLE "attendance_settings" ADD "overtime_holiday_percent" smallint`,
    );
    await queryRunner.query(
      `ALTER TABLE "attendance_settings" ADD "night_from" character varying(5)`,
    );
    await queryRunner.query(
      `ALTER TABLE "attendance_settings" ADD "night_to" character varying(5)`,
    );
    await queryRunner.query(
      `UPDATE "attendance_settings" SET "overtime_mode" = 'custom' WHERE "pay_overtime" = true`,
    );
    await queryRunner.query(
      `ALTER TABLE "payroll_items" ADD "overtime_lines" jsonb`,
    );
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TABLE "payroll_items" DROP COLUMN "overtime_lines"`,
    );
    for (const column of [
      'night_to',
      'night_from',
      'overtime_holiday_percent',
      'overtime_rest_day_percent',
      'overtime_night_percent',
      'overtime_basis',
      'overtime_mode',
    ]) {
      await queryRunner.query(
        `ALTER TABLE "attendance_settings" DROP COLUMN "${column}"`,
      );
    }
  }
}
