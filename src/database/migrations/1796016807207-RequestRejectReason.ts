import { MigrationInterface, QueryRunner } from 'typeorm';

export class RequestRejectReason1796016807207 implements MigrationInterface {
  name = 'RequestRejectReason1796016807207';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TABLE "request_approvals" ADD "reasonCode" character varying(20)`,
    );
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TABLE "request_approvals" DROP COLUMN "reasonCode"`,
    );
  }
}
