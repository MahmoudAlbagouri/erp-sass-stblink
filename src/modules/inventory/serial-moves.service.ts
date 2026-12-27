// src/modules/inventory/serial-moves.service.ts
import { Injectable } from '@nestjs/common';
import { EntityManager } from 'typeorm';
import { normalizeSerials } from '../../common/utils/serial.util';
import {
  ProductSerial,
  SerialEvent,
  SerialEventType,
  SerialIssue,
  SerialStatus,
} from './entities/product-serial.entity';
import {
  lockSerial,
  recordSerialEvent,
  SerialContext,
  serialIssueFor,
  trackedProducts,
  upsertSerial,
} from './serial-store';

/** سطر تحويل بأرقامه المرسلة */
export interface TransferSerialLine {
  productId: string;
  serials?: string[] | null;
}

/** سطر تحويل عند الاستلام */
export interface ReceivedSerialLine extends TransferSerialLine {
  quantity: number;
  receivedQuantity: number;
  /** ما استُلم فعلاً من الأرقام. undefined = لم تُحدَّد */
  receivedSerials?: string[] | null;
}

/** سطر جرد بالأرقام التي عُدّت */
export interface StocktakeSerialLine {
  productId: string;
  countedQuantity: number;
  countedAt?: Date | null;
  serials?: string[] | null;
}

interface TransferContext extends SerialContext {
  fromWarehouseId: string;
  toWarehouseId: string;
}

/**
 * حركة الأرقام التسلسلية بين المخازن وفي الجرد. لا يُرفض بها مستند: التحويل
 * يُعاد من طابور المكتب، والجرد يُعتمد على ما عُدّ — ما يخالف يُكتب issue على
 * الحدث للمراجعة. يعمل داخل معاملة المستند.
 */
@Injectable()
export class SerialMovesService {
  // ══════════════════════════ التحويلات ══════════════════════════

  /** إرسال: الأرقام تخرج من المرسِل إلى "في الطريق" */
  async transferSent(
    manager: EntityManager,
    tenantId: string,
    lines: TransferSerialLine[],
    context: TransferContext,
  ): Promise<void> {
    await this.forEachSerial(manager, tenantId, lines, async (product, s) => {
      const existing = await lockSerial(manager, tenantId, product, s);
      const issue = serialIssueFor(existing, context.fromWarehouseId);
      const id = await upsertSerial(manager, tenantId, product, s, existing, {
        status: SerialStatus.IN_TRANSIT,
        warehouseId: context.fromWarehouseId,
        deletedAt: null,
      });
      await recordSerialEvent(
        manager,
        tenantId,
        id,
        SerialEventType.TRANSFER_SENT,
        { ...context, warehouseId: context.fromWarehouseId, issue },
      );
    });
  }

  /**
   * استلام: ما وصل يدخل المستلِم. إن حُدّد ما استُلم فالمرسَل الذي لم يصل
   * "مفقود"؛ وإن لم يُحدَّد والكمية كاملة فكل المرسَل وصل، وناقصة فكله يدخل
   * المستلِم بـ unconfirmed (لا نعرف أيّه فُقد — الجرد يحسمه).
   */
  async transferReceived(
    manager: EntityManager,
    tenantId: string,
    lines: ReceivedSerialLine[],
    context: TransferContext,
  ): Promise<void> {
    const tracked = await trackedProducts(
      manager,
      tenantId,
      lines.map((line) => line.productId),
    );
    const at = context.occurredAt ?? new Date();
    const into = { ...context, warehouseId: context.toWarehouseId };

    for (const line of lines) {
      if (!tracked.has(line.productId)) continue;
      const productId = line.productId;
      const sent = normalizeSerials(line.serials);
      const specified = line.receivedSerials != null;
      const received = specified
        ? normalizeSerials(line.receivedSerials)
        : sent;
      const short = Number(line.receivedQuantity) < Number(line.quantity);
      const sentSet = new Set(sent);

      for (const serial of received) {
        const existing = await lockSerial(manager, tenantId, productId, serial);
        const inTransit = existing?.status === SerialStatus.IN_TRANSIT;
        // بلا تحديد: يُنقل ما زال في الطريق فقط (ما بيع بعد الإرسال يبقى)
        if (!specified && !inTransit) continue;
        let issue: SerialIssue | null;
        if (!specified) issue = short ? 'unconfirmed' : null;
        else if (sentSet.size && !sentSet.has(serial)) issue = 'not_sent';
        else if (inTransit) issue = null;
        else {
          // عُدّ في المستلِم ولم يُرسل بأرقام (شاشة قديمة) أو تغيّر بعد
          // الإرسال: المتوقع أن يكون في المرسِل
          issue = serialIssueFor(existing, context.fromWarehouseId);
        }
        const id = await upsertSerial(
          manager,
          tenantId,
          productId,
          serial,
          existing,
          {
            status: SerialStatus.IN_STOCK,
            warehouseId: context.toWarehouseId,
            deletedAt: null,
          },
        );
        await recordSerialEvent(
          manager,
          tenantId,
          id,
          SerialEventType.TRANSFER_RECEIVED,
          { ...into, occurredAt: at, issue },
        );
      }

      if (!specified) continue;
      const receivedSet = new Set(received);
      for (const serial of sent) {
        if (receivedSet.has(serial)) continue;
        const existing = await lockSerial(manager, tenantId, productId, serial);
        // ما تغيّر بعد الإرسال (بيع من المرسِل مثلاً) لا يُعلَّم مفقوداً
        if (existing?.status !== SerialStatus.IN_TRANSIT) continue;
        await manager.update(
          ProductSerial,
          { id: existing.id },
          { status: SerialStatus.MISSING },
        );
        await recordSerialEvent(
          manager,
          tenantId,
          existing.id,
          SerialEventType.TRANSFER_MISSING,
          { ...context, warehouseId: context.fromWarehouseId, occurredAt: at },
        );
      }
    }
  }

