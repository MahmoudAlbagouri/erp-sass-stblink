// src/modules/catalog/price-lists.service.ts — قوائم الأسعار وحساب سعر السطر
import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import Decimal from 'decimal.js';
import { DataSource, EntityManager, In, Repository } from 'typeorm';
import {
  paginated,
  Paginated,
  resolvePagination,
} from '../../common/dto/pagination.dto';
import { tenantCalendarOf } from '../../common/utils/timezone.util';
import {
  CreatePriceListDto,
  PriceListItemDto,
  PriceListQueryDto,
  ResolvePriceLineDto,
  UpdatePriceListDto,
} from './dto/price-list.dto';
import { PriceList, PriceListItem } from './entities/price-list.entity';
import { Product } from './entities/product.entity';

/** من أين جاء سعر السطر */
export type PriceSource = 'list' | 'adjustment' | 'product';

/** لماذا لم تُطبَّق القائمة */
export type PriceListSkipReason = 'inactive' | 'not_started' | 'expired';

export interface ResolvedPrice {
  productId: string;
  unitId: string;
  quantity: number;
  /** سعر الوحدة بأساس سعر الصنف (شامل الضريبة إن كان سعر الصنف شاملاً) */
  price: number;
  source: PriceSource;
  /** الشريحة المطبقة (الكمية الدنيا) حين source = list */
  minQuantity: number | null;
  /** رُفع السعر إلى أقل سعر بيع للصنف */
  raisedToMinimum: boolean;
}

export interface ResolvedPrices {
  priceList: { id: string; name: string } | null;
  /** القائمة طُبِّقت؟ (موجودة ونشطة وفي فترة سريانها) */
  applied: boolean;
  skipReason: PriceListSkipReason | null;
  lines: ResolvedPrice[];
}

export interface PriceListItemView {
  id: string;
  productId: string;
  productName: string;
  sku: string;
  unitId: string;
  unitName: string;
  factor: number;
  minQuantity: number;
  price: number;
  /** سعر الصنف نفسه لنفس الوحدة (للمقارنة في الشاشة) */
  productPrice: number;
}

export type PriceListView = PriceList & { items: PriceListItemView[] };

/** دقة سعر الوحدة المحسوب (كسعر سطر المستند) */
const PRICE_DECIMALS = 4;

@Injectable()
export class PriceListsService {
  constructor(
    @InjectRepository(PriceList)
    private readonly lists: Repository<PriceList>,
    @InjectRepository(Product)
    private readonly products: Repository<Product>,
    private readonly dataSource: DataSource,
  ) {}

  async findAll(
    tenantId: string,
    query: PriceListQueryDto,
  ): Promise<Paginated<PriceList>> {
    const { page, limit, skip } = resolvePagination(query);
    const qb = this.lists
      .createQueryBuilder('list')
      .where('list.tenantId = :tenantId', { tenantId })
      .loadRelationCountAndMap('list.itemsCount', 'list.items');
    const search = query.search?.trim();
    if (search) qb.andWhere('list.name ILIKE :like', { like: `%${search}%` });
    if (query.activeOnly) qb.andWhere('list.isActive = true');
    const [data, total] = await qb
      .orderBy('list.name', 'ASC')
      .addOrderBy('list.id', 'ASC')
      .skip(skip)
      .take(limit)
      .getManyAndCount();

    const counts = await this.customersCount(
      tenantId,
      data.map((list) => list.id),
    );
    data.forEach((list) => (list.customersCount = counts.get(list.id) ?? 0));
    return paginated(data, total, page, limit);
  }

  async findOne(id: string, tenantId: string): Promise<PriceListView> {
    const list = await this.lists.findOne({ where: { id, tenantId } });
    if (!list) throw new NotFoundException('قائمة الأسعار غير موجودة');
    const items = await this.dataSource.getRepository(PriceListItem).find({
      where: { tenantId, priceListId: id },
      relations: ['product', 'product.units', 'unit'],
    });
    const views = items
      .filter((item) => item.product)
      .map((item) => {
        const product = item.product!;
        const factor = factorOf(product, item.unitId) ?? 1;
        return {
          id: item.id,
          productId: item.productId,
          productName: product.name,
          sku: product.sku,
          unitId: item.unitId,
          unitName: item.unit?.name ?? '',
          factor,
          minQuantity: item.minQuantity,
          price: item.price,
          productPrice: catalogPriceOf(product, item.unitId, factor),
        };
      })
      .sort(
        (a, b) =>
          a.productName.localeCompare(b.productName, 'ar') ||
          a.factor - b.factor ||
          a.minQuantity - b.minQuantity,
      );
    const counts = await this.customersCount(tenantId, [id]);
    list.customersCount = counts.get(id) ?? 0;
    list.itemsCount = views.length;
    return Object.assign(list, { items: views });
  }

