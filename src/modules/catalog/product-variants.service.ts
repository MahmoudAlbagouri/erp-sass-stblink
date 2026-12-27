// src/modules/catalog/product-variants.service.ts — الخصائص وعائلات المتغيرات
import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import {
  ArrayContains,
  DataSource,
  EntityManager,
  In,
  IsNull,
  Repository,
} from 'typeorm';
import {
  paginated,
  Paginated,
  resolvePagination,
} from '../../common/dto/pagination.dto';
import { SubscriptionManagerService } from '../subscriptions/subscription-manager.service';
import {
  AddVariantsDto,
  AttributeValueDto,
  CreateAttributeDto,
  CreateFamilyDto,
  FamilyAttributeDto,
  FamilyQueryDto,
  MAX_VARIANTS_PER_REQUEST,
  UpdateAttributeDto,
  UpdateFamilyDto,
} from './dto/variants.dto';
import { CreateProductDto } from './dto/product.dto';
import {
  ProductAttribute,
  ProductAttributeValue,
} from './entities/product-attribute.entity';
import { ProductBarcode } from './entities/product-barcode.entity';
import {
  ProductFamily,
  ProductVariantValue,
} from './entities/product-family.entity';
import { Product } from './entities/product.entity';
import { ProductsService } from './products.service';

/** تركيبة: قيمة واحدة من كل خاصية بترتيب خصائص العائلة */
type Combination = ProductAttributeValue[];

export interface FamilyVariantView {
  id: string;
  name: string;
  sku: string;
  salePrice: number;
  isActive: boolean;
  barcode: string | null;
  /** valueId لكل attributeId */
  values: Record<string, string>;
  /** الرصيد بوحدة الأساس في كل المخازن */
  stock: number;
}

export interface FamilyView {
  id: string;
  name: string;
  skuBase: string;
  attributes: {
    id: string;
    name: string;
    values: { id: string; value: string; code: string | null }[];
  }[];
  variants: FamilyVariantView[];
}

@Injectable()
export class ProductVariantsService {
  constructor(
    @InjectRepository(ProductAttribute)
    private readonly attributes: Repository<ProductAttribute>,
    @InjectRepository(ProductFamily)
    private readonly families: Repository<ProductFamily>,
    private readonly products: ProductsService,
    private readonly subscriptions: SubscriptionManagerService,
    private readonly dataSource: DataSource,
  ) {}

  // ══════════════════════════ الخصائص ══════════════════════════

  async findAttributes(tenantId: string): Promise<ProductAttribute[]> {
    const list = await this.attributes.find({
      where: { tenantId },
      relations: ['values'],
      order: { sortOrder: 'ASC', name: 'ASC' },
    });
    list.forEach((attribute) => sortValues(attribute));
    return list;
  }

  async findAttribute(id: string, tenantId: string): Promise<ProductAttribute> {
    const attribute = await this.attributes.findOne({
      where: { id, tenantId },
      relations: ['values'],
    });
    if (!attribute) throw new NotFoundException('الخاصية غير موجودة');
    return sortValues(attribute);
  }

  async createAttribute(
    dto: CreateAttributeDto,
    tenantId: string,
  ): Promise<ProductAttribute> {
    assertDistinctValues(dto.values);
    const id = await this.dataSource.transaction(async (manager) => {
      await this.assertAttributeNameFree(manager, dto.name, tenantId);
      const attribute = await manager.save(
        manager.create(ProductAttribute, {
          tenantId,
          name: dto.name.trim(),
          sortOrder: dto.sortOrder ?? 0,
        }),
      );
      await manager.save(
        dto.values.map((value, index) =>
          manager.create(ProductAttributeValue, {
            tenantId,
            attributeId: attribute.id,
            value: value.value.trim(),
            code: value.code?.toUpperCase() ?? null,
            sortOrder: index,
          }),
        ),
      );
      return attribute.id;
    });
    return this.findAttribute(id, tenantId);
  }

