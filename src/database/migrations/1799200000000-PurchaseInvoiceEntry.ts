/**
 * إدخال فاتورة الشراء:
 * - purchase_invoices.supplierTotal: الإجمالي المطبوع على فاتورة المورد، لمطابقته
 *   بالإجمالي المحسوب. اختياري: الفواتير القائمة تبقى null.
 * - purchase_invoice_attachments: صور فاتورة المورد (files).
 */
import { MigrationInterface, QueryRunner } from "typeorm";

export class PurchaseInvoiceEntry1799200000000 implements MigrationInterface {
    name = 'PurchaseInvoiceEntry1799200000000'

    public async up(queryRunner: QueryRunner): Promise<void> {
        await queryRunner.query(`ALTER TABLE "purchase_invoices" ADD "supplierTotal" numeric(15,3)`);
        await queryRunner.query(`CREATE TABLE "purchase_invoice_attachments" ("invoiceId" uuid NOT NULL, "fileId" uuid NOT NULL, CONSTRAINT "PK_49b2b485eda27cd6e77a19a8c0e" PRIMARY KEY ("invoiceId", "fileId"))`);
        await queryRunner.query(`CREATE INDEX "IDX_004d3db2a10978b0618b33a6c2" ON "purchase_invoice_attachments" ("invoiceId") `);
        await queryRunner.query(`CREATE INDEX "IDX_831df43925ee513a057ecfb8a7" ON "purchase_invoice_attachments" ("fileId") `);
        await queryRunner.query(`ALTER TABLE "purchase_invoice_attachments" ADD CONSTRAINT "FK_004d3db2a10978b0618b33a6c2e" FOREIGN KEY ("invoiceId") REFERENCES "purchase_invoices"("id") ON DELETE CASCADE ON UPDATE CASCADE`);
        await queryRunner.query(`ALTER TABLE "purchase_invoice_attachments" ADD CONSTRAINT "FK_831df43925ee513a057ecfb8a74" FOREIGN KEY ("fileId") REFERENCES "files"("id") ON DELETE CASCADE ON UPDATE CASCADE`);
    }

    public async down(queryRunner: QueryRunner): Promise<void> {
        await queryRunner.query(`DROP TABLE "purchase_invoice_attachments"`);
        await queryRunner.query(`ALTER TABLE "purchase_invoices" DROP COLUMN "supplierTotal"`);
    }

}
