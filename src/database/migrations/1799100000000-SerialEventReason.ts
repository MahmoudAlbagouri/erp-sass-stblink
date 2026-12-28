/**
 * الأرقام التسلسلية في تسويات المخزون:
 * - serial_events.reason: لماذا دخلت الوحدة أو خرجت (سبب التسوية أو فرق
 *   الجرد، أو damage للمرتجع التالف)، منسوخ من المستند وقت الحدث.
 * الأحداث الجديدة (opening / adjusted_in / adjusted_out) والمشكلة
 * already_in_stock في أعمدة varchar قائمة: لا تحتاج تغييراً. العمود اختياري:
 * لا يمس بيانات قائمة.
 */
import { MigrationInterface, QueryRunner } from "typeorm";

export class SerialEventReason1799100000000 implements MigrationInterface {
    name = 'SerialEventReason1799100000000'

    public async up(queryRunner: QueryRunner): Promise<void> {
        await queryRunner.query(`ALTER TABLE "serial_events" ADD "reason" character varying(30)`);
    }

    public async down(queryRunner: QueryRunner): Promise<void> {
        await queryRunner.query(`ALTER TABLE "serial_events" DROP COLUMN "reason"`);
    }

}
