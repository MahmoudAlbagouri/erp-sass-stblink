import { INestApplication, ValidationPipe } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import { App } from 'supertest/types';
import { DataSource } from 'typeorm';
import { AppModule } from '../src/app.module';
import { createTenantFixture, TenantFixture } from './utils/fixtures';
import { truncateAllTables } from './utils/test-database';

/**
 * التجزئة: متغيرات الأصناف (الخصائص، العائلة كمصفوفة، الإضافة والتسمية
 * والسعر الموحد وحد الخطة)، قوائم الأسعار (الشرائح، الوحدات، نسبة التعديل،
 * السريان، أقل سعر، قائمة العميل وحملها على المستندات)، والباركود الداخلي.
 */
describe('Retail catalog: variants, price lists, internal barcodes (e2e)', () => {
  let app: INestApplication<App>;
  let dataSource: DataSource;
  let tenant: TenantFixture;

  const FEATURES = ['products_module', 'inventory_module', 'sales_module'];

  const api = () => request(app.getHttpServer());
  const auth = (token: string) => ({ Authorization: `Bearer ${token}` });
  const data = <T>(res: request.Response): T => (res.body as { data: T }).data;
  const messageOf = (res: request.Response): string =>
    (res.body as { message: string }).message;
  const get = (path: string) => api().get(path).set(auth(tenant.adminToken));
  const post = (path: string, body: object = {}) =>
    api().post(path).set(auth(tenant.adminToken)).send(body);
  const patch = (path: string, body: object) =>
    api().patch(path).set(auth(tenant.adminToken)).send(body);
  const del = (path: string) => api().delete(path).set(auth(tenant.adminToken));

  interface Attribute {
    id: string;
    name: string;
    values: { id: string; value: string; code: string | null }[];
  }
  interface FamilyView {
    id: string;
    name: string;
    skuBase: string;
    attributes: { id: string; name: string; values: { id: string }[] }[];
    variants: {
      id: string;
      name: string;
      sku: string;
      salePrice: number;
      isActive: boolean;
      values: Record<string, string>;
      stock: number;
    }[];
  }
  interface Resolved {
    priceList: { id: string; name: string } | null;
    applied: boolean;
    skipReason: string | null;
    lines: {
      productId: string;
      unitId: string;
      price: number;
      source: string;
      minQuantity: number | null;
      raisedToMinimum: boolean;
    }[];
  }

  const unitsOf = async () => {
    const units = data<{ id: string }[]>(await get('/catalog/units'));
    const carton = data<{ id: string }>(
      await post('/catalog/units', { name: 'كرتونة' }),
    );
    return { pieceId: units[0].id, cartonId: carton.id };
  };
  const valueId = (attribute: Attribute, value: string) =>
    attribute.values.find((v) => v.value === value)!.id;

  const createAttributes = async () => {
    const size = await post('/catalog/attributes', {
      name: 'المقاس',
      values: [
        { value: 'S', code: 's' },
        { value: 'M', code: 'M' },
        { value: 'L', code: 'L' },
      ],
    });
    expect(size.status).toBe(201);
    const color = await post('/catalog/attributes', {
      name: 'اللون',
      values: [
        { value: 'أحمر', code: 'R' },
        { value: 'أزرق', code: 'B' },
      ],
    });
    return { size: data<Attribute>(size), color: data<Attribute>(color) };
  };

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({
      imports: [AppModule],
    }).compile();
    app = moduleRef.createNestApplication();
    app.useGlobalPipes(
      new ValidationPipe({
        whitelist: true,
        forbidNonWhitelisted: true,
        transform: true,
      }),
    );
    await app.init();
    dataSource = app.get(DataSource);
  });

  beforeEach(async () => {
    await truncateAllTables(dataSource);
    tenant = await createTenantFixture(dataSource, { features: FEATURES });
  });

  afterAll(async () => {
    await app?.close();
  });

  // ══════════════════════════ المتغيرات ══════════════════════════

  it('builds a family as a matrix of full products and keeps names in sync', async () => {
    const { pieceId } = await unitsOf();
    const { size, color } = await createAttributes();
    // الرمز يُحفظ بحروف كبيرة، والترتيب = ترتيب الإدخال
    expect(size.values.map((v) => [v.value, v.code])).toEqual([
      ['S', 'S'],
      ['M', 'M'],
      ['L', 'L'],
    ]);
    expect(
      (
        await post('/catalog/attributes', {
          name: 'المقاس',
          values: [{ value: 'X' }],
        })
      ).status,
    ).toBe(409);

    const created = await post('/catalog/families', {
      name: 'تيشيرت قطن',
      skuBase: 'TS',
      template: { baseUnitId: pieceId, salePrice: 100 },
      attributes: [
        {
          attributeId: size.id,
          valueIds: [valueId(size, 'S'), valueId(size, 'M')],
        },
        {
          attributeId: color.id,
          valueIds: [valueId(color, 'أحمر'), valueId(color, 'أزرق')],
        },
      ],
    });
    expect(created.status).toBe(201);
    const family = data<FamilyView>(created);
    expect(family.variants).toHaveLength(4);
    expect(family.variants.map((v) => v.sku).sort()).toEqual([
      'TS-M-B',
      'TS-M-R',
      'TS-S-B',
      'TS-S-R',
    ]);
    const sRed = family.variants.find((v) => v.sku === 'TS-S-R')!;
    expect(sRed).toMatchObject({
      name: 'تيشيرت قطن — S / أحمر',
      salePrice: 100,
      stock: 0,
      values: {
        [size.id]: valueId(size, 'S'),
        [color.id]: valueId(color, 'أحمر'),
      },
    });
    // قيم العائلة = المستخدمة فقط (L ليست فيها)
    expect(family.attributes[0].values).toHaveLength(2);

    // كل متغير صنف كامل: يظهر في قائمة الأصناف ويُفلتر بعائلته
    const listed = data<{ total: number }>(
      await get(`/catalog/products?familyId=${family.id}`),
    );
    expect(listed).toMatchObject({ total: 4 });

    // إضافة مقاس جديد: التركيبات الناقصة فقط، بقالب أول متغير
    const added = await post(`/catalog/families/${family.id}/variants`, {
      attributes: [
        { attributeId: color.id, valueIds: [valueId(color, 'أحمر')] },
        {
          attributeId: size.id,
          valueIds: [valueId(size, 'L'), valueId(size, 'S')],
        },
      ],
    });
    expect(added.status).toBe(201);
    const afterAdd = data<FamilyView>(added);
    expect(afterAdd.variants).toHaveLength(5);
    expect(afterAdd.variants.find((v) => v.sku === 'TS-L-R')).toMatchObject({
      name: 'تيشيرت قطن — L / أحمر',
      salePrice: 100,
    });
    const again = await post(`/catalog/families/${family.id}/variants`, {
      attributes: [
        { attributeId: size.id, valueIds: [valueId(size, 'L')] },
        { attributeId: color.id, valueIds: [valueId(color, 'أحمر')] },
      ],
    });
    expect(again.status).toBe(400);
    const missingAttribute = await post(
      `/catalog/families/${family.id}/variants`,
      {
        attributes: [{ attributeId: size.id, valueIds: [valueId(size, 'L')] }],
      },
    );
    expect(missingAttribute.status).toBe(400);

    // اسم جديد وسعر موحد وإيقاف: على كل المتغيرات
    const updated = data<FamilyView>(
      await patch(`/catalog/families/${family.id}`, {
        name: 'تيشيرت',
        salePrice: 120,
        isActive: false,
      }),
    );
    expect(
      updated.variants.every((v) => v.salePrice === 120 && !v.isActive),
    ).toBe(true);
    expect(updated.variants.find((v) => v.sku === 'TS-M-B')!.name).toBe(
      'تيشيرت — M / أزرق',
    );

    // إعادة تسمية قيمة تعيد تسمية متغيراتها، وقيمة مستخدمة لا تُحذف
    const renamed = await patch(`/catalog/attributes/${size.id}`, {
      values: [
        { id: valueId(size, 'S'), value: 'Small', code: 'S' },
        { id: valueId(size, 'M'), value: 'M', code: 'M' },
        { id: valueId(size, 'L'), value: 'L', code: 'L' },
        { value: 'XL', code: 'XL' },
      ],
    });
    expect(renamed.status).toBe(200);
    expect(data<Attribute>(renamed).values.map((v) => v.value)).toEqual([
      'Small',
      'M',
      'L',
      'XL',
    ]);
    const product = data<{ name: string }>(
      await get(`/catalog/products/${sRed.id}`),
    );
    expect(product.name).toBe('تيشيرت — Small / أحمر');
    const dropUsed = await patch(`/catalog/attributes/${size.id}`, {
      values: [{ id: valueId(size, 'S'), value: 'Small' }],
    });
    expect(dropUsed.status).toBe(400);
    expect(messageOf(dropUsed)).toContain('مستخدمة');
    expect((await del(`/catalog/attributes/${size.id}`)).status).toBe(400);

    // حذف العائلة يحذف متغيراتها (منطقياً) ويحرر الخاصية
    expect((await del(`/catalog/families/${family.id}`)).status).toBe(204);
    expect(
      data<{ total: number }>(
        await get(`/catalog/products?familyId=${family.id}`),
      ),
    ).toMatchObject({ total: 0 });
    expect((await get(`/catalog/families/${family.id}`)).status).toBe(404);
    expect((await del(`/catalog/attributes/${color.id}`)).status).toBe(204);
  });

  it('adds a whole family or nothing within the plan quota', async () => {
    tenant = await createTenantFixture(dataSource, {
      features: FEATURES,
      quotas: { max_products: 3 },
    });
    const { pieceId } = await unitsOf();
    const { size, color } = await createAttributes();
    const res = await post('/catalog/families', {
      name: 'قميص',
      template: { baseUnitId: pieceId, salePrice: 50 },
      attributes: [
        {
          attributeId: size.id,
          valueIds: [valueId(size, 'S'), valueId(size, 'M')],
        },
        {
          attributeId: color.id,
          valueIds: [valueId(color, 'أحمر'), valueId(color, 'أزرق')],
        },
      ],
    });
    expect(res.status).toBe(403);
    expect(
      data<{ total: number }>(await get('/catalog/products')),
    ).toMatchObject({
      total: 0,
    });
    expect(
      data<{ total: number }>(await get('/catalog/families')),
    ).toMatchObject({
      total: 0,
    });

    // قيمة من خاصية أخرى، أو خاصية مكررة: 400
    const foreign = await post('/catalog/families', {
      name: 'قميص',
      template: { baseUnitId: pieceId, salePrice: 50 },
      attributes: [
        { attributeId: size.id, valueIds: [valueId(color, 'أحمر')] },
      ],
    });
    expect(foreign.status).toBe(400);
  });

  // ══════════════════════════ قوائم الأسعار ══════════════════════════

  it('resolves prices by tier, unit, adjustment, validity and minimum price', async () => {
    const { pieceId, cartonId } = await unitsOf();
    const product = (body: object) =>
      post('/catalog/products', { baseUnitId: pieceId, ...body }).then(
        (res) => data<{ id: string }>(res).id,
      );
    const water = await product({
      name: 'مياه',
      salePrice: 10,
      minSalePrice: 7,
      units: [{ unitId: cartonId, factor: 12, salePrice: 110 }],
    });
    const juice = await product({ name: 'عصير', salePrice: 20 });
    const gum = await product({
      name: 'لبان',
      salePrice: 7.2,
      minSalePrice: 7,
    });

    // سعر تحت أقل سعر بيع للصنف لا يدخل القائمة
    const belowMinimum = await post('/catalog/price-lists', {
      name: 'جملة',
      items: [{ productId: water, price: 6 }],
    });
    expect(belowMinimum.status).toBe(400);

    const created = await post('/catalog/price-lists', {
      name: 'جملة',
      adjustmentPercent: -5,
      items: [
        { productId: water, price: 9 },
        { productId: water, minQuantity: 10, price: 8.5 },
        { productId: water, unitId: cartonId, price: 100 },
      ],
    });
    expect(created.status).toBe(201);
    const list = data<{ id: string; itemsCount: number; items: object[] }>(
      created,
    );
    expect(list.items).toHaveLength(3);
    expect(list.items[0]).toMatchObject({
      productName: 'مياه',
      productPrice: 10,
    });
    expect((await post('/catalog/price-lists', { name: 'جملة' })).status).toBe(
      409,
    );

    const resolve = async (body: object) =>
      data<Resolved>(await post('/catalog/price-lists/resolve', body));
    const lines = [
      { productId: water },
      { productId: water, quantity: 12 },
      { productId: water, unitId: cartonId, quantity: 2 },
      { productId: juice, quantity: 3 },
      { productId: gum },
    ];
    const result = await resolve({ priceListId: list.id, lines });
    expect(result).toMatchObject({ applied: true, skipReason: null });
    expect(result.lines.map((l) => [l.price, l.source, l.minQuantity])).toEqual(
      [
        [9, 'list', 1],
        [8.5, 'list', 10],
        [100, 'list', 1],
        [19, 'adjustment', null],
        // 7.2 − 5% = 6.84 تحت أقل سعر (7): يُرفع إليه
        [7, 'adjustment', null],
      ],
    );
    expect(result.lines[4].raisedToMinimum).toBe(true);

    // بلا سطر للكرتونة: شريحة وحدة الأساس × المعامل (12 قطعة ← شريحة 10)
    await patch(`/catalog/price-lists/${list.id}`, {
      items: [
        { productId: water, price: 9 },
        { productId: water, minQuantity: 10, price: 8.5 },
      ],
    });
    const byBase = await resolve({
      priceListId: list.id,
      lines: [{ productId: water, unitId: cartonId }],
    });
    expect(byBase.lines[0]).toMatchObject({ price: 102, source: 'list' });

    // خارج فترة السريان أو موقوفة: سعر الصنف
    await patch(`/catalog/price-lists/${list.id}`, {
      validFrom: '2020-01-01',
      validTo: '2020-12-31',
    });
    const expired = await resolve({ priceListId: list.id, lines });
    expect(expired).toMatchObject({ applied: false, skipReason: 'expired' });
    expect(expired.lines.map((l) => [l.price, l.source])).toEqual([
      [10, 'product'],
      [10, 'product'],
      [110, 'product'],
      [20, 'product'],
      [7.2, 'product'],
    ]);
    const inWindow = await resolve({
      priceListId: list.id,
      date: '2020-06-01',
      lines: [{ productId: water }],
    });
    expect(inWindow).toMatchObject({ applied: true });
    expect(
      (
        await patch(`/catalog/price-lists/${list.id}`, {
          validFrom: '2021-01-01',
        })
      ).status,
    ).toBe(400);
    await patch(`/catalog/price-lists/${list.id}`, {
      validFrom: null,
      validTo: null,
      isActive: false,
    });
    expect(await resolve({ priceListId: list.id, lines })).toMatchObject({
      applied: false,
      skipReason: 'inactive',
    });

    // بلا قائمة: سعر الصنف ووحدته
    const plain = await resolve({
      lines: [{ productId: water, unitId: cartonId }],
    });
    expect(plain).toMatchObject({ priceList: null, applied: false });
    expect(plain.lines[0]).toMatchObject({ price: 110, source: 'product' });
  });

  it('uses the customer list on sales documents and carries it through conversions', async () => {
    const { pieceId } = await unitsOf();
    const productId = data<{ id: string }>(
      await post('/catalog/products', {
        name: 'أرز',
        baseUnitId: pieceId,
        salePrice: 50,
      }),
    ).id;
    const list = data<{ id: string }>(
      await post('/catalog/price-lists', {
        name: 'موزعين',
        items: [{ productId, price: 45 }],
      }),
    );
    const customer = await post('/sales/customers', {
      name: 'سوبر ماركت الخير',
      priceListId: list.id,
    });
    expect(customer.status).toBe(201);
    const customerId = data<{ id: string }>(customer).id;
    expect(
      data<{ priceList: { id: string; name: string } }>(
        await get(`/sales/customers/${customerId}`),
      ).priceList,
    ).toMatchObject({ id: list.id, name: 'موزعين' });
    // قائمة ليست للشركة لا تُربط
    expect(
      (
        await post('/sales/customers', {
          name: 'آخر',
          priceListId: '00000000-0000-4000-8000-000000000000',
        })
      ).status,
    ).toBe(400);

    const resolve = (body: object) => post('/sales/prices/resolve', body);
    const byCustomer = data<Resolved>(
      await resolve({ customerId, lines: [{ productId }] }),
    );
    expect(byCustomer.priceList).toMatchObject({ id: list.id });
    expect(byCustomer.lines[0]).toMatchObject({ price: 45, source: 'list' });
    // بلا أسطر: قائمة العميل وحدها (تُختار في رأس المستند عند اختياره)
    const listOnly = data<Resolved>(await resolve({ customerId, lines: [] }));
    expect(listOnly).toMatchObject({
      priceList: { id: list.id, name: 'موزعين' },
      applied: true,
      lines: [],
    });
    // null صريح = سعر الصنف ولو للعميل قائمة
    const explicitNone = data<Resolved>(
      await resolve({ customerId, priceListId: null, lines: [{ productId }] }),
    );
    expect(explicitNone.lines[0]).toMatchObject({
      price: 50,
      source: 'product',
    });

    // القائمة على المستند، وتنتقل من العرض للأمر وللفاتورة
    const warehouses = data<{ id: string; type: string }[]>(
      await get('/inventory/warehouses'),
    );
    const warehouseId = warehouses.find((w) => w.type === 'main')!.id;
    const quoteBody = {
      customerId,
      warehouseId,
      priceListId: list.id,
      lines: [{ productId, quantity: 2, unitPrice: 45 }],
    };
    const quoteA = data<{ id: string; priceListId: string }>(
      await post('/sales/quotes', quoteBody),
    );
    expect(quoteA.priceListId).toBe(list.id);
    const toOrder = data<{ order: { priceListId: string } }>(
      await post(`/sales/quotes/${quoteA.id}/convert`, { target: 'order' }),
    );
    expect(toOrder.order.priceListId).toBe(list.id);
    const quoteB = data<{ id: string }>(await post('/sales/quotes', quoteBody));
    const toInvoice = data<{ invoice: { priceListId: string } }>(
      await post(`/sales/quotes/${quoteB.id}/convert`, { target: 'invoice' }),
    );
    expect(toInvoice.invoice.priceListId).toBe(list.id);

    // عدد العملاء على القائمة، وحذفها يعيدهم لسعر الصنف (المستندات تحتفظ بها)
    const lists = data<{
      data: { id: string; customersCount: number; itemsCount: number }[];
    }>(await get('/catalog/price-lists')).data;
    expect(lists[0]).toMatchObject({ customersCount: 1, itemsCount: 1 });
    expect((await del(`/catalog/price-lists/${list.id}`)).status).toBe(204);
    expect(
      data<{ priceListId: string | null }>(
        await get(`/sales/customers/${customerId}`),
      ).priceListId,
    ).toBeNull();
    const afterDelete = data<Resolved>(
      await resolve({ customerId, lines: [{ productId }] }),
    );
    expect(afterDelete).toMatchObject({ priceList: null });
    expect(afterDelete.lines[0]).toMatchObject({ price: 50 });
  });

  // ══════════════════════════ الباركود الداخلي ══════════════════════════

  it('generates valid EAN-13 internal barcodes outside the scale range', async () => {
    const { pieceId } = await unitsOf();
    const product = (body: object) =>
      post('/catalog/products', {
        baseUnitId: pieceId,
        salePrice: 5,
        ...body,
      }).then((res) => data<{ id: string }>(res).id);
    const a = await product({ name: 'أ صابون' });
    const b = await product({ name: 'ب شامبو' });
    const scanned = await product({
      name: 'ج معجون',
      barcodes: [{ barcode: '6281234567890' }],
    });
    const service = await product({ name: 'د توصيل', type: 'service' });
    const ids = [a, b, scanned, service];

    const scale = (prefixes: string[]) =>
      patch('/sales/settings', {
        posOptions: {
          scale: {
            enabled: true,
            prefixes,
            itemDigits: 5,
            valueType: 'weight',
            valueDecimals: 3,
          },
          approvals: { void: false, cashOut: false, manualDrawer: false },
        },
      });
    // بادئة ميزان 04 تتعارض مع الباركود الداخلي
    expect((await scale(['04'])).status).toBe(200);
    const blocked = await post('/catalog/products/barcodes/generate', {
      productIds: ids,
    });
    expect(blocked.status).toBe(400);
    expect((await scale(['21', '22'])).status).toBe(200);

    const res = await post('/catalog/products/barcodes/generate', {
      productIds: ids,
    });
    expect(res.status).toBe(200);
    const body = data<{
      generated: number;
      products: {
        id: string;
        barcodes: { barcode: string; unitId: string | null }[];
      }[];
    }>(res);
    expect(body.generated).toBe(2);
    const codeOf = (id: string) =>
      body.products.find((p) => p.id === id)!.barcodes.map((x) => x.barcode);
    // بالترتيب الأبجدي، عدّاد متصل، وخانة تحقق صحيحة
    expect(codeOf(a)).toEqual(['0400000000015']);
    expect(codeOf(b)).toEqual(['0400000000022']);
    expect(codeOf(scanned)).toEqual(['6281234567890']);
    expect(codeOf(service)).toEqual([]);
    expect(isValidEan13('0400000000015') && isValidEan13('0400000000022')).toBe(
      true,
    );

    // الصنف يُقرأ بباركوده الجديد، والتوليد ثانيةً لا يكرر
    const lookup = await get('/catalog/products/barcode/0400000000015');
    expect(data<{ product: { id: string } }>(lookup).product.id).toBe(a);
    const second = data<{ generated: number }>(
      await post('/catalog/products/barcodes/generate', { productIds: ids }),
    );
    expect(second.generated).toBe(0);

    // العدّاد يكمل بعد أكبر رقم داخلي
    const c = await product({ name: 'هـ مناديل' });
    const third = data<{ products: { barcodes: { barcode: string }[] }[] }>(
      await post('/catalog/products/barcodes/generate', { productIds: [c] }),
    );
    expect(third.products[0].barcodes[0].barcode).toBe('0400000000039');

    // وبعد وجود باركود داخلي: بادئة 04 للميزان تُرفض
    expect((await scale(['04'])).status).toBe(400);
  });
});

/** فحص مستقل لخانة تحقق EAN-13 */
function isValidEan13(code: string): boolean {
  if (!/^\d{13}$/.test(code)) return false;
  const sum = [...code]
    .slice(0, 12)
    .reduce((total, d, i) => total + Number(d) * (i % 2 === 0 ? 1 : 3), 0);
  return (10 - (sum % 10)) % 10 === Number(code[12]);
}