  async create(
    dto: CreatePriceListDto,
    tenantId: string,
  ): Promise<PriceListView> {
    assertValidity(dto.validFrom, dto.validTo);
    const id = await this.dataSource.transaction(async (manager) => {
      await this.assertNameFree(manager, dto.name, tenantId);
      const list = await manager.save(
        manager.create(PriceList, {
          tenantId,
          name: dto.name.trim(),
          adjustmentPercent: dto.adjustmentPercent ?? null,
          validFrom: dto.validFrom ?? null,
          validTo: dto.validTo ?? null,
          isActive: dto.isActive ?? true,
          note: dto.note?.trim() || null,
        }),
      );
      await this.replaceItems(manager, list.id, dto.items ?? [], tenantId);
      return list.id;
    });
    return this.findOne(id, tenantId);
  }

  async update(
    id: string,
    dto: UpdatePriceListDto,
    tenantId: string,
  ): Promise<PriceListView> {
    const list = await this.lists.findOne({ where: { id, tenantId } });
    if (!list) throw new NotFoundException('قائمة الأسعار غير موجودة');
    assertValidity(
      dto.validFrom === undefined ? list.validFrom : dto.validFrom,
      dto.validTo === undefined ? list.validTo : dto.validTo,
    );
    await this.dataSource.transaction(async (manager) => {
      if (dto.name && dto.name.trim() !== list.name) {
        await this.assertNameFree(manager, dto.name, tenantId, id);
      }
      await manager.update(
        PriceList,
        { id, tenantId },
        {
          ...(dto.name ? { name: dto.name.trim() } : {}),
          ...(dto.adjustmentPercent !== undefined
            ? { adjustmentPercent: dto.adjustmentPercent }
            : {}),
          ...(dto.validFrom !== undefined ? { validFrom: dto.validFrom } : {}),
          ...(dto.validTo !== undefined ? { validTo: dto.validTo } : {}),
          ...(dto.isActive !== undefined ? { isActive: dto.isActive } : {}),
          ...(dto.note !== undefined ? { note: dto.note?.trim() || null } : {}),
          updatedAt: new Date(),
        },
      );
      if (dto.items) await this.replaceItems(manager, id, dto.items, tenantId);
    });
    return this.findOne(id, tenantId);
  }

  /**
   * حذف منطقي. العملاء المربوطون يعودون لسعر الصنف (المستندات السابقة تبقى
   * تحمل معرّف القائمة كتاريخ).
   */
  async remove(id: string, tenantId: string): Promise<void> {
    const list = await this.lists.findOne({ where: { id, tenantId } });
    if (!list) throw new NotFoundException('قائمة الأسعار غير موجودة');
    await this.dataSource.transaction(async (manager) => {
      // عمود العميل يُدار من المبيعات؛ فكّ الربط هنا يحفظ اتساق الحذف في معاملة واحدة
      await manager.query(
        `UPDATE customers SET "priceListId" = NULL, "updatedAt" = now()
          WHERE "tenantId" = $1 AND "priceListId" = $2`,
        [tenantId, id],
      );
      await manager.softDelete(PriceList, { id, tenantId });
    });
  }

  /**
   * القائمة للشركة. على مستند (`includeDeleted`) يكفي ذلك ولو أُوقفت أو حُذفت
   * بعد إنشاء المسودة — لا تُرفض مسودة بسبب تغيّر القائمة لاحقاً. ربطها بعميل
   * يحتاج قائمة قائمة.
   */
  async assertBelongs(
    tenantId: string,
    priceListId: string | null | undefined,
    options: { includeDeleted?: boolean } = {},
  ): Promise<void> {
    if (!priceListId) return;
    const exists = await this.lists.exists({
      where: { id: priceListId, tenantId },
      withDeleted: options.includeDeleted ?? false,
    });
    if (!exists) throw new BadRequestException('قائمة الأسعار غير موجودة');
  }

