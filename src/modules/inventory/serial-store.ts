// src/modules/inventory/serial-store.ts
// أدوات مشتركة لكتابة الأرقام التسلسلية ودفتر أحداثها داخل معاملة المستند:
// يستعملها SerialsService (الشراء والبيع والمرتجع) وSerialMovesService
// (التحويلات والجرد).
import { BadRequestException } from '@nestjs/common';
import { EntityManager, In } from 'typeorm';
import { Product } from '../catalog/entities/product.entity';
import {
  ProductSerial,
  SerialEvent,
  SerialEventType,
  SerialIssue,
  SerialStatus,
} from './entities/product-serial.entity';
import { StockAdjustmentReason } from './entities/stock-movement.entity';

/** المستند صاحب الحدث */
export interface SerialContext {
  referenceType: string;
  referenceId: string;
  referenceNumber?: string | null;
  warehouseId?: string | null;
  occurredAt?: Date;
  userId?: string | null;
}

/** الأصناف التي تتتبع أرقامها من قائمة (المحذوف معها: المستند وقع) */
export async function trackedProducts(
  manager: EntityManager,
  tenantId: string,
  productIds: string[],
): Promise<Map<string, Product>> {
  if (!productIds.length) return new Map();
  const products = await manager.find(Product, {
    where: {
      id: In([...new Set(productIds)]),
      tenantId,
      tracksSerials: true,
    },
    withDeleted: true,
  });
  return new Map(products.map((p) => [p.id, p]));
}

/**
 * أصناف الأسطر التي كُتبت لها أرقام وهي تتتبعها فعلاً — ما سواها تُهمل أرقامه
 * (لا تُحفظ على المستند)
 */
export async function serialProductIds(
  manager: EntityManager,
  tenantId: string,
  lines: { productId: string; serials?: string[] | null }[],
): Promise<Set<string>> {
  const ids = lines
    .filter((line) => line.serials?.length)
    .map((line) => line.productId);
  if (!ids.length) return new Set();
  return new Set((await trackedProducts(manager, tenantId, ids)).keys());
}

/** الرقم بقفل كتابة (والمشطوب معه: يُعاد إحياؤه بدل تكرار الصف) */
export function lockSerial(
  manager: EntityManager,
  tenantId: string,
  productId: string,
  serial: string,
): Promise<ProductSerial | null> {
  return manager.findOne(ProductSerial, {
    where: { tenantId, productId, serial },
    withDeleted: true,
    lock: { mode: 'pessimistic_write' },
  });
}

/** يحدّث الرقم أو ينشئه، ويعيد معرّفه */
export async function upsertSerial(
  manager: EntityManager,
  tenantId: string,
  productId: string,
  serial: string,
  existing: ProductSerial | null,
  fields: Partial<ProductSerial>,
): Promise<string> {
  if (existing) {
    await manager.update(ProductSerial, { id: existing.id }, fields);
    return existing.id;
  }
  try {
    const saved = await manager.save(
      manager.create(ProductSerial, {
        tenantId,
        productId,
        serial,
        ...fields,
        deletedAt: null,
      }),
    );
    return saved.id;
  } catch (error) {
    if ((error as { code?: string })?.code === '23505') {
      throw new BadRequestException(
        `الرقم ${serial} يُسجَّل الآن في مستند آخر — أعد المحاولة`,
      );
    }
    throw error;
  }
}

/** سطر في دفتر الأحداث (لا يُعدَّل) */
export async function recordSerialEvent(
  manager: EntityManager,
  tenantId: string,
  serialId: string,
  event: SerialEventType,
  context: SerialContext & {
    issue?: SerialIssue | null;
    note?: string | null;
    reason?: StockAdjustmentReason | null;
  },
): Promise<void> {
  await manager.insert(SerialEvent, {
    tenantId,
    serialId,
    event,
    referenceType: context.referenceType,
    referenceId: context.referenceId,
    referenceNumber: context.referenceNumber ?? null,
    warehouseId: context.warehouseId ?? null,
    issue: context.issue ?? null,
    note: context.note ?? null,
    reason: context.reason ?? null,
    occurredAt: context.occurredAt ?? new Date(),
    createdById: context.userId ?? null,
  });
}

/**
 * لماذا لا يُنتظر هذا الرقم في هذا المخزن الآن (المتوقع: في المخزن هنا).
 * null = سليم. لا يُرفض به شيء: يُكتب على الحدث للمراجعة.
 */
export function serialIssueFor(
  existing: ProductSerial | null,
  warehouseId?: string | null,
): SerialIssue | null {
  if (!existing || existing.deletedAt) return 'not_received';
  switch (existing.status) {
    case SerialStatus.IN_TRANSIT:
      return 'in_transit';
    case SerialStatus.MISSING:
      return 'was_missing';
    case SerialStatus.WRITTEN_OFF:
      return 'written_off';
    case SerialStatus.SOLD:
    case SerialStatus.SUPPLIER_RETURNED:
      return 'already_sold';
    default:
      return warehouseId &&
        existing.warehouseId &&
        existing.warehouseId !== warehouseId
        ? 'other_warehouse'
        : null;
  }
}

/**
 * لماذا لا يُنتظر دخول هذا الرقم المخزن (تسوية أو رصيد افتتاحي). المتوقع:
 * وحدة ليست في مخازننا — غير مسجّلة، أو مفقودة فوُجدت. null = سليم
 */
export function incomingIssueFor(
  existing: ProductSerial | null,
  warehouseId: string,
): SerialIssue | null {
  if (!existing || existing.deletedAt) return null;
  if (
    existing.status === SerialStatus.IN_STOCK &&
    (!existing.warehouseId || existing.warehouseId === warehouseId)
  ) {
    return 'already_in_stock';
  }
  return serialIssueFor(existing, warehouseId);
}
