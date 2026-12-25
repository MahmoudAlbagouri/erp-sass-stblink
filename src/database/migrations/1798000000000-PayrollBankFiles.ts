import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * ملفات رواتب البنوك (حماية الأجور): سجل ما أُصدر لكل مسير، وبيانات المنشأة
 * والموظف التي تطلبها الصيغ (رقم المنشأة ورمز توجيه بنكها، والرقم الشخصي في
 * الوزارة ورمز توجيه بنك الموظف). كلها اختيارية: لا تمس مسيراً قائماً.
 */
export class PayrollBankFiles1798000000000 implements MigrationInterface {
  name = 'PayrollBankFiles1798000000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `CREATE TABLE "payroll_bank_files" ("id" uuid NOT NULL DEFAULT uuid_generate_v4(), "tenantId" uuid NOT NULL, "createdAt" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(), "updatedAt" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(), "deletedAt" TIMESTAMP WITH TIME ZONE, "payroll_id" uuid NOT NULL, "format" character varying(12) NOT NULL, "file_name" character varying(80) NOT NULL, "employee_count" integer NOT NULL, "total" numeric(15,3) NOT NULL, "skipped_count" integer NOT NULL DEFAULT '0', "lines" jsonb NOT NULL DEFAULT '[]', "created_by_id" uuid, CONSTRAINT "PK_ec7a948fef29bdbfecb2ff6a4af" PRIMARY KEY ("id"))`,
    );
    await queryRunner.query(
      `CREATE INDEX "IDX_d8e9a4563667ed30ff041afdf6" ON "payroll_bank_files" ("tenantId") `,
    );
    await queryRunner.query(
      `CREATE INDEX "IDX_739b091735f85b9becd9bf7068" ON "payroll_bank_files" ("tenantId", "payroll_id") `,
    );
    await queryRunner.query(
      `ALTER TABLE "salaries" ADD "bank_routing_code" character varying(9)`,
    );
    await queryRunner.query(
      `ALTER TABLE "employees" ADD "labor_person_id" character varying(20)`,
    );
    await queryRunner.query(
      `ALTER TABLE "hr_settings" ADD "wps_employer_id" character varying(20)`,
    );
    await queryRunner.query(
      `ALTER TABLE "hr_settings" ADD "wps_routing_code" character varying(9)`,
    );
    await queryRunner.query(
      `ALTER TABLE "hr_settings" ADD "wps_reference" character varying(35)`,
    );
    await queryRunner.query(
      `ALTER TABLE "payroll_bank_files" ADD CONSTRAINT "FK_d8e9a4563667ed30ff041afdf65" FOREIGN KEY ("tenantId") REFERENCES "tenants"("id") ON DELETE CASCADE ON UPDATE NO ACTION`,
    );
    await queryRunner.query(
      `ALTER TABLE "payroll_bank_files" ADD CONSTRAINT "FK_ead01bf1ca6d60a36e4a28b0420" FOREIGN KEY ("payroll_id") REFERENCES "payrolls"("id") ON DELETE CASCADE ON UPDATE NO ACTION`,
    );
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TABLE "payroll_bank_files" DROP CONSTRAINT "FK_ead01bf1ca6d60a36e4a28b0420"`,
    );
    await queryRunner.query(
      `ALTER TABLE "payroll_bank_files" DROP CONSTRAINT "FK_d8e9a4563667ed30ff041afdf65"`,
    );
    await queryRunner.query(
      `ALTER TABLE "hr_settings" DROP COLUMN "wps_reference"`,
    );
    await queryRunner.query(
      `ALTER TABLE "hr_settings" DROP COLUMN "wps_routing_code"`,
    );
    await queryRunner.query(
      `ALTER TABLE "hr_settings" DROP COLUMN "wps_employer_id"`,
    );
    await queryRunner.query(
      `ALTER TABLE "employees" DROP COLUMN "labor_person_id"`,
    );
    await queryRunner.query(
      `ALTER TABLE "salaries" DROP COLUMN "bank_routing_code"`,
    );
    await queryRunner.query(
      `DROP INDEX "public"."IDX_739b091735f85b9becd9bf7068"`,
    );
    await queryRunner.query(
      `DROP INDEX "public"."IDX_d8e9a4563667ed30ff041afdf6"`,
    );
    await queryRunner.query(`DROP TABLE "payroll_bank_files"`);
  }
}
