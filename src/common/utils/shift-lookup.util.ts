// src/common/utils/shift-lookup.util.ts
//
// ورديات الكاشير المفتوحة لقبض من عميل أو سداد لمورد من لوحة التحكم على درج
// وردية (المحاسب يسجّل ما استلمه الكاشير أو دفعه). استعلامات مباشرة لا خدمة:
// المبيعات والمشتريات لا تعتمدان على موديول الكاشير (هو يعتمد عليهما).

import {
  BadRequestException,
  ForbiddenException,
  NotFoundException,
} from '@nestjs/common';
import { EntityManager } from 'typeorm';
import {
  isBranchAllowed,
  scopedBranchIds,
} from '../../modules/branches/branch-scope';

export interface OpenShiftOption {
  id: string;
  deviceName: string;
  deviceCode: string;
  cashierName: string | null;
  openedAt: string;
  branchId: string;
  branchName: string | null;
}

/** الورديات المفتوحة الآن (في فروع المستخدم إن كان مقيَّداً) */
export async function openShifts(
  manager: EntityManager,
  tenantId: string,
): Promise<OpenShiftOption[]> {
  const rows = await manager.query<
    (Omit<OpenShiftOption, 'openedAt'> & { openedAt: Date })[]
  >(
    `SELECT s."id", d."name" AS "deviceName", d."code" AS "deviceCode",
            s."cashierName", s."openedAt", w."branchId", b."name" AS "branchName"
       FROM pos_shifts s
       JOIN pos_devices d ON d."id" = s."deviceId"
       JOIN warehouses w ON w."id" = d."warehouseId"
       LEFT JOIN branches b ON b."id" = w."branchId"
      WHERE s."tenantId" = $1 AND s."status" = 'open'
        AND ($2::uuid[] IS NULL OR w."branchId" = ANY($2::uuid[]))
      ORDER BY s."openedAt" DESC`,
    [tenantId, scopedBranchIds()],
  );
  return rows.map((row) => ({
    ...row,
    openedAt: new Date(row.openedAt).toISOString(),
  }));
}

/** طرق الدفع التي تمر بالوردية: الدرج والشبكة */
const SHIFT_METHODS = ['cash', 'card'];

/**
 * وردية لسند من لوحة التحكم: مفتوحة، في فرع يراه المستخدم، والطريقة نقدي أو
 * شبكة. الوردية المقفّلة لا يُضاف عليها (يغيّر عجزها بعد تقفيلها) — التصحيح
 * على سند قائم وحده يعيد حسابها.
 * @returns فرع الوردية (يصير فرع السند)
 */
export async function shiftForPayment(
  manager: EntityManager,
  tenantId: string,
  shiftId: string,
  method: string,
): Promise<string> {
  const [row] = await manager.query<{ status: string; branchId: string }[]>(
    `SELECT s."status", w."branchId"
       FROM pos_shifts s
       JOIN pos_devices d ON d."id" = s."deviceId"
       JOIN warehouses w ON w."id" = d."warehouseId"
      WHERE s."id" = $1 AND s."tenantId" = $2`,
    [shiftId, tenantId],
  );
  if (!row) throw new NotFoundException('الوردية غير موجودة');
  if (!isBranchAllowed(row.branchId)) {
    throw new ForbiddenException('الوردية في فرع ليس من فروعك');
  }
  if (row.status !== 'open') {
    throw new BadRequestException(
      'الوردية مقفّلة — سجّل السند بلا وردية، أو صحّح سنداً كان عليها',
    );
  }
  if (!SHIFT_METHODS.includes(method)) {
    throw new BadRequestException('السند على وردية يكون نقدياً أو بالشبكة');
  }
  return row.branchId;
}
