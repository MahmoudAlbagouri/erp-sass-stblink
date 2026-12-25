import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * محرك الوقت: ورديات مقسومة ومرنة واستراحة ومواعيد أيام ورمضان، ونسخ مواعيد
 * الوردية (التعديل يسري من تاريخه)، والتعيين بتاريخ سريان والتناوب والفترات
 * الخاصة، وسياسات القياس (السماح والتقريب والأزواج والإضافي وشرائح التأخير
 * وصورة الجوال)، وطلبات الحضور (تصحيح، إذن، مأمورية، إضافي).
 *
 * لا ترحيل بيانات: كل موظف يبقى بوردية ملفه حتى أول تعيين له (يحفظ قبله
 * ورديته القديمة)، والسياسات الجديدة بقيمها الافتراضية = السلوك السابق.
 */
export class TimeEngine1797800000000 implements MigrationInterface {
  name = 'TimeEngine1797800000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `CREATE TABLE "special_periods" ("id" uuid NOT NULL DEFAULT uuid_generate_v4(), "tenant_id" uuid NOT NULL, "kind" character varying(16) NOT NULL DEFAULT 'ramadan', "name" character varying(100) NOT NULL, "start_date" date NOT NULL, "end_date" date NOT NULL, "created_at" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(), CONSTRAINT "PK_ee92675f13aeac66a49e144e34b" PRIMARY KEY ("id"))`,
    );
    await queryRunner.query(
      `CREATE INDEX "IDX_fcbcad638a53a781d974f1caaf" ON "special_periods" ("tenant_id", "start_date") `,
    );
    await queryRunner.query(
      `CREATE TABLE "shift_rotations" ("id" uuid NOT NULL DEFAULT uuid_generate_v4(), "tenant_id" uuid NOT NULL, "name" character varying(100) NOT NULL, "cycle" jsonb NOT NULL, "anchor_date" date NOT NULL, "created_at" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(), "updated_at" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(), CONSTRAINT "PK_37703553d87fcd28c76cb94bfdb" PRIMARY KEY ("id"))`,
    );
    await queryRunner.query(
      `CREATE INDEX "IDX_4def61dcd02b389c3bd9994aaf" ON "shift_rotations" ("tenant_id") `,
    );
    await queryRunner.query(
      `CREATE TABLE "shift_history" ("id" uuid NOT NULL DEFAULT uuid_generate_v4(), "tenant_id" uuid NOT NULL, "shift_id" uuid NOT NULL, "valid_until" date NOT NULL, "times" jsonb NOT NULL, "changed_by_id" uuid, "created_at" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(), CONSTRAINT "PK_616776d972979052fe5328d32fd" PRIMARY KEY ("id"))`,
    );
    await queryRunner.query(
      `CREATE UNIQUE INDEX "IDX_de571f3434d6cfd6072c74e4a4" ON "shift_history" ("shift_id", "valid_until") `,
    );
    await queryRunner.query(
      `CREATE TABLE "shift_assignments" ("id" uuid NOT NULL DEFAULT uuid_generate_v4(), "tenant_id" uuid NOT NULL, "employee_id" uuid NOT NULL, "shift_id" uuid, "rotation_id" uuid, "effective_from" date NOT NULL, "note" character varying(300), "created_by_id" uuid, "created_by_name" character varying(150), "created_at" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(), CONSTRAINT "PK_7a78d24f38deedd9fe0ea19685c" PRIMARY KEY ("id"))`,
    );
    await queryRunner.query(
      `CREATE UNIQUE INDEX "IDX_990e0ed55646629330e4d36756" ON "shift_assignments" ("tenant_id", "employee_id", "effective_from") `,
    );
    await queryRunner.query(
      `CREATE TABLE "attendance_requests" ("id" uuid NOT NULL DEFAULT uuid_generate_v4(), "tenant_id" uuid NOT NULL, "employee_id" uuid NOT NULL, "type" character varying(12) NOT NULL, "status" character varying(12) NOT NULL DEFAULT 'pending', "date" date NOT NULL, "end_date" date, "punch_time" TIMESTAMP WITH TIME ZONE, "punch_type" character varying(12), "from_time" TIMESTAMP WITH TIME ZONE, "to_time" TIMESTAMP WITH TIME ZONE, "minutes" integer, "approved_minutes" integer, "reason_code" character varying(20) NOT NULL, "note" character varying(500), "decided_at" TIMESTAMP WITH TIME ZONE, "decided_by_id" uuid, "decided_by_name" character varying(150), "decision_note" character varying(500), "log_id" uuid, "created_by_id" uuid, "created_at" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(), "updated_at" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(), CONSTRAINT "PK_675d1d22d15749d3048809f0941" PRIMARY KEY ("id"))`,
    );
    await queryRunner.query(
      `CREATE INDEX "IDX_001b2861ed957712ed9a3a4dfb" ON "attendance_requests" ("tenant_id", "status") `,
    );
    await queryRunner.query(
      `CREATE INDEX "IDX_643918454fab166f80e1e32212" ON "attendance_requests" ("tenant_id", "employee_id", "date") `,
    );
    await queryRunner.query(
      `ALTER TABLE "shifts" ADD "break_minutes" smallint NOT NULL DEFAULT '0'`,
    );
    await queryRunner.query(
      `ALTER TABLE "shifts" ADD "second_start" TIME`,
    );
    await queryRunner.query(
      `ALTER TABLE "shifts" ADD "second_end" TIME`,
    );
    await queryRunner.query(
      `ALTER TABLE "shifts" ADD "weekday_times" jsonb`,
    );
    await queryRunner.query(
      `ALTER TABLE "shifts" ADD "ramadan_start" TIME`,
    );
    await queryRunner.query(
      `ALTER TABLE "shifts" ADD "ramadan_end" TIME`,
    );
    await queryRunner.query(
      `ALTER TABLE "shifts" ADD "flexible" boolean NOT NULL DEFAULT false`,
    );
    await queryRunner.query(
      `ALTER TABLE "shifts" ADD "latest_start" TIME`,
    );
    await queryRunner.query(
      `ALTER TABLE "shifts" ADD "required_minutes" smallint`,
    );
    await queryRunner.query(
      `ALTER TABLE "payroll_items" ADD "incomplete_days" integer NOT NULL DEFAULT '0'`,
    );
    await queryRunner.query(
      `ALTER TABLE "attendance_settings" ADD "grace_mode" character varying(12) NOT NULL DEFAULT 'full'`,
    );
    await queryRunner.query(
      `ALTER TABLE "attendance_settings" ADD "late_rounding" smallint NOT NULL DEFAULT '0'`,
    );
    await queryRunner.query(
      `ALTER TABLE "attendance_settings" ADD "overtime_rounding" smallint NOT NULL DEFAULT '0'`,
    );
    await queryRunner.query(
      `ALTER TABLE "attendance_settings" ADD "overtime_count" character varying(12) NOT NULL DEFAULT 'span'`,
    );
    await queryRunner.query(
      `ALTER TABLE "attendance_settings" ADD "punch_pairing" character varying(12) NOT NULL DEFAULT 'first_last'`,
    );
    await queryRunner.query(
      `ALTER TABLE "attendance_settings" ADD "incomplete_policy" character varying(12) NOT NULL DEFAULT 'ignore'`,
    );
    await queryRunner.query(
      `ALTER TABLE "attendance_settings" ADD "late_tiers" jsonb`,
    );
    await queryRunner.query(
      `ALTER TABLE "attendance_settings" ADD "mobile_selfie" character varying(10) NOT NULL DEFAULT 'off'`,
    );
    await queryRunner.query(
      `ALTER TABLE "attendance_logs" ADD "selfie_file_id" uuid`,
    );
    await queryRunner.query(
      `ALTER TABLE "attendance_logs" ADD "request_id" uuid`,
    );
    await queryRunner.query(
      `ALTER TABLE "special_periods" ADD CONSTRAINT "FK_a5a41aa5e2fc9cd537a6baebe67" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE CASCADE ON UPDATE NO ACTION`,
    );
    await queryRunner.query(
      `ALTER TABLE "shift_rotations" ADD CONSTRAINT "FK_4def61dcd02b389c3bd9994aaf5" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE CASCADE ON UPDATE NO ACTION`,
    );
    await queryRunner.query(
      `ALTER TABLE "shift_history" ADD CONSTRAINT "FK_fb542b8de00182268bb878ff92c" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE CASCADE ON UPDATE NO ACTION`,
    );
    await queryRunner.query(
      `ALTER TABLE "shift_assignments" ADD CONSTRAINT "FK_bd1a808b07ead1271c932775f54" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE CASCADE ON UPDATE NO ACTION`,
    );
    await queryRunner.query(
      `ALTER TABLE "attendance_requests" ADD CONSTRAINT "FK_8d5517b40662eea7b838e7d1836" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE CASCADE ON UPDATE NO ACTION`,
    );
    await queryRunner.query(
      `ALTER TABLE "attendance_requests" ADD CONSTRAINT "FK_0c4d3211e9d440b75b6869bafe9" FOREIGN KEY ("employee_id") REFERENCES "employees"("id") ON DELETE CASCADE ON UPDATE NO ACTION`,
    );
    await queryRunner.query(
      `ALTER TABLE "attendance_logs" ADD CONSTRAINT "FK_fe1053ac121973bd2600d4d0b56" FOREIGN KEY ("selfie_file_id") REFERENCES "files"("id") ON DELETE SET NULL ON UPDATE NO ACTION`,
    );
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TABLE "attendance_logs" DROP CONSTRAINT "FK_fe1053ac121973bd2600d4d0b56"`,
    );
    await queryRunner.query(
      `ALTER TABLE "attendance_requests" DROP CONSTRAINT "FK_0c4d3211e9d440b75b6869bafe9"`,
    );
    await queryRunner.query(
      `ALTER TABLE "attendance_requests" DROP CONSTRAINT "FK_8d5517b40662eea7b838e7d1836"`,
    );
    await queryRunner.query(
      `ALTER TABLE "shift_assignments" DROP CONSTRAINT "FK_bd1a808b07ead1271c932775f54"`,
    );
    await queryRunner.query(
      `ALTER TABLE "shift_history" DROP CONSTRAINT "FK_fb542b8de00182268bb878ff92c"`,
    );
    await queryRunner.query(
      `ALTER TABLE "shift_rotations" DROP CONSTRAINT "FK_4def61dcd02b389c3bd9994aaf5"`,
    );
    await queryRunner.query(
      `ALTER TABLE "special_periods" DROP CONSTRAINT "FK_a5a41aa5e2fc9cd537a6baebe67"`,
    );
    await queryRunner.query(
      `ALTER TABLE "attendance_logs" DROP COLUMN "request_id"`,
    );
    await queryRunner.query(
      `ALTER TABLE "attendance_logs" DROP COLUMN "selfie_file_id"`,
    );
    await queryRunner.query(
      `ALTER TABLE "attendance_settings" DROP COLUMN "mobile_selfie"`,
    );
    await queryRunner.query(
      `ALTER TABLE "attendance_settings" DROP COLUMN "late_tiers"`,
    );
    await queryRunner.query(
      `ALTER TABLE "attendance_settings" DROP COLUMN "incomplete_policy"`,
    );
    await queryRunner.query(
      `ALTER TABLE "attendance_settings" DROP COLUMN "punch_pairing"`,
    );
    await queryRunner.query(
      `ALTER TABLE "attendance_settings" DROP COLUMN "overtime_count"`,
    );
    await queryRunner.query(
      `ALTER TABLE "attendance_settings" DROP COLUMN "overtime_rounding"`,
    );
    await queryRunner.query(
      `ALTER TABLE "attendance_settings" DROP COLUMN "late_rounding"`,
    );
    await queryRunner.query(
      `ALTER TABLE "attendance_settings" DROP COLUMN "grace_mode"`,
    );
    await queryRunner.query(
      `ALTER TABLE "payroll_items" DROP COLUMN "incomplete_days"`,
    );
    await queryRunner.query(
      `ALTER TABLE "shifts" DROP COLUMN "required_minutes"`,
    );
    await queryRunner.query(
      `ALTER TABLE "shifts" DROP COLUMN "latest_start"`,
    );
    await queryRunner.query(
      `ALTER TABLE "shifts" DROP COLUMN "flexible"`,
    );
    await queryRunner.query(
      `ALTER TABLE "shifts" DROP COLUMN "ramadan_end"`,
    );
    await queryRunner.query(
      `ALTER TABLE "shifts" DROP COLUMN "ramadan_start"`,
    );
    await queryRunner.query(
      `ALTER TABLE "shifts" DROP COLUMN "weekday_times"`,
    );
    await queryRunner.query(
      `ALTER TABLE "shifts" DROP COLUMN "second_end"`,
    );
    await queryRunner.query(
      `ALTER TABLE "shifts" DROP COLUMN "second_start"`,
    );
    await queryRunner.query(
      `ALTER TABLE "shifts" DROP COLUMN "break_minutes"`,
    );
    await queryRunner.query(
      `DROP INDEX "public"."IDX_643918454fab166f80e1e32212"`,
    );
    await queryRunner.query(
      `DROP INDEX "public"."IDX_001b2861ed957712ed9a3a4dfb"`,
    );
    await queryRunner.query(
      `DROP TABLE "attendance_requests"`,
    );
    await queryRunner.query(
      `DROP INDEX "public"."IDX_990e0ed55646629330e4d36756"`,
    );
    await queryRunner.query(
      `DROP TABLE "shift_assignments"`,
    );
    await queryRunner.query(
      `DROP INDEX "public"."IDX_de571f3434d6cfd6072c74e4a4"`,
    );
    await queryRunner.query(
      `DROP TABLE "shift_history"`,
    );
    await queryRunner.query(
      `DROP INDEX "public"."IDX_4def61dcd02b389c3bd9994aaf"`,
    );
    await queryRunner.query(
      `DROP TABLE "shift_rotations"`,
    );
    await queryRunner.query(
      `DROP INDEX "public"."IDX_fcbcad638a53a781d974f1caaf"`,
    );
    await queryRunner.query(
      `DROP TABLE "special_periods"`,
    );
  }
}
