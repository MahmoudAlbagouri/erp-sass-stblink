import { INestApplication, ValidationPipe } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { randomUUID } from 'crypto';
import request from 'supertest';
import { App } from 'supertest/types';
import { DataSource } from 'typeorm';
import { AppModule } from '../src/app.module';
import type { PosBootstrap } from '../src/modules/pos/pos.service';
import { createTenantFixture, TenantFixture } from './utils/fixtures';
import { truncateAllTables } from './utils/test-database';

interface Named {
  id: string;
  name: string;
}
interface Page<T> {
  data: T[];
  total: number;
}
interface Invoice {
  id: string;
  number: string;
  paidAmount: number;
  remaining: number;
  paymentStatus: string;
  settlements?: { number: string; amount: number; kind: string }[];
}
interface Payment {
  id: string;
  number: string;
  status: string;
  amount: number;
  invoiceId: string | null;
  customerId?: string | null;
  supplierId?: string;
  shiftId: string | null;
  cancelReason: string | null;
  cancelNote: string | null;
  cancelledAt: string | null;
  replacesPayment: { id: string; number: string } | null;
  replacedBy: { id: string; number: string } | null;
  unallocated: number;
  allocations: {
    invoiceId: string | null;
    invoice: { number: string } | null;
    amount: number;
    manual: boolean;
  }[];
}
interface ShiftRow {
  id: string;
  status: string;
  cashTotal: number;
  creditTotal: number;
  customerReceiptsCash: number;
  customerReceiptsCard: number;
  supplierPaidCash: number;
  expectedCash: number;
  cashDifference: number;
  recalculatedAt: string | null;
}

const TODAY = '2026-10-12';

/**
 * المقبوض والمسدَّد على الحساب: توزيعه على الفواتير (الأقدم أولاً أو يدوياً)،
 * إلغاؤه وتصحيحه بسبب، وقبض العملاء وسداد الموردين على وردية الكاشير — من
 * لوحة التحكم ومن شاشة الكاشير.
 */