  async updateAttribute(
    id: string,
    dto: UpdateAttributeDto,
    tenantId: string,
  ): Promise<ProductAttribute> {
    const current = await this.findAttribute(id, tenantId);
    if (dto.values) assertDistinctValues(dto.values);

    await this.dataSource.transaction(async (manager) => {
      if (dto.name && dto.name.trim() !== current.name) {
        await this.assertAttributeNameFree(manager, dto.name, tenantId, id);
      }
      await manager.update(
        ProductAttribute,
        { id, tenantId },
        {
          ...(dto.name ? { name: dto.name.trim() } : {}),
          ...(dto.sortOrder !== undefined ? { sortOrder: dto.sortOrder } : {}),
        },
      );
      if (!dto.values) return;

      const existing = new Map((current.values ?? []).map((v) => [v.id, v]));
      const keep = new Set(
        dto.values.map((v) => v.id).filter((v): v is string => !!v),
      );
      const unknown = [...keep].find((valueId) => !existing.has(valueId));
      if (unknown) throw new BadRequestException('قيمة ليست من هذه الخاصية');

      const removed = [...existing.keys()].filter((v) => !keep.has(v));
      if (removed.length) {
        const used = await manager.find(ProductVariantValue, {
          where: { tenantId, valueId: In(removed) },
          take: 1,
        });
        if (used.length) {
          throw new BadRequestException(
            `القيمة "${existing.get(used[0].valueId)?.value}" مستخدمة في متغيرات — لا تُحذف (أوقف المتغير بدلاً منها)`,
          );
        }
        await manager.delete(ProductAttributeValue, { id: In(removed) });
      }
      // الأسماء الجديدة قد تبادل أسماء قائمة: أسماء مؤقتة أولاً تتجنب تعارض الفهرس الفريد
      for (const valueId of keep) {
        await manager.update(
          ProductAttributeValue,
          { id: valueId },
          { value: `~${valueId}` },
        );
      }
      for (const [index, value] of dto.values.entries()) {
        const fields = {
          value: value.value.trim(),
          code: value.code?.toUpperCase() ?? null,
          sortOrder: index,
        };
        if (value.id) {
          await manager.update(ProductAttributeValue, { id: value.id }, fields);
        } else {
          await manager.save(
            manager.create(ProductAttributeValue, {
              ...fields,
              tenantId,
              attributeId: id,
            }),
          );
        }
      }
      // اسم المتغير مبني من أسماء قيمه: إعادة تسمية قيمة تعيد بناءه
      await this.refreshVariantNames(manager, tenantId, id);
    });
    return this.findAttribute(id, tenantId);
  }

  async removeAttribute(id: string, tenantId: string): Promise<void> {
    const attribute = await this.findAttribute(id, tenantId);
    const [{ count }] = await this.dataSource.query<{ count: number }[]>(
      `SELECT COUNT(*)::int AS "count" FROM product_families
        WHERE "tenantId" = $1 AND $2 = ANY("attributeIds") AND "deletedAt" IS NULL`,
      [tenantId, id],
    );
    if (count > 0) {
      throw new BadRequestException(
        `الخاصية "${attribute.name}" مستخدمة في ${count} عائلة أصناف — لا تُحذف`,
      );
    }
    await this.attributes.softRemove(attribute);
  }

  // ══════════════════════════ العائلات ══════════════════════════

  async findFamilies(
    tenantId: string,
    query: FamilyQueryDto,
  ): Promise<Paginated<ProductFamily & { variantsCount: number }>> {
    const { page, limit, skip } = resolvePagination(query);
    const qb = this.families
      .createQueryBuilder('family')
      .where('family.tenantId = :tenantId', { tenantId })
      .loadRelationCountAndMap(
        'family.variantsCount',
        'family.variants',
        'variant',
        (sub) => sub.andWhere('variant.deletedAt IS NULL'),
      );
    const search = query.search?.trim();
    if (search) {
      qb.andWhere('(family.name ILIKE :like OR family.skuBase ILIKE :like)', {
        like: `%${search}%`,
      });
    }
    const [data, total] = await qb
      .orderBy('family.createdAt', 'DESC')
      .addOrderBy('family.id', 'ASC')
      .skip(skip)
      .take(limit)
      .getManyAndCount();
    return paginated(
      data as (ProductFamily & { variantsCount: number })[],
      total,
      page,
      limit,
    );
  }

