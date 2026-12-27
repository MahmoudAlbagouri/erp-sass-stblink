// src/modules/inventory/transfers.service.ts
import {
  BadRequestException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { DataSource, EntityManager, Repository } from 'typeorm';
import {
  paginated,
  Paginated,
  resolvePagination,
} from '../../common/dto/pagination.dto';
import { nextDocumentNumber } from '../../common/utils/document-number.util';
import { normalizeSerials } from '../../common/utils/serial.util';
import {
  CreateTransferDto,
  ReceiveTransferDto,
  TransferLineDto,
  TransferQueryDto,
  UpdateTransferDto,
} from './dto/inventory.dto';
import { StockMovementType } from './entities/stock-movement.entity';
import {
  StockTransfer,
  StockTransferLine,
  StockTransferStatus,
} from './entities/stock-transfer.entity';
import { SerialMovesService } from './serial-moves.service';
import { serialProductIds } from './serial-store';
import { assertNoDuplicateProducts, StockService } from './stock.service';
import { WarehousesService } from './warehouses.service';
import {
  isWarehouseAllowed,
  scopedWarehouseIds,
} from '../branches/branch-scope';
import { DomainEvents } from '../../common/events/domain-events';

const REFERENCE_TYPE = 'transfer';
const NUMBER_PREFIX = 'TR-';

/**
 * التحويل بين المخازن على خطوتين:
 *   مسودة ──إرسال──▶ في الطريق ──استلام──▶ مستلَم
 * الإرسال يخصم من المرسِل، والاستلام يضيف للمستلِم ما وصل فعلاً. بينهما
 * البضاعة "في الطريق": ليست في أي مخزن لكنها ما زالت ضمن مخزون الشركة.
 */
@Injectable()
export class TransfersService {
  constructor(
    @InjectRepository(StockTransfer)
    private readonly transfers: Repository<StockTransfer>,
    private readonly stock: StockService,
    private readonly warehouses: WarehousesService,
    private readonly dataSource: DataSource,
    private readonly events: DomainEvents,
    private readonly serialMoves: SerialMovesService,
  ) {}

  // ══════════════════════════ القراءة ══════════════════════════

  async findAll(
    tenantId: string,
    query: TransferQueryDto,
  ): Promise<Paginated<StockTransfer>> {
    const { page, limit, skip } = resolvePagination(query);

    const qb = this.transfers
      .createQueryBuilder('transfer')
      .leftJoinAndSelect('transfer.fromWarehouse', 'fromWarehouse')
      .leftJoinAndSelect('transfer.toWarehouse', 'toWarehouse')
      .loadRelationCountAndMap('transfer.linesCount', 'transfer.lines')
      .where('transfer.tenantId = :tenantId', { tenantId });

    // التحويل يخصّ فرعين: يراه من يتبعه أحد طرفيه
    const allowed = scopedWarehouseIds();
    if (allowed) {
      qb.andWhere(
        '(transfer.fromWarehouseId IN (:...allowed) OR transfer.toWarehouseId IN (:...allowed))',
        { allowed },
      );
    }

    if (query.status) {
      qb.andWhere('transfer.status = :status', { status: query.status });
    }
    if (query.warehouseId) {
      qb.andWhere(
        '(transfer.fromWarehouseId = :warehouseId OR transfer.toWarehouseId = :warehouseId)',
        { warehouseId: query.warehouseId },
      );
    }

    const [data, total] = await qb
      .orderBy('transfer.createdAt', 'DESC')
      .addOrderBy('transfer.id', 'ASC')
      .skip(skip)
      .take(limit)
      .getManyAndCount();

    return paginated(data, total, page, limit);
  }

  async findOne(id: string, tenantId: string): Promise<StockTransfer> {
    const transfer = await this.transfers.findOne({
      where: { id, tenantId },
      relations: [
        'fromWarehouse',
        'toWarehouse',
        'lines',
        'lines.product',
        'lines.product.baseUnit',
      ],
    });
    if (!transfer || !this.concerns(transfer)) {
      throw new NotFoundException('التحويل غير موجود');
    }
    return transfer;
  }

  /** هل أحد طرفي التحويل من مخازن فروع المستخدم؟ */
  private concerns(transfer: {
    fromWarehouseId: string;
    toWarehouseId: string;
  }): boolean {
    return (
      isWarehouseAllowed(transfer.fromWarehouseId) ||
      isWarehouseAllowed(transfer.toWarehouseId)
    );
  }

  // ══════════════════════════ المسودة ══════════════════════════

  async create(
    dto: CreateTransferDto,
    tenantId: string,
    userId?: string,
  ): Promise<StockTransfer> {
    await this.assertValid(
      dto.fromWarehouseId,
      dto.toWarehouseId,
      dto.lines,
      tenantId,
    );

    const id = await this.dataSource.transaction(async (manager) => {
      const transfer = await manager.save(
        manager.create(StockTransfer, {
          tenantId,
          number: await nextDocumentNumber(
            manager,
            'stock_transfers',
            NUMBER_PREFIX,
            tenantId,
          ),
          fromWarehouseId: dto.fromWarehouseId,
          toWarehouseId: dto.toWarehouseId,
          note: dto.note ?? null,
          createdById: userId ?? null,
        }),
      );
      await this.replaceLines(manager, transfer.id, tenantId, dto.lines);
      return transfer.id;
    });

    return this.findOne(id, tenantId);
  }

  async update(
    id: string,
    dto: UpdateTransferDto,
    tenantId: string,
  ): Promise<StockTransfer> {
    const current = await this.findOne(id, tenantId);
    assertStatus(current, StockTransferStatus.DRAFT, 'تعديل');

    const fromWarehouseId = dto.fromWarehouseId ?? current.fromWarehouseId;
    const toWarehouseId = dto.toWarehouseId ?? current.toWarehouseId;
    await this.assertValid(
      fromWarehouseId,
      toWarehouseId,
      dto.lines ?? [],
      tenantId,
    );

    await this.dataSource.transaction(async (manager) => {
      const transfer = await this.lock(manager, id, tenantId);
      assertStatus(transfer, StockTransferStatus.DRAFT, 'تعديل');

      await manager.update(
        StockTransfer,
        { id, tenantId },
        {
          fromWarehouseId,
          toWarehouseId,
          ...(dto.note !== undefined ? { note: dto.note } : {}),
        },
      );
      if (dto.lines) {
        await this.replaceLines(manager, id, tenantId, dto.lines);
      }
    });

    return this.findOne(id, tenantId);
  }

  // ══════════════════════════ دورة التحويل ══════════════════════════

  /** إخراج البضاعة من المخزن المرسِل */
  async send(
    id: string,
    tenantId: string,
    userId?: string,
  ): Promise<StockTransfer> {
    await this.dataSource.transaction(async (manager) => {
      const transfer = await this.lock(manager, id, tenantId);
      assertStatus(transfer, StockTransferStatus.DRAFT, 'إرسال');
      const lines = await this.linesOf(manager, id);

      const results = await this.stock.apply(
        manager,
        tenantId,
        lines.map((line) => ({
          warehouseId: transfer.fromWarehouseId,
          productId: line.productId,
          type: StockMovementType.TRANSFER_OUT,
          quantity: -line.quantity,
          note: `تحويل ${transfer.number}`,
        })),
        { referenceType: REFERENCE_TYPE, referenceId: id, userId },
      );

      for (const [index, line] of lines.entries()) {
        await manager.update(
          StockTransferLine,
          { id: line.id },
          { unitCost: results[index].unitCost },
        );
        await this.stock.adjustInTransit(
          manager,
          tenantId,
          line.productId,
          line.quantity,
        );
      }

      await manager.update(
        StockTransfer,
        { id, tenantId },
        {
          status: StockTransferStatus.IN_TRANSIT,
          sentAt: new Date(),
          sentById: userId ?? null,
        },
      );
      await this.serialMoves.transferSent(
        manager,
        tenantId,
        lines,
        this.serialContext(transfer, userId),
      );
    });

    const sent = await this.findOne(id, tenantId);
    this.events.emit('stock.transfer_sent', {
      tenantId,
      actorUserId: userId,
      transferId: sent.id,
      number: sent.number,
      fromWarehouseId: sent.fromWarehouseId,
      toWarehouseId: sent.toWarehouseId,
    });
    return sent;
  }

  /**
   * استلام البضاعة في المخزن المستلِم. ما لم يُذكر في dto.lines يُستلم كاملاً.
   * الكمية الأقل من المرسلة = عجز: لا تدخل أي مخزن وتظهر على التحويل.
   */
  async receive(
    id: string,
    dto: ReceiveTransferDto,
    tenantId: string,
    userId?: string,
  ): Promise<StockTransfer> {
    let shortLines = 0;
    await this.dataSource.transaction(async (manager) => {
      const transfer = await this.lock(manager, id, tenantId);
      assertStatus(transfer, StockTransferStatus.IN_TRANSIT, 'استلام');
      const lines = await this.linesOf(manager, id);

      const overrides = new Map(
        (dto.lines ?? []).map((l) => [l.productId, l.receivedQuantity]),
      );
      const shortageReasons = new Map(
        (dto.lines ?? []).map((l) => [l.productId, l.shortageReason ?? null]),
      );
      // ما استُلم من الأرقام لكل صنف ذُكر بأرقامه (غير المذكور = لم تُحدَّد)
      const receivedSerials = new Map(
        (dto.lines ?? [])
          .filter((l) => l.serials !== undefined)
          .map((l) => [l.productId, normalizeSerials(l.serials)]),
      );
      for (const productId of overrides.keys()) {
        if (!lines.some((line) => line.productId === productId)) {
          throw new BadRequestException('صنف ليس ضمن هذا التحويل');
        }
      }

      const received = lines.map((line) => {
        const quantity = overrides.get(line.productId) ?? line.quantity;
        if (quantity > line.quantity) {
          throw new BadRequestException(
            'الكمية المستلمة لا يمكن أن تتجاوز المرسلة',
          );
        }
        return { line, quantity };
      });
      shortLines = received.filter((r) => r.quantity < r.line.quantity).length;

      await this.stock.apply(
        manager,
        tenantId,
        received
          .filter(({ quantity }) => quantity > 0)
          .map(({ line, quantity }) => ({
            warehouseId: transfer.toWarehouseId,
            productId: line.productId,
            type: StockMovementType.TRANSFER_IN,
            quantity,
            // الدفعات نفسها التي خرجت بالإرسال
            lotsFrom: { referenceType: REFERENCE_TYPE, referenceId: id },
            note:
              quantity < line.quantity
                ? `تحويل ${transfer.number} — استُلم ${quantity} من ${line.quantity}`
                : `تحويل ${transfer.number}`,
          })),
        { referenceType: REFERENCE_TYPE, referenceId: id, userId },
      );

      for (const { line, quantity } of received) {
        const short = quantity < line.quantity;
        await manager.update(
          StockTransferLine,
          { id: line.id },
          {
            receivedQuantity: quantity,
            // بلا تحديد: كامل = كل المرسَل وصل، وناقص = لا نعرف ما وصل
            receivedSerials:
              receivedSerials.get(line.productId) ??
              (line.serials?.length && !short ? line.serials : null),
            // السبب للعجز وحده: سطر استُلم كاملاً لا سبب له
            shortageReason:
              quantity < line.quantity
                ? (shortageReasons.get(line.productId) ?? null)
                : null,
          },
        );
        // المرسَل كله يخرج من "في الطريق": المستلَم دخل المخزن والعجز فُقد
        await this.stock.adjustInTransit(
          manager,
          tenantId,
          line.productId,
          -line.quantity,
        );
      }

      await manager.update(
        StockTransfer,
        { id, tenantId },
        {
          status: StockTransferStatus.RECEIVED,
          receivedAt: new Date(),
          receivedById: userId ?? null,
        },
      );
      await this.serialMoves.transferReceived(
        manager,
        tenantId,
        received.map(({ line, quantity }) => ({
          productId: line.productId,
          serials: line.serials,
          quantity: line.quantity,
          receivedQuantity: quantity,
          receivedSerials: receivedSerials.get(line.productId),
        })),
        this.serialContext(transfer, userId),
      );
    });

    const received = await this.findOne(id, tenantId);
    this.events.emit('stock.transfer_received', {
      tenantId,
      actorUserId: userId,
      transferId: received.id,
      number: received.number,
      fromWarehouseId: received.fromWarehouseId,
      toWarehouseId: received.toWarehouseId,
      shortLines,
    });
    return received;
  }

  /** إلغاء مسودة، أو إلغاء تحويل في الطريق مع إعادة البضاعة للمرسِل */
  async cancel(
    id: string,
    tenantId: string,
    userId?: string,
  ): Promise<StockTransfer> {
    await this.dataSource.transaction(async (manager) => {
      const transfer = await this.lock(manager, id, tenantId);

      if (transfer.status === StockTransferStatus.IN_TRANSIT) {
        const lines = await this.linesOf(manager, id);
        await this.stock.apply(
          manager,
          tenantId,
          lines.map((line) => ({
            warehouseId: transfer.fromWarehouseId,
            productId: line.productId,
            type: StockMovementType.TRANSFER_IN,
            quantity: line.quantity,
            lotsFrom: { referenceType: REFERENCE_TYPE, referenceId: id },
            note: `إلغاء تحويل ${transfer.number}`,
          })),
          { referenceType: REFERENCE_TYPE, referenceId: id, userId },
        );
        for (const line of lines) {
          await this.stock.adjustInTransit(
            manager,
            tenantId,
            line.productId,
            -line.quantity,
          );
        }
        await this.serialMoves.transferCancelled(
          manager,
          tenantId,
          lines,
          this.serialContext(transfer, userId),
        );
      } else {
        assertStatus(transfer, StockTransferStatus.DRAFT, 'إلغاء');
      }

      await manager.update(
        StockTransfer,
        { id, tenantId },
        { status: StockTransferStatus.CANCELLED },
      );
    });

    return this.findOne(id, tenantId);
  }

  // ══════════════════════════ داخلي ══════════════════════════

  private async assertValid(
    fromWarehouseId: string,
    toWarehouseId: string,
    lines: TransferLineDto[],
    tenantId: string,
  ): Promise<void> {
    if (fromWarehouseId === toWarehouseId) {
      throw new BadRequestException('اختر مخزنين مختلفين للتحويل');
    }
    // الطرف الآخر قد يكون مخزن فرع آخر: الإرسال والاستلام نفساهما يتحققان
    // لاحقاً (عند تحريك الرصيد) أن المنفّذ من فرع المخزن الذي يتحرك رصيده
    await this.warehouses.findActiveByIds(
      [fromWarehouseId, toWarehouseId],
      tenantId,
      undefined,
      { anyBranch: true },
    );
    if (!this.concerns({ fromWarehouseId, toWarehouseId })) {
      throw new ForbiddenException('لا يتبع أيٌّ من المخزنين فروعك');
    }

    const productIds = lines.map((l) => l.productId);
    assertNoDuplicateProducts(productIds);
    await this.stock.loadStockedProducts(productIds, tenantId);
  }

  /** يقفل التحويل حتى نهاية المعاملة: لا يُرسَل أو يُستلَم مرتين بالتزامن */
  private async lock(
    manager: EntityManager,
    id: string,
    tenantId: string,
  ): Promise<StockTransfer> {
    const transfer = await manager.findOne(StockTransfer, {
      where: { id, tenantId },
      lock: { mode: 'pessimistic_write' },
    });
    if (!transfer || !this.concerns(transfer)) {
      throw new NotFoundException('التحويل غير موجود');
    }
    return transfer;
  }

  /** صاحب أحداث الأرقام: التحويل برقمه ومخزنيه */
  private serialContext(transfer: StockTransfer, userId?: string) {
    return {
      referenceType: REFERENCE_TYPE,
      referenceId: transfer.id,
      referenceNumber: transfer.number,
      fromWarehouseId: transfer.fromWarehouseId,
      toWarehouseId: transfer.toWarehouseId,
      userId: userId ?? null,
    };
  }

  private linesOf(
    manager: EntityManager,
    transferId: string,
  ): Promise<StockTransferLine[]> {
    return manager.find(StockTransferLine, { where: { transferId } });
  }

  private async replaceLines(
    manager: EntityManager,
    transferId: string,
    tenantId: string,
    lines: TransferLineDto[],
  ): Promise<void> {
    const tracked = await serialProductIds(manager, tenantId, lines);
    await manager.delete(StockTransferLine, { transferId, tenantId });
    await manager.save(
      lines.map((line) =>
        manager.create(StockTransferLine, {
          transferId,
          tenantId,
          productId: line.productId,
          quantity: line.quantity,
          serials: tracked.has(line.productId)
            ? serialsOrNull(line.serials)
            : null,
        }),
      ),
    );
  }
}

/** الأرقام المكتوبة منظّفة، أو null إن لم يُكتب شيء */
function serialsOrNull(list?: string[] | null): string[] | null {
  const serials = normalizeSerials(list);
  return serials.length ? serials : null;
}

const STATUS_LABEL: Record<StockTransferStatus, string> = {
  [StockTransferStatus.DRAFT]: 'مسودة',
  [StockTransferStatus.IN_TRANSIT]: 'في الطريق',
  [StockTransferStatus.RECEIVED]: 'مستلَم',
  [StockTransferStatus.CANCELLED]: 'ملغي',
};

function assertStatus(
  transfer: StockTransfer,
  expected: StockTransferStatus,
  action: string,
): void {
  if (transfer.status !== expected) {
    throw new BadRequestException(
      `لا يمكن ${action} تحويل حالته "${STATUS_LABEL[transfer.status]}"`,
    );
  }
}