  /** إلغاء تحويل في الطريق: ما زال في الطريق يعود للمرسِل */
  async transferCancelled(
    manager: EntityManager,
    tenantId: string,
    lines: TransferSerialLine[],
    context: TransferContext,
  ): Promise<void> {
    await this.forEachSerial(manager, tenantId, lines, async (product, s) => {
      const existing = await lockSerial(manager, tenantId, product, s);
      if (existing?.status !== SerialStatus.IN_TRANSIT) return;
      await manager.update(
        ProductSerial,
        { id: existing.id },
        { status: SerialStatus.IN_STOCK, warehouseId: context.fromWarehouseId },
      );
      await recordSerialEvent(
        manager,
        tenantId,
        existing.id,
        SerialEventType.TRANSFER_CANCELLED,
        { ...context, warehouseId: context.fromWarehouseId },
      );
    });
  }

  // ══════════════════════════ الجرد ══════════════════════════

  /**
   * اعتماد جرد: لكل صنف يتتبع أرقامه وعُدّت أرقامه (أو عُدّ صفراً) — ما وُجد
   * وليس مسجّلاً هنا يدخل المخزن (stocktake_found)، والمسجّل هنا ولم يُعثر
   * عليه يصير مفقوداً. رقم تحرّك بعد لحظة عدّ الصنف (بيع أو استلام) يُترك:
   * حالته الآن أصدق من العدّ. الكميات تُسوّى بالمعدود كالمعتاد.
   */
  async stocktakePosted(
    manager: EntityManager,
    tenantId: string,
    lines: StocktakeSerialLine[],
    context: SerialContext & { warehouseId: string },
  ): Promise<void> {
    const tracked = await trackedProducts(
      manager,
      tenantId,
      lines.map((line) => line.productId),
    );
    const at = context.occurredAt ?? new Date();

    for (const line of lines) {
      if (!tracked.has(line.productId)) continue;
      const counted = normalizeSerials(line.serials);
      // عُدّت الكمية بلا أرقام: لا نعرف أيّها موجود
      if (!counted.length && Number(line.countedQuantity) !== 0) continue;
      const productId = line.productId;
      const movedAfter = await this.movedAfter(
        manager,
        tenantId,
        productId,
        line.countedAt ?? null,
      );
      const countedSet = new Set(counted);

      for (const serial of counted) {
        const existing = await lockSerial(manager, tenantId, productId, serial);
        if (existing && movedAfter.has(existing.id)) continue;
        const issue = serialIssueFor(existing, context.warehouseId);
        if (!issue) continue; // في مكانه
        const id = await upsertSerial(
          manager,
          tenantId,
          productId,
          serial,
          existing,
          {
            status: SerialStatus.IN_STOCK,
            warehouseId: context.warehouseId,
            deletedAt: null,
          },
        );
        await recordSerialEvent(
          manager,
          tenantId,
          id,
          SerialEventType.STOCKTAKE_FOUND,
          { ...context, occurredAt: at, issue },
        );
      }

      const here = await manager.find(ProductSerial, {
        where: {
          tenantId,
          productId,
          warehouseId: context.warehouseId,
          status: SerialStatus.IN_STOCK,
        },
        lock: { mode: 'pessimistic_write' },
      });
      for (const row of here) {
        if (countedSet.has(row.serial) || movedAfter.has(row.id)) continue;
        await manager.update(
          ProductSerial,
          { id: row.id },
          { status: SerialStatus.MISSING },
        );
        await recordSerialEvent(
          manager,
          tenantId,
          row.id,
          SerialEventType.STOCKTAKE_MISSING,
          { ...context, occurredAt: at },
        );
      }
    }
  }

  // ══════════════════════════ داخلي ══════════════════════════

  /** يمرّ على كل رقم مكتوب لصنف يتتبع أرقامه */
  private async forEachSerial(
    manager: EntityManager,
    tenantId: string,
    lines: TransferSerialLine[],
    run: (productId: string, serial: string) => Promise<void>,
  ): Promise<void> {
    const withSerials = lines.filter((line) => line.serials?.length);
    if (!withSerials.length) return;
    const tracked = await trackedProducts(
      manager,
      tenantId,
      withSerials.map((line) => line.productId),
    );
    for (const line of withSerials) {
      if (!tracked.has(line.productId)) continue;
      for (const serial of normalizeSerials(line.serials)) {
        await run(line.productId, serial);
      }
    }
  }

  /** أرقام الصنف التي لها حدث بعد لحظة العدّ (null = لا وقت عدّ: لا شيء) */
  private async movedAfter(
    manager: EntityManager,
    tenantId: string,
    productId: string,
    countedAt: Date | null,
  ): Promise<Set<string>> {
    if (!countedAt) return new Set();
    const rows = await manager
      .createQueryBuilder(SerialEvent, 'e')
      .select('DISTINCT e.serialId', 'serialId')
      .innerJoin(ProductSerial, 's', 's.id = e.serialId')
      .where('e.tenantId = :tenantId', { tenantId })
      .andWhere('s.productId = :productId', { productId })
      .andWhere('e.occurredAt > :countedAt', { countedAt })
      .getRawMany<{ serialId: string }>();
    return new Set(rows.map((row) => row.serialId));
  }
}