  /**
   * سعر كل سطر: شريحة بوحدة السطر ← شريحة بوحدة الأساس × المعامل ← سعر الصنف
   * معدّلاً بنسبة القائمة ← سعر الصنف. قائمة موقوفة أو خارج فترتها ← سعر
   * الصنف. ولا ينزل السعر عن أقل سعر بيع للصنف.
   */
  async resolve(
    tenantId: string,
    priceListId: string | null | undefined,
    lines: ResolvePriceLineDto[],
    date?: string,
  ): Promise<ResolvedPrices> {
    const productIds = [...new Set(lines.map((line) => line.productId))];
    const [products, list] = await Promise.all([
      productIds.length
        ? this.products.find({
            where: { tenantId, id: In(productIds) },
            relations: ['units'],
          })
        : Promise.resolve([]),
      priceListId
        ? this.lists.findOne({ where: { id: priceListId, tenantId } })
        : Promise.resolve(null),
    ]);
    if (priceListId && !list) {
      throw new NotFoundException('قائمة الأسعار غير موجودة');
    }
    const byId = new Map(products.map((product) => [product.id, product]));

    let skipReason: PriceListSkipReason | null = null;
    if (list) {
      const day =
        date ??
        (await tenantCalendarOf(this.dataSource.manager, tenantId)).today;
      if (!list.isActive) skipReason = 'inactive';
      else if (list.validFrom && day < list.validFrom)
        skipReason = 'not_started';
      else if (list.validTo && day > list.validTo) skipReason = 'expired';
    }
    const applied = !!list && !skipReason;
    const items =
      applied && productIds.length
        ? await this.dataSource.getRepository(PriceListItem).find({
            where: {
              tenantId,
              priceListId: list.id,
              productId: In(productIds),
            },
          })
        : [];

    return {
      priceList: list ? { id: list.id, name: list.name } : null,
      applied,
      skipReason,
      lines: lines.map((line) => {
        const product = byId.get(line.productId);
        if (!product) throw new NotFoundException('الصنف غير موجود');
        return resolveLine(
          product,
          line,
          items.filter((item) => item.productId === product.id),
          applied ? (list.adjustmentPercent ?? null) : null,
        );
      }),
    };
  }

  // ══════════════════════════ داخلي ══════════════════════════

  private async replaceItems(
    manager: EntityManager,
    priceListId: string,
    input: PriceListItemDto[],
    tenantId: string,
  ): Promise<void> {
    await manager.delete(PriceListItem, { tenantId, priceListId });
    if (!input.length) return;

    const productIds = [...new Set(input.map((item) => item.productId))];
    const products = await manager.find(Product, {
      where: { tenantId, id: In(productIds) },
      relations: ['units'],
    });
    const byId = new Map(products.map((product) => [product.id, product]));
    const seen = new Set<string>();

    const rows = input.map((item) => {
      const product = byId.get(item.productId);
      if (!product) throw new BadRequestException('صنف في القائمة غير موجود');
      const unitId = item.unitId ?? product.baseUnitId;
      const factor = factorOf(product, unitId);
      if (factor === null) {
        throw new BadRequestException(
          `الوحدة ليست من وحدات الصنف "${product.name}"`,
        );
      }
      const minQuantity = item.minQuantity ?? 1;
      const key = `${product.id}|${unitId}|${minQuantity}`;
      if (seen.has(key)) {
        throw new BadRequestException(
          `سطر مكرر للصنف "${product.name}" بنفس الوحدة والكمية الدنيا`,
        );
      }
      seen.add(key);
      if (
        product.minSalePrice !== null &&
        product.minSalePrice !== undefined &&
        new Decimal(item.price).div(factor).lt(product.minSalePrice)
      ) {
        throw new BadRequestException(
          `سعر "${product.name}" في القائمة أقل من أقل سعر بيع للصنف`,
        );
      }
      return manager.create(PriceListItem, {
        tenantId,
        priceListId,
        productId: product.id,
        unitId,
        minQuantity,
        price: item.price,
      });
    });
    // دفعات: قائمة جملة قد تحمل آلاف الأسطر
    await manager.save(rows, { chunk: 500 });
  }

  private async assertNameFree(
    manager: EntityManager,
    name: string,
    tenantId: string,
    excludeId?: string,
  ): Promise<void> {
    const existing = await manager.findOne(PriceList, {
      where: { tenantId, name: name.trim() },
    });
    if (existing && existing.id !== excludeId) {
      throw new ConflictException(`قائمة الأسعار "${name.trim()}" موجودة`);
    }
  }

