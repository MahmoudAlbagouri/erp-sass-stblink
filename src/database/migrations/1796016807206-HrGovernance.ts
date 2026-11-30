import { MigrationInterface, QueryRunner } from "typeorm";

export class HrGovernance1796016807206 implements MigrationInterface {
    name = 'HrGovernance1796016807206'

    public async up(queryRunner: QueryRunner): Promise<void> {
        await queryRunner.query(`CREATE TABLE "hr_settings" ("tenantId" uuid NOT NULL, "insuranceEnabled" boolean, "saudiEmployeeRate" numeric(5,2) NOT NULL DEFAULT '9.75', "saudiEmployerRate" numeric(5,2) NOT NULL DEFAULT '11.75', "nonSaudiEmployeeRate" numeric(5,2) NOT NULL DEFAULT '0', "nonSaudiEmployerRate" numeric(5,2) NOT NULL DEFAULT '2', "insuranceMinBase" numeric(13,3), "insuranceMaxBase" numeric(13,3), "debtDeductionPercent" numeric(5,2) NOT NULL DEFAULT '25', "loanEosLimit" boolean NOT NULL DEFAULT true, "requestEligibilityDays" integer NOT NULL DEFAULT '5', "approvalMode" character varying(12) NOT NULL DEFAULT 'single', "approvalLevels" integer NOT NULL DEFAULT '1', "notifyLate" boolean NOT NULL DEFAULT true, "auditRetentionMonths" integer NOT NULL DEFAULT '24', "updatedAt" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(), CONSTRAINT "PK_df38ec90072fcdfb335d8ad4e27" PRIMARY KEY ("tenantId"))`);
        await queryRunner.query(`CREATE TABLE "audit_logs" ("id" uuid NOT NULL DEFAULT uuid_generate_v4(), "tenantId" uuid, "createdAt" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(), "actorKind" character varying(10) NOT NULL DEFAULT 'user', "userId" uuid, "userName" character varying(150), "action" character varying(10) NOT NULL, "module" character varying(40) NOT NULL, "label" character varying(300) NOT NULL, "method" character varying(8), "path" character varying(300), "entityType" character varying(40), "entityId" character varying(64), "entityName" character varying(200), "changes" jsonb NOT NULL DEFAULT '[]', "targets" text array NOT NULL DEFAULT '{}', "ip" character varying(64), "userAgent" character varying(250), "durationMs" integer, CONSTRAINT "PK_1bb179d048bbc581caa3b013439" PRIMARY KEY ("id"))`);
        await queryRunner.query(`CREATE INDEX "IDX_208266e070b17cb1fd8be2d5af" ON "audit_logs" ("tenantId", "module", "createdAt") `);
        await queryRunner.query(`CREATE INDEX "IDX_3ee33c20554a6d18d2e681d780" ON "audit_logs" ("tenantId", "userId", "createdAt") `);
        await queryRunner.query(`CREATE INDEX "IDX_f09b40d69c2488932373effd4e" ON "audit_logs" ("tenantId", "createdAt") `);
        await queryRunner.query(`CREATE TABLE "request_approvals" ("id" uuid NOT NULL DEFAULT uuid_generate_v4(), "tenantId" uuid NOT NULL, "requestType" character varying(20) NOT NULL, "requestId" uuid NOT NULL, "employeeId" uuid NOT NULL, "step" integer NOT NULL, "kind" character varying(12) NOT NULL, "level" integer, "approverEmployeeId" uuid, "approverName" character varying(150), "status" character varying(10) NOT NULL DEFAULT 'pending', "decidedById" uuid, "decidedByName" character varying(150), "capacity" character varying(15), "onBehalfOf" character varying(150), "decidedAt" TIMESTAMP WITH TIME ZONE, "notes" text, "createdAt" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(), CONSTRAINT "PK_569731be3f86c267a23c5d9d39e" PRIMARY KEY ("id"))`);
        await queryRunner.query(`CREATE INDEX "IDX_616477dd32ecbe878284fedb65" ON "request_approvals" ("tenantId", "approverEmployeeId", "status") `);
        await queryRunner.query(`CREATE UNIQUE INDEX "IDX_0255490492cbbec9fcf0b0d45d" ON "request_approvals" ("tenantId", "requestType", "requestId", "step") `);
        await queryRunner.query(`CREATE TABLE "permission_delegations" ("id" uuid NOT NULL DEFAULT uuid_generate_v4(), "tenantId" uuid NOT NULL, "fromEmployeeId" uuid NOT NULL, "toEmployeeId" uuid NOT NULL, "toUserId" uuid, "leaveRequestId" uuid, "mode" character varying(10) NOT NULL, "permissions" text array NOT NULL DEFAULT '{}', "startDate" date NOT NULL, "endDate" date NOT NULL, "grantedById" uuid, "grantedByName" character varying(150), "revokedAt" TIMESTAMP WITH TIME ZONE, "revokedById" uuid, "createdAt" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(), CONSTRAINT "PK_3748ba5ee83405acef408e39924" PRIMARY KEY ("id"))`);
        await queryRunner.query(`CREATE INDEX "IDX_db90e5145a0d134e9805024af9" ON "permission_delegations" ("tenantId", "fromEmployeeId") `);
        await queryRunner.query(`CREATE INDEX "IDX_577ee61787c3aa1d23a37d7152" ON "permission_delegations" ("tenantId", "toUserId", "startDate", "endDate") `);
        await queryRunner.query(`CREATE TABLE "leave_request_attachments" ("leave_request_id" uuid NOT NULL, "file_id" uuid NOT NULL, CONSTRAINT "PK_be32010d87ce8375f2f864265f5" PRIMARY KEY ("leave_request_id", "file_id"))`);
        await queryRunner.query(`CREATE INDEX "IDX_542d2d6bda35eeb20a0af23749" ON "leave_request_attachments" ("leave_request_id") `);
        await queryRunner.query(`CREATE INDEX "IDX_885cebf0a5aad1e9a685b4b631" ON "leave_request_attachments" ("file_id") `);
        await queryRunner.query(`CREATE TABLE "notification_attachments" ("notificationId" uuid NOT NULL, "fileId" uuid NOT NULL, CONSTRAINT "PK_12ef7b88a9c889ce9894d346915" PRIMARY KEY ("notificationId", "fileId"))`);
        await queryRunner.query(`CREATE INDEX "IDX_a4708bfbc9c74931f86502aa46" ON "notification_attachments" ("notificationId") `);
        await queryRunner.query(`CREATE INDEX "IDX_02baf25cd553aa8dd7a80648d7" ON "notification_attachments" ("fileId") `);
        await queryRunner.query(`ALTER TABLE "loans" ADD "paid_amount" numeric(13,3) NOT NULL DEFAULT '0'`);
        await queryRunner.query(`ALTER TABLE "loans" ADD "eos_at_request" numeric(13,3)`);
        await queryRunner.query(`ALTER TABLE "loans" ADD "exceeds_eos" boolean NOT NULL DEFAULT false`);
        await queryRunner.query(`ALTER TABLE "advances" ADD "repaid_amount" numeric(13,3) NOT NULL DEFAULT '0'`);
        await queryRunner.query(`ALTER TABLE "advances" ADD "carried_to" date`);
        await queryRunner.query(`ALTER TABLE "departments" ADD "manager_id" uuid`);
        await queryRunner.query(`ALTER TABLE "departments" ADD "color" character varying(7)`);
        await queryRunner.query(`ALTER TABLE "bonuses" ADD "payout_method" character varying(10) NOT NULL DEFAULT 'payroll'`);
        await queryRunner.query(`ALTER TABLE "bonuses" ADD "payout_payment_method" character varying(20)`);
        await queryRunner.query(`ALTER TABLE "deductions" ADD "payout_method" character varying(10) NOT NULL DEFAULT 'payroll'`);
        await queryRunner.query(`ALTER TABLE "deductions" ADD "payout_payment_method" character varying(20)`);
        await queryRunner.query(`ALTER TABLE "deductions" ADD "is_disbursed" boolean NOT NULL DEFAULT false`);
        await queryRunner.query(`ALTER TABLE "deductions" ADD "disbursed_by_id" uuid`);
        await queryRunner.query(`ALTER TABLE "deductions" ADD "disbursed_at" TIMESTAMP WITH TIME ZONE`);
        await queryRunner.query(`ALTER TABLE "end_of_service" ADD "payout_method" character varying(10) NOT NULL DEFAULT 'payroll'`);
        await queryRunner.query(`ALTER TABLE "end_of_service" ADD "payout_payment_method" character varying(20)`);
        await queryRunner.query(`ALTER TABLE "end_of_service" ADD "is_disbursed" boolean NOT NULL DEFAULT false`);
        await queryRunner.query(`ALTER TABLE "end_of_service" ADD "disbursed_by_id" uuid`);
        await queryRunner.query(`ALTER TABLE "end_of_service" ADD "disbursed_at" TIMESTAMP WITH TIME ZONE`);
        await queryRunner.query(`ALTER TABLE "salaries" ADD "insurance_enrolled" boolean NOT NULL DEFAULT true`);
        await queryRunner.query(`ALTER TABLE "salaries" ADD "insurance_employee_rate" numeric(6,3)`);
        await queryRunner.query(`ALTER TABLE "salaries" ADD "insurance_employer_rate" numeric(6,3)`);
        await queryRunner.query(`ALTER TABLE "settlements" ADD "payout_method" character varying(10) NOT NULL DEFAULT 'payroll'`);
        await queryRunner.query(`ALTER TABLE "settlements" ADD "payout_payment_method" character varying(20)`);
        await queryRunner.query(`ALTER TABLE "settlements" ADD "payout_date" date`);
        await queryRunner.query(`ALTER TABLE "leave_requests" ADD "substitute_employee_id" uuid`);
        await queryRunner.query(`ALTER TABLE "leave_requests" ADD "substitute_mode" character varying(10)`);
        await queryRunner.query(`ALTER TABLE "leave_requests" ADD "substitute_permissions" text array`);
        await queryRunner.query(`ALTER TABLE "employees" ADD "photo_file_id" uuid`);
        await queryRunner.query(`ALTER TABLE "employees" ADD "manager_id" uuid`);
        await queryRunner.query(`ALTER TABLE "employees" ADD "org_order" integer NOT NULL DEFAULT '0'`);
        await queryRunner.query(`ALTER TABLE "employees" ADD "request_eligibility_days" integer`);
        await queryRunner.query(`ALTER TABLE "payroll_items" ADD "prepaid_eos" numeric(13,3) NOT NULL DEFAULT '0'`);
        await queryRunner.query(`ALTER TABLE "payroll_items" ADD "insurance_base" numeric(13,3) NOT NULL DEFAULT '0'`);
        await queryRunner.query(`ALTER TABLE "payroll_items" ADD "insurance_deduction" numeric(13,3) NOT NULL DEFAULT '0'`);
        await queryRunner.query(`ALTER TABLE "payroll_items" ADD "insurance_employer" numeric(13,3) NOT NULL DEFAULT '0'`);
        await queryRunner.query(`ALTER TABLE "payroll_items" ADD "deferred_debt" numeric(13,3) NOT NULL DEFAULT '0'`);
        await queryRunner.query(`ALTER TABLE "payroll_items" ADD "breakdown" jsonb`);
        await queryRunner.query(`CREATE INDEX "IDX_bcdf921072a19dd2758a628c5c" ON "employees" ("manager_id") `);
        await queryRunner.query(`ALTER TABLE "departments" ADD CONSTRAINT "FK_ef8a4fb89ff96bbe98f1798798c" FOREIGN KEY ("manager_id") REFERENCES "employees"("id") ON DELETE SET NULL ON UPDATE NO ACTION`);
        await queryRunner.query(`ALTER TABLE "deductions" ADD CONSTRAINT "FK_6283bd0f723271b8715e8028aed" FOREIGN KEY ("disbursed_by_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE NO ACTION`);
        await queryRunner.query(`ALTER TABLE "end_of_service" ADD CONSTRAINT "FK_e050ed23d9c962da92ac8b4864e" FOREIGN KEY ("disbursed_by_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE NO ACTION`);
        await queryRunner.query(`ALTER TABLE "leave_requests" ADD CONSTRAINT "FK_2fc6292967fc5be302ded6bdca5" FOREIGN KEY ("substitute_employee_id") REFERENCES "employees"("id") ON DELETE SET NULL ON UPDATE NO ACTION`);
        await queryRunner.query(`ALTER TABLE "employees" ADD CONSTRAINT "FK_11a7b9c85bb52d3e7d5bc25952a" FOREIGN KEY ("photo_file_id") REFERENCES "files"("id") ON DELETE SET NULL ON UPDATE NO ACTION`);
        await queryRunner.query(`ALTER TABLE "employees" ADD CONSTRAINT "FK_bcdf921072a19dd2758a628c5c0" FOREIGN KEY ("manager_id") REFERENCES "employees"("id") ON DELETE SET NULL ON UPDATE NO ACTION`);
        await queryRunner.query(`ALTER TABLE "hr_settings" ADD CONSTRAINT "FK_df38ec90072fcdfb335d8ad4e27" FOREIGN KEY ("tenantId") REFERENCES "tenants"("id") ON DELETE CASCADE ON UPDATE NO ACTION`);
        await queryRunner.query(`ALTER TABLE "audit_logs" ADD CONSTRAINT "FK_889633a4291bcb0bf4680fff234" FOREIGN KEY ("tenantId") REFERENCES "tenants"("id") ON DELETE CASCADE ON UPDATE NO ACTION`);
        await queryRunner.query(`ALTER TABLE "request_approvals" ADD CONSTRAINT "FK_40420a97571657bc7ed40ddacd0" FOREIGN KEY ("tenantId") REFERENCES "tenants"("id") ON DELETE CASCADE ON UPDATE NO ACTION`);
        await queryRunner.query(`ALTER TABLE "permission_delegations" ADD CONSTRAINT "FK_43e608cc1eb5e5a12b8c39b3fa2" FOREIGN KEY ("tenantId") REFERENCES "tenants"("id") ON DELETE CASCADE ON UPDATE NO ACTION`);
        await queryRunner.query(`ALTER TABLE "permission_delegations" ADD CONSTRAINT "FK_8eb1fe89ff3cbc21d3c89bb097b" FOREIGN KEY ("fromEmployeeId") REFERENCES "employees"("id") ON DELETE CASCADE ON UPDATE NO ACTION`);
        await queryRunner.query(`ALTER TABLE "permission_delegations" ADD CONSTRAINT "FK_da8c0b99a6edfe1c25ec180f994" FOREIGN KEY ("toEmployeeId") REFERENCES "employees"("id") ON DELETE CASCADE ON UPDATE NO ACTION`);
        await queryRunner.query(`ALTER TABLE "leave_request_attachments" ADD CONSTRAINT "FK_542d2d6bda35eeb20a0af237497" FOREIGN KEY ("leave_request_id") REFERENCES "leave_requests"("id") ON DELETE CASCADE ON UPDATE CASCADE`);
        await queryRunner.query(`ALTER TABLE "leave_request_attachments" ADD CONSTRAINT "FK_885cebf0a5aad1e9a685b4b631e" FOREIGN KEY ("file_id") REFERENCES "files"("id") ON DELETE CASCADE ON UPDATE CASCADE`);
        await queryRunner.query(`ALTER TABLE "notification_attachments" ADD CONSTRAINT "FK_a4708bfbc9c74931f86502aa465" FOREIGN KEY ("notificationId") REFERENCES "notifications"("id") ON DELETE CASCADE ON UPDATE CASCADE`);
        await queryRunner.query(`ALTER TABLE "notification_attachments" ADD CONSTRAINT "FK_02baf25cd553aa8dd7a80648d77" FOREIGN KEY ("fileId") REFERENCES "files"("id") ON DELETE CASCADE ON UPDATE CASCADE`);

        // سجل التدقيق لكيان بعينه: targets @> ARRAY['employee:…']
        await queryRunner.query(`CREATE INDEX "IDX_audit_logs_targets" ON "audit_logs" USING GIN ("targets")`);

        // القروض القائمة: المسدَّد = أقساطها المدفوعة
        await queryRunner.query(`UPDATE "loans" SET "paid_amount" = CASE
            WHEN "status" = 'completed' THEN "totalAmount"
            ELSE LEAST("totalAmount", "paidInstallments" * "monthlyInstallment") END`);

        // سلف خُصمت فعلاً في مسير صُرف: لا تُخصم ثانية مع الترحيل الجديد
        await queryRunner.query(`UPDATE "advances" a SET "repaid_amount" = a."amount", "status" = 'paid'
            WHERE a."status" IN ('approved', 'paid') AND EXISTS (
              SELECT 1 FROM "payroll_items" i JOIN "payrolls" p ON p."id" = i."payroll_id"
               WHERE i."employee_id" = a."employee_id" AND p."tenant_id"::text = a."tenant_id"
                 AND p."is_disbursed" AND i."advance_deduction" > 0
                 AND p."month" = EXTRACT(MONTH FROM a."repaymentDate")
                 AND p."year" = EXTRACT(YEAR FROM a."repaymentDate")
                 AND p."generatedAt" >= a."createdAt")`);
        await queryRunner.query(`UPDATE "advances" SET "repaid_amount" = "amount" WHERE "status" = 'paid'`);

        // الهيكل التنظيمي ظاهر في الرئيسية لمن يرى الموظفين أصلاً
        await queryRunner.query(`INSERT INTO "permissions" ("name", "displayNameAr", "scope")
            VALUES ('view_org_chart', 'عرض الهيكل التنظيمي', 'tenant') ON CONFLICT ("name") DO NOTHING`);
        await queryRunner.query(`INSERT INTO "roles_permissions_permissions" ("rolesId", "permissionsId")
            SELECT rp."rolesId", n."id" FROM "roles_permissions_permissions" rp
              JOIN "permissions" p ON p."id" = rp."permissionsId" AND p."name" = 'view_employees'
              JOIN "permissions" n ON n."name" = 'view_org_chart'
            ON CONFLICT DO NOTHING`);
    }

