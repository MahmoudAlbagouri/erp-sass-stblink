import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * خطابات الموارد البشرية: جدول hr_letters (تعريف، شهادة خبرة، إنذار) برقمه عند
 * الإصدار وحقائقه يومها، والإنذار بسببه ودرجته ويوم المخالفة، والإقرار والإلغاء.
 */
export class HrLetters1798200000000 implements MigrationInterface {
  name = 'HrLetters1798200000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `CREATE TABLE "hr_letters" ("id" uuid NOT NULL DEFAULT uuid_generate_v4(), "tenantId" uuid NOT NULL, "createdAt" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(), "updatedAt" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(), "deletedAt" TIMESTAMP WITH TIME ZONE, "employee_id" uuid NOT NULL, "type" character varying(30) NOT NULL, "number" character varying(20) NOT NULL, "issued_on" date NOT NULL, "addressee" character varying(150), "facts" jsonb NOT NULL, "warning_reason" character varying(30), "warning_level" character varying(10), "incident_on" date, "note" text, "issued_by_id" uuid, "acknowledged_at" TIMESTAMP WITH TIME ZONE, "cancelled_at" TIMESTAMP WITH TIME ZONE, "cancelled_by_id" uuid, "cancel_reason" character varying(20), "cancel_note" text, CONSTRAINT "PK_99a50a9f62f37c3a9581106f9ab" PRIMARY KEY ("id"))`,
    );
    await queryRunner.query(
      `CREATE INDEX "IDX_acc827e4ea7bfdd7b18c69a204" ON "hr_letters" ("tenantId")`,
    );
    await queryRunner.query(
      `CREATE UNIQUE INDEX "IDX_eb5597df32905f8cd2a48cf24a" ON "hr_letters" ("tenantId", "number")`,
    );
    await queryRunner.query(
      `CREATE INDEX "IDX_3549c26561ebfb5ff2652d3ccc" ON "hr_letters" ("tenantId", "employee_id")`,
    );
    await queryRunner.query(
      `ALTER TABLE "hr_letters" ADD CONSTRAINT "FK_acc827e4ea7bfdd7b18c69a204d" FOREIGN KEY ("tenantId") REFERENCES "tenants"("id") ON DELETE CASCADE ON UPDATE NO ACTION`,
    );
    await queryRunner.query(
      `ALTER TABLE "hr_letters" ADD CONSTRAINT "FK_2302daebe9c328288a67a6dba20" FOREIGN KEY ("employee_id") REFERENCES "employees"("id") ON DELETE CASCADE ON UPDATE NO ACTION`,
    );
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TABLE "hr_letters" DROP CONSTRAINT "FK_acc827e4ea7bfdd7b18c69a204d"`,
    );
    await queryRunner.query(
      `ALTER TABLE "hr_letters" DROP CONSTRAINT "FK_2302daebe9c328288a67a6dba20"`,
    );
    await queryRunner.query(
      `DROP INDEX "public"."IDX_acc827e4ea7bfdd7b18c69a204"`,
    );
    await queryRunner.query(
      `DROP INDEX "public"."IDX_eb5597df32905f8cd2a48cf24a"`,
    );
    await queryRunner.query(
      `DROP INDEX "public"."IDX_3549c26561ebfb5ff2652d3ccc"`,
    );
    await queryRunner.query(
      `DROP TABLE "hr_letters"`,
    );
  }
}
