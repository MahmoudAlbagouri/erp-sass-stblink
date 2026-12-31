import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * ربط المستحقات بالمسير الذي صُرفت معه (`paid_payroll_id`) وترحيل ما فاته مسير
 * شهره (`carried_to`)، وتفصيل القسيمة (`pay_lines`)، وطريقة سداد القروض والسلف
 * (`repayment_method`) وما حُصّل منها مباشرة (`employee_debt_payments`).
 *
 * ما دخل مسيراً مصروفاً من قبل يُعلَّم مصروفاً معه: كان مسجَّلاً قبل إعداد مسير
 * شهره. ما سُجّل بعده لم يُدفع، فيبقى غير مصروف.
 */
export class PayrollPayoutLinks1799400000000 implements MigrationInterface {
  name = 'PayrollPayoutLinks1799400000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    for (const table of ['bonuses', 'settlements', 'end_of_service']) {
      await queryRunner.query(
        `ALTER TABLE "${table}" ADD "paid_payroll_id" uuid, ADD "carried_to" date`,
      );
    }
    for (const table of ['loans', 'advances']) {
      await queryRunner.query(
        `ALTER TABLE "${table}" ADD "repayment_method" character varying(10) NOT NULL DEFAULT 'payroll'`,
      );
    }
    await queryRunner.query(`ALTER TABLE "payroll_items" ADD "pay_lines" jsonb`);
    await queryRunner.query(
      `CREATE TABLE "employee_debt_payments" ("id" uuid NOT NULL DEFAULT uuid_generate_v4(), "tenant_id" uuid NOT NULL, "employee_id" uuid NOT NULL, "kind" character varying(10) NOT NULL, "debt_id" uuid NOT NULL, "amount" numeric(13,3) NOT NULL, "payment_method" character varying(20) NOT NULL, "paid_on" date NOT NULL, "note" text, "recorded_by_id" uuid, "recorded_by_name" character varying(150), "cancelled_at" TIMESTAMP WITH TIME ZONE, "cancelled_by_id" uuid, "cancel_reason" character varying(20), "created_at" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(), CONSTRAINT "PK_ff55fdbd6eeba6476de86acec3a" PRIMARY KEY ("id"))`,
    );
    await queryRunner.query(
      `CREATE INDEX "IDX_f969011d73373852244b8409f1" ON "employee_debt_payments" ("tenant_id", "debt_id") `,
    );
    await queryRunner.query(
      `CREATE INDEX "IDX_e35e625518bc375cf9859af89d" ON "employee_debt_payments" ("tenant_id", "employee_id", "paid_on") `,
    );
    await queryRunner.query(
      `ALTER TABLE "employee_debt_payments" ADD CONSTRAINT "FK_28a0980dc02be94d814a2606b8e" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE CASCADE ON UPDATE NO ACTION`,
    );

    const backfill = [
      ['bonuses', '"payoutDate"', '"createdAt"', `AND s."status" = 'approved'`],
      ['settlements', '"settlement_date"', '"created_at"', ''],
      ['end_of_service', '"payoutDate"', '"createdAt"', ''],
    ];
    for (const [table, due, created, extra] of backfill) {
      await queryRunner.query(`
        UPDATE "${table}" s SET "paid_payroll_id" = p."id"
          FROM "payrolls" p JOIN "payroll_items" i ON i."payroll_id" = p."id"
         WHERE i."employee_id" = s."employee_id"
           AND p."tenant_id"::text = s."tenant_id"::text
           AND p."is_disbursed"
           AND p."month" = EXTRACT(MONTH FROM s.${due})
           AND p."year" = EXTRACT(YEAR FROM s.${due})
           AND p."generatedAt" >= s.${created}
           AND s."payout_method" = 'payroll' AND NOT s."is_disbursed" ${extra}`);
    }
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`DROP TABLE "employee_debt_payments"`);
    await queryRunner.query(
      `ALTER TABLE "payroll_items" DROP COLUMN "pay_lines"`,
    );
    for (const table of ['advances', 'loans']) {
      await queryRunner.query(
        `ALTER TABLE "${table}" DROP COLUMN "repayment_method"`,
      );
    }
    for (const table of ['end_of_service', 'settlements', 'bonuses']) {
      await queryRunner.query(
        `ALTER TABLE "${table}" DROP COLUMN "carried_to", DROP COLUMN "paid_payroll_id"`,
      );
    }
  }
}
