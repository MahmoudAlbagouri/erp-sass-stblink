import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * - سجل تجديدات العقود (contract_renewals): من أي تاريخ لأي تاريخ، بأي مدة، ومن
 *   جدّد ومتى.
 * - مدة العقد بالشهور تُحفظ (منها تقترح شاشة التجديد مدته)، وتُملأ للعقود القائمة
 *   من تاريخي بدايتها ونهايتها، أو من مدتها بالسنوات.
 * - خيار الشركة: مدير القسم يعتمد طلبات قسمه (hr_settings.departmentHeadApproves).
 */
export class ContractRenewalsDepartmentHeads1796888704919
  implements MigrationInterface
{
  name = 'ContractRenewalsDepartmentHeads1796888704919';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `CREATE TABLE "contract_renewals" ("id" uuid NOT NULL DEFAULT uuid_generate_v4(), "tenant_id" uuid NOT NULL, "contract_id" uuid NOT NULL, "employee_id" uuid NOT NULL, "previous_end_date" date NOT NULL, "new_end_date" date NOT NULL, "duration_months" integer NOT NULL, "renewed_by_id" uuid, "renewed_by_name" character varying(150), "notes" text, "created_at" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(), CONSTRAINT "PK_f7817459d0bbd552bc3ce4aedbc" PRIMARY KEY ("id"))`,
    );
    await queryRunner.query(
      `CREATE INDEX "IDX_2d21d2f7460f808c7091b79a48" ON "contract_renewals" ("tenant_id", "contract_id") `,
    );
    await queryRunner.query(
      `ALTER TABLE "employee_contracts" ADD "contract_duration_months" integer`,
    );
    await queryRunner.query(
      `ALTER TABLE "hr_settings" ADD "departmentHeadApproves" boolean NOT NULL DEFAULT false`,
    );
    await queryRunner.query(
      `ALTER TABLE "contract_renewals" ADD CONSTRAINT "FK_df6b8a83a9b6b92f654e1b8a9d4" FOREIGN KEY ("contract_id") REFERENCES "employee_contracts"("id") ON DELETE CASCADE ON UPDATE NO ACTION`,
    );

    // العقود القائمة: مدتها بالشهور من تاريخيها، وإلا من مدتها بالسنوات
    await queryRunner.query(
      `UPDATE "employee_contracts"
          SET "contract_duration_months" = COALESCE(
                NULLIF((EXTRACT(YEAR FROM age("endDate", "startDate")) * 12
                      + EXTRACT(MONTH FROM age("endDate", "startDate")))::int, 0),
                "contract_duration_years" * 12)
        WHERE "contract_duration_months" IS NULL
          AND ("endDate" IS NOT NULL OR "contract_duration_years" IS NOT NULL)`,
    );
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TABLE "contract_renewals" DROP CONSTRAINT "FK_df6b8a83a9b6b92f654e1b8a9d4"`,
    );
    await queryRunner.query(
      `ALTER TABLE "hr_settings" DROP COLUMN "departmentHeadApproves"`,
    );
    await queryRunner.query(
      `ALTER TABLE "employee_contracts" DROP COLUMN "contract_duration_months"`,
    );
    await queryRunner.query(
      `DROP INDEX "public"."IDX_2d21d2f7460f808c7091b79a48"`,
    );
    await queryRunner.query(`DROP TABLE "contract_renewals"`);
  }
}
