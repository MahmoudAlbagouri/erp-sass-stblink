import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * عهد الموظفين: جدول employee_custodies (التسليم، إقرار الموظف، الاسترجاع أو
 * الفقد وسببه، والتحميل خصماً) — يقرؤه إخلاء الطرف.
 */
export class EmployeeCustody1798100000000 implements MigrationInterface {
  name = 'EmployeeCustody1798100000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `CREATE TABLE "employee_custodies" ("id" uuid NOT NULL DEFAULT uuid_generate_v4(), "tenantId" uuid NOT NULL, "createdAt" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(), "updatedAt" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(), "deletedAt" TIMESTAMP WITH TIME ZONE, "employee_id" uuid NOT NULL, "branch_id" uuid, "category" character varying(20) NOT NULL, "name" character varying(150) NOT NULL, "serial_number" character varying(100), "quantity" integer NOT NULL DEFAULT '1', "value" numeric(15,3), "issued_on" date NOT NULL, "issue_condition" character varying(10) NOT NULL DEFAULT 'good', "issue_note" text, "expected_return_on" date, "issued_by_id" uuid, "acknowledged_at" TIMESTAMP WITH TIME ZONE, "status" character varying(10) NOT NULL DEFAULT 'issued', "closed_on" date, "return_condition" character varying(10), "loss_reason" character varying(20), "close_note" text, "closed_by_id" uuid, "closed_at" TIMESTAMP WITH TIME ZONE, "charge_amount" numeric(15,3), "deduction_id" uuid, CONSTRAINT "PK_1f9a4f4eb8961c6e8f461fd2d3c" PRIMARY KEY ("id"))`,
    );
    await queryRunner.query(
      `CREATE INDEX "IDX_18f30f222e5c823ceb6680d50c" ON "employee_custodies" ("tenantId")`,
    );
    await queryRunner.query(
      `CREATE INDEX "IDX_282863db69074697b422cff759" ON "employee_custodies" ("tenantId", "status")`,
    );
    await queryRunner.query(
      `CREATE INDEX "IDX_0735400d51d282f76b05f35b79" ON "employee_custodies" ("tenantId", "employee_id")`,
    );
    await queryRunner.query(
      `ALTER TABLE "employee_custodies" ADD CONSTRAINT "FK_18f30f222e5c823ceb6680d50c1" FOREIGN KEY ("tenantId") REFERENCES "tenants"("id") ON DELETE CASCADE ON UPDATE NO ACTION`,
    );
    await queryRunner.query(
      `ALTER TABLE "employee_custodies" ADD CONSTRAINT "FK_64d11e38bbe5e044dfe9117cad5" FOREIGN KEY ("employee_id") REFERENCES "employees"("id") ON DELETE CASCADE ON UPDATE NO ACTION`,
    );
    await queryRunner.query(
      `ALTER TABLE "employee_custodies" ADD CONSTRAINT "FK_9e4a4ae1dc1d393ca22e85ce2bd" FOREIGN KEY ("branch_id") REFERENCES "branches"("id") ON DELETE SET NULL ON UPDATE NO ACTION`,
    );
    await queryRunner.query(
      `ALTER TABLE "employee_custodies" ADD CONSTRAINT "FK_096570211b893681379576bf995" FOREIGN KEY ("deduction_id") REFERENCES "deductions"("id") ON DELETE SET NULL ON UPDATE NO ACTION`,
    );
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TABLE "employee_custodies" DROP CONSTRAINT "FK_18f30f222e5c823ceb6680d50c1"`,
    );
    await queryRunner.query(
      `ALTER TABLE "employee_custodies" DROP CONSTRAINT "FK_64d11e38bbe5e044dfe9117cad5"`,
    );
    await queryRunner.query(
      `ALTER TABLE "employee_custodies" DROP CONSTRAINT "FK_9e4a4ae1dc1d393ca22e85ce2bd"`,
    );
    await queryRunner.query(
      `ALTER TABLE "employee_custodies" DROP CONSTRAINT "FK_096570211b893681379576bf995"`,
    );
    await queryRunner.query(
      `DROP INDEX "public"."IDX_18f30f222e5c823ceb6680d50c"`,
    );
    await queryRunner.query(
      `DROP INDEX "public"."IDX_282863db69074697b422cff759"`,
    );
    await queryRunner.query(
      `DROP INDEX "public"."IDX_0735400d51d282f76b05f35b79"`,
    );
    await queryRunner.query(
      `DROP TABLE "employee_custodies"`,
    );
  }
}
