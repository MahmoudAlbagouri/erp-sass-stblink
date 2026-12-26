import { INestApplication, ValidationPipe } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import { App } from 'supertest/types';
import { DataSource } from 'typeorm';
import { AppModule } from '../src/app.module';
import { createTenantFixture, TenantFixture } from './utils/fixtures';
import { truncateAllTables } from './utils/test-database';

/**
 * أوامر الشراء: الاعتماد، الاستلام على دفعات بفواتير شراء (المطلوب مقابل
 * المستلَم، السعر المتفق مقابل الفعلي)، الإغلاق والإلغاء بسبب.
 */
describe('Purchase orders (e2e)', () => {
  let app: INestApplication<App>;
  let dataSource: DataSource;
  let tenant: TenantFixture;

  const FEATURES = ['products_module', 'inventory_module', 'purchasing_module'];
  const ORDER_DATE = '2026-10-01';

  const api = () => request(app.getHttpServer());
  const auth = (token: string) => ({ Authorization: `Bearer ${token}` });
  const data = <T>(res: request.Response): T => (res.body as { data: T }).data;
  const get = (path: string) => api().get(path).set(auth(tenant.adminToken));
  const post = (path: string, body: object = {}) =>
    api().post(path).set(auth(tenant.adminToken)).send(body);
  const patch = (path: string, body: object) =>
    api().patch(path).set(auth(tenant.adminToken)).send(body);

  interface OrderLine {
    id: string;
    productId: string;
    quantity: number;
    receivedQuantity: number;
    pendingQuantity: number;
    remainingQuantity: number;
  }
  interface Order {
    id: string;
    number: string | null;
    status: string;
    expectedDate: string | null;
    receivedPercent: number;
    closeReason: string | null;
    lines: OrderLine[];
    invoices: { id: string; status: string }[];
  }
  interface InvoiceLine {
    productId: string;
    unitId: string;
    quantity: number;
    unitPrice: number;
    discount: number;
    purchaseOrderLineId: string | null;
  }
  interface Invoice {
    id: string;
    number: string | null;
    orderDate: string | null;
    purchaseOrderId: string | null;
    purchaseOrderNumber?: string | null;
    lines: InvoiceLine[];
  }

  const setup = async () => {
    const units = data<{ id: string }[]>(await get('/catalog/units'));
    const product = async (name: string) =>
      data<{ id: string }>(
        await post('/catalog/products', {
          name,
          baseUnitId: units[0].id,
          salePrice: 5,
        }),
      ).id;
    const supplier = await post('/purchasing/suppliers', {
      name: 'مؤسسة التوريد',
      leadTimeDays: 5,
    });
    const warehouses = data<{ id: string; type: string }[]>(
      await get('/inventory/warehouses'),
    );
    return {
      water: await product('مياه'),
      juice: await product('عصير'),
      supplierId: data<{ id: string }>(supplier).id,
      warehouseId: warehouses.find((w) => w.type === 'main')!.id,
    };
  };

  const order = async (id: string) =>
    data<Order>(await get(`/purchasing/orders/${id}`));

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

  it('receives in two deliveries, keeps planned vs actual, and reopens when a receipt is cancelled', async () => {
    const { water, juice, supplierId, warehouseId } = await setup();

    const created = await post('/purchasing/orders', {
      supplierId,
      warehouseId,
      orderDate: ORDER_DATE,
      lines: [
        { productId: water, quantity: 100, unitPrice: 1.5, discount: 15 },
        { productId: juice, quantity: 50, unitPrice: 3 },
      ],
    });
    expect(created.status).toBe(201);
    const draft = data<Order & { total: number }>(created);
    // الموعد المتوقع من مدة توريد المورد، والرقم عند الاعتماد
    expect(draft).toMatchObject({
      number: null,
      status: 'draft',
      expectedDate: '2026-10-06',
      total: 327.75, // 285 + ضريبة الصنف الافتراضية 15%
    });

    // لا استلام على مسودة
    expect((await post(`/purchasing/orders/${draft.id}/receive`)).status).toBe(
      400,
    );

    const approved = await post(`/purchasing/orders/${draft.id}/approve`);
    expect(approved.status).toBe(200);
    expect(data(approved)).toMatchObject({
      number: 'PO-000001',
      status: 'approved',
    });
    // المعتمد لا يُعدَّل
    expect(
      (await patch(`/purchasing/orders/${draft.id}`, { note: 'x' })).status,
    ).toBe(400);

    const lines = (await order(draft.id)).lines;
    const waterLine = lines.find((l) => l.productId === water)!;
    const juiceLine = lines.find((l) => l.productId === juice)!;

    // ─── الدفعة الأولى: 60 مياه ───
    const first = await post(`/purchasing/orders/${draft.id}/receive`, {
      invoiceDate: '2026-10-07',
      supplierReference: 'S-1',
      lines: [{ orderLineId: waterLine.id, quantity: 60 }],
    });
    expect(first.status).toBe(201);
    const firstInvoice = data<Invoice>(first);
    expect(firstInvoice).toMatchObject({
      number: null,
      orderDate: ORDER_DATE,
      purchaseOrderId: draft.id,
      purchaseOrderNumber: 'PO-000001',
    });
    // الخصم بنسبة الكمية: 15 × 60 ÷ 100
    expect(firstInvoice.lines).toMatchObject([
      {
        productId: water,
        quantity: 60,
        unitPrice: 1.5,
        discount: 9,
        purchaseOrderLineId: waterLine.id,
      },
    ]);
    expect((await order(draft.id)).lines).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ id: waterLine.id, pendingQuantity: 60 }),
      ]),
    );

    // السعر الفعلي غير المتفق: تُعدَّل المسودة ويبقى الربط
    const edited = await patch(`/purchasing/invoices/${firstInvoice.id}`, {
      lines: [
        {
          productId: water,
          unitId: firstInvoice.lines[0].unitId,
          quantity: 60,
          unitPrice: 1.6,
          discount: 9,
          purchaseOrderLineId: waterLine.id,
        },
      ],
    });
    expect(edited.status).toBe(200);
    expect(
      (await post(`/purchasing/invoices/${firstInvoice.id}/post`)).status,
    ).toBe(200);

    let current = await order(draft.id);
    expect(current.status).toBe('approved');
    expect(current.lines).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          id: waterLine.id,
          receivedQuantity: 60,
          pendingQuantity: 0,
          remainingQuantity: 40,
        }),
      ]),
    );
    expect(current.receivedPercent).toBe(40); // 60 من 150

    // أكثر من المتبقي ← 400
    expect(
      (
        await post(`/purchasing/orders/${draft.id}/receive`, {
          lines: [{ orderLineId: waterLine.id, quantity: 41 }],
        })
      ).status,
    ).toBe(400);

    // ─── الدفعة الثانية: كل المتبقي ───
    const second = await post(`/purchasing/orders/${draft.id}/receive`, {
      invoiceDate: '2026-10-09',
      supplierReference: 'S-2',
    });
    expect(second.status).toBe(201);
    const secondInvoice = data<Invoice>(second);
    // الاستلام الأخير يأخذ باقي الخصم بالضبط: 15 − 9
    expect(secondInvoice.lines).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          productId: water,
          quantity: 40,
          discount: 6,
        }),
        expect.objectContaining({
          productId: juice,
          quantity: 50,
          discount: 0,
        }),
      ]),
    );
    // كله في مسودة: لا متبقٍ لاستلام ثالث
    expect((await post(`/purchasing/orders/${draft.id}/receive`)).status).toBe(
      400,
    );
    // ولا يُغلق ولا يُلغى وعليه مسودة استلام
    expect(
      (
        await post(`/purchasing/orders/${draft.id}/close`, {
          reason: 'supplier_short',
        })
      ).status,
    ).toBe(400);

    expect(
      (await post(`/purchasing/invoices/${secondInvoice.id}/post`)).status,
    ).toBe(200);
    current = await order(draft.id);
    expect(current).toMatchObject({ status: 'closed', receivedPercent: 100 });
    expect(current.invoices).toHaveLength(2);

    const stock = data<{ data: { productId: string; quantity: number }[] }>(
      await get('/inventory/stock'),
    ).data;
    expect(stock).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ productId: water, quantity: 100 }),
        expect.objectContaining({ productId: juice, quantity: 50 }),
      ]),
    );

    // إلغاء فاتورة أنهت الأمر يعيده مفتوحاً بما بقي
    expect(
      (await post(`/purchasing/invoices/${secondInvoice.id}/cancel`)).status,
    ).toBe(200);
    current = await order(draft.id);
    expect(current.status).toBe('approved');
    expect(current.lines).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ id: waterLine.id, receivedQuantity: 60 }),
        expect.objectContaining({ id: juiceLine.id, receivedQuantity: 0 }),
      ]),
    );
  });

  it('closes the remainder or cancels with a reason, and rejects receiving past the ordered quantity', async () => {
    const { water, supplierId, warehouseId } = await setup();
    const create = async () =>
      data<Order>(
        await post('/purchasing/orders', {
          supplierId,
          warehouseId,
          orderDate: ORDER_DATE,
          expectedDate: '2026-10-03',
          lines: [{ productId: water, quantity: 10, unitPrice: 2 }],
        }),
      );

    // ─── إلغاء بسبب ───
    const a = await create();
    expect(
      (await post(`/purchasing/orders/${a.id}/cancel`, { reason: 'other' }))
        .status,
    ).toBe(400); // «آخر» بلا ملاحظة
    const cancelled = await post(`/purchasing/orders/${a.id}/cancel`, {
      reason: 'better_offer',
      note: 'مورد آخر أرخص',
    });
    expect(cancelled.status).toBe(200);
    expect(data(cancelled)).toMatchObject({
      status: 'cancelled',
      cancelReason: 'better_offer',
      cancelNote: 'مورد آخر أرخص',
    });

    // ─── استلام جزئي ثم إغلاق الباقي ───
    const b = await create();
    await post(`/purchasing/orders/${b.id}/approve`);
    const list = data<{ data: Order[] }>(
      await get('/purchasing/orders?status=overdue'),
    ).data;
    expect(list.map((o) => o.id)).toEqual([b.id]); // تجاوز موعده وما زال مفتوحاً
    const bLine = (await order(b.id)).lines[0];

    // إغلاق قبل أي استلام ← يُلغى بدلاً منه
    expect(
      (
        await post(`/purchasing/orders/${b.id}/close`, {
          reason: 'supplier_short',
        })
      ).status,
    ).toBe(400);

    const receipt = data<Invoice>(
      await post(`/purchasing/orders/${b.id}/receive`, {
        lines: [{ orderLineId: bLine.id, quantity: 4 }],
      }),
    );
    // سطر يزيد المستلَم عن المطلوب يُرفض عند الاعتماد
    const overDraft = data<Invoice>(
      await post(`/purchasing/orders/${b.id}/receive`, {
        lines: [{ orderLineId: bLine.id, quantity: 6 }],
      }),
    );
    expect(
      (
        await patch(`/purchasing/invoices/${overDraft.id}`, {
          lines: [
            {
              productId: water,
              quantity: 7,
              unitPrice: 2,
              purchaseOrderLineId: bLine.id,
            },
          ],
        })
      ).status,
    ).toBe(200);
    expect((await post(`/purchasing/invoices/${receipt.id}/post`)).status).toBe(
      200,
    );
    expect(
      (await post(`/purchasing/invoices/${overDraft.id}/post`)).status,
    ).toBe(400);
    await post(`/purchasing/invoices/${overDraft.id}/cancel`);

    // استلام جزء ← لا إلغاء، بل إغلاق الباقي بسببه
    expect(
      (
        await post(`/purchasing/orders/${b.id}/cancel`, {
          reason: 'not_needed',
        })
      ).status,
    ).toBe(400);
    const closed = await post(`/purchasing/orders/${b.id}/close`, {
      reason: 'supplier_short',
    });
    expect(closed.status).toBe(200);
    expect(data(closed)).toMatchObject({
      status: 'closed',
      closeReason: 'supplier_short',
      receivedPercent: 40,
    });

    // سطر من أمر على فاتورة عادية ← 400
    expect(
      (
        await post('/purchasing/invoices', {
          supplierId,
          warehouseId,
          invoiceDate: '2026-10-10',
          lines: [
            {
              productId: water,
              quantity: 1,
              unitPrice: 2,
              purchaseOrderLineId: bLine.id,
            },
          ],
        })
      ).status,
    ).toBe(400);
  });
});
