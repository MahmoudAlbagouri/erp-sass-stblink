import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * نطاق رؤية الموظفين على الدور: `all` كل الموظفين (افتراضي — لا يتغير شيء لأي
 * دور قائم)، `team` فريقه فقط (من تحته في الهيكل).
 */
export class RoleDataScope1798400000000 implements MigrationInterface {
  name = 'RoleDataScope1798400000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TABLE "roles" ADD "data_scope" character varying(10) NOT NULL DEFAULT 'all'`,
    );
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`ALTER TABLE "roles" DROP COLUMN "data_scope"`);
  }
}