  /** العائلة: خصائصها بقيمها، ومتغيراتها بقيمها وسعرها ورصيدها (للمصفوفة) */
  async findFamily(id: string, tenantId: string): Promise<FamilyView> {
    const family = await this.families.findOne({ where: { id, tenantId } });
    if (!family) throw new NotFoundException('عائلة الأصناف غير موجودة');

    const [attributes, variants] = await Promise.all([
      this.attributes.find({
        where: { tenantId, id: In(family.attributeIds) },
        relations: ['values'],
        withDeleted: true,
      }),
      this.dataSource.getRepository(Product).find({
        where: { tenantId, familyId: id },
        relations: ['variantValues', 'barcodes'],
        order: { sku: 'ASC' },
      }),
    ]);
    const stock = await this.stockOf(
      tenantId,
      variants.map((variant) => variant.id),
    );
    const byId = new Map(attributes.map((a) => [a.id, sortValues(a)]));
    const usedValues = new Set(
      variants.flatMap((v) => (v.variantValues ?? []).map((x) => x.valueId)),
    );

    return {
      id: family.id,
      name: family.name,
      skuBase: family.skuBase,
      attributes: family.attributeIds
        .map((attributeId) => byId.get(attributeId))
        .filter((a): a is ProductAttribute => !!a)
        .map((attribute) => ({
          id: attribute.id,
          name: attribute.name,
          // قيم العائلة = المستخدمة في متغيراتها (لا كل قيم الخاصية)
          values: (attribute.values ?? [])
            .filter((value) => usedValues.has(value.id))
            .map((value) => ({
              id: value.id,
              value: value.value,
              code: value.code ?? null,
            })),
        })),
      variants: variants.map((variant) => ({
        id: variant.id,
        name: variant.name,
        sku: variant.sku,
        salePrice: variant.salePrice,
        isActive: variant.isActive,
        barcode:
          (variant.barcodes ?? []).find((b) => !b.unitId)?.barcode ?? null,
        values: Object.fromEntries(
          (variant.variantValues ?? []).map((v) => [v.attributeId, v.valueId]),
        ),
        stock: stock.get(variant.id) ?? 0,
      })),
    };
  }

  /**
   * عائلة جديدة: كل تركيبات القيم المختارة متغيرات (أصناف كاملة بنفس القالب).
   * تدخل كلها أو لا يدخل شيء (حد الخطة يُفحص للعدد كله).
   */
  async createFamily(
    dto: CreateFamilyDto,
    tenantId: string,
  ): Promise<FamilyView> {
    const resolved = await this.resolveAttributes(dto.attributes, tenantId);
    const combinations = cartesian(resolved.map((r) => r.values));
    assertCombinationCount(combinations.length);
    await this.assertWithinPlan(tenantId, combinations.length);

    const template: CreateProductDto = { ...dto.template, name: dto.name };
    const taxRateId = await this.products.validateTemplate(template, tenantId);

    const familyId = await this.dataSource.transaction(async (manager) => {
      const skuBase =
        dto.skuBase ?? (await this.products.generateSku(manager, tenantId));
      const family = await manager.save(
        manager.create(ProductFamily, {
          tenantId,
          name: dto.name.trim(),
          skuBase,
          attributeIds: resolved.map((r) => r.attribute.id),
        }),
      );
      await this.insertVariants(
        manager,
        family,
        resolved.map((r) => r.attribute),
        combinations,
        template,
        taxRateId,
        tenantId,
      );
      return family.id;
    });
    return this.findFamily(familyId, tenantId);
  }