  /** عدد العملاء المربوطين بكل قائمة (قراءة فقط من جدول العملاء) */
  private async customersCount(
    tenantId: string,
    ids: string[],
  ): Promise<Map<string, number>> {
    if (!ids.length) return new Map();
    const rows = await this.dataSource.query<
      { priceListId: string; count: number }[]
    >(
      `SELECT "priceListId", COUNT(*)::int AS "count" FROM customers
        WHERE "tenantId" = $1 AND "priceListId" = ANY($2::uuid[])
          AND "deletedAt" IS NULL
        GROUP BY "priceListId"`,
      [tenantId, ids],
    );
    return new Map(rows.map((row) => [row.priceListId, row.count]));
  }
}

// ─── مساعدات ─────────────────────────────────────────────────────────────────

/** معامل الوحدة للصنف (1 للأساس، null = ليست من وحداته) */
function factorOf(product: Product, unitId: string): number | null {
  if (unitId === product.baseUnitId) return 1;
  return product.units?.find((unit) => unit.unitId === unitId)?.factor ?? null;
}

/** سعر الصنف المعرّف للوحدة: سعرها الخاص، أو سعر الأساس × المعامل */
function catalogPriceOf(
  product: Product,
  unitId: string,
  factor: number,
): number {
  if (unitId === product.baseUnitId) return product.salePrice;
  const special = product.units?.find(
    (unit) => unit.unitId === unitId,
  )?.salePrice;
  return special ?? new Decimal(product.salePrice).mul(factor).toNumber();
}

/** أعلى شريحة لا تتجاوز الكمية */
function tierFor(
  items: PriceListItem[],
  unitId: string,
  quantity: Decimal,
): PriceListItem | null {
  return items
    .filter((item) => item.unitId === unitId && quantity.gte(item.minQuantity))
    .reduce<PriceListItem | null>(
      (best, item) =>
        !best || item.minQuantity > best.minQuantity ? item : best,
      null,
    );
}

function resolveLine(
  product: Product,
  line: ResolvePriceLineDto,
  items: PriceListItem[],
  adjustmentPercent: number | null,
): ResolvedPrice {
  const unitId = line.unitId ?? product.baseUnitId;
  const factor = factorOf(product, unitId);
  if (factor === null) {
    throw new BadRequestException(
      `الوحدة ليست من وحدات الصنف "${product.name}"`,
    );
  }
  const quantity = new Decimal(line.quantity ?? 1);

  let price: Decimal;
  let source: PriceSource;
  let minQuantity: number | null = null;
  const unitTier = tierFor(items, unitId, quantity);
  const baseTier =
    unitTier || unitId === product.baseUnitId
      ? null
      : tierFor(items, product.baseUnitId, quantity.mul(factor));
  if (unitTier) {
    price = new Decimal(unitTier.price);
    source = 'list';
    minQuantity = unitTier.minQuantity;
  } else if (baseTier) {
    price = new Decimal(baseTier.price).mul(factor);
    source = 'list';
    minQuantity = baseTier.minQuantity;
  } else if (adjustmentPercent !== null) {
    price = new Decimal(catalogPriceOf(product, unitId, factor)).mul(
      new Decimal(adjustmentPercent).div(100).plus(1),
    );
    source = 'adjustment';
  } else {
    price = new Decimal(catalogPriceOf(product, unitId, factor));
    source = 'product';
  }

  let raisedToMinimum = false;
  if (product.minSalePrice !== null && product.minSalePrice !== undefined) {
    const minimum = new Decimal(product.minSalePrice).mul(factor);
    if (price.lt(minimum)) {
      price = minimum;
      raisedToMinimum = true;
    }
  }
  return {
    productId: product.id,
    unitId,
    quantity: quantity.toNumber(),
    price: price
      .toDecimalPlaces(
        PRICE_DECIMALS,
        raisedToMinimum ? Decimal.ROUND_UP : Decimal.ROUND_HALF_UP,
      )
      .toNumber(),
    source,
    minQuantity,
    raisedToMinimum,
  };
}

function assertValidity(
  validFrom: string | null | undefined,
  validTo: string | null | undefined,
): void {
  if (validFrom && validTo && validFrom > validTo) {
    throw new BadRequestException('بداية السريان بعد نهايته');
  }
}