    public async down(queryRunner: QueryRunner): Promise<void> {
        await queryRunner.query(`DROP INDEX "public"."IDX_audit_logs_targets"`);
        await queryRunner.query(`ALTER TABLE "notification_attachments" DROP CONSTRAINT "FK_02baf25cd553aa8dd7a80648d77"`);
        await queryRunner.query(`ALTER TABLE "notification_attachments" DROP CONSTRAINT "FK_a4708bfbc9c74931f86502aa465"`);
        await queryRunner.query(`ALTER TABLE "leave_request_attachments" DROP CONSTRAINT "FK_885cebf0a5aad1e9a685b4b631e"`);
        await queryRunner.query(`ALTER TABLE "leave_request_attachments" DROP CONSTRAINT "FK_542d2d6bda35eeb20a0af237497"`);
        await queryRunner.query(`ALTER TABLE "permission_delegations" DROP CONSTRAINT "FK_da8c0b99a6edfe1c25ec180f994"`);
        await queryRunner.query(`ALTER TABLE "permission_delegations" DROP CONSTRAINT "FK_8eb1fe89ff3cbc21d3c89bb097b"`);
        await queryRunner.query(`ALTER TABLE "permission_delegations" DROP CONSTRAINT "FK_43e608cc1eb5e5a12b8c39b3fa2"`);
        await queryRunner.query(`ALTER TABLE "request_approvals" DROP CONSTRAINT "FK_40420a97571657bc7ed40ddacd0"`);
        await queryRunner.query(`ALTER TABLE "audit_logs" DROP CONSTRAINT "FK_889633a4291bcb0bf4680fff234"`);
        await queryRunner.query(`ALTER TABLE "hr_settings" DROP CONSTRAINT "FK_df38ec90072fcdfb335d8ad4e27"`);
        await queryRunner.query(`ALTER TABLE "employees" DROP CONSTRAINT "FK_bcdf921072a19dd2758a628c5c0"`);
        await queryRunner.query(`ALTER TABLE "employees" DROP CONSTRAINT "FK_11a7b9c85bb52d3e7d5bc25952a"`);
        await queryRunner.query(`ALTER TABLE "leave_requests" DROP CONSTRAINT "FK_2fc6292967fc5be302ded6bdca5"`);
        await queryRunner.query(`ALTER TABLE "end_of_service" DROP CONSTRAINT "FK_e050ed23d9c962da92ac8b4864e"`);
        await queryRunner.query(`ALTER TABLE "deductions" DROP CONSTRAINT "FK_6283bd0f723271b8715e8028aed"`);
        await queryRunner.query(`ALTER TABLE "departments" DROP CONSTRAINT "FK_ef8a4fb89ff96bbe98f1798798c"`);
        await queryRunner.query(`DROP INDEX "public"."IDX_bcdf921072a19dd2758a628c5c"`);
        await queryRunner.query(`ALTER TABLE "payroll_items" DROP COLUMN "breakdown"`);
        await queryRunner.query(`ALTER TABLE "payroll_items" DROP COLUMN "deferred_debt"`);
        await queryRunner.query(`ALTER TABLE "payroll_items" DROP COLUMN "insurance_employer"`);
        await queryRunner.query(`ALTER TABLE "payroll_items" DROP COLUMN "insurance_deduction"`);
        await queryRunner.query(`ALTER TABLE "payroll_items" DROP COLUMN "insurance_base"`);
        await queryRunner.query(`ALTER TABLE "payroll_items" DROP COLUMN "prepaid_eos"`);
        await queryRunner.query(`ALTER TABLE "employees" DROP COLUMN "request_eligibility_days"`);
        await queryRunner.query(`ALTER TABLE "employees" DROP COLUMN "org_order"`);
        await queryRunner.query(`ALTER TABLE "employees" DROP COLUMN "manager_id"`);
        await queryRunner.query(`ALTER TABLE "employees" DROP COLUMN "photo_file_id"`);
        await queryRunner.query(`ALTER TABLE "leave_requests" DROP COLUMN "substitute_permissions"`);
        await queryRunner.query(`ALTER TABLE "leave_requests" DROP COLUMN "substitute_mode"`);
        await queryRunner.query(`ALTER TABLE "leave_requests" DROP COLUMN "substitute_employee_id"`);
        await queryRunner.query(`ALTER TABLE "settlements" DROP COLUMN "payout_date"`);
        await queryRunner.query(`ALTER TABLE "settlements" DROP COLUMN "payout_payment_method"`);
        await queryRunner.query(`ALTER TABLE "settlements" DROP COLUMN "payout_method"`);
        await queryRunner.query(`ALTER TABLE "salaries" DROP COLUMN "insurance_employer_rate"`);
        await queryRunner.query(`ALTER TABLE "salaries" DROP COLUMN "insurance_employee_rate"`);
        await queryRunner.query(`ALTER TABLE "salaries" DROP COLUMN "insurance_enrolled"`);
        await queryRunner.query(`ALTER TABLE "end_of_service" DROP COLUMN "disbursed_at"`);
        await queryRunner.query(`ALTER TABLE "end_of_service" DROP COLUMN "disbursed_by_id"`);
        await queryRunner.query(`ALTER TABLE "end_of_service" DROP COLUMN "is_disbursed"`);
        await queryRunner.query(`ALTER TABLE "end_of_service" DROP COLUMN "payout_payment_method"`);
        await queryRunner.query(`ALTER TABLE "end_of_service" DROP COLUMN "payout_method"`);
        await queryRunner.query(`ALTER TABLE "deductions" DROP COLUMN "disbursed_at"`);
        await queryRunner.query(`ALTER TABLE "deductions" DROP COLUMN "disbursed_by_id"`);
        await queryRunner.query(`ALTER TABLE "deductions" DROP COLUMN "is_disbursed"`);
        await queryRunner.query(`ALTER TABLE "deductions" DROP COLUMN "payout_payment_method"`);
        await queryRunner.query(`ALTER TABLE "deductions" DROP COLUMN "payout_method"`);
        await queryRunner.query(`ALTER TABLE "bonuses" DROP COLUMN "payout_payment_method"`);
        await queryRunner.query(`ALTER TABLE "bonuses" DROP COLUMN "payout_method"`);
        await queryRunner.query(`ALTER TABLE "departments" DROP COLUMN "color"`);
        await queryRunner.query(`ALTER TABLE "departments" DROP COLUMN "manager_id"`);
        await queryRunner.query(`ALTER TABLE "advances" DROP COLUMN "carried_to"`);
        await queryRunner.query(`ALTER TABLE "advances" DROP COLUMN "repaid_amount"`);
        await queryRunner.query(`ALTER TABLE "loans" DROP COLUMN "exceeds_eos"`);
        await queryRunner.query(`ALTER TABLE "loans" DROP COLUMN "eos_at_request"`);
        await queryRunner.query(`ALTER TABLE "loans" DROP COLUMN "paid_amount"`);
        await queryRunner.query(`DROP INDEX "public"."IDX_02baf25cd553aa8dd7a80648d7"`);
        await queryRunner.query(`DROP INDEX "public"."IDX_a4708bfbc9c74931f86502aa46"`);
        await queryRunner.query(`DROP TABLE "notification_attachments"`);
        await queryRunner.query(`DROP INDEX "public"."IDX_885cebf0a5aad1e9a685b4b631"`);
        await queryRunner.query(`DROP INDEX "public"."IDX_542d2d6bda35eeb20a0af23749"`);
        await queryRunner.query(`DROP TABLE "leave_request_attachments"`);
        await queryRunner.query(`DROP INDEX "public"."IDX_577ee61787c3aa1d23a37d7152"`);
        await queryRunner.query(`DROP INDEX "public"."IDX_db90e5145a0d134e9805024af9"`);
        await queryRunner.query(`DROP TABLE "permission_delegations"`);
        await queryRunner.query(`DROP INDEX "public"."IDX_0255490492cbbec9fcf0b0d45d"`);
        await queryRunner.query(`DROP INDEX "public"."IDX_616477dd32ecbe878284fedb65"`);
        await queryRunner.query(`DROP TABLE "request_approvals"`);
        await queryRunner.query(`DROP INDEX "public"."IDX_f09b40d69c2488932373effd4e"`);
        await queryRunner.query(`DROP INDEX "public"."IDX_3ee33c20554a6d18d2e681d780"`);
        await queryRunner.query(`DROP INDEX "public"."IDX_208266e070b17cb1fd8be2d5af"`);
        await queryRunner.query(`DROP TABLE "audit_logs"`);
        await queryRunner.query(`DROP TABLE "hr_settings"`);
    }

}
