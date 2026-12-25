import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * قفل فترة الحضور (حتى يوم، ومن أقفله)، وقفل عنوان أجهزة ZKTeco (مثبّت على
 * عنوانه الموثوق، والعنوان الجديد ينتظر التوثيق)، وحضور كل يوم كما دخل المسير.
 *
 * الأجهزة الموجودة تبقى بلا قفل (off) كما كانت: تثبيتها قد يوقف جهازاً عنوانه
 * متغير دون أن يعرف أحد. الأجهزة الجديدة مثبّتة افتراضياً.
 */
export class AttendanceLockDeviceIp1797710000000 implements MigrationInterface {
  name = 'AttendanceLockDeviceIp1797710000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TABLE "attendance_settings" ADD "locked_through" date`,
    );
    await queryRunner.query(
      `ALTER TABLE "attendance_settings" ADD "locked_at" TIMESTAMP WITH TIME ZONE`,
    );
    await queryRunner.query(
      `ALTER TABLE "attendance_settings" ADD "locked_by_id" uuid`,
    );
    await queryRunner.query(
      `ALTER TABLE "attendance_settings" ADD "locked_by_name" character varying(150)`,
    );
    await queryRunner.query(
      `ALTER TABLE "biometric_devices" ADD "ip_lock" character varying(8) NOT NULL DEFAULT 'pinned'`,
    );
    await queryRunner.query(`UPDATE "biometric_devices" SET "ip_lock" = 'off'`);
    await queryRunner.query(
      `ALTER TABLE "biometric_devices" ADD "blocked_ip" character varying(45)`,
    );
    await queryRunner.query(
      `ALTER TABLE "biometric_devices" ADD "blocked_at" TIMESTAMP WITH TIME ZONE`,
    );
    await queryRunner.query(
      `ALTER TABLE "payroll_items" ADD "attendance_days" jsonb`,
    );
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TABLE "payroll_items" DROP COLUMN "attendance_days"`,
    );
    for (const column of ['blocked_at', 'blocked_ip', 'ip_lock']) {
      await queryRunner.query(
        `ALTER TABLE "biometric_devices" DROP COLUMN "${column}"`,
      );
    }
    for (const column of [
      'locked_by_name',
      'locked_by_id',
      'locked_at',
      'locked_through',
    ]) {
      await queryRunner.query(
        `ALTER TABLE "attendance_settings" DROP COLUMN "${column}"`,
      );
    }
  }
}
