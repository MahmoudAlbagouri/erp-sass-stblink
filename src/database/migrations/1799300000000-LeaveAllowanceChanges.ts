import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * سجل بدل الإجازة (`leave_allowance_changes`): أيام الإجازة السنوية بتاريخ سريان
 * كل تغيير. يُفتح لكل عقد قائم من دورات رصيده: أيام أول دورة من بداية العقد، ثم
 * كل دورة تغيّر سقفها من بدايتها — فلا يتغير رصيد أحد. والتسوية تحفظ كشفها
 * (`statement`): سنواتها وما تغيّر من راتب وبدل حتى يومها.
 */
export class LeaveAllowanceChanges1799300000000 implements MigrationInterface {
  name = 'LeaveAllowanceChanges1799300000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `CREATE TABLE "leave_allowance_changes" ("id" uuid NOT NULL DEFAULT uuid_generate_v4(), "tenantId" uuid NOT NULL, "createdAt" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(), "updatedAt" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(), "deletedAt" TIMESTAMP WITH TIME ZONE, "contractId" uuid NOT NULL, "employeeId" uuid NOT NULL, "effectiveFrom" date NOT NULL, "days" integer NOT NULL, "reason" character varying(20) NOT NULL, "note" text, "appliedAt" TIMESTAMP WITH TIME ZONE, "createdById" uuid, "createdByName" character varying(150), CONSTRAINT "PK_179d5c0cd9d08247d34b13185d8" PRIMARY KEY ("id"))`,
    );
    await queryRunner.query(
      `CREATE INDEX "IDX_db5f29b4e8d1d6124b83215501" ON "leave_allowance_changes" ("tenantId") `,
    );
    await queryRunner.query(
      `CREATE INDEX "IDX_d3e4681b105010b840291ba5be" ON "leave_allowance_changes" ("tenantId", "employeeId") `,
    );
    await queryRunner.query(
      `CREATE UNIQUE INDEX "IDX_4db817f56c17a4e6ed558aa123" ON "leave_allowance_changes" ("contractId", "effectiveFrom") WHERE "deletedAt" IS NULL`,
    );
    await queryRunner.query(
      `ALTER TABLE "leave_allowance_changes" ADD CONSTRAINT "FK_db5f29b4e8d1d6124b832155014" FOREIGN KEY ("tenantId") REFERENCES "tenants"("id") ON DELETE CASCADE ON UPDATE NO ACTION`,
    );
    await queryRunner.query(
      `ALTER TABLE "leave_allowance_changes" ADD CONSTRAINT "FK_6af2cdd80d6ef2998d2ebf3f2b7" FOREIGN KEY ("contractId") REFERENCES "employee_contracts"("id") ON DELETE CASCADE ON UPDATE NO ACTION`,
    );
    await queryRunner.query(`ALTER TABLE "settlements" ADD "statement" jsonb`);
    await queryRunner.query(`
      INSERT INTO "leave_allowance_changes"
        ("tenantId", "contractId", "employeeId", "effectiveFrom", "days", "reason", "appliedAt")
      WITH cycles AS (
        SELECT c.id AS contract_id, c.employee_id, t.id AS tenant_id,
               c."startDate" AS start_date,
               COALESCE(b."totalAllowance", c."annualLeaveDays") AS days,
               b.accrual_start_date, b.year,
               ROW_NUMBER() OVER (PARTITION BY c.id
                 ORDER BY b.accrual_start_date ASC, b.year DESC) AS n
          FROM "employee_contracts" c
          JOIN "tenants" t ON t.id::text = c.tenant_id
          LEFT JOIN "leave_balances" b
            ON b.employee_id = c.employee_id AND b.tenant_id = c.tenant_id
           AND b.accrual_start_date IS NOT NULL
      ), dated AS (
        SELECT DISTINCT ON (contract_id, effective)
               contract_id, employee_id, tenant_id, days, effective
          FROM (SELECT *, CASE WHEN n = 1 THEN start_date
                               ELSE GREATEST(accrual_start_date, start_date)
                          END AS effective FROM cycles) x
         ORDER BY contract_id, effective, n DESC
      ), marked AS (
        SELECT *, LAG(days) OVER (PARTITION BY contract_id ORDER BY effective) AS previous
          FROM dated
      )
      SELECT tenant_id, contract_id, employee_id, effective, days, 'opening', now()
        FROM marked
       WHERE previous IS DISTINCT FROM days
    `);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`ALTER TABLE "settlements" DROP COLUMN "statement"`);
    await queryRunner.query(`DROP TABLE "leave_allowance_changes"`);
  }
}
