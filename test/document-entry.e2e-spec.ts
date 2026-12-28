import { INestApplication, ValidationPipe } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import { App } from 'supertest/types';
import { DataSource } from 'typeorm';
import { AppModule } from '../src/app.module';
import type { ResolvedProducts } from '../src/modules/inventory/product-entry.service';
import type { CustomerItem } from '../src/modules/sales/sales-entry.service';
import { createTenantFixture, TenantFixture } from './utils/fixtures';
import { truncateAllTables } from './utils/test-database';

/**
 * شاشات إدخال المستندات (بيع، أوامر، تحويل، جرد): أصناف دفعة واحدة برصيد
 * المخزن، باركود الكرتونة، آخر أسعار العميل، ومسح الحقول الاختيارية.
 */
describe('Document entry (e2e)', () => {
  let app: INestApplication<App>;
  let dataSource: DataSource;
  let tenant: TenantFixture;

  const FEATURES = [
    'products_module',
    'inventory_module',
    'sales_module',
    'purchasing_module',
  ];
  const PIECE = '6281000000017';
  const CARTON = '6281000000024';

  const api = () => request(app.getHttpServer());
  const data = <T>(res: request.Response): T => (res.body as { data: T }).data;
  const auth = () => ({ Authorization: `Bearer ${tenant.adminToken}` });
  const get = async <T>(path: string) =>
    data<T>(await api().get(path).set(auth()).expect(200));
  const send = async <T>(
    method: 'post' | 'patch',
    path: string,
    body: object,
    status: number,
  ) => {
    const res = await api()[method](path).set(auth()).send(body);
    expect({ path, status: res.status, body: res.body as unknown }).toEqual({
      path,
      status,
      body: res.body as unknown,
    });
    return data<T>(res);
  };
  const post = <T = { id: string }>(path: string, body: object, status = 201) =>
    send<T>('post', path, body, status);
  const patch = <T>(path: string, body: object) =>
    send<T>('patch', path, body, 200);

  const setup = async () => {
    const [piece, carton] = await get<{ id: string }[]>('/catalog/units');
    const product = await post('/catalog/products', {
      name: 'مياه 330 مل',
      sku: 'WATER-330',
      baseUnitId: piece.id,
      salePrice: 2,
      units: [{ unitId: carton.id, factor: 24, salePrice: 40 }],
      barcodes: [{ barcode: PIECE }, { barcode: CARTON, unitId: carton.id }],
    });
    const main = (
      await get<{ id: string; type: string }[]>('/inventory/warehouses')
    ).find((w) => w.type === 'main')!;
    const branch = await post('/inventory/warehouses', { name: 'مخزن الفرع' });
    await post('/inventory/adjustments', {
      warehouseId: main.id,
      type: 'opening',
      lines: [{ productId: product.id, quantity: 100, unitCost: 1 }],
    });
    const customer = await post('/sales/customers', {
      name: 'شركة الأفق',
      phone: '0500000000',
      address: 'الرياض',
      paymentTermsDays: 30,
    });
    return {
      productId: product.id,
      cartonId: carton.id,
      warehouseId: main.id,
      branchWarehouseId: branch.id,
      customerId: customer.id,
    };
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

  it('resolves products with stock, and tells which unit a barcode scans', async () => {
    const s = await setup();
    const order = await post('/sales/orders', {
      customerId: s.customerId,
      warehouseId: s.warehouseId,
      orderDate: '2026-10-12',
      lines: [{ productId: s.productId, quantity: 30, unitPrice: 2 }],
    });
    await post(`/sales/orders/${order.id}/confirm`, {}, 200);

    const resolved = await post<ResolvedProducts>(
      '/inventory/stock/resolve',
      {
        warehouseId: s.warehouseId,
        codes: [CARTON, 'water-330', 'مياه 330 مل', 'مجهول'],
      },
      200,
    );
    expect(resolved.matches).toEqual([
      expect.objectContaining({
        productId: s.productId,
        unitId: s.cartonId,
      }),
      expect.objectContaining({ productId: s.productId, unitId: null }),
      expect.objectContaining({ productId: s.productId, unitId: null }),
      expect.objectContaining({ productId: null, ambiguous: false }),
    ]);
    expect(resolved.products).toHaveLength(1);
    expect(resolved.products[0]).toMatchObject({
      quantity: 100,
      availableQuantity: 70,
      avgCost: 1,
    });
    expect(resolved.products[0].units).toHaveLength(1);

    // بلا مخزن: لا رصيد يُدّعى
    const plain = await post<ResolvedProducts>(
      '/inventory/stock/resolve',
      { productIds: [s.productId] },
      200,
    );
    expect(plain.products[0]).toMatchObject({
      quantity: null,
      availableQuantity: null,
    });

    const scan = async (search: string) =>
      (
        await get<{ scanned: unknown }[]>(
          `/inventory/stock/lookup?warehouseId=${s.warehouseId}&search=${encodeURIComponent(search)}`,
        )
      )[0].scanned;
    expect(await scan(CARTON)).toEqual({ unitId: s.cartonId, factor: 24 });
    expect(await scan(PIECE)).toEqual({ unitId: null, factor: 1 });
    expect(await scan('WATER')).toBeNull();
  });

  it('does not resolve products or warehouses of another company', async () => {
    const s = await setup();
    const other = await createTenantFixture(dataSource, {
      features: FEATURES,
    });
    const as = (path: string, body: object) =>
      api()
        .post(path)
        .set({ Authorization: `Bearer ${other.adminToken}` })
        .send(body);
    const res = await as('/inventory/stock/resolve', {
      codes: [CARTON],
      productIds: [s.productId],
    });
    expect(res.status).toBe(200);
    expect(data<ResolvedProducts>(res).products).toEqual([]);
    expect(data<ResolvedProducts>(res).matches[0].productId).toBeNull();
    expect(
      (await as('/inventory/stock/resolve', { warehouseId: s.warehouseId }))
        .status,
    ).toBe(404);
    await api()
      .get(`/sales/customers/${s.customerId}/items`)
      .set({ Authorization: `Bearer ${other.adminToken}` })
      .expect(404);
  });

  it('returns the last price each product was sold to the customer', async () => {
    const s = await setup();
    const sell = async (line: object, invoiceDate: string, issue = true) => {
      const invoice = await post('/sales/invoices', {
        customerId: s.customerId,
        warehouseId: s.warehouseId,
        invoiceDate,
        lines: [{ productId: s.productId, ...line }],
      });
      if (issue) await post(`/sales/invoices/${invoice.id}/issue`, {}, 200);
    };
    const items = () =>
      get<CustomerItem[]>(`/sales/customers/${s.customerId}/items`);
    expect(await items()).toEqual([]);

    await sell(
      { unitId: s.cartonId, quantity: 1, unitPrice: 38 },
      '2026-10-10',
    );
    await sell({ quantity: 5, unitPrice: 1.9 }, '2026-10-08');
    // مسودة: ليست بيعاً
    await sell({ quantity: 5, unitPrice: 1 }, '2026-10-11', false);
    expect(await items()).toEqual([
      expect.objectContaining({
        productId: s.productId,
        unitId: s.cartonId,
        factor: 24,
        unitPrice: 38,
        quantity: 1,
        invoiceDate: '2026-10-10',
        timesSold: 2,
      }),
    ]);
  });

  it('clears optional fields when a draft or a card is edited', async () => {
    const s = await setup();
    const lines = [{ productId: s.productId, quantity: 1, unitPrice: 2 }];

    const invoice = await post('/sales/invoices', {
      customerId: s.customerId,
      warehouseId: s.warehouseId,
      invoiceDate: '2026-10-12',
      dueDate: '2026-10-15',
      note: 'ملاحظة',
      lines,
    });
    // الاستحقاق الفارغ يعود لمهلة العميل (30 يوماً) من تاريخ الفاتورة الجديد
    expect(
      await patch(`/sales/invoices/${invoice.id}`, {
        invoiceDate: '2026-10-13',
        dueDate: null,
        note: null,
      }),
    ).toMatchObject({ note: null, dueDate: '2026-11-12' });

    const order = await post('/sales/orders', {
      customerId: s.customerId,
      warehouseId: s.warehouseId,
      orderDate: '2026-10-12',
      customerReference: 'PO-7',
      note: 'ملاحظة',
      lines,
    });
    expect(
      await patch(`/sales/orders/${order.id}`, {
        customerReference: null,
        note: null,
      }),
    ).toMatchObject({ customerReference: null, note: null });

    const transfer = await post('/inventory/transfers', {
      fromWarehouseId: s.warehouseId,
      toWarehouseId: s.branchWarehouseId,
      note: 'ملاحظة',
      lines: [{ productId: s.productId, quantity: 1 }],
    });
    expect(
      await patch(`/inventory/transfers/${transfer.id}`, { note: null }),
    ).toMatchObject({ note: null });

    const stocktake = await post('/inventory/stocktakes', {
      warehouseId: s.warehouseId,
      note: 'ملاحظة',
      lines: [],
    });
    expect(
      await patch(`/inventory/stocktakes/${stocktake.id}`, { note: null }),
    ).toMatchObject({ note: null });

    const supplier = await post('/purchasing/suppliers', {
      name: 'مؤسسة التوريد',
      phone: '0500000001',
      email: 's@example.com',
      taxNumber: '300000000000003',
      notes: 'ملاحظة',
    });
    expect(
      await patch(`/purchasing/suppliers/${supplier.id}`, {
        phone: null,
        email: null,
        taxNumber: null,
        notes: null,
      }),
    ).toMatchObject({ phone: null, email: null, taxNumber: null, notes: null });

    const purchase = await post('/purchasing/orders', {
      supplierId: supplier.id,
      warehouseId: s.warehouseId,
      orderDate: '2026-10-12',
      note: 'ملاحظة',
      lines,
    });
    expect(
      await patch(`/purchasing/orders/${purchase.id}`, { note: null }),
    ).toMatchObject({ note: null });

    expect(
      await patch(`/sales/customers/${s.customerId}`, {
        phone: null,
        address: null,
      }),
    ).toMatchObject({ phone: null, address: null, paymentTermsDays: 30 });
    expect(
      await patch(`/inventory/warehouses/${s.branchWarehouseId}`, {
        phone: null,
        address: null,
      }),
    ).toMatchObject({ phone: null, address: null });
  });

  it('keeps the tax chosen for a purchase order line', async () => {
    const s = await setup();
    const exempt = (
      await get<{ id: string; rate: number }[]>('/catalog/tax-rates')
    ).find((rate) => rate.rate === 0)!;
    const supplier = await post('/purchasing/suppliers', { name: 'مورد' });
    const line = {
      productId: s.productId,
      quantity: 10,
      unitPrice: 1,
      taxRateId: exempt.id,
    };
    const order = await post('/purchasing/orders', {
      supplierId: supplier.id,
      warehouseId: s.warehouseId,
      orderDate: '2026-10-12',
      lines: [line],
    });
    const saved = await get<{
      taxTotal: number;
      lines: { taxRateId: string }[];
    }>(`/purchasing/orders/${order.id}`);
    expect(saved).toMatchObject({
      taxTotal: 0,
      lines: [{ taxRateId: exempt.id }],
    });
  });
});