  /** يضيف التركيبات الناقصة (قيمة جديدة لمقاس أو لون) بقالب أول متغير قائم */
  async addVariants(
    id: string,
    dto: AddVariantsDto,
    tenantId: string,
  ): Promise<FamilyView> {
    const family = await this.families.findOne({ where: { id, tenantId } });
    if (!family) throw new NotFoundException('عائلة الأصناف غير موجودة');

    const requested = dto.attributes.map((a) => a.attributeId);
    if (
      requested.length !== family.attributeIds.length ||
      !family.attributeIds.every((attributeId) =>
        requested.includes(attributeId),
      )
    ) {
      throw new BadRequestException(
        'خصائص العائلة ثابتة: اختر قيماً لنفس خصائصها كلها',
      );
    }
    // بترتيب خصائص العائلة لا بترتيب الطلب
    const ordered = family.attributeIds.map(
      (attributeId) =>
        dto.attributes.find((a) => a.attributeId === attributeId)!,
    );
    const resolved = await this.resolveAttributes(ordered, tenantId);

    const sample = await this.dataSource.getRepository(Product).findOne({
      where: { tenantId, familyId: id },
      relations: ['units'],
      order: { createdAt: 'ASC' },
    });
    if (!sample) {
      throw new BadRequestException(
        'العائلة بلا متغيرات قائمة — أنشئ عائلة جديدة',
      );
    }
    const existingKeys = new Set(
      (
        await this.dataSource.getRepository(Product).find({
          where: { tenantId, familyId: id },
          select: ['id', 'variantKey'],
        })
      ).map((product) => product.variantKey),
    );
    const combinations = cartesian(resolved.map((r) => r.values)).filter(
      (combination) => !existingKeys.has(variantKeyOf(combination)),
    );
    if (!combinations.length) {
      throw new BadRequestException('كل هذه التركيبات موجودة في العائلة');
    }
    assertCombinationCount(combinations.length);
    await this.assertWithinPlan(tenantId, combinations.length);

    const template: CreateProductDto = {
      ...templateOf(sample),
      name: family.name,
      ...(dto.salePrice !== undefined ? { salePrice: dto.salePrice } : {}),
    };
    const taxRateId = await this.products.validateTemplate(template, tenantId);
    await this.dataSource.transaction((manager) =>
      this.insertVariants(
        manager,
        family,
        resolved.map((r) => r.attribute),
        combinations,
        template,
        taxRateId,
        tenantId,
      ),
    );
    return this.findFamily(id, tenantId);
  }

  async updateFamily(
    id: string,
    dto: UpdateFamilyDto,
    tenantId: string,
  ): Promise<FamilyView> {
    const view = await this.findFamily(id, tenantId);
    const variantIds = view.variants.map((variant) => variant.id);

    await this.dataSource.transaction(async (manager) => {
      if (dto.name && dto.name.trim() !== view.name) {
        const name = dto.name.trim();
        await manager.update(ProductFamily, { id, tenantId }, { name });
        const labels = labelsOf(view);
        for (const variant of view.variants) {
          await manager.update(
            Product,
            { id: variant.id, tenantId },
            { name: variantName(name, labels(variant)) },
          );
        }
      }
      if (dto.salePrice !== undefined && variantIds.length) {
        const [blocked] = await manager.query<{ name: string }[]>(
          `SELECT "name" FROM products
            WHERE "tenantId" = $1 AND "id" = ANY($2::uuid[]) AND "minSalePrice" > $3
            LIMIT 1`,
          [tenantId, variantIds, dto.salePrice],
        );
        if (blocked) {
          throw new BadRequestException(
            `السعر أقل من أقل سعر بيع للمتغير "${blocked.name}"`,
          );
        }
        await manager.update(
          Product,
          { tenantId, id: In(variantIds) },
          { salePrice: dto.salePrice },
        );
      }
      if (dto.isActive !== undefined && variantIds.length) {
        await manager.update(
          Product,
          { tenantId, id: In(variantIds) },
          { isActive: dto.isActive },
        );
      }
      // أي تغيير يجب أن تلتقطه مزامنة الكاشير
      if (variantIds.length) {
        await manager.update(
          Product,
          { tenantId, id: In(variantIds) },
          { updatedAt: new Date() },
        );
      }
    });
    return this.findFamily(id, tenantId);
  }

  /** حذف منطقي للعائلة وكل متغيراتها (الفواتير القديمة تبقى تشير إليها) */
  async removeFamily(id: string, tenantId: string): Promise<void> {
    const family = await this.families.findOne({ where: { id, tenantId } });
    if (!family) throw new NotFoundException('عائلة الأصناف غير موجودة');
    await this.dataSource.transaction(async (manager) => {
      const variants = await manager.find(Product, {
        where: { tenantId, familyId: id, deletedAt: IsNull() },
        select: ['id'],
      });
      const ids = variants.map((variant) => variant.id);
      if (ids.length) {
        // الباركودات تُحرَّر لإعادة استخدامها (كحذف الصنف الواحد)
        await manager.delete(ProductBarcode, { tenantId, productId: In(ids) });
        await manager.softDelete(Product, { tenantId, id: In(ids) });
      }
      await manager.softDelete(ProductFamily, { id, tenantId });
    });
  }

  // ══════════════════════════ داخلي ══════════════════════════

