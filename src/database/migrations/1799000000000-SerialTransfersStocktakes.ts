/**
 * نقل الأرقام التسلسلية في التحويلات والجرد:
 * - stock_transfer_lines.serials (المرسَل) وreceivedSerials (ما استُلم فعلاً).
 * - stocktake_lines.serials (ما عُدّ).
 * حالتا الرقم الجديدتان (in_transit / missing) وأحداثه في أعمدة varchar
 * قائمة: لا تحتاج تغييراً. كل الأعمدة اختيارية: لا تمس بيانات قائمة.
 */
import { MigrationInterface, QueryRunner } from "typeorm";

export class SerialTransfersStocktakes1799000000000 implements MigrationInterface {
    name = 'SerialTransfersStocktakes1799000000000'

    public async up(queryRunner: QueryRunner): Promise<void> {
        await queryRunner.query(`ALTER TABLE "stocktake_lines" ADD "serials" jsonb`);
        await queryRunner.query(`ALTER TABLE "stock_transfer_lines" ADD "serials" jsonb`);
        await queryRunner.query(`ALTER TABLE "stock_transfer_lines" ADD "receivedSerials" jsonb`);
    }

    public async down(queryRunner: QueryRunner): Promise<void> {
        await queryRunner.query(`ALTER TABLE "stock_transfer_lines" DROP COLUMN "receivedSerials"`);
        await queryRunner.query(`ALTER TABLE "stock_transfer_lines" DROP COLUMN "serials"`);
        await queryRunner.query(`ALTER TABLE "stocktake_lines" DROP COLUMN "serials"`);
    }

}
