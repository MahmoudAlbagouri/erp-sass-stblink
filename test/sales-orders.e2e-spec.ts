import { INestApplication, ValidationPipe } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import { App } from 'supertest/types';
import { DataSource } from 'typeorm';
import { AppModule } from '../src/app.module';
import { createTenantFixture, TenantFixture } from './utils/fixtures';
import { truncateAllTables } from './utils/test-database';

/**
 * أوامر البيع (الحجز، التسليم على دفعات، الإغلاق والإلغاء بسبب) وعروض الأسعار
 * من لوحة التحكم (الإنشاء والتحويل لفاتورة أو أمر).
 */
describe('Sales orders and office quotes (e2e)', () => {
  let app: INestApplication<App>;
  let dataSource: DataSource;
  let tenant: TenantFixture;

  const FEATURES = ['products_module', 'inventory_module', 'sales_module'];
  const TODAY = '2026-10-12';

  const api = () => request(app.getHttpServer());
  const auth = (token: string) => ({ Authorization: `Bearer ${token}` });
  const data = <T>(res: request.Response): T => (res.body as { data: T }).data;
  const messageOf = (res: request.Response): string =>
    (res.body as { message: string }).message;
  const get = (path: string) => api().get(path).set(auth(tenant.adminToken));
  const post = (path: string, body: object = {}) =>
    api().post(path).set(auth(tenant.adminToken)).send(body);

  interface OrderLine {
    id: string;
    quantity: number;
    invoicedQuantity: number;
    pendingQuantity: number;
    remainingQuantity: number;
  }
  interface Order {
    id: string;
    number: string | null;
    status: string;
    fulfilledPercent: number;
    lines: OrderLine[];
    invoices: { id: string; number: string | null; status: string }[];
  }
  interface Invoice {
    id: string;
    number: string | null;
    salesOrderId: string | null;
    lines: {
      quantity: number;
      unitPrice: number;
      discount: number;
      salesOrderLineId: string | null;
    }[];
  }
  interface StockRow {
    productId: string;
    quantity: number;
    reservedQuantity: number;
    availableQuantity: number;
  }

  const setup = async () => {
    const units = data<{ id: string }[]>(await get('/catalog/units'));
    const product = await post('/catalog/products', {
      name: 'مياه',
      baseUnitId: units[0].id,
      salePrice: 2,
    });
    const productId = data<{ id: string }>(product).id;
    const warehouses = data<{ id: string; type: string }[]>(
      await get('/inventory/warehouses'),
    );
    const warehouseId = warehouses.find((w) => w.type === 'main')!.id;
    await post('/inventory/adjustments', {
      warehouseId,
      type: 'opening',
      lines: [{ productId, quantity: 10, unitCost: 1 }],
    });
    const customer = await post('/sales/customers', { name: 'شركة الأفق' });
    const other = await post('/sales/customers', { name: 'مؤسسة النور' });
    return {
      productId,
      warehouseId,
      customerId: data<{ id: string }>(customer).id,
      otherId: data<{ id: string }>(other).id,
    };
  };

  const order = async (id: string) =>
    data<Order>(await get(`/sales/orders/${id}`));
  const stockOf = async (productId: string) =>
    data<{ data: StockRow[] }>(await get('/inventory/stock')).data.find(
      (row) => row.productId === productId,
    )!;
  const issue = (invoiceId: string) =>
    post(`/sales/invoices/${invoiceId}/issue`, {});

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

  it('reserves on confirm, blocks other sales from reserved stock, and delivers in parts', async () => {
    const { productId, warehouseId, customerId, otherId } = await setup();
    const createOrder = async (
      customer: string,
      quantity: number,
      extra = {},
    ) =>
      data<Order>(
        await post('/sales/orders', {
          customerId: customer,
          warehouseId,
          orderDate: TODAY,
          expectedDate: '2026-10-20',
          customerReference: 'PO-ACME-7',
          lines: [{ productId, quantity, unitPrice: 2, ...extra }],
        }),
      );

    // ─── أمر أ: 6 بخصم 3، يحجز ───
    const a = await createOrder(customerId, 6, { discount: 3 });
    expect(a).toMatchObject({ number: null, status: 'draft' });
    // المسودة لا تحجز
    expect(await stockOf(productId)).toMatchObject({
      quantity: 10,
      reservedQuantity: 0,
    });
    const confirmedA = await post(`/sales/orders/${a.id}/confirm`);
    expect(confirmedA.status).toBe(200);
    expect(data(confirmedA)).toMatchObject({
      number: 'SO-000001',
      status: 'confirmed',
    });
    expect(await stockOf(productId)).toMatchObject({
      quantity: 10,
      reservedQuantity: 6,
      availableQuantity: 4,
    });
    // بحث الأصناف في نماذج البيع يعرض المتاح لا الرصيد
    const lookup = data<StockRow[]>(
      await get(
        `/inventory/stock/lookup?warehouseId=${warehouseId}&search=${encodeURIComponent('مياه')}`,
      ),
    );
    expect(lookup.find((row) => row.productId === productId)).toMatchObject({
      quantity: 10,
      reservedQuantity: 6,
      availableQuantity: 4,
    });

    // ─── أمر ب: 6 والمتاح 4 ← يُرفض إلا مع السماح بالنقص ───
    const b = await createOrder(otherId, 6);
    const refused = await post(`/sales/orders/${b.id}/confirm`);
    expect(refused.status).toBe(400);
    expect(messageOf(refused)).toContain('المتاح 4 والمطلوب 6');
    expect(
      (await post(`/sales/orders/${b.id}/confirm`, { allowShortage: true }))
        .status,
    ).toBe(200);
    expect(await stockOf(productId)).toMatchObject({
      reservedQuantity: 12,
      availableQuantity: -2,
    });

    // ─── فاتورة مكتب عادية لا تأكل المحجوز ───
    const walkIn = data<{ id: string }>(
      await post('/sales/invoices', {
        customerId: otherId,
        warehouseId,
        invoiceDate: TODAY,
        lines: [{ productId, quantity: 1, unitPrice: 2 }],
      }),
    );
    const blocked = await issue(walkIn.id);
    expect(blocked.status).toBe(400);
    expect(messageOf(blocked)).toContain('محجوز لأوامر بيع مؤكدة');
    expect((await stockOf(productId)).quantity).toBe(10); // المعاملة رجعت

    // ─── تسليم أ على دفعتين ───
    const aLine = (await order(a.id)).lines[0];
    const first = await post(`/sales/orders/${a.id}/invoice`, {
      lines: [{ orderLineId: aLine.id, quantity: 4 }],
    });
    expect(first.status).toBe(201);
    const firstInvoice = data<Invoice>(first);
    expect(firstInvoice).toMatchObject({ number: null, salesOrderId: a.id });
    // الخصم بنسبة الكمية: 3 × 4 ÷ 6
    expect(firstInvoice.lines).toMatchObject([
      { quantity: 4, unitPrice: 2, discount: 2, salesOrderLineId: aLine.id },
    ]);
    // عرض الفاتورة يحمل رقم أمرها (للرابط إليه)
    expect(
      data<Invoice & { salesOrderNumber: string }>(
        await get(`/sales/invoices/${firstInvoice.id}`),
      ).salesOrderNumber,
    ).toBe('SO-000001');
    // المسودة لا تفك الحجز ولا تُفوتر بعد
    expect((await order(a.id)).lines[0]).toMatchObject({
      pendingQuantity: 4,
      invoicedQuantity: 0,
    });
    // ولا يُفوتر فوق ما في المسودة
    expect(
      (
        await post(`/sales/orders/${a.id}/invoice`, {
          lines: [{ orderLineId: aLine.id, quantity: 3 }],
        })
      ).status,
    ).toBe(400);

    // أمر أ يسلّم حجزه هو: فاتورته تصدر رغم أن المتاح للغير سالب
    expect((await issue(firstInvoice.id)).status).toBe(200);
    let current = await order(a.id);
    expect(current).toMatchObject({
      status: 'confirmed',
      fulfilledPercent: 67,
    });
    expect(current.lines[0]).toMatchObject({
      invoicedQuantity: 4,
      remainingQuantity: 2,
    });
    expect(await stockOf(productId)).toMatchObject({
      quantity: 6,
      reservedQuantity: 8, // 2 لأ + 6 لب
    });

    // الدفعة الأخيرة تأخذ باقي الخصم بالضبط وتُنهي الأمر
    const second = data<Invoice>(await post(`/sales/orders/${a.id}/invoice`));
    expect(second.lines).toMatchObject([{ quantity: 2, discount: 1 }]);
    expect((await issue(second.id)).status).toBe(200);
    current = await order(a.id);
    expect(current).toMatchObject({
      status: 'completed',
      fulfilledPercent: 100,
    });
    expect(current.invoices.map((i) => i.number)).toEqual([
      'INV-000001',
      'INV-000002',
    ]);

    // ─── ب: يُسلَّم 2 ثم يُغلق الباقي بسبب نفاد الصنف ───
    const bLine = (await order(b.id)).lines[0];
    const bInvoice = data<Invoice>(
      await post(`/sales/orders/${b.id}/invoice`, {
        lines: [{ orderLineId: bLine.id, quantity: 2 }],
      }),
    );
    expect((await issue(bInvoice.id)).status).toBe(200);
    // صدرت عليه فاتورة: لا إلغاء
    expect(
      (
        await post(`/sales/orders/${b.id}/cancel`, {
          reason: 'customer_cancelled',
        })
      ).status,
    ).toBe(400);
    expect(
      (await post(`/sales/orders/${b.id}/close`, { reason: 'other' })).status,
    ).toBe(400); // «آخر» بلا ملاحظة
    const closed = await post(`/sales/orders/${b.id}/close`, {
      reason: 'out_of_stock',
    });
    expect(closed.status).toBe(200);
    expect(data(closed)).toMatchObject({
      status: 'completed',
      closeReason: 'out_of_stock',
      fulfilledPercent: 33,
    });
    // الإغلاق يفك حجز الباقي
    expect(await stockOf(productId)).toMatchObject({
      quantity: 2,
      reservedQuantity: 0,
      availableQuantity: 2,
    });
    // والآن فاتورة المكتب تصدر
    expect((await issue(walkIn.id)).status).toBe(200);
  });

  it('cancels an unconfirmed or untouched order with a reason and releases its reservation', async () => {
    const { productId, warehouseId, customerId } = await setup();
    const draft = data<Order>(
      await post('/sales/orders', {
        customerId,
        warehouseId,
        orderDate: TODAY,
        lines: [{ productId, quantity: 8, unitPrice: 2 }],
      }),
    );
    await post(`/sales/orders/${draft.id}/confirm`);
    expect((await stockOf(productId)).reservedQuantity).toBe(8);

    // مسودة فاتورة قائمة تمنع الإلغاء
    const pending = data<Invoice>(
      await post(`/sales/orders/${draft.id}/invoice`),
    );
    expect(
      (await post(`/sales/orders/${draft.id}/cancel`, { reason: 'price' }))
        .status,
    ).toBe(400);
    expect((await post(`/sales/invoices/${pending.id}/cancel`)).status).toBe(
      200,
    );

    const cancelled = await post(`/sales/orders/${draft.id}/cancel`, {
      reason: 'credit_hold',
      note: 'تجاوز الحد',
    });
    expect(cancelled.status).toBe(200);
    expect(data(cancelled)).toMatchObject({
      status: 'cancelled',
      cancelReason: 'credit_hold',
    });
    expect((await stockOf(productId)).reservedQuantity).toBe(0);
    // الأمر الملغى لا يُفوتر
    expect((await post(`/sales/orders/${draft.id}/invoice`)).status).toBe(400);
  });

  it('creates office quotes and converts them to an order or an invoice', async () => {
    const { productId, warehouseId, customerId } = await setup();
    const createQuote = async (body: object = {}) =>
      post('/sales/quotes', {
        warehouseId,
        lines: [{ productId, quantity: 3, unitPrice: 2 }],
        ...body,
      });

    // بلا عميل ولا اسم ← 400
    expect((await createQuote()).status).toBe(400);

    const created = await createQuote({ customerId });
    expect(created.status).toBe(201);
    const quote = data<{
      id: string;
      number: string;
      source: string;
      customerName: string;
      total: number;
    }>(created);
    expect(quote).toMatchObject({
      number: 'QT-000001',
      source: 'office',
      customerName: 'شركة الأفق',
      total: 6,
    });

    // ─── تحويل لأمر بيع، ثم إلغاء المسودة يعيد العرض قائماً ───
    const toOrder = await post(`/sales/quotes/${quote.id}/convert`, {
      target: 'order',
      date: TODAY,
    });
    expect(toOrder.status).toBe(201);
    const converted = data<{
      quote: { status: string; convertedOrderId: string };
      order: { id: string; quoteId: string; status: string };
    }>(toOrder);
    expect(converted.quote.status).toBe('converted');
    expect(converted.order).toMatchObject({
      quoteId: quote.id,
      status: 'draft',
    });
    expect(converted.quote.convertedOrderId).toBe(converted.order.id);
    // المحوّل لا يتحول ثانية
    expect(
      (await post(`/sales/quotes/${quote.id}/convert`, { target: 'invoice' }))
        .status,
    ).toBe(400);

    await post(`/sales/orders/${converted.order.id}/cancel`, {
      reason: 'duplicate',
    });
    let reopened = data<{ status: string }>(
      await get(`/sales/quotes/${quote.id}`),
    );
    expect(reopened.status).toBe('open');

    // ─── تحويل لفاتورة: إلغاء مسودتها يعيده قائماً، وإصدارها يختم رقمها ───
    const toInvoice = data<{ invoice: Invoice }>(
      await post(`/sales/quotes/${quote.id}/convert`, {
        target: 'invoice',
        date: TODAY,
      }),
    );
    await post(`/sales/invoices/${toInvoice.invoice.id}/cancel`);
    reopened = data<{ status: string }>(await get(`/sales/quotes/${quote.id}`));
    expect(reopened.status).toBe('open');

    const again = data<{ invoice: Invoice }>(
      await post(`/sales/quotes/${quote.id}/convert`, { target: 'invoice' }),
    );
    expect((await issue(again.invoice.id)).status).toBe(200);
    expect(data(await get(`/sales/quotes/${quote.id}`))).toMatchObject({
      status: 'converted',
      convertedInvoiceNumber: 'INV-000001',
    });

    // عميل عابر: لأمر البيع يلزم عميل مسجّل
    const walkIn = data<{ id: string }>(
      await createQuote({ customerName: 'زائر', customerPhone: '0500000000' }),
    );
    expect(
      (await post(`/sales/quotes/${walkIn.id}/convert`, { target: 'order' }))
        .status,
    ).toBe(400);
    expect(
      (
        await post(`/sales/quotes/${walkIn.id}/convert`, {
          target: 'order',
          customerId,
        })
      ).status,
    ).toBe(201);

    // آخر يوم صلاحية قبل اليوم ← 400
    expect(
      (await createQuote({ customerId, validUntil: '2020-01-01' })).status,
    ).toBe(400);
  });
});