  /** يعيد بناء أسماء متغيرات العائلات التي تستخدم خاصية بعينها */
  private async refreshVariantNames(
    manager: EntityManager,
    tenantId: string,
    attributeId: string,
  ): Promise<void> {
    const families = await manager.find(ProductFamily, {
      where: { tenantId, attributeIds: ArrayContains([attributeId]) },
    });
    for (const family of families) {
      const variants = await manager.find(Product, {
        where: { tenantId, familyId: family.id },
        relations: ['variantValues', 'variantValues.value'],
      });
      for (const variant of variants) {
        const labels = family.attributeIds.map(
          (familyAttributeId) =>
            variant.variantValues?.find(
              (v) => v.attributeId === familyAttributeId,
            )?.value?.value ?? '',
        );
        const name = variantName(family.name, labels);
        if (name !== variant.name) {
          await manager.update(
            Product,
            { id: variant.id, tenantId },
            { name, updatedAt: new Date() },
          );
        }
      }
    }
  }

  private async insertVariants(
    manager: EntityManager,
    family: ProductFamily,
    attributes: ProductAttribute[],
    combinations: Combination[],
    template: CreateProductDto,
    taxRateId: string,
    tenantId: string,
  ): Promise<void> {
    for (const combination of combinations) {
      const product = await this.products.insertWithin(
        manager,
        {
          ...template,
          name: variantName(
            family.name,
            combination.map((value) => value.value),
          ),
          sku: variantSku(family.skuBase, attributes, combination),
        },
        tenantId,
        taxRateId,
        { familyId: family.id, variantKey: variantKeyOf(combination) },
      );
      await manager.save(
        combination.map((value) =>
          manager.create(ProductVariantValue, {
            tenantId,
            productId: product.id,
            attributeId: value.attributeId,
            valueId: value.id,
          }),
        ),
      );
    }
  }

  /** الخصائص بقيمها المختارة، بالتحقق من تبعيتها للشركة وللخاصية */
  private async resolveAttributes(
    input: FamilyAttributeDto[],
    tenantId: string,
  ): Promise<
    { attribute: ProductAttribute; values: ProductAttributeValue[] }[]
  > {
    const ids = input.map((a) => a.attributeId);
    if (new Set(ids).size !== ids.length) {
      throw new BadRequestException('لا تُكرَّر الخاصية في نفس العائلة');
    }
    const attributes = await this.attributes.find({
      where: { tenantId, id: In(ids) },
      relations: ['values'],
    });
    return input.map((item) => {
      const attribute = attributes.find((a) => a.id === item.attributeId);
      if (!attribute) throw new NotFoundException('الخاصية غير موجودة');
      sortValues(attribute);
      if (new Set(item.valueIds).size !== item.valueIds.length) {
        throw new BadRequestException(`قيمة مكررة في "${attribute.name}"`);
      }
      const values = (attribute.values ?? []).filter((value) =>
        item.valueIds.includes(value.id),
      );
      if (values.length !== item.valueIds.length) {
        throw new BadRequestException(
          `قيمة ليست من الخاصية "${attribute.name}"`,
        );
      }
      return { attribute, values };
    });
  }

  private async assertAttributeNameFree(
    manager: EntityManager,
    name: string,
    tenantId: string,
    excludeId?: string,
  ): Promise<void> {
    const existing = await manager.findOne(ProductAttribute, {
      where: { tenantId, name: name.trim() },
    });
    if (existing && existing.id !== excludeId) {
      throw new ConflictException(`الخاصية "${name.trim()}" موجودة`);
    }
  }

  private async assertWithinPlan(
    tenantId: string,
    count: number,
  ): Promise<void> {
    const quota = await this.subscriptions.checkQuota(tenantId, 'max_products');
    if (quota.remaining !== null && count > quota.remaining) {
      throw new ForbiddenException(
        `الخطة تسمح بإضافة ${quota.remaining} صنفاً فقط (الحد ${quota.limit} والمستخدم ${quota.used})، والتركيبات ${count} متغيراً. لم يُضف شيء — قم بترقية الخطة أو قلّل القيم.`,
      );
    }
  }

