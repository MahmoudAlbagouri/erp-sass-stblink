import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * إدارة المواهب (ميزة talent_module):
 * - تقييم الأداء: review_cycles (الفترة والمعايير بأوزانها) و performance_reviews
 *   (تقييم لكل موظف بالدرجات والدرجة الموزونة والتقدير، والمقيّم منسوخ وقت الفتح).
 * - التدريب: training_courses (الساعات والتكلفة وقت الحدث) و training_enrollments
 *   (النتيجة والساعات الفعلية لكل موظف).
 * - التوظيف: job_openings (العدد المطلوب وسبب الإغلاق) و job_candidates
 *   (المرحلة وتاريخ كل انتقال وسبب الرفض والمصدر).
 */
export class Talent1798300000000 implements MigrationInterface {
  name = 'Talent1798300000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`CREATE TABLE "job_openings" ("id" uuid NOT NULL DEFAULT uuid_generate_v4(), "tenantId" uuid NOT NULL, "createdAt" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(), "updatedAt" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(), "deletedAt" TIMESTAMP WITH TIME ZONE, "title" character varying(150) NOT NULL, "department_id" uuid, "branch_id" uuid, "headcount" integer NOT NULL DEFAULT '1', "employment_type" character varying(12) NOT NULL DEFAULT 'full_time', "status" character varying(10) NOT NULL DEFAULT 'draft', "description" text, "target_date" date, "opened_at" TIMESTAMP WITH TIME ZONE, "closed_at" TIMESTAMP WITH TIME ZONE, "close_reason" character varying(12), "created_by_id" uuid, CONSTRAINT "PK_6888a7e6783262ac38387fc3e8d" PRIMARY KEY ("id"))`);
    await queryRunner.query(`CREATE INDEX "IDX_f4464d8817820e19d940342d09" ON "job_openings" ("tenantId") `);
    await queryRunner.query(`CREATE INDEX "IDX_6313cc5d815dc5b241363d0071" ON "job_openings" ("tenantId", "status") `);
    await queryRunner.query(`CREATE TABLE "job_candidates" ("id" uuid NOT NULL DEFAULT uuid_generate_v4(), "tenantId" uuid NOT NULL, "createdAt" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(), "updatedAt" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(), "deletedAt" TIMESTAMP WITH TIME ZONE, "opening_id" uuid NOT NULL, "full_name" character varying(150) NOT NULL, "phone" character varying(30), "email" character varying(150), "source" character varying(12) NOT NULL DEFAULT 'other', "stage" character varying(12) NOT NULL DEFAULT 'applied', "stage_changed_at" TIMESTAMP WITH TIME ZONE NOT NULL, "history" jsonb NOT NULL DEFAULT '[]', "reject_reason" character varying(20), "expected_salary" numeric(15,3), "rating" smallint, "notes" text, "hired_employee_id" uuid, CONSTRAINT "PK_042ce102f3edce02541c85e47fb" PRIMARY KEY ("id"))`);
    await queryRunner.query(`CREATE INDEX "IDX_5943c710cf246b7584471a76e1" ON "job_candidates" ("tenantId") `);
    await queryRunner.query(`CREATE INDEX "IDX_ea82db8d29b56cd4b1d30c85aa" ON "job_candidates" ("tenantId", "opening_id", "stage") `);
    await queryRunner.query(`CREATE TABLE "review_cycles" ("id" uuid NOT NULL DEFAULT uuid_generate_v4(), "tenantId" uuid NOT NULL, "createdAt" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(), "updatedAt" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(), "deletedAt" TIMESTAMP WITH TIME ZONE, "name" character varying(120) NOT NULL, "period_start" date NOT NULL, "period_end" date NOT NULL, "due_on" date, "status" character varying(10) NOT NULL DEFAULT 'draft', "criteria" jsonb NOT NULL, "opened_at" TIMESTAMP WITH TIME ZONE, "closed_at" TIMESTAMP WITH TIME ZONE, "created_by_id" uuid, CONSTRAINT "PK_5634972955eaa909a8ff55736a7" PRIMARY KEY ("id"))`);
    await queryRunner.query(`CREATE INDEX "IDX_37f725eb6b76b40ca0e62028d9" ON "review_cycles" ("tenantId") `);
    await queryRunner.query(`CREATE INDEX "IDX_ae954b1e35503f4af1fe1f2801" ON "review_cycles" ("tenantId", "status") `);
    await queryRunner.query(`CREATE TABLE "performance_reviews" ("id" uuid NOT NULL DEFAULT uuid_generate_v4(), "tenantId" uuid NOT NULL, "createdAt" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(), "updatedAt" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(), "deletedAt" TIMESTAMP WITH TIME ZONE, "cycle_id" uuid NOT NULL, "employee_id" uuid NOT NULL, "reviewer_employee_id" uuid, "status" character varying(15) NOT NULL DEFAULT 'pending', "scores" jsonb NOT NULL DEFAULT '[]', "overall_score" numeric(4,2), "rating" character varying(15), "strengths" text, "improvements" text, "employee_comment" text, "submitted_at" TIMESTAMP WITH TIME ZONE, "submitted_by_id" uuid, "acknowledged_at" TIMESTAMP WITH TIME ZONE, CONSTRAINT "PK_46f39f620497eb3de4fe6dafdef" PRIMARY KEY ("id"))`);
    await queryRunner.query(`CREATE INDEX "IDX_32a2f55016eac02f8017d763c2" ON "performance_reviews" ("tenantId") `);
    await queryRunner.query(`CREATE INDEX "IDX_670767635a4b2d9608a7879869" ON "performance_reviews" ("tenantId", "reviewer_employee_id") `);
    await queryRunner.query(`CREATE UNIQUE INDEX "IDX_56a65c59835b770f567c3ca660" ON "performance_reviews" ("tenantId", "cycle_id", "employee_id") `);
    await queryRunner.query(`CREATE TABLE "training_courses" ("id" uuid NOT NULL DEFAULT uuid_generate_v4(), "tenantId" uuid NOT NULL, "createdAt" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(), "updatedAt" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(), "deletedAt" TIMESTAMP WITH TIME ZONE, "title" character varying(150) NOT NULL, "provider" character varying(150), "mode" character varying(10) NOT NULL DEFAULT 'internal', "starts_on" date NOT NULL, "ends_on" date NOT NULL, "hours" numeric(6,1), "cost" numeric(15,3), "location" character varying(150), "status" character varying(10) NOT NULL DEFAULT 'planned', "cancel_reason" character varying(20), "notes" text, "completed_at" TIMESTAMP WITH TIME ZONE, "created_by_id" uuid, CONSTRAINT "PK_13bbeecb2ed8a1f45be3c02d68e" PRIMARY KEY ("id"))`);
    await queryRunner.query(`CREATE INDEX "IDX_64e34988cf6f84917f49bf8044" ON "training_courses" ("tenantId") `);
    await queryRunner.query(`CREATE INDEX "IDX_0f47d49ef0bcd9ab1c3d57c119" ON "training_courses" ("tenantId", "status") `);
    await queryRunner.query(`CREATE TABLE "training_enrollments" ("id" uuid NOT NULL DEFAULT uuid_generate_v4(), "tenantId" uuid NOT NULL, "createdAt" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(), "updatedAt" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(), "deletedAt" TIMESTAMP WITH TIME ZONE, "course_id" uuid NOT NULL, "employee_id" uuid NOT NULL, "outcome" character varying(12) NOT NULL DEFAULT 'enrolled', "attended_hours" numeric(6,1), "score" numeric(5,2), "note" text, "recorded_at" TIMESTAMP WITH TIME ZONE, CONSTRAINT "PK_61c7ba1db08ad1c4aae4ab05217" PRIMARY KEY ("id"))`);
    await queryRunner.query(`CREATE INDEX "IDX_b198d0e8cc675aa07deda6985e" ON "training_enrollments" ("tenantId") `);
    await queryRunner.query(`CREATE INDEX "IDX_8906778c0f2c393240a6b44247" ON "training_enrollments" ("tenantId", "employee_id") `);
    await queryRunner.query(`CREATE UNIQUE INDEX "IDX_9ef4cd7b03b5b59857f514b198" ON "training_enrollments" ("tenantId", "course_id", "employee_id") `);
    await queryRunner.query(`ALTER TABLE "job_openings" ADD CONSTRAINT "FK_f4464d8817820e19d940342d098" FOREIGN KEY ("tenantId") REFERENCES "tenants"("id") ON DELETE CASCADE ON UPDATE NO ACTION`);
    await queryRunner.query(`ALTER TABLE "job_openings" ADD CONSTRAINT "FK_00c11151abb20deb8aea0b14f43" FOREIGN KEY ("department_id") REFERENCES "departments"("id") ON DELETE SET NULL ON UPDATE NO ACTION`);
    await queryRunner.query(`ALTER TABLE "job_openings" ADD CONSTRAINT "FK_91d7843b4c98014fc2d1eed5842" FOREIGN KEY ("branch_id") REFERENCES "branches"("id") ON DELETE SET NULL ON UPDATE NO ACTION`);
    await queryRunner.query(`ALTER TABLE "job_candidates" ADD CONSTRAINT "FK_5943c710cf246b7584471a76e10" FOREIGN KEY ("tenantId") REFERENCES "tenants"("id") ON DELETE CASCADE ON UPDATE NO ACTION`);
    await queryRunner.query(`ALTER TABLE "job_candidates" ADD CONSTRAINT "FK_2917d6b3cad6269db6bae3bdabe" FOREIGN KEY ("opening_id") REFERENCES "job_openings"("id") ON DELETE CASCADE ON UPDATE NO ACTION`);
    await queryRunner.query(`ALTER TABLE "job_candidates" ADD CONSTRAINT "FK_33ce06fa2f3ad8288d6cb26d3ca" FOREIGN KEY ("hired_employee_id") REFERENCES "employees"("id") ON DELETE SET NULL ON UPDATE NO ACTION`);
    await queryRunner.query(`ALTER TABLE "review_cycles" ADD CONSTRAINT "FK_37f725eb6b76b40ca0e62028d92" FOREIGN KEY ("tenantId") REFERENCES "tenants"("id") ON DELETE CASCADE ON UPDATE NO ACTION`);
    await queryRunner.query(`ALTER TABLE "performance_reviews" ADD CONSTRAINT "FK_32a2f55016eac02f8017d763c20" FOREIGN KEY ("tenantId") REFERENCES "tenants"("id") ON DELETE CASCADE ON UPDATE NO ACTION`);
    await queryRunner.query(`ALTER TABLE "performance_reviews" ADD CONSTRAINT "FK_d4c4a724c79bf4e5d2839191a1c" FOREIGN KEY ("cycle_id") REFERENCES "review_cycles"("id") ON DELETE CASCADE ON UPDATE NO ACTION`);
    await queryRunner.query(`ALTER TABLE "performance_reviews" ADD CONSTRAINT "FK_2d1d9e46c9f01ac7c07d59b2756" FOREIGN KEY ("employee_id") REFERENCES "employees"("id") ON DELETE CASCADE ON UPDATE NO ACTION`);
    await queryRunner.query(`ALTER TABLE "performance_reviews" ADD CONSTRAINT "FK_26ba17195b61cac5815fea84dfc" FOREIGN KEY ("reviewer_employee_id") REFERENCES "employees"("id") ON DELETE SET NULL ON UPDATE NO ACTION`);
    await queryRunner.query(`ALTER TABLE "training_courses" ADD CONSTRAINT "FK_64e34988cf6f84917f49bf80445" FOREIGN KEY ("tenantId") REFERENCES "tenants"("id") ON DELETE CASCADE ON UPDATE NO ACTION`);
    await queryRunner.query(`ALTER TABLE "training_enrollments" ADD CONSTRAINT "FK_b198d0e8cc675aa07deda6985ef" FOREIGN KEY ("tenantId") REFERENCES "tenants"("id") ON DELETE CASCADE ON UPDATE NO ACTION`);
    await queryRunner.query(`ALTER TABLE "training_enrollments" ADD CONSTRAINT "FK_b1a120562793f21f450ff19cba3" FOREIGN KEY ("course_id") REFERENCES "training_courses"("id") ON DELETE CASCADE ON UPDATE NO ACTION`);
    await queryRunner.query(`ALTER TABLE "training_enrollments" ADD CONSTRAINT "FK_5f3e6ad2eaa08adfca73d493d02" FOREIGN KEY ("employee_id") REFERENCES "employees"("id") ON DELETE CASCADE ON UPDATE NO ACTION`);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`ALTER TABLE "training_enrollments" DROP CONSTRAINT "FK_5f3e6ad2eaa08adfca73d493d02"`);
    await queryRunner.query(`ALTER TABLE "training_enrollments" DROP CONSTRAINT "FK_b1a120562793f21f450ff19cba3"`);
    await queryRunner.query(`ALTER TABLE "training_enrollments" DROP CONSTRAINT "FK_b198d0e8cc675aa07deda6985ef"`);
    await queryRunner.query(`ALTER TABLE "training_courses" DROP CONSTRAINT "FK_64e34988cf6f84917f49bf80445"`);
    await queryRunner.query(`ALTER TABLE "performance_reviews" DROP CONSTRAINT "FK_26ba17195b61cac5815fea84dfc"`);
    await queryRunner.query(`ALTER TABLE "performance_reviews" DROP CONSTRAINT "FK_2d1d9e46c9f01ac7c07d59b2756"`);
    await queryRunner.query(`ALTER TABLE "performance_reviews" DROP CONSTRAINT "FK_d4c4a724c79bf4e5d2839191a1c"`);
    await queryRunner.query(`ALTER TABLE "performance_reviews" DROP CONSTRAINT "FK_32a2f55016eac02f8017d763c20"`);
    await queryRunner.query(`ALTER TABLE "review_cycles" DROP CONSTRAINT "FK_37f725eb6b76b40ca0e62028d92"`);
    await queryRunner.query(`ALTER TABLE "job_candidates" DROP CONSTRAINT "FK_33ce06fa2f3ad8288d6cb26d3ca"`);
    await queryRunner.query(`ALTER TABLE "job_candidates" DROP CONSTRAINT "FK_2917d6b3cad6269db6bae3bdabe"`);
    await queryRunner.query(`ALTER TABLE "job_candidates" DROP CONSTRAINT "FK_5943c710cf246b7584471a76e10"`);
    await queryRunner.query(`ALTER TABLE "job_openings" DROP CONSTRAINT "FK_91d7843b4c98014fc2d1eed5842"`);
    await queryRunner.query(`ALTER TABLE "job_openings" DROP CONSTRAINT "FK_00c11151abb20deb8aea0b14f43"`);
    await queryRunner.query(`ALTER TABLE "job_openings" DROP CONSTRAINT "FK_f4464d8817820e19d940342d098"`);
    await queryRunner.query(`DROP INDEX "public"."IDX_9ef4cd7b03b5b59857f514b198"`);
    await queryRunner.query(`DROP INDEX "public"."IDX_8906778c0f2c393240a6b44247"`);
    await queryRunner.query(`DROP INDEX "public"."IDX_b198d0e8cc675aa07deda6985e"`);
    await queryRunner.query(`DROP TABLE "training_enrollments"`);
    await queryRunner.query(`DROP INDEX "public"."IDX_0f47d49ef0bcd9ab1c3d57c119"`);
    await queryRunner.query(`DROP INDEX "public"."IDX_64e34988cf6f84917f49bf8044"`);
    await queryRunner.query(`DROP TABLE "training_courses"`);
    await queryRunner.query(`DROP INDEX "public"."IDX_56a65c59835b770f567c3ca660"`);
    await queryRunner.query(`DROP INDEX "public"."IDX_670767635a4b2d9608a7879869"`);
    await queryRunner.query(`DROP INDEX "public"."IDX_32a2f55016eac02f8017d763c2"`);
    await queryRunner.query(`DROP TABLE "performance_reviews"`);
    await queryRunner.query(`DROP INDEX "public"."IDX_ae954b1e35503f4af1fe1f2801"`);
    await queryRunner.query(`DROP INDEX "public"."IDX_37f725eb6b76b40ca0e62028d9"`);
    await queryRunner.query(`DROP TABLE "review_cycles"`);
    await queryRunner.query(`DROP INDEX "public"."IDX_ea82db8d29b56cd4b1d30c85aa"`);
    await queryRunner.query(`DROP INDEX "public"."IDX_5943c710cf246b7584471a76e1"`);
    await queryRunner.query(`DROP TABLE "job_candidates"`);
    await queryRunner.query(`DROP INDEX "public"."IDX_6313cc5d815dc5b241363d0071"`);
    await queryRunner.query(`DROP INDEX "public"."IDX_f4464d8817820e19d940342d09"`);
    await queryRunner.query(`DROP TABLE "job_openings"`);
  }
}
