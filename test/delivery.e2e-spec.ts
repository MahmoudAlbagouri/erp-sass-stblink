import { INestApplication, ValidationPipe } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import { App } from 'supertest/types';
import { DataSource } from 'typeorm';
import { AppModule } from '../src/app.module';
import { createTenantFixture, TenantFixture } from './utils/fixtures';
import { truncateAllTables } from './utils/test-database';

/**
 * التوصيل والشحن عبر الـ HTTP: أوردر يخرج مع طيار ويُسلَّم ويُسوّى، أوردر
 * مدفوع مقدماً مع شركة شحن لا يُسلَّم فتبقى بضاعته معها حتى تُستلم، ترحيل عجز
 * الطيار وإلغاء التسوية (وقيودهما)، والإلغاء قبل الخروج بسببه.
 */
describe('Delivery API (e2e)', () => {
  let app: INestApplication<App>;
  let dataSource: DataSource;
  let tenant: TenantFixture;

  const FEATURES = [
    'products_module',
    'inventory_module',
    'sales_module',
    'delivery_module',
  ];

  const api = () => request(app.getHttpServer());
  const auth = (token: string) => ({ Authorization: `Bearer ${token}` });
  const data = <T>(res: request.Response): T => (res.body as { data: T }).data;

  const get = (path: string, token = tenant.adminToken) =>
    api().get(path).set(auth(token));
  const post = (path: string, body: object = {}, token = tenant.adminToken) =>
    api().post(path).set(auth(token)).send(body);

  interface Order {
    id: string;
    number: string;
    status: string;
    codAmount: number;
    agentFee: number;
    deliveryFee: number;
    settlementId: string | null;
    returnId: string | null;
    returnReceivedAt: string | null;
    failReason: string | null;
    failReasonCode: string | null;
    cancelReason: string | null;
    cancelNote: string | null;
    invoice: {
      id: string;
      status: string;
      total: number;
      paidAmount: number;
      returnedAmount: number;
    };
  }

  /** صنف عليه 50 قطعة في المخزن الرئيسي */
  const setup = async () => {
    const units = data<{ id: string }[]>(await get('/catalog/units'));
    const product = await post('/catalog/products', {
      name: 'عطر 100 مل',
      baseUnitId: units[0].id,
      salePrice: 100,
    });
    expect(product.status).toBe(201);
    const productId = data<{ id: string }>(product).id;
    const warehouses = data<{ id: string; type: string }[]>(
      await get('/inventory/warehouses'),
    );
    const warehouseId = warehouses.find((w) => w.type === 'main')!.id;
    await post('/inventory/adjustments', {
      warehouseId,
      type: 'opening',
      lines: [{ productId, quantity: 50, unitCost: 40 }],
    });
    return { productId, warehouseId };
  };

  const stockOf = async (productId: string) => {
    const levels = data<{ data: { productId: string; quantity: number }[] }>(
      await get('/inventory/stock'),
    );
    return levels.data.find((l) => l.productId === productId)?.quantity;
  };

  const orderBody = (
    warehouseId: string,
    productId: string,
    extra: object = {},
  ) => ({
    warehouseId,
    recipientName: 'أحمد علي',
    phone: '0500000001',
    address: 'حي النرجس، شارع 12',
    paymentMode: 'cod',
    lines: [{ productId, quantity: 2, unitPrice: 100 }],
    ...extra,
  });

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

  it('runs a cash-on-delivery order from creation to the driver settlement', async () => {
    const { productId, warehouseId } = await setup();
    const driver = data<{ id: string }>(
      await post('/delivery/agents', {
        type: 'driver',
        name: 'محمود الطيار',
        phone: '0550000000',
        defaultFee: 10,
      }),
    );
    const zone = data<{ id: string }>(
      await post('/delivery/zones', {
        name: 'شمال الرياض',
        fee: 15,
        estimatedMinutes: 45,
      }),
    );

    const created = await post(
      '/delivery/orders',
      orderBody(warehouseId, productId, {
        zoneId: zone.id,
        agentId: driver.id,
      }),
    );
    expect(created.status).toBe(201);
    const order = data<Order & { invoice: { lines?: unknown[] } }>(created);
    expect(order).toMatchObject({
      number: 'DLV-000001',
      status: 'assigned',
      deliveryFee: 15,
      agentFee: 10,
      invoice: { status: 'draft' },
    });
    // سطر الأصناف + سطر رسوم التوصيل
    const invoice = data<{
      total: number;
      isDelivery: boolean;
      lines: { productName: string; isStocked: boolean }[];
    }>(await get(`/sales/invoices/${order.invoice.id}`));
    expect(invoice.isDelivery).toBe(true);
    expect(invoice.lines).toHaveLength(2);
    expect(invoice.lines[1]).toMatchObject({
      productName: 'رسوم التوصيل',
      isStocked: false,
    });
    expect(order.codAmount).toBe(invoice.total);

    // فاتورة الأوردر لا تُصدر ولا تُلغى من شاشة المبيعات
    const direct = await post(`/sales/invoices/${order.invoice.id}/issue`, {});
    expect(direct.status).toBe(400);
    expect(
      (
        await post(`/sales/invoices/${order.invoice.id}/cancel`)
      ).status,
    ).toBe(400);

    // الخروج: تصدر الفاتورة وتخرج البضاعة، والمبلغ على الطيار
    const out = data<Order>(
      await post(`/delivery/orders/${order.id}/dispatch`),
    );
    expect(out.status).toBe('out_for_delivery');
    expect(out.invoice).toMatchObject({
      status: 'issued',
      paidAmount: invoice.total,
    });
    expect(await stockOf(productId)).toBe(48);

    // ضغطة خروج ثانية لا تُخرجه مرة أخرى
    expect((await post(`/delivery/orders/${order.id}/dispatch`)).status).toBe(
      400,
    );

    const payments = data<{ data: { method: string; amount: number }[] }>(
      await get(`/sales/payments?invoiceId=${order.invoice.id}`),
    );
    expect(payments.data).toMatchObject([
      { method: 'courier', amount: invoice.total },
    ]);

    expect(
      data<Order>(await post(`/delivery/orders/${order.id}/deliver`)).status,
    ).toBe('delivered');

    const agents = data<{ id: string; heldAmount: number }[]>(
      await get('/delivery/agents'),
    );
    expect(agents[0]).toMatchObject({
      heldAmount: invoice.total,
      unsettledCount: 1,
    });
    const summary = data<{
      counts: Record<string, number>;
      heldTotal: number;
    }>(await get('/delivery/summary'));
    expect(summary.counts.delivered).toBe(1);
    expect(summary.heldTotal).toBe(invoice.total);

    // التسوية: الطيار يسلّم المحصّل ناقص أجرته
    const settled = await post('/delivery/settlements', {
      agentId: driver.id,
      orderIds: [order.id],
      receivedAmount: invoice.total - 10,
      method: 'cash',
    });
    expect(settled.status).toBe(201);
    expect(data(settled)).toMatchObject({
      number: 'DST-000001',
      ordersCount: 1,
      collectedTotal: invoice.total,
      feesTotal: 10,
      expectedAmount: invoice.total - 10,
      difference: 0,
    });

    // لا تُسوّى مرتين، ولا مال بعدها مع الطيار
    const again = await post('/delivery/settlements', {
      agentId: driver.id,
      orderIds: [order.id],
      receivedAmount: 0,
      method: 'cash',
    });
    expect(again.status).toBe(400);
    expect(
      data<{ heldAmount: number }>(await get(`/delivery/agents/${driver.id}`))
        .heldAmount,
    ).toBe(0);
  });

  it('returns a prepaid carrier order that was not delivered', async () => {
    const { productId, warehouseId } = await setup();
    const carrier = data<{ id: string }>(
      await post('/delivery/agents', {
        type: 'carrier',
        name: 'شركة الشحن السريع',
        defaultFee: 25,
        codFeePercent: 1,
      }),
    );

    // المدفوع مقدماً يحتاج طريقة الدفع
    expect(
      (
        await post(
          '/delivery/orders',
          orderBody(warehouseId, productId, { paymentMode: 'prepaid' }),
        )
      ).status,
    ).toBe(400);
    // "courier" لا تُختار يدوياً
    expect(
      (
        await post(
          '/delivery/orders',
          orderBody(warehouseId, productId, {
            paymentMode: 'prepaid',
            prepaidMethod: 'courier',
          }),
        )
      ).status,
    ).toBe(400);

    const order = data<Order>(
      await post(
        '/delivery/orders',
        orderBody(warehouseId, productId, {
          paymentMode: 'prepaid',
          prepaidMethod: 'card',
        }),
      ),
    );
    expect(order).toMatchObject({ status: 'new', codAmount: 0 });

    // لا يخرج قبل إسناده
    expect((await post(`/delivery/orders/${order.id}/dispatch`)).status).toBe(
      400,
    );
    const assigned = data<Order>(
      await post(`/delivery/orders/${order.id}/assign`, {
        agentId: carrier.id,
        trackingNumber: 'AWB-123',
      }),
    );
    // مدفوع مقدماً: لا تحصيل، فلا نسبة تحصيل
    expect(assigned).toMatchObject({ status: 'assigned', agentFee: 25 });

    await post(`/delivery/orders/${order.id}/dispatch`);
    expect(await stockOf(productId)).toBe(48);

    expect(
      (await post(`/delivery/orders/${order.id}/fail`, {})).status,
    ).toBe(400); // السبب إجباري
    expect(
      (
        await post(`/delivery/orders/${order.id}/fail`, {
          reasonCode: 'not_a_reason',
        })
      ).status,
    ).toBe(400); // من القائمة فقط
    expect(
      (
        await post(`/delivery/orders/${order.id}/fail`, {
          reasonCode: 'other',
        })
      ).status,
    ).toBe(400); // "أخرى" تحتاج نصاً
    const failed = data<Order>(
      await post(`/delivery/orders/${order.id}/fail`, {
        reasonCode: 'customer_refused',
      }),
    );
    // البضاعة ما زالت مع شركة الشحن: لا مرتجع ولا عودة للمخزن بعد
    expect(failed).toMatchObject({
      status: 'failed',
      returnId: null,
      failReasonCode: 'customer_refused',
      failReason: 'العميل رفض الاستلام',
    });
    expect(failed.invoice.returnedAmount).toBe(0);
    expect(await stockOf(productId)).toBe(48);

    const summary = data<{
      pendingReturnCount: number;
      pendingReturnValue: number;
    }>(await get('/delivery/summary'));
    expect(summary).toMatchObject({
      pendingReturnCount: 1,
      pendingReturnValue: failed.invoice.total,
    });
    expect(
      data<{ pendingReturnCount: number }>(
        await get(`/delivery/agents/${carrier.id}`),
      ).pendingReturnCount,
    ).toBe(1);
    const pending = data<{ total: number }>(
      await get('/delivery/orders?pendingReturn=true'),
    );
    expect(pending.total).toBe(1);

    // لا تسوية قبل استلام البضاعة
    expect(
      (
        await post('/delivery/settlements', {
          agentId: carrier.id,
          orderIds: [order.id],
          receivedAmount: -25,
          method: 'bank_transfer',
        })
      ).status,
    ).toBe(400);

    // الاستلام في المخزن: مرتجع كامل، والمدفوع مقدماً يُردّ للعميل
    const received = data<Order>(
      await post(`/delivery/orders/${order.id}/receive-return`, {}),
    );
    expect(received.returnId).toBeTruthy();
    expect(received.returnReceivedAt).toBeTruthy();
    expect(received.invoice.returnedAmount).toBe(received.invoice.total);
    expect(received.invoice.paidAmount).toBe(0);
    expect(await stockOf(productId)).toBe(50);
    const salesReturn = data<{ reasonCode: string | null }>(
      await get(`/sales/returns/${received.returnId}`),
    );
    expect(salesReturn.reasonCode).toBe('delivery_failed');
    // لا يُستلم مرتين
    expect(
      (await post(`/delivery/orders/${order.id}/receive-return`, {})).status,
    ).toBe(409);

    // شركة الشحن: لا محصّل، ورسوم المشوار علينا (المتوقع سالب)
    const settlement = data<{
      collectedTotal: number;
      expectedAmount: number;
      difference: number;
    }>(
      await post('/delivery/settlements', {
        agentId: carrier.id,
        orderIds: [order.id],
        receivedAmount: -25,
        method: 'bank_transfer',
      }),
    );
    expect(settlement).toMatchObject({
      collectedTotal: 0,
      expectedAmount: -25,
      difference: 0,
    });
  });

  it('cancels an order before dispatch and blocks deleting a busy agent', async () => {
    const { productId, warehouseId } = await setup();
    const driver = data<{ id: string }>(
      await post('/delivery/agents', { type: 'driver', name: 'سعيد' }),
    );
    const order = data<Order>(
      await post(
        '/delivery/orders',
        orderBody(warehouseId, productId, { agentId: driver.id }),
      ),
    );

    const busy = await api()
      .delete(`/delivery/agents/${driver.id}`)
      .set(auth(tenant.adminToken));
    expect(busy.status).toBe(400);

    // "أخرى" تحتاج ملاحظة، والسبب من القائمة
    expect(
      (await post(`/delivery/orders/${order.id}/cancel`, { reason: 'other' }))
        .status,
    ).toBe(400);
    expect(
      (await post(`/delivery/orders/${order.id}/cancel`, { reason: 'nope' }))
        .status,
    ).toBe(400);
    const cancelled = data<Order>(
      await post(`/delivery/orders/${order.id}/cancel`, {
        reason: 'customer_cancelled',
        note: 'اتصل وألغى',
      }),
    );
    expect(cancelled).toMatchObject({
      status: 'cancelled',
      cancelReason: 'customer_cancelled',
      cancelNote: 'اتصل وألغى',
    });
    expect(cancelled.invoice.status).toBe('cancelled');
    expect(await stockOf(productId)).toBe(50);
    expect((await post(`/delivery/orders/${order.id}/dispatch`)).status).toBe(
      400,
    );

    const list = data<{ total: number }>(
      await get('/delivery/orders?status=cancelled'),
    );
    expect(list.total).toBe(1);
    expect(
      (
        await api()
          .delete(`/delivery/agents/${driver.id}`)
          .set(auth(tenant.adminToken))
      ).status,
    ).toBe(200);
  });

  it('receives a failed order back damaged: stock goes in and out as damage', async () => {
    const { productId, warehouseId } = await setup();
    const driver = data<{ id: string }>(
      await post('/delivery/agents', { type: 'driver', name: 'كريم' }),
    );
    const order = data<Order>(
      await post(
        '/delivery/orders',
        orderBody(warehouseId, productId, { agentId: driver.id }),
      ),
    );
    await post(`/delivery/orders/${order.id}/dispatch`);
    await post(`/delivery/orders/${order.id}/fail`, {
      reasonCode: 'damaged',
      reason: 'الكرتونة اتكسرت',
    });
    expect(await stockOf(productId)).toBe(48);

    expect(
      (
        await post(`/delivery/orders/${order.id}/receive-return`, {
          condition: 'broken',
        })
      ).status,
    ).toBe(400);
    const received = data<Order>(
      await post(`/delivery/orders/${order.id}/receive-return`, {
        condition: 'damaged',
      }),
    );
    // رجعت تالفة: دخلت بالمرتجع وخرجت تسويةً تالفة، فالرصيد لا يزيد
    expect(await stockOf(productId)).toBe(48);
    expect(received.invoice.paidAmount).toBe(0);
    // الأوردر كله رجع تالفاً: كل سطوره (ومنها رسوم التوصيل) بحالة "تالفة"
    const salesReturn = data<{ lines: { condition: string }[] }>(
      await get(`/sales/returns/${received.returnId}`),
    );
    expect(salesReturn.lines.length).toBeGreaterThan(0);
    expect(salesReturn.lines.every((l) => l.condition === 'damaged')).toBe(
      true,
    );
    const [damage] = await dataSource.query<
      { quantity: string; reason: string }[]
    >(
      `SELECT "quantity", "reason" FROM stock_movements
        WHERE "tenantId" = $1 AND "productId" = $2 AND "type" = 'adjustment'`,
      [tenant.tenantId, productId],
    );
    expect(damage).toMatchObject({ reason: 'damage' });
    expect(Number(damage.quantity)).toBe(-2);
  });

  it('carries a driver shortage to the next settlement, cancels only the latest, and posts both', async () => {
    tenant = await createTenantFixture(dataSource, {
      features: [...FEATURES, 'accounting_module'],
    });
    expect((await post('/accounting/activate', {})).status).toBe(201);
    const { productId, warehouseId } = await setup();
    const driver = data<{ id: string }>(
      await post('/delivery/agents', {
        type: 'driver',
        name: 'حسن',
        defaultFee: 10,
      }),
    );
    const order = data<Order>(
      await post(
        '/delivery/orders',
        orderBody(warehouseId, productId, { agentId: driver.id }),
      ),
    );
    await post(`/delivery/orders/${order.id}/dispatch`);
    const delivered = data<Order>(
      await post(`/delivery/orders/${order.id}/deliver`),
    );
    const total = delivered.invoice.total;

    // سلّم 20 أقل من المتوقع، والعجز يُرحَّل عليه
    const first = await post('/delivery/settlements', {
      agentId: driver.id,
      orderIds: [order.id],
      receivedAmount: total - 10 - 20,
      method: 'cash',
      shortageAction: 'carry',
    });
    expect(first.status).toBe(201);
    const firstId = data<{ id: string }>(first).id;
    expect(data(first)).toMatchObject({
      previousDue: 0,
      expectedAmount: total - 10,
      difference: -20,
      carriedDue: 20,
      status: 'posted',
    });
    expect(
      data<{ carriedDue: number }>(await get(`/delivery/agents/${driver.id}`))
        .carriedDue,
    ).toBe(20);

    // تسوية بلا أوردرات تسدد المرحّل وحده — سُجّلت خطأً بصفر فشُطب العجز
    const wrongRes = await post('/delivery/settlements', {
      agentId: driver.id,
      orderIds: [],
      receivedAmount: 0,
      method: 'cash',
    });
    expect(wrongRes.status).toBe(201);
    const wrong = data<{ id: string }>(wrongRes);
    expect(data(wrongRes)).toMatchObject({
      previousDue: 20,
      difference: -20,
      carriedDue: 0,
    });

    // لا تُلغى إلا الأخيرة، والسبب إجباري
    expect(
      (
        await post(`/delivery/settlements/${firstId}/cancel`, {
          reason: 'amount_error',
        })
      ).status,
    ).toBe(400);
    expect(
      (await post(`/delivery/settlements/${wrong.id}/cancel`, {})).status,
    ).toBe(400);
    const cancelled = await post(`/delivery/settlements/${wrong.id}/cancel`, {
      reason: 'amount_error',
    });
    expect(cancelled.status).toBe(200);
    expect(data(cancelled)).toMatchObject({
      status: 'cancelled',
      cancelReason: 'amount_error',
    });
    expect(
      (
        await post(`/delivery/settlements/${wrong.id}/cancel`, {
          reason: 'amount_error',
        })
      ).status,
    ).toBe(409);
    expect(
      data<{ carriedDue: number }>(await get(`/delivery/agents/${driver.id}`))
        .carriedDue,
    ).toBe(20);

    const paid = await post('/delivery/settlements', {
      agentId: driver.id,
      orderIds: [],
      receivedAmount: 20,
      method: 'cash',
    });
    expect(data(paid)).toMatchObject({
      previousDue: 20,
      expectedAmount: 20,
      difference: 0,
      carriedDue: 0,
    });

    // القيود: ذمة الطيار صفر، ولا فروقات (العجز رُحّل ثم سُدّد)
    const synced = data<{ failed: number }>(await post('/accounting/sync'));
    expect(synced.failed).toBe(0);
    const accounts = data<{ id: string; systemKey: string | null }[]>(
      await get('/accounting/accounts'),
    );
    const closing = async (key: string) =>
      data<{ closing: number }>(
        await get(
          `/accounting/reports/ledger?accountId=${accounts.find((a) => a.systemKey === key)!.id}&from=2000-01-01&to=2099-12-31`,
        ),
      ).closing;
    expect(await closing('courier_receivable')).toBe(0);
    expect(await closing('courier_differences')).toBe(0);
    const settlementEntries = data<{ data: { description: string }[] }>(
      await get('/accounting/journals?limit=100&sourceType=delivery_settlement'),
    ).data;
    // ثلاث تسويات + إلغاء واحدة
    expect(settlementEntries).toHaveLength(4);
    expect(
      settlementEntries.filter((e) => e.description.startsWith('إلغاء')),
    ).toHaveLength(1);
  });

  it('dispatches once when two requests race', async () => {
    const { productId, warehouseId } = await setup();
    const driver = data<{ id: string }>(
      await post('/delivery/agents', { type: 'driver', name: 'علي' }),
    );
    const order = data<Order>(
      await post(
        '/delivery/orders',
        orderBody(warehouseId, productId, { agentId: driver.id }),
      ),
    );

    const results = await Promise.all([
      post(`/delivery/orders/${order.id}/dispatch`),
      post(`/delivery/orders/${order.id}/dispatch`),
    ]);
    expect(results.map((r) => r.status).sort()).toEqual([200, 400]);
    expect(await stockOf(productId)).toBe(48);
  });

  it('rejects courier as a manual payment method', async () => {
    const res = await post('/sales/payments', {
      amount: 10,
      method: 'courier',
      paymentDate: '2026-10-15',
    });
    expect(res.status).toBe(400);
  });

  it('is hidden from tenants without the delivery module', async () => {
    tenant = await createTenantFixture(dataSource, {
      features: FEATURES.filter((f) => f !== 'delivery_module'),
    });
    expect((await get('/delivery/orders')).status).toBe(403);
  });
});