describe('Payment settlements (e2e)', () => {
  let app: INestApplication<App>;
  let dataSource: DataSource;
  let tenant: TenantFixture;

  let productId: string;
  let warehouseId: string;
  let customerId: string;

  const api = () => request(app.getHttpServer());
  const auth = (token: string) => ({ Authorization: `Bearer ${token}` });
  const data = <T>(res: request.Response): T => (res.body as { data: T }).data;
  const get = (path: string, token = tenant.adminToken) =>
    api().get(path).set(auth(token));
  const post = (path: string, body: object = {}, token = tenant.adminToken) =>
    api().post(path).set(auth(token)).send(body);
  const patch = (path: string, body: object, token = tenant.adminToken) =>
    api().patch(path).set(auth(token)).send(body);

  /** فاتورة بيع صادرة آجلة بمبلغ `total` (السعر شامل الضريبة) */
  const saleInvoice = async (
    total: number,
    dueDate: string,
    customer = customerId,
  ): Promise<Invoice> => {
    const draft = data<Invoice>(
      await post('/sales/invoices', {
        customerId: customer,
        warehouseId,
        invoiceDate: TODAY,
        dueDate,
        lines: [{ productId, quantity: 1, unitPrice: total }],
      }),
    );
    const issued = await post(`/sales/invoices/${draft.id}/issue`, {});
    expect(issued.status).toBe(200);
    return data<Invoice>(issued);
  };
  const invoice = async (id: string) =>
    data<Invoice>(await get(`/sales/invoices/${id}`));
  const receive = async (body: object) => {
    const res = await post('/sales/payments', {
      paymentDate: TODAY,
      ...body,
    });
    expect(res.status).toBe(201);
    return data<Payment>(res);
  };
  const balance = async (id = customerId) =>
    data<{ balance: number }>(await get(`/sales/customers/${id}`)).balance;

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
    tenant = await createTenantFixture(dataSource, {
      features: [
        'products_module',
        'inventory_module',
        'sales_module',
        'purchasing_module',
        'pos_module',
      ],
    });
    const units = data<Named[]>(await get('/catalog/units'));
    productId = data<Named>(
      await post('/catalog/products', {
        name: 'عطارة مشكلة',
        baseUnitId: units[0].id,
        salePrice: 100,
      }),
    ).id;
    warehouseId = data<(Named & { type: string })[]>(
      await get('/inventory/warehouses'),
    ).find((w) => w.type === 'main')!.id;
    await post('/inventory/adjustments', {
      warehouseId,
      type: 'opening',
      lines: [{ productId, quantity: 500, unitCost: 10 }],
    });
    customerId = data<Named>(
      await post('/sales/customers', {
        name: 'أحمد شمس عطارة شمس',
        phone: '+201143040355',
      }),
    ).id;
  });

  afterAll(async () => {
    await app?.close();
  });

  // ══════════════════════════ التوزيع على فواتير البيع ══════════════════════════

  describe('customer payments on account', () => {
    it('settles the oldest due invoice first and keeps the rest as credit', async () => {
      const late = await saleInvoice(500, '2026-10-20');
      const early = await saleInvoice(300, '2026-10-01');

      const payment = await receive({ customerId, amount: 600 });

      // الأقدم استحقاقاً يُقفل أولاً، والباقي جزئي على الأحدث
      expect(await invoice(early.id)).toMatchObject({
        paymentStatus: 'paid',
        remaining: 0,
      });
      expect(await invoice(late.id)).toMatchObject({
        paymentStatus: 'partial',
        remaining: 200,
      });
      expect(payment.unallocated).toBe(0);
      expect(payment.allocations.map((a) => a.amount)).toEqual([300, 300]);
      expect(await balance()).toBe(200);

      // قائمة الفواتير والمتأخر تتبع التوزيع
      const unpaid = data<Page<Invoice>>(
        await get('/sales/invoices?payment=due'),
      );
      expect(unpaid.data.map((i) => i.id)).toEqual([late.id]);

      // دفعة زائدة: تقفل الباقي وتبقى رصيداً له، ثم تُخصم من فاتورته التالية
      const extra = await receive({ customerId, amount: 250 });
      expect(extra.unallocated).toBe(50);
      expect(await balance()).toBe(-50);
      const next = await saleInvoice(80, '2026-11-01');
      expect(next).toMatchObject({ paidAmount: 50, remaining: 30 });
      expect((await invoice(next.id)).settlements).toEqual([
        expect.objectContaining({
          number: extra.number,
          amount: 50,
          kind: 'allocated',
        }),
      ]);
    });

    it('pays the opening balance before any invoice', async () => {
      await patch(`/sales/customers/${customerId}`, { openingBalance: 400 });
      const inv = await saleInvoice(300, '2026-10-01');

      const payment = await receive({ customerId, amount: 500 });
      expect(payment.allocations).toEqual([
        expect.objectContaining({ invoiceId: null, amount: 400 }),
        expect.objectContaining({ invoiceId: inv.id, amount: 100 }),
      ]);
      expect((await invoice(inv.id)).remaining).toBe(200);

      // تخفيض الافتتاحي يحرّر جزءاً من الدفعة للفاتورة
      await patch(`/sales/customers/${customerId}`, { openingBalance: 100 });
      expect((await invoice(inv.id)).remaining).toBe(0);
      expect(await balance()).toBe(-100);
    });

    it('lets the user pick the invoices, then auto-settles the remainder', async () => {
      const first = await saleInvoice(300, '2026-10-01');
      const second = await saleInvoice(300, '2026-10-05');

      const payment = await receive({
        customerId,
        amount: 400,
        allocations: [{ invoiceId: second.id, amount: 300 }],
      });
      expect(await invoice(second.id)).toMatchObject({ remaining: 0 });
      expect(await invoice(first.id)).toMatchObject({ remaining: 200 });
      expect(payment.allocations).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            invoiceId: second.id,
            amount: 300,
            manual: true,
          }),
          expect.objectContaining({
            invoiceId: first.id,
            amount: 100,
            manual: false,
          }),
        ]),
      );

      const tooMuch = await post('/sales/payments', {
        customerId,
        paymentDate: TODAY,
        amount: 50,
        allocations: [{ invoiceId: first.id, amount: 80 }],
      });
      expect(tooMuch.status).toBe(400);
      // اليدوي يسبق التلقائي: يُحسب من المتبقي قبل التوزيع التلقائي (300)
      const overRemaining = await post('/sales/payments', {
        customerId,
        paymentDate: TODAY,
        amount: 500,
        allocations: [{ invoiceId: first.id, amount: 350 }],
      });
      expect(overRemaining.status).toBe(400);
      const withInvoice = await post('/sales/payments', {
        invoiceId: first.id,
        paymentDate: TODAY,
        amount: 10,
        allocations: [{ invoiceId: first.id, amount: 10 }],
      });
      expect(withInvoice.status).toBe(400);
    });

    it('moves the settlement when a payment is cancelled or an invoice returned', async () => {
      const first = await saleInvoice(300, '2026-10-01');
      const second = await saleInvoice(300, '2026-10-05');
      const older = await receive({ customerId, amount: 300 });
      const newer = await receive({ customerId, amount: 200 });
      expect((await invoice(second.id)).remaining).toBe(100);

      // إلغاء الأقدم: الأحدث يغطي الأقدم استحقاقاً
      const cancel = await post(`/sales/payments/${older.id}/cancel`, {
        reason: 'duplicate',
        note: 'سُجّل مرتين',
      });
      expect(data<Payment>(cancel)).toMatchObject({
        status: 'cancelled',
        cancelReason: 'duplicate',
        cancelNote: 'سُجّل مرتين',
        cancelledAt: expect.any(String) as unknown,
      });
      expect((await invoice(first.id)).remaining).toBe(100);
      expect((await invoice(second.id)).remaining).toBe(300);
      expect(
        (await post(`/sales/payments/${newer.id}/cancel`, { reason: 'x' }))
          .status,
      ).toBe(400);

      // فاتورة أقدم استحقاقاً تصدر: الدفعات تُعاد للأقدم أولاً
      const third = await saleInvoice(300, '2026-09-01');
      expect(third.paidAmount).toBe(200);
      await receive({ customerId, amount: 300 });
      expect((await invoice(third.id)).remaining).toBe(0);
      expect((await invoice(first.id)).remaining).toBe(100);

      // مرتجع كامل على فاتورة مغطاة: ما كان عليها يعود ويغطي غيرها
      const line = data<{ lines: { id: string }[] }>(
        await get(`/sales/invoices/${third.id}`),
      ).lines[0];
      const ret = data<{ id: string }>(
        await post('/sales/returns', {
          invoiceId: third.id,
          returnDate: TODAY,
          lines: [{ invoiceLineId: line.id, quantity: 1 }],
        }),
      );
      expect((await post(`/sales/returns/${ret.id}/issue`, {})).status).toBe(
        200,
      );
      expect((await invoice(first.id)).remaining).toBe(0);
      expect((await invoice(second.id)).remaining).toBe(100);
      expect(await balance()).toBe(100);
    });
  });

  // ══════════════════════════ التصحيح ══════════════════════════

  describe('correcting a payment', () => {
    it('cancels with a reason and issues a linked replacement', async () => {
      const inv = await saleInvoice(21920, '2026-10-01');
      const wrong = await receive({ customerId, amount: 21920 });
      expect((await invoice(inv.id)).remaining).toBe(0);

      const res = await post(`/sales/payments/${wrong.id}/correct`, {
        reason: 'amount_error',
        reasonNote: 'استلمنا 13,420 فقط',
        amount: 13420,
      });
      expect(res.status).toBe(200);
      const fixed = data<Payment>(res);
      expect(fixed).toMatchObject({
        status: 'posted',
        amount: 13420,
        replacesPayment: { id: wrong.id, number: wrong.number },
      });
      const old = data<Page<Payment>>(
        await get(`/sales/payments?customerId=${customerId}`),
      ).data.find((p) => p.id === wrong.id)!;
      expect(old).toMatchObject({
        status: 'cancelled',
        cancelReason: 'amount_error',
        cancelNote: 'استلمنا 13,420 فقط',
        replacedBy: { id: fixed.id, number: fixed.number },
      });
      expect((await invoice(inv.id)).remaining).toBe(8500);
      expect(await balance()).toBe(8500);

      // تصحيح سند ملغي، أو بلا سبب: مرفوض
      expect(
        (
          await post(`/sales/payments/${wrong.id}/correct`, {
            reason: 'amount_error',
            amount: 1,
          })
        ).status,
      ).toBe(400);
      expect(
        (await post(`/sales/payments/${fixed.id}/correct`, { amount: 1 }))
          .status,
      ).toBe(400);
    });

    it('moves a payment recorded on the wrong customer', async () => {
      const other = data<Named>(
        await post('/sales/customers', { name: 'محمود الابحاث' }),
      ).id;
      const inv = await saleInvoice(100, '2026-10-01');
      const direct = await receive({ invoiceId: inv.id, amount: 100 });

      const fixed = data<Payment>(
        await post(`/sales/payments/${direct.id}/correct`, {
          reason: 'wrong_party',
          amount: 100,
          customerId: other,
        }),
      );
      expect(fixed).toMatchObject({ customerId: other, invoiceId: null });
      expect((await invoice(inv.id)).remaining).toBe(100);
      expect(await balance(other)).toBe(-100);
    });
  });

  // ══════════════════════════ البحث ══════════════════════════

  it('finds customers whatever the hamza, ta marbuta or phone format', async () => {
    const found = async (search: string) =>
      data<Page<Named>>(
        await get(`/sales/customers?search=${encodeURIComponent(search)}`),
      ).data.map((c) => c.id);

    expect(await found('احمد شمس')).toEqual([customerId]);
    expect(await found('عطاره')).toEqual([customerId]);
    expect(await found('01143040355')).toEqual([customerId]);
    expect(await found('1143040355')).toEqual([customerId]);
    expect(await found('محمود')).toEqual([]);
  });

  // ══════════════════════════ الموردون ══════════════════════════

  describe('supplier payments on account', () => {
    let supplierId: string;

    const purchase = async (total: number, dueDate: string) => {
      const draft = data<Invoice>(
        await post('/purchasing/invoices', {
          supplierId,
          warehouseId,
          invoiceDate: TODAY,
          dueDate,
          pricesIncludeTax: true,
          lines: [{ productId, quantity: 1, unitPrice: total }],
        }),
      );
      const posted = await post(`/purchasing/invoices/${draft.id}/post`);
      expect(posted.status).toBe(200);
      return data<Invoice>(posted);
    };
    const purchaseInvoice = async (id: string) =>
      data<Invoice>(await get(`/purchasing/invoices/${id}`));

    beforeEach(async () => {
      supplierId = data<Named>(
        await post('/purchasing/suppliers', { name: 'مورد العطارة' }),
      ).id;
    });

    it('settles purchase invoices oldest first, corrects, and frees a cancelled invoice', async () => {
      const late = await purchase(500, '2026-10-20');
      const early = await purchase(300, '2026-10-01');

      const paid = data<Payment>(
        await post('/purchasing/payments', {
          supplierId,
          paymentDate: TODAY,
          amount: 600,
        }),
      );
      expect((await purchaseInvoice(early.id)).remaining).toBe(0);
      expect((await purchaseInvoice(late.id)).remaining).toBe(200);
      expect(paid.allocations).toHaveLength(2);

      const fixed = data<Payment>(
        await post(`/purchasing/payments/${paid.id}/correct`, {
          reason: 'amount_error',
          amount: 400,
        }),
      );
      expect(fixed.replacesPayment?.id).toBe(paid.id);
      expect((await purchaseInvoice(early.id)).remaining).toBe(0);
      expect((await purchaseInvoice(late.id)).remaining).toBe(400);

      // فاتورة مغطاة تلقائياً تُلغى: ما كان عليها يعود ويغطي الأخرى
      expect(
        (await post(`/purchasing/invoices/${early.id}/cancel`)).status,
      ).toBe(200);
      expect((await purchaseInvoice(late.id)).remaining).toBe(100);
    });
  });

  // ══════════════════════════ وردية الكاشير ══════════════════════════

  describe('the cashier drawer', () => {
    let deviceId: string;
    let installationId: string;
    let deviceKey: string;
    let shiftId: string;
    let supplierId: string;

    const asDevice = () => ({
      'x-pos-device': deviceId,
      'x-pos-key': deviceKey,
      'x-pos-installation': installationId,
    });
    const sync = async (...operations: object[]) =>
      data<{ results: { id: string; status: string; message?: string }[] }>(
        await api()
          .post('/pos/device/sync')
          .set(asDevice())
          .send({ operations }),
      ).results;
    const shift = async () =>
      data<Page<ShiftRow>>(await get('/pos/shifts')).data.find(
        (s) => s.id === shiftId,
      )!;
    const customerPayment = (payload: object) => ({
      id: randomUUID(),
      type: 'customer.payment',
      payload: {
        id: randomUUID(),
        shiftId,
        customerId,
        amount: 150,
        method: 'cash',
        number: 'POS1-R000001',
        receivedAt: new Date().toISOString(),
        cashierName: 'سالم',
        ...payload,
      },
    });

    beforeEach(async () => {
      deviceId = data<Named>(
        await post('/pos/devices', {
          name: 'كاشير 1',
          code: 'POS1',
          warehouseId,
        }),
      ).id;
      installationId = randomUUID();
      deviceKey = data<{ deviceKey: string }>(
        await post(`/pos/devices/${deviceId}/bind`, { installationId }),
      ).deviceKey;
      shiftId = randomUUID();
      expect(
        await sync({
          id: 'open',
          type: 'shift.open',
          payload: {
            id: shiftId,
            openedAt: new Date().toISOString(),
            openingCash: 100,
            cashierName: 'سالم',
          },
        }),
      ).toMatchObject([{ status: 'ok' }]);
      supplierId = data<Named>(
        await post('/purchasing/suppliers', { name: 'مندوب الشاي' }),
      ).id;
    });

    it('receives from a customer at the screen: once, in the drawer, settled on invoices', async () => {
      const inv = await saleInvoice(300, '2026-10-01');
      const op = customerPayment({});

      expect(await sync(op)).toMatchObject([{ status: 'ok' }]);
      expect(await sync(op)).toMatchObject([{ status: 'duplicate' }]);
      expect((await invoice(inv.id)).remaining).toBe(150);

      const card = customerPayment({
        amount: 50,
        method: 'card',
        number: 'POS1-R000002',
      });
      expect(await sync(card)).toMatchObject([{ status: 'ok' }]);

      // ليس مبيعات: يدخل الدرج وحده
      expect(await shift()).toMatchObject({
        cashTotal: 0,
        creditTotal: 0,
        customerReceiptsCash: 150,
        customerReceiptsCard: 50,
        expectedCash: 250,
      });
      const receipts = data<Page<Payment>>(
        await get(`/sales/payments?shiftId=${shiftId}`),
      ).data;
      expect(receipts.map((p) => p.number).sort()).toEqual([
        'POS1-R000001',
        'POS1-R000002',
      ]);

      // رقم مكرر (أعيد تثبيت الجهاز): يُقبل برقم من السيرفر ولا يُرفض
      const again = customerPayment({ amount: 10 });
      expect(await sync(again)).toMatchObject([{ status: 'ok' }]);
      // عميل غير موجود: المبلغ لا يسقط
      expect(
        await sync(
          customerPayment({ customerId: randomUUID(), number: 'POS1-R000009' }),
        ),
      ).toMatchObject([{ status: 'ok' }]);
      expect((await shift()).customerReceiptsCash).toBe(310);
    });

    it('pays a supplier from the drawer', async () => {
      const draft = data<Invoice>(
        await post('/purchasing/invoices', {
          supplierId,
          warehouseId,
          invoiceDate: TODAY,
          pricesIncludeTax: true,
          lines: [{ productId, quantity: 1, unitPrice: 90 }],
        }),
      );
      await post(`/purchasing/invoices/${draft.id}/post`);

      const boot = data<PosBootstrap>(
        await api().get('/pos/device/bootstrap').set(asDevice()),
      );
      expect(boot.suppliers).toEqual([
        expect.objectContaining({ id: supplierId, balance: 90 }),
      ]);

      const op = {
        id: randomUUID(),
        type: 'supplier.payment',
        payload: {
          id: randomUUID(),
          shiftId,
          supplierId,
          amount: 60,
          number: 'POS1-P000001',
          reference: 'فاتورة ورقية 55',
          paidAt: new Date().toISOString(),
          cashierName: 'سالم',
        },
      };
      expect(await sync(op)).toMatchObject([{ status: 'ok' }]);
      expect(await sync(op)).toMatchObject([{ status: 'duplicate' }]);

      expect(await shift()).toMatchObject({
        supplierPaidCash: 60,
        expectedCash: 40,
      });
      expect(
        data<Invoice>(await get(`/purchasing/invoices/${draft.id}`)).remaining,
      ).toBe(30);
      const payments = data<Page<Payment>>(
        await get(`/purchasing/payments?shiftId=${shiftId}`),
      ).data;
      expect(payments).toEqual([
        expect.objectContaining({ number: 'POS1-P000001', amount: 60 }),
      ]);
    });

    it('records a dashboard receipt on an open shift, and recalculates a closed one on correction', async () => {
      const shifts = data<{ id: string }[]>(
        await get('/sales/payments/open-shifts'),
      );
      expect(shifts.map((s) => s.id)).toEqual([shiftId]);

      const onShift = await receive({ customerId, amount: 200, shiftId });
      expect(onShift.shiftId).toBe(shiftId);
      expect(
        (
          await post('/sales/payments', {
            customerId,
            paymentDate: TODAY,
            amount: 5,
            shiftId,
            method: 'bank_transfer',
          })
        ).status,
      ).toBe(400);
      expect(await shift()).toMatchObject({
        customerReceiptsCash: 200,
        expectedCash: 300,
      });

      // الكاشير عدّ 300 وقفّل
      expect(
        await sync({
          id: 'close',
          type: 'shift.close',
          payload: {
            id: shiftId,
            closedAt: new Date().toISOString(),
            closingCash: 300,
          },
        }),
      ).toMatchObject([{ status: 'ok' }]);
      expect(
        (
          await post('/sales/payments', {
            customerId,
            paymentDate: TODAY,
            amount: 5,
            shiftId,
          })
        ).status,
      ).toBe(400);

      // سند على درج وردية يبقى على الدرج: لا يُصحَّح لتحويل بنكي
      expect(
        (
          await post(`/sales/payments/${onShift.id}/correct`, {
            reason: 'wrong_method',
            amount: 200,
            method: 'bank_transfer',
          })
        ).status,
      ).toBe(400);

      // ثم ظهر أن القبض كان 150: الوردية يُعاد حسابها فيظهر الفرق الحقيقي
      await post(`/sales/payments/${onShift.id}/correct`, {
        reason: 'amount_error',
        amount: 150,
      });
      let closed = await shift();
      for (let i = 0; i < 20 && !closed.recalculatedAt; i += 1) {
        await new Promise((resolve) => setTimeout(resolve, 100));
        closed = await shift();
      }
      expect(closed).toMatchObject({
        status: 'closed',
        customerReceiptsCash: 150,
        expectedCash: 250,
        cashDifference: 50,
        recalculatedAt: expect.any(String) as unknown,
      });
    });
  });
});
