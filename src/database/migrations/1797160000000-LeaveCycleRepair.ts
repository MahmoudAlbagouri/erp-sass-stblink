import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * تصحيح أرصدة الإجازات القائمة (بيانات فقط، بلا تغيير في الجداول):
 *
 * 1. بعد تسوية كاملة كانت الدورة الجديدة تبدأ وعليها ما سُوّي في القديمة، فيبقى
 *    الرصيد صفراً شهوراً. يبقى عليها ما سُوّي جزئياً بعد التسوية الكاملة وحده.
 * 2. كان رصيد جديد يُفتح مع كل سنة ميلادية من بداية العقد، فما سُوّي عليه قبل
 *    ذكرى التعيين لا تعرفه الدورة المفتوحة: يُنقل إليها.
 */
export class LeaveCycleRepair1797160000000 implements MigrationInterface {
  name = 'LeaveCycleRepair1797160000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      UPDATE leave_balances b
         SET "consumedDays" = COALESCE((
               SELECT SUM(p.unused_leave_days) FROM settlements p
                WHERE p.employee_id = f.employee_id
                  AND p.created_at > f.created_at
                  AND EXTRACT(YEAR FROM p.settlement_date) = b.year), 0)
        FROM (
          SELECT DISTINCT ON (s.employee_id, EXTRACT(YEAR FROM s.settlement_date))
                 s.employee_id, s.settlement_date, s.created_at
            FROM settlements s
            JOIN leave_balance_history h
              ON h.reference_id = s.id AND h.action = 'SETTLEMENT'
             AND h.notes LIKE 'تسوية كاملة%'
           ORDER BY s.employee_id, EXTRACT(YEAR FROM s.settlement_date),
                    s.created_at DESC) f
       WHERE b.employee_id = f.employee_id
         AND b.year = EXTRACT(YEAR FROM f.settlement_date)
         AND b.accrual_start_date = f.settlement_date`);

    await queryRunner.query(`
      WITH open AS (
        SELECT DISTINCT ON (employee_id) id, employee_id, year
          FROM leave_balances
         ORDER BY employee_id, accrual_start_date DESC NULLS LAST, year ASC),
      stale AS (
        SELECT b.id, o.id AS open_id, b."consumedDays" AS days
          FROM leave_balances b
          JOIN open o ON o.employee_id = b.employee_id AND b.year > o.year
         WHERE b."consumedDays" <> 0),
      moved AS (
        SELECT open_id AS id, SUM(days)::int AS add_days, NULL::int AS set_days
          FROM stale GROUP BY open_id
        UNION ALL
        SELECT id, NULL, 0 FROM stale)
      UPDATE leave_balances b
         SET "consumedDays" = COALESCE(m.set_days, b."consumedDays" + m.add_days)
        FROM moved m
       WHERE m.id = b.id`);
  }

  public async down(): Promise<void> {
    // تصحيح بيانات: القيم القديمة كانت خاطئة ولا تُستعاد
  }
}
