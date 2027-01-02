// src/modules/zatca/zatca-documents.service.ts
import { Injectable, NotFoundException } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import { DataSource } from 'typeorm';
import {
  type Paginated,
  paginated,
  resolvePagination,
} from '../../common/dto/pagination.dto';
import { scopedWarehouseIds } from '../branches/branch-scope';
import { ZatcaDocumentQueryDto } from './dto/zatca.dto';
import type { ZatcaDocument } from './entities/zatca.entity';

export type ZatcaDocumentRow = Pick<
  ZatcaDocument,
  | 'id'
  | 'sourceType'
  | 'sourceId'
  | 'number'
  | 'standard'
  | 'status'
  | 'messages'
  | 'attempts'
  | 'issuedAt'
  | 'decidedAt'
  | 'nextAttemptAt'
> & { unitName: string; total: number; customerName: string | null };

const FROM = `FROM zatca_documents d
  JOIN zatca_units u ON u."id" = d."unitId"
  LEFT JOIN sales_invoices i ON d."sourceType" = 'invoice' AND i."id" = d."sourceId"
  LEFT JOIN sales_returns r ON d."sourceType" = 'return' AND r."id" = d."sourceId"
  LEFT JOIN customers c ON c."id" = COALESCE(i."customerId", r."customerId")
 WHERE d."tenantId" = $1 AND d."status" <> 'superseded'
   AND ($2::uuid[] IS NULL OR COALESCE(i."warehouseId", r."warehouseId") = ANY($2))`;

/** قائمة المستندات لدى الهيئة، مقيّدة بفروع المستخدم كالفواتير نفسها */
@Injectable()
export class ZatcaDocumentsService {
  constructor(@InjectDataSource() private readonly dataSource: DataSource) {}

  async findAll(
    tenantId: string,
    query: ZatcaDocumentQueryDto,
  ): Promise<Paginated<ZatcaDocumentRow>> {
    const { page, limit, skip } = resolvePagination(query);
    const where = `${FROM} AND ($3::text IS NULL OR d."status" = $3)
      AND ($4::text IS NULL OR d."number" ILIKE '%' || $4 || '%')`;
    const params = [
      tenantId,
      scopedWarehouseIds(),
      query.status ?? null,
      query.search?.trim() || null,
    ];
    const [rows, [{ count }]] = await Promise.all([
      this.dataSource.query<ZatcaDocumentRow[]>(
        `SELECT d."id", d."sourceType", d."sourceId", d."number", d."standard",
                d."status", d."messages", d."attempts", d."issuedAt",
                d."decidedAt", d."nextAttemptAt", u."name" AS "unitName",
                COALESCE(i."total", r."total") AS "total", c."name" AS "customerName"
           ${where}
          ORDER BY d."issuedAt" DESC, d."id" LIMIT $5 OFFSET $6`,
        [...params, limit, skip],
      ),
      this.dataSource.query<{ count: number }[]>(
        `SELECT COUNT(*)::int AS "count" ${where}`,
        params,
      ),
    ]);
    return paginated(
      rows.map((row) => ({ ...row, total: Number(row.total) })),
      count,
      page,
      limit,
    );
  }

  async assertVisible(id: string, tenantId: string): Promise<void> {
    const rows = await this.dataSource.query<unknown[]>(
      `SELECT 1 ${FROM} AND d."id" = $3`,
      [tenantId, scopedWarehouseIds(), id],
    );
    if (!rows.length) throw new NotFoundException('المستند غير موجود');
  }
}