  /** رصيد كل متغير في كل المخازن (قراءة فقط من أرصدة المخزون) */
  private async stockOf(
    tenantId: string,
    productIds: string[],
  ): Promise<Map<string, number>> {
    if (!productIds.length) return new Map();
    const rows = await this.dataSource.query<
      { productId: string; quantity: string }[]
    >(
      `SELECT "productId", SUM("quantity") AS "quantity" FROM stock_levels
        WHERE "tenantId" = $1 AND "productId" = ANY($2::uuid[])
        GROUP BY "productId"`,
      [tenantId, productIds],
    );
    return new Map(rows.map((row) => [row.productId, Number(row.quantity)]));
  }
}

// ─── مساعدات ─────────────────────────────────────────────────────────────────

function sortValues(attribute: ProductAttribute): ProductAttribute {
  attribute.values?.sort((a, b) => a.sortOrder - b.sortOrder);
  return attribute;
}

function assertDistinctValues(values: AttributeValueDto[]): void {
  const names = values.map((v) => v.value.trim());
  if (new Set(names).size !== names.length) {
    throw new BadRequestException('قيمة مكررة في نفس الخاصية');
  }
  const codes = values
    .map((v) => v.code?.toUpperCase())
    .filter((code): code is string => !!code);
  if (new Set(codes).size !== codes.length) {
    throw new BadRequestException('رمز مكرر في نفس الخاصية');
  }
}

function assertCombinationCount(count: number): void {
  if (count > MAX_VARIANTS_PER_REQUEST) {
    throw new BadRequestException(
      `التركيبات ${count} متغيراً — الحد ${MAX_VARIANTS_PER_REQUEST} في المرة الواحدة`,
    );
  }
}

/** كل التركيبات: قيمة من كل قائمة بترتيب القوائم */
function cartesian(lists: ProductAttributeValue[][]): Combination[] {
  return lists.reduce<Combination[]>(
    (combinations, values) =>
      combinations.flatMap((combination) =>
        values.map((value) => [...combination, value]),
      ),
    [[]],
  );
}

/** مفتاح التركيبة: معرّفات القيم مرتبة — مستقل عن ترتيب الخصائص */
function variantKeyOf(combination: Combination): string {
  return combination
    .map((value) => value.id)
    .sort()
    .join(',');
}

function variantName(familyName: string, labels: string[]): string {
  return `${familyName} — ${labels.join(' / ')}`;
}

/** كود المتغير: الأساس + رمز كل قيمة (أو ترتيبها في خاصيتها) */
function variantSku(
  skuBase: string,
  attributes: ProductAttribute[],
  combination: Combination,
): string {
  const parts = combination.map((value, index) => {
    if (value.code) return value.code;
    const position =
      (attributes[index].values ?? []).findIndex((v) => v.id === value.id) + 1;
    return String(position);
  });
  return [skuBase, ...parts].join('-');
}

/** أسماء قيم متغير بترتيب خصائص العائلة */
function labelsOf(view: FamilyView): (variant: FamilyVariantView) => string[] {
  const names = new Map(
    view.attributes.flatMap((attribute) =>
      attribute.values.map((value) => [value.id, value.value] as const),
    ),
  );
  return (variant) =>
    view.attributes.map(
      (attribute) => names.get(variant.values[attribute.id]) ?? '',
    );
}

/** قالب متغير جديد من متغير قائم: نفس الحقول المشتركة ووحداته */
function templateOf(product: Product): Omit<CreateProductDto, 'name'> {
  return {
    type: product.type,
    categoryId: product.categoryId ?? null,
    baseUnitId: product.baseUnitId,
    taxRateId: product.taxRateId,
    salePrice: product.salePrice,
    priceIncludesTax: product.priceIncludesTax,
    minSalePrice: product.minSalePrice ?? null,
    allowDiscount: product.allowDiscount,
    isWeighted: product.isWeighted,
    openPrice: product.openPrice,
    trackLots: product.trackLots,
    shelfLifeDays: product.shelfLifeDays ?? null,
    tracksSerials: product.tracksSerials,
    warrantyMonths: product.warrantyMonths ?? null,
    procurement: product.procurement,
    description: product.description ?? undefined,
    imageFileId: product.imageFileId ?? null,
    isActive: product.isActive,
    units: (product.units ?? []).map((unit) => ({
      unitId: unit.unitId,
      factor: unit.factor,
      salePrice: unit.salePrice ?? null,
    })),
  };
}
