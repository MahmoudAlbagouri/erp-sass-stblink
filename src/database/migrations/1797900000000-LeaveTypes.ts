import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * محرك أنواع الإجازة: أنواع تعرّفها كل شركة (أجر بشرائح، حدود، أيام عمل، نصف
 * يوم وساعات)، والطلب يحفظ أيامه وخطة أجره، والمسير يحفظ خصم كل نوع.
 *
 * ترحيل بلا تغيير لأي رقم:
 * - كل شركة قائمة تأخذ الأنواع الثلاثة الثابتة بسلوكها القديم (أيام تقويم،
 *   «أخرى» مدفوعة يطلبها الموظف). قوالب دولتها تضيفها من الإعدادات إن شاءت.
 * - نوع الطلب يتحول نصاً (لا enum) دون فقد قيمه، ويُربط بنوع شركته.
 * - أيام كل طلب قديم = أيامه في التقويم، وخطة أجره: بدون راتب بلا أجر،
 *   وغيرها بأجر كامل — هكذا كان المسير والرصيد يحسبانها.
 */
export class LeaveTypes1797900000000 implements MigrationInterface {
  name = 'LeaveTypes1797900000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `CREATE TABLE "leave_types" ("id" uuid NOT NULL DEFAULT uuid_generate_v4(), "tenantId" uuid NOT NULL, "createdAt" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(), "updatedAt" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(), "deletedAt" TIMESTAMP WITH TIME ZONE, "code" character varying(30) NOT NULL, "name" character varying(60) NOT NULL, "kind" character varying(20) NOT NULL, "system" boolean NOT NULL DEFAULT false, "pay_tiers" jsonb NOT NULL DEFAULT '[]', "tier_scope" character varying(10) NOT NULL DEFAULT 'year', "max_days_per_year" integer, "max_days_per_request" integer, "max_times_per_service" integer, "min_service_months" integer NOT NULL DEFAULT '0', "count_mode" character varying(10) NOT NULL DEFAULT 'calendar', "allow_half_day" boolean NOT NULL DEFAULT false, "allow_hours" boolean NOT NULL DEFAULT false, "requires_attachment" boolean NOT NULL DEFAULT false, "self_service" boolean NOT NULL DEFAULT true, "active" boolean NOT NULL DEFAULT true, "sort_order" integer NOT NULL DEFAULT '0', "law_ref" text, CONSTRAINT "PK_359223e0755d19711813cd07394" PRIMARY KEY ("id"))`,
    );
    await queryRunner.query(
      `CREATE INDEX "IDX_02e09fb153b8a2928e4b669cc8" ON "leave_types" ("tenantId") `,
    );
    await queryRunner.query(
      `CREATE UNIQUE INDEX "IDX_98a8b893ddde5c2e2fbcbcb49e" ON "leave_types" ("tenantId", "code") WHERE "deletedAt" IS NULL`,
    );
    await queryRunner.query(
      `ALTER TABLE "leave_types" ADD CONSTRAINT "FK_02e09fb153b8a2928e4b669cc86" FOREIGN KEY ("tenantId") REFERENCES "tenants"("id") ON DELETE CASCADE ON UPDATE NO ACTION`,
    );

    // نوع الطلب نصاً بقيمه كما هي
    await queryRunner.query(
      `ALTER TABLE "leave_requests" ALTER COLUMN "type" DROP DEFAULT`,
    );
    await queryRunner.query(
      `ALTER TABLE "leave_requests" ALTER COLUMN "type" TYPE character varying(20) USING "type"::text`,
    );
    await queryRunner.query(
      `ALTER TABLE "leave_requests" ALTER COLUMN "type" SET DEFAULT 'annual'`,
    );
    await queryRunner.query(`DROP TYPE "public"."leave_requests_type_enum"`);

    await queryRunner.query(
      `ALTER TABLE "leave_requests" ADD "leave_type_id" uuid`,
    );
    await queryRunner.query(
      `ALTER TABLE "leave_requests" ADD "days" numeric(7,2) NOT NULL DEFAULT '0'`,
    );
    await queryRunner.query(
      `ALTER TABLE "leave_requests" ADD "pay_plan" jsonb NOT NULL DEFAULT '[]'`,
    );
    await queryRunner.query(
      `ALTER TABLE "leave_requests" ADD "half_day" character varying(6)`,
    );
    await queryRunner.query(
      `ALTER TABLE "leave_requests" ADD "from_time" TIMESTAMP WITH TIME ZONE`,
    );
    await queryRunner.query(
      `ALTER TABLE "leave_requests" ADD "to_time" TIMESTAMP WITH TIME ZONE`,
    );
    await queryRunner.query(`ALTER TABLE "leave_requests" ADD "minutes" integer`);
    await queryRunner.query(
      `ALTER TABLE "leave_requests" ADD CONSTRAINT "FK_54a57db316598806786c2b95323" FOREIGN KEY ("leave_type_id") REFERENCES "leave_types"("id") ON DELETE SET NULL ON UPDATE NO ACTION`,
    );
    await queryRunner.query(`ALTER TABLE "payroll_items" ADD "leave_lines" jsonb`);

    // الأنواع الثابتة لكل شركة قائمة بسلوكها القديم
    await queryRunner.query(`
      INSERT INTO "leave_types"
        ("tenantId", "code", "name", "kind", "system", "pay_tiers",
         "allow_half_day", "self_service", "sort_order")
      SELECT t."id", v.code, v.name, v.kind, true, v.tiers::jsonb,
             v.half, true, v.sort
        FROM tenants t
       CROSS JOIN (VALUES
         ('annual', 'سنوية', 'annual', '[]', true, 0),
         ('unpaid', 'بدون راتب', 'unpaid', '[{"days":null,"percent":0}]', true, 1),
         ('other', 'أخرى', 'other', '[]', false, 2)
       ) AS v(code, name, kind, tiers, half, sort)
    `);

    // كل طلب قديم: نوع شركته، وأيامه في التقويم، وخطة أجره كما كان يُحسب
    await queryRunner.query(`
      UPDATE "leave_requests" r
         SET "leave_type_id" = lt."id",
             "days" = (r."endDate" - r."startDate") + 1,
             "pay_plan" = jsonb_build_array(jsonb_build_object(
               'from', to_char(r."startDate", 'YYYY-MM-DD'),
               'to', to_char(r."endDate", 'YYYY-MM-DD'),
               'share', 1,
               'percent', CASE WHEN r."type" = 'unpaid' THEN 0 ELSE 100 END
             ))
        FROM "leave_types" lt
       WHERE lt."tenantId"::text = r."tenant_id"::text
         AND lt."code" = r."type"
         AND r."endDate" >= r."startDate"
    `);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TABLE "payroll_items" DROP COLUMN "leave_lines"`,
    );
    await queryRunner.query(
      `ALTER TABLE "leave_requests" DROP CONSTRAINT "FK_54a57db316598806786c2b95323"`,
    );
    await queryRunner.query(`ALTER TABLE "leave_requests" DROP COLUMN "minutes"`);
    await queryRunner.query(
      `ALTER TABLE "leave_requests" DROP COLUMN "to_time"`,
    );
    await queryRunner.query(
      `ALTER TABLE "leave_requests" DROP COLUMN "from_time"`,
    );
    await queryRunner.query(
      `ALTER TABLE "leave_requests" DROP COLUMN "half_day"`,
    );
    await queryRunner.query(
      `ALTER TABLE "leave_requests" DROP COLUMN "pay_plan"`,
    );
    await queryRunner.query(`ALTER TABLE "leave_requests" DROP COLUMN "days"`);
    await queryRunner.query(
      `ALTER TABLE "leave_requests" DROP COLUMN "leave_type_id"`,
    );
    // الأنواع الجديدة لا مكان لها في enum القديم: تعود «أخرى» (بدون راتب يبقى)
    await queryRunner.query(
      `CREATE TYPE "public"."leave_requests_type_enum" AS ENUM('annual', 'unpaid', 'other')`,
    );
    await queryRunner.query(
      `UPDATE "leave_requests" SET "type" = 'other' WHERE "type" NOT IN ('annual', 'unpaid', 'other')`,
    );
    await queryRunner.query(
      `ALTER TABLE "leave_requests" ALTER COLUMN "type" DROP DEFAULT`,
    );
    await queryRunner.query(
      `ALTER TABLE "leave_requests" ALTER COLUMN "type" TYPE "public"."leave_requests_type_enum" USING "type"::"public"."leave_requests_type_enum"`,
    );
    await queryRunner.query(
      `ALTER TABLE "leave_requests" ALTER COLUMN "type" SET DEFAULT 'annual'`,
    );
    await queryRunner.query(
      `ALTER TABLE "leave_types" DROP CONSTRAINT "FK_02e09fb153b8a2928e4b669cc86"`,
    );
    await queryRunner.query(
      `DROP INDEX "public"."IDX_98a8b893ddde5c2e2fbcbcb49e"`,
    );
    await queryRunner.query(
      `DROP INDEX "public"."IDX_02e09fb153b8a2928e4b669cc8"`,
    );
    await queryRunner.query(`DROP TABLE "leave_types"`);
  }
}
