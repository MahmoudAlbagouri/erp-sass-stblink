import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * سجل الراتب (`salary_changes`): كل فترة بتاريخ سريانها وسببها. كل راتب قائم
 * يُفتح سجله بسطر «افتتاحي» براتبه الحالي من بداية عقده (لا نعرف ما قبله؛ تُضاف
 * الفترات السابقة من الواجهة). والتسوية تحفظ كيف سُعِّرت (`pay_periods`).
 */
export class SalaryChanges1797250000000 implements MigrationInterface {
  name = 'SalaryChanges1797250000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `CREATE TABLE "salary_changes" ("id" uuid NOT NULL DEFAULT uuid_generate_v4(), "tenantId" uuid NOT NULL, "createdAt" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(), "updatedAt" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(), "deletedAt" TIMESTAMP WITH TIME ZONE, "salaryId" uuid NOT NULL, "employeeId" uuid NOT NULL, "effectiveFrom" date NOT NULL, "basicSalary" numeric(13,3) NOT NULL DEFAULT '0', "housingAllowance" numeric(13,3) NOT NULL DEFAULT '0', "transportAllowance" numeric(13,3) NOT NULL DEFAULT '0', "otherAllowances" numeric(13,3) NOT NULL DEFAULT '0', "totalSalary" numeric(13,3) NOT NULL, "reason" character varying(20) NOT NULL, "note" text, "appliedAt" TIMESTAMP WITH TIME ZONE, "createdById" uuid, "createdByName" character varying(150), CONSTRAINT "PK_299fa481002231fdce8099cd739" PRIMARY KEY ("id"))`,
    );
    await queryRunner.query(
      `CREATE INDEX "IDX_7d8a400d5d655792b3b55c146b" ON "salary_changes" ("tenantId") `,
    );
    await queryRunner.query(
      `CREATE INDEX "IDX_05067bc55692563c880349a674" ON "salary_changes" ("tenantId", "employeeId") `,
    );
    await queryRunner.query(
      `CREATE UNIQUE INDEX "IDX_3932f46fd11fda03f87d844abb" ON "salary_changes" ("salaryId", "effectiveFrom") WHERE "deletedAt" IS NULL`,
    );
    await queryRunner.query(`ALTER TABLE "settlements" ADD "pay_periods" jsonb`);
    await queryRunner.query(
      `ALTER TABLE "salary_changes" ADD CONSTRAINT "FK_7d8a400d5d655792b3b55c146b6" FOREIGN KEY ("tenantId") REFERENCES "tenants"("id") ON DELETE CASCADE ON UPDATE NO ACTION`,
    );
    await queryRunner.query(
      `ALTER TABLE "salary_changes" ADD CONSTRAINT "FK_5403a5a627a7c3e66068272069b" FOREIGN KEY ("salaryId") REFERENCES "salaries"("id") ON DELETE CASCADE ON UPDATE NO ACTION`,
    );

    // كل راتب قائم: سطر افتتاحي براتبه الحالي، يسري من بداية أقدم عقد له
    await queryRunner.query(`
      INSERT INTO "salary_changes" ("tenantId", "salaryId", "employeeId", "effectiveFrom",
        "basicSalary", "housingAllowance", "transportAllowance", "otherAllowances",
        "totalSalary", "reason", "appliedAt")
      SELECT t.id, s.id, s.employee_id,
             COALESCE(
               (SELECT MIN(c."startDate") FROM "employee_contracts" c
                 WHERE c.employee_id = s.employee_id AND c.tenant_id = s.tenant_id),
               s."createdAt"::date),
             s."basicSalary", s."housingAllowance", s."transportAllowance", s."otherAllowances",
             s."totalSalary", 'opening', now()
        FROM "salaries" s
        JOIN "tenants" t ON t.id::text = s.tenant_id
    `);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TABLE "salary_changes" DROP CONSTRAINT "FK_5403a5a627a7c3e66068272069b"`,
    );
    await queryRunner.query(
      `ALTER TABLE "salary_changes" DROP CONSTRAINT "FK_7d8a400d5d655792b3b55c146b6"`,
    );
    await queryRunner.query(`ALTER TABLE "settlements" DROP COLUMN "pay_periods"`);
    await queryRunner.query(`DROP INDEX "public"."IDX_3932f46fd11fda03f87d844abb"`);
    await queryRunner.query(`DROP INDEX "public"."IDX_05067bc55692563c880349a674"`);
    await queryRunner.query(`DROP INDEX "public"."IDX_7d8a400d5d655792b3b55c146b"`);
    await queryRunner.query(`DROP TABLE "salary_changes"`);
  }
}
