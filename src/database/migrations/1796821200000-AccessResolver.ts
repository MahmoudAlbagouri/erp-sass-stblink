import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * توكن هوية خفيف والصلاحيات من السيرفر (modules/authz):
 * - token_version: 1 التوكن القديم (الصلاحيات داخله) لتطبيقات لم تتحدث، 2 هوية فقط.
 * - cookie_refresh: توكن التجديد في كوكي HttpOnly (الويب) لا في جسم الرد.
 * - support_tenant_id: وضع الدعم على الجلسة نفسها، فيُلغى بإلغائها.
 */
export class AccessResolver1796821200000 implements MigrationInterface {
  name = 'AccessResolver1796821200000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    for (const sql of [
      `ALTER TABLE "auth_sessions" ADD "token_version" smallint NOT NULL DEFAULT '1'`,
      `ALTER TABLE "auth_sessions" ADD "cookie_refresh" boolean NOT NULL DEFAULT false`,
      `ALTER TABLE "auth_sessions" ADD "support_tenant_id" uuid`,
    ]) {
      await queryRunner.query(sql);
    }
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    for (const sql of [
      `ALTER TABLE "auth_sessions" DROP COLUMN "support_tenant_id"`,
      `ALTER TABLE "auth_sessions" DROP COLUMN "cookie_refresh"`,
      `ALTER TABLE "auth_sessions" DROP COLUMN "token_version"`,
    ]) {
      await queryRunner.query(sql);
    }
  }
}
