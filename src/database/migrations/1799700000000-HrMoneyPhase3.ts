import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * - نوع المكافأة والخصم من قائمة ثابتة (القديم يبقى بلا نوع)، ومعرّف التسجيل
 *   الجماعي الذي أنشأ السطر.
 * - تأجيل قسط شهر من قرض أو سلفة أو خصم بسببه ومن سجّله.
 * - صلاحيتان: تأجيل الأقساط لمن كان يعتمد القروض أو السلف أو الخصومات، وكشف
 *   حساب الموظف لمن كان يعرض المسيرات.
 */
export class HrMoneyPhase31799700000000 implements MigrationInterface {
  name = 'HrMoneyPhase31799700000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    for (const table of ['bonuses', 'deductions']) {
      await queryRunner.query(
        `ALTER TABLE "${table}" ADD "type" character varying(20), ADD "batch_id" uuid`,
      );
    }
    await queryRunner.query(
      `CREATE UNIQUE INDEX "IDX_BONUS_BATCH" ON "bonuses" ("batch_id", "employee_id") WHERE "batch_id" IS NOT NULL`,
    );
    await queryRunner.query(
      `CREATE UNIQUE INDEX "IDX_DEDUCTION_BATCH" ON "deductions" ("batch_id", "employee_id") WHERE "batch_id" IS NOT NULL`,
    );
    await queryRunner.query(
      `CREATE TABLE "installment_deferrals" (
         "id" uuid NOT NULL DEFAULT uuid_generate_v4(),
         "tenant_id" uuid NOT NULL,
         "employee_id" uuid NOT NULL,
         "kind" character varying(10) NOT NULL,
         "source_id" uuid NOT NULL,
         "month" character varying(7) NOT NULL,
         "amount" numeric(13,3) NOT NULL,
         "reason" character varying(20) NOT NULL,
         "note" text,
         "recorded_by_id" uuid,
         "recorded_by_name" character varying(150),
         "cancelled_at" TIMESTAMP WITH TIME ZONE,
         "cancelled_by_id" uuid,
         "created_at" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(),
         CONSTRAINT "PK_installment_deferrals" PRIMARY KEY ("id"))`,
    );
    await queryRunner.query(
      `CREATE UNIQUE INDEX "IDX_DEFERRAL_SOURCE_MONTH" ON "installment_deferrals" ("source_id", "month") WHERE "cancelled_at" IS NULL`,
    );
    await queryRunner.query(
      `CREATE INDEX "IDX_DEFERRAL_EMPLOYEE" ON "installment_deferrals" ("tenant_id", "employee_id", "month")`,
    );
    await queryRunner.query(
      `ALTER TABLE "installment_deferrals" ADD CONSTRAINT "FK_2f1f32173c8c8854b7ba031154d" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE CASCADE ON UPDATE NO ACTION`,
    );

    for (const [name, label, from] of [
      [
        'defer_installments',
        'تأجيل أقساط القروض والسلف والخصومات',
        ['approve_loan', 'approve_advance', 'approve_deduction'],
      ],
      ['view_employee_statement', 'عرض كشف حساب الموظف', ['view_payroll']],
    ] as const) {
      await queryRunner.query(
        `INSERT INTO "permissions" ("name", "displayNameAr", "scope")
         SELECT $1::varchar, $2::varchar, 'tenant'
          WHERE NOT EXISTS (SELECT 1 FROM "permissions" WHERE "name" = $1::varchar)`,
        [name, label],
      );
      await queryRunner.query(
        `INSERT INTO "roles_permissions_permissions" ("rolesId", "permissionsId")
         SELECT DISTINCT rp."rolesId", n."id" FROM "roles_permissions_permissions" rp
           JOIN "permissions" p ON p."id" = rp."permissionsId" AND p."name" = ANY($2::varchar[])
           JOIN "permissions" n ON n."name" = $1::varchar
         ON CONFLICT DO NOTHING`,
        [name, from],
      );
    }
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `DELETE FROM "permissions" WHERE "name" IN ('defer_installments', 'view_employee_statement')`,
    );
    await queryRunner.query(`DROP TABLE "installment_deferrals"`);
    await queryRunner.query(`DROP INDEX "IDX_DEDUCTION_BATCH"`);
    await queryRunner.query(`DROP INDEX "IDX_BONUS_BATCH"`);
    for (const table of ['deductions', 'bonuses']) {
      await queryRunner.query(
        `ALTER TABLE "${table}" DROP COLUMN "batch_id", DROP COLUMN "type"`,
      );
    }
  }
}
