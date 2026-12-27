import { INestApplication, ValidationPipe } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { randomUUID } from 'crypto';
import request from 'supertest';
import { App } from 'supertest/types';
import { DataSource } from 'typeorm';
import { AppModule } from '../src/app.module';
import {
  WhatsAppCloudClient,
  type WhatsAppTemplateMessage,
} from '../src/modules/delivery/whatsapp-cloud.client';
import { createTenantFixture, TenantFixture } from './utils/fixtures';
import { truncateAllTables } from './utils/test-database';

/**
 * المرحلة 4 (الشحن): رابط تتبع العميل وكود التسليم وإثباته (متصل وبلا
 * إنترنت)، رسائل واتساب التلقائية (مرة لكل حدث، والمفتاح لا يخرج)، كشف شركة
 * الشحن (قراءة، مطابقة، تطبيق)، وتقارير التوصيل.
 */
describe('Delivery tracking, codes, WhatsApp & statements (e2e)', () => {
  let app: INestApplication<App>;
  let dataSource: DataSource;
  let tenant: TenantFixture;
  const sent: WhatsAppTemplateMessage[] = [];
  let whatsappFails = false;

  const FEATURES = [
    'products_module',
    'inventory_module',
    'sales_module',
    'delivery_module',
  ];

  const api = () => request(app.getHttpServer());
  const auth = (token: string) => ({ Authorization: `Bearer ${token}` });
  const data = <T>(res: request.Response): T => (res.body as { data: T }).data;
  const get = (path: string) => api().get(path).set(auth(tenant.adminToken));
  const post = (path: string, body: object = {}) =>
    api().post(path).set(auth(tenant.adminToken)).send(body);
  const patch = (path: string, body: object = {}) =>
    api().patch(path).set(auth(tenant.adminToken)).send(body);

  interface Order {
    id: string;
    number: string;
    status: string;
    codAmount: number;
    agentFee: number;
    deliveryCode?: string | null;
    trackingToken?: string | null;
    proof: string | null;
    expectedMinutes: number | null;
    promisedAt: string | null;
    trackingNumber: string | null;
    returnId: string | null;
  }

  /** تنتظر الرسائل التي تُرسل بعد الحدث (مستمع غير متزامن) */
  const settle = () => new Promise((resolve) => setTimeout(resolve, 150));

  const setup = async () => {
    const units = data<{ id: string }[]>(await get('/catalog/units'));
    const productId = data<{ id: string }>(
      await post('/catalog/products', {
        name: 'سماعة لاسلكية',
        baseUnitId: units[0].id,
        salePrice: 100,
      }),
    ).id;
    const warehouseId = data<{ id: string; type: string }[]>(
      await get('/inventory/warehouses'),
    ).find((w) => w.type === 'main')!.id;
    await post('/inventory/adjustments', {
      warehouseId,
      type: 'opening',
      lines: [{ productId, quantity: 50, unitCost: 40 }],
    });
    const zone = data<{ id: string }>(
      await post('/delivery/zones', {
        name: 'وسط البلد',
        fee: 0,
        estimatedMinutes: 45,
      }),
    );
    return { productId, warehouseId, zoneId: zone.id };
  };

  const newOrder = async (
    ctx: { productId: string; warehouseId: string; zoneId: string },
    extra: object = {},
  ): Promise<Order> => {
    const res = await post('/delivery/orders', {
      warehouseId: ctx.warehouseId,
      zoneId: ctx.zoneId,
      recipientName: 'سارة محمد علي',
      phone: '0501234567',
      address: 'شارع التحلية، عمارة 4',
      paymentMode: 'cod',
      lines: [{ productId: ctx.productId, quantity: 1, unitPrice: 100 }],
      ...extra,
    });
    expect(res.status).toBe(201);
    return data<Order>(res);
  };

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({ imports: [AppModule] })
      .overrideProvider(WhatsAppCloudClient)
      .useValue({
        sendTemplate: (msg: WhatsAppTemplateMessage) => {
          sent.push(msg);
          return Promise.resolve(
            whatsappFails
              ? { ok: false, error: 'واتساب رفض الرسالة (400)' }
              : { ok: true, messageId: `wamid.${sent.length}` },
          );
        },
      })
      .compile();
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
    sent.length = 0;
    whatsappFails = false;
  });

  afterAll(async () => {
    await app?.close();
  });

  it('gives each order a public tracking link and a delivery code the driver never sees', async () => {
    const ctx = await setup();
    const promisedAt = new Date(Date.now() + 3 * 3600_000).toISOString();
    const order = await newOrder(ctx, { promisedAt });
    expect(order.deliveryCode).toMatch(/^\d{4}$/);
    expect(order.trackingToken).toMatch(/^[A-Za-z0-9_-]{22}$/);
    expect(order.expectedMinutes).toBe(45);
    expect(order.promisedAt).toBe(promisedAt);

    // الصفحة العامة: بلا توكن، بالاسم الأول، والكود ظاهر والأوردر مفتوح
    const page = await api().get(`/public/track/${order.trackingToken}`);
    expect(page.status).toBe(200);
    const view = data<Record<string, unknown>>(page);
    expect(view).toMatchObject({
      number: order.number,
      status: 'new',
      recipientName: 'سارة',
      deliveryCode: order.deliveryCode,
      amountDue: 100,
      zone: 'وسط البلد',
    });
    expect(JSON.stringify(view)).not.toContain('0501234567');
    expect(JSON.stringify(view)).not.toContain('التحلية');
    expect((await api().get('/public/track/not-a-real-token-xx')).status).toBe(
      404,
    );

    // الطيار: لا كود ولا رابط في شاشته ولا في رد الاستلام
    const driver = data<{ id: string }>(
      await post('/delivery/agents', {
        type: 'driver',
        name: 'طيار 1',
        defaultFee: 10,
      }),
    );
    await post(`/delivery/orders/${order.id}/assign`, { agentId: driver.id });
    const access = data<{ agentId: string; key: string }>(
      await post(`/delivery/agents/${driver.id}/driver-access`),
    );
    const headers = {
      'X-Driver-Agent': access.agentId,
      'X-Driver-Key': access.key,
    };
    const board = await api().get('/delivery/driver/board').set(headers);
    expect(data<{ codeRequired: boolean }>(board).codeRequired).toBe(false);
    expect(JSON.stringify(board.body)).not.toContain(order.deliveryCode!);
    expect(JSON.stringify(board.body)).not.toContain(order.trackingToken!);
    const picked = await api()
      .post(`/delivery/driver/orders/${order.id}/pickup`)
      .set(headers);
    expect(picked.status).toBe(200);
    expect(data<Order>(picked).deliveryCode).toBeUndefined();
    expect(data<Order>(picked).trackingToken).toBeUndefined();

    // في الطريق: متوقع الوصول = الخروج + 45 دقيقة
    const out = data<{
      status: string;
      expectedBy: string;
      dispatchedAt: string;
    }>(await api().get(`/public/track/${order.trackingToken}`));
    expect(out.status).toBe('out_for_delivery');
    expect(
      new Date(out.expectedBy).getTime() - new Date(out.dispatchedAt).getTime(),
    ).toBe(45 * 60_000);

    // التسليم بالكود الصحيح ← إثبات "code"، وبعده يختفي الكود من الصفحة
    const delivered = await api()
      .post(`/delivery/driver/orders/${order.id}/deliver`)
      .set(headers)
      .send({ code: order.deliveryCode });
    expect(delivered.status).toBe(200);
    expect(data<Order>(delivered).proof).toBe('code');
    const done = data<{
      status: string;
      deliveryCode: string | null;
      amountDue: number;
    }>(await api().get(`/public/track/${order.trackingToken}`));
    expect(done).toMatchObject({
      status: 'delivered',
      deliveryCode: null,
      amountDue: 0,
    });
  });

  it('enforces the delivery code online, never rejects an offline delivery, and locks after 5 wrong tries', async () => {
    const ctx = await setup();
    const driver = data<{ id: string }>(
      await post('/delivery/agents', { type: 'driver', name: 'طيار 2' }),
    );
    const settings = await patch('/delivery/settings', {
      requireDeliveryCode: true,
    });
    expect(settings.status).toBe(200);
    const access = data<{ agentId: string; key: string }>(
      await post(`/delivery/agents/${driver.id}/driver-access`),
    );
    const headers = {
      'X-Driver-Agent': access.agentId,
      'X-Driver-Key': access.key,
    };
    expect(
      data<{ codeRequired: boolean }>(
        await api().get('/delivery/driver/board').set(headers),
      ).codeRequired,
    ).toBe(true);

    const make = async () => {
      const o = await newOrder(ctx, { agentId: driver.id });
      await post(`/delivery/orders/${o.id}/dispatch`);
      return o;
    };

    // متصل بلا كود ← مرفوض، وبكود خطأ ← مرفوض ويُحتسب
    const a = await make();
    const wrong = a.deliveryCode === '0000' ? '1111' : '0000';
    expect(
      (
        await api()
          .post(`/delivery/driver/orders/${a.id}/deliver`)
          .set(headers)
          .send({})
      ).status,
    ).toBe(400);
    const check = await api()
      .post(`/delivery/driver/orders/${a.id}/verify-code`)
      .set(headers)
      .send({ code: wrong });
    expect(data(check)).toEqual({
      valid: false,
      attemptsLeft: 4,
      locked: false,
    });
    // أرقام عربية مقبولة
    const arabic = a.deliveryCode!.replace(
      /\d/g,
      (d) => '٠١٢٣٤٥٦٧٨٩'[Number(d)],
    );
    expect(
      data<{ valid: boolean }>(
        await api()
          .post(`/delivery/driver/orders/${a.id}/verify-code`)
          .set(headers)
          .send({ code: arabic }),
      ).valid,
    ).toBe(true);
    for (let i = 0; i < 4; i++) {
      await api()
        .post(`/delivery/driver/orders/${a.id}/verify-code`)
        .set(headers)
        .send({ code: wrong });
    }
    expect(
      data(
        await api()
          .post(`/delivery/driver/orders/${a.id}/verify-code`)
          .set(headers)
          .send({ code: a.deliveryCode }),
      ),
    ).toEqual({ valid: false, attemptsLeft: 0, locked: true });

    // بلا إنترنت: الكود الخطأ لا يرفض التسليم — يُعلَّم للمراجعة
    const b = await make();
    const sync = await api()
      .post('/delivery/driver/sync')
      .set(headers)
      .send({
        operations: [
          {
            id: randomUUID(),
            type: 'deliver',
            orderId: b.id,
            occurredAt: new Date().toISOString(),
            code: b.deliveryCode === '9999' ? '8888' : '9999',
          },
        ],
      });
    expect(
      data<{ results: { status: string }[] }>(sync).results[0].status,
    ).toBe('ok');
    expect(data<Order>(await get(`/delivery/orders/${b.id}`)).proof).toBe(
      'code_mismatch',
    );

    // من اللوحة: بلا كود ← "أكّده المكتب"، وبالكود الصحيح ← "code"
    const c = await make();
    const office = await post(`/delivery/orders/${c.id}/deliver`, {});
    expect(data<Order>(office).proof).toBe('office');
    const d = await make();
    // كود خاطئ من اللوحة يُرفض ليصحّحه الموظف، والأوردر يبقى في الطريق
    const wrongOffice = await post(`/delivery/orders/${d.id}/deliver`, {
      code: d.deliveryCode === '9999' ? '8888' : '9999',
    });
    expect(wrongOffice.status).toBe(400);
    expect(
      data<Order>(
        await post(`/delivery/orders/${d.id}/deliver`, {
          code: d.deliveryCode,
        }),
      ).proof,
    ).toBe('code');
  });

  it('sends one WhatsApp template per event and never returns the access token', async () => {
    const ctx = await setup();
    const driver = data<{ id: string }>(
      await post('/delivery/agents', { type: 'driver', name: 'طيار 3' }),
    );
    // غير مفعّل: لا شيء يُرسل
    const silent = await newOrder(ctx, { agentId: driver.id });
    await post(`/delivery/orders/${silent.id}/dispatch`);
    await settle();
    expect(sent).toHaveLength(0);

    const saved = await patch('/delivery/settings', {
      whatsappEnabled: true,
      whatsappPhoneNumberId: '1234567890',
      whatsappToken: 'EAAG-secret-token',
      whatsappLanguage: 'ar',
      whatsappTemplates: {
        dispatched: 'order_on_the_way',
        delivered: 'order_delivered',
      },
    });
    expect(saved.status).toBe(200);
    expect(JSON.stringify(saved.body)).not.toContain('EAAG-secret-token');
    expect(
      data<{ whatsappReady: boolean; whatsappTokenSet: boolean }>(saved),
    ).toMatchObject({
      whatsappReady: true,
      whatsappTokenSet: true,
    });
    const [stored] = await dataSource.query<{ whatsappToken: string }[]>(
      `SELECT "whatsappToken" FROM delivery_settings WHERE "tenantId" = $1`,
      [tenant.tenantId],
    );
    expect(stored.whatsappToken).not.toContain('EAAG');

    const order = await newOrder(ctx, { agentId: driver.id });
    await post(`/delivery/orders/${order.id}/dispatch`);
    await settle();
    expect(sent).toHaveLength(1);
    expect(sent[0]).toMatchObject({
      phoneNumberId: '1234567890',
      token: 'EAAG-secret-token',
      to: '966501234567',
      template: 'order_on_the_way',
      language: 'ar',
    });
    expect(sent[0].params[0]).toBe('سارة محمد علي');
    expect(sent[0].params[2]).toBe(order.number);
    expect(sent[0].params[3]).toBe(order.deliveryCode);
    expect(sent[0].params[4]).toContain(`/track/${order.trackingToken}`);

    // التسليم له قالب، وعدم التسليم بلا قالب فلا رسالة
    await post(`/delivery/orders/${order.id}/deliver`, {});
    await settle();
    expect(sent.map((m) => m.template)).toEqual([
      'order_on_the_way',
      'order_delivered',
    ]);

    const history = data<{ event: string; status: string }[]>(
      await get(`/delivery/orders/${order.id}/notifications`),
    );
    expect(history.map((h) => [h.event, h.status]).sort()).toEqual([
      ['delivered', 'sent'],
      ['dispatched', 'sent'],
    ]);

    // فشل واتساب يُسجَّل ولا يمسّ الأوردر
    whatsappFails = true;
    const failing = await newOrder(ctx, { agentId: driver.id });
    expect((await post(`/delivery/orders/${failing.id}/dispatch`)).status).toBe(
      200,
    );
    await settle();
    const failed = data<{ status: string; error: string }[]>(
      await get(`/delivery/orders/${failing.id}/notifications`),
    );
    expect(failed[0]).toMatchObject({ status: 'failed' });

    // رسالة تجريبية
    whatsappFails = false;
    const test = await post('/delivery/settings/whatsapp/test', {
      phone: '0509999999',
    });
    expect(test.status).toBe(200);
    expect(data<{ status: string; phone: string }>(test)).toMatchObject({
      status: 'sent',
      phone: '966509999999',
    });
  });

  it('reads, reconciles and applies a carrier statement, then hands over settleable orders', async () => {
    const ctx = await setup();
    const carrier = data<{ id: string }>(
      await post('/delivery/agents', {
        type: 'carrier',
        name: 'شركة شحن سريع',
        defaultFee: 20,
      }),
    );
    const mk = async (awb: string) => {
      const o = await newOrder(ctx, {
        agentId: carrier.id,
        trackingNumber: awb,
      });
      await post(`/delivery/orders/${o.id}/dispatch`);
      return o;
    };
    const a = await mk('AWB-1001');
    const b = await mk('AWB-1002');
    const c = await mk('AWB-1003');

    // قراءة ملف CSV كما ترسله الشركة: الأعمدة تُخمَّن من عناوينها
    const csv = [
      'رقم البوليصة,الحالة,المبلغ المحصل,رسوم الشحن',
      'AWB-1001,تم التسليم,100,25',
      'awb 1002,مرتجع - رفض العميل,0,15',
      `${c.number},Delivered,90,20`,
      'AWB-9999,تم التسليم,50,10',
    ].join('\n');
    const parsed = await api()
      .post('/delivery/statements/parse')
      .set(auth(tenant.adminToken))
      .attach('file', Buffer.from(csv, 'utf8'), 'statement.csv');
    expect(parsed.status).toBe(200);
    const preview = data<{
      headers: string[];
      rows: (string | number | null)[][];
      suggested: Record<string, number | null>;
    }>(parsed);
    expect(preview.suggested).toEqual({
      reference: 0,
      status: 1,
      collected: 2,
      fee: 3,
    });
    expect(preview.rows).toHaveLength(4);

    const rows = preview.rows.map((r) => ({
      reference: String(r[0]),
      status: String(r[1]),
      collected: Number(r[2]),
      fee: Number(r[3]),
    }));

    // المطابقة لا تكتب شيئاً
    const plan = data<{
      rows: {
        orderId: string | null;
        actions: string[];
        issue: string | null;
      }[];
      summary: Record<string, number>;
    }>(
      await post('/delivery/statements/reconcile', {
        agentId: carrier.id,
        rows,
      }),
    );
    expect(plan.summary).toMatchObject({
      rows: 4,
      matched: 3,
      unmatched: 1,
      toDeliver: 2,
      toFail: 1,
      collectedTotal: 240,
      expectedCollected: 200,
      feesTotal: 70,
    });
    expect(plan.rows[0].actions.sort()).toEqual(['deliver', 'fee']);
    expect(plan.rows[2].issue).toContain('المحصّل في الكشف 90');
    expect(plan.rows[3].orderId).toBeNull();
    expect(data<Order>(await get(`/delivery/orders/${a.id}`)).status).toBe(
      'out_for_delivery',
    );

    // التطبيق: الحالات والرسوم، ويُحفظ الكشف بنتائجه
    const applied = await post('/delivery/statements/apply', {
      agentId: carrier.id,
      fileName: 'statement.csv',
      rows,
      applyStatuses: true,
      applyFees: true,
    });
    expect(applied.status).toBe(201);
    const result = data<{
      import: { id: string; appliedCount: number; unmatchedCount: number };
      settleableOrderIds: string[];
      pendingReturnOrderIds: string[];
    }>(applied);
    expect(result.import).toMatchObject({ appliedCount: 3, unmatchedCount: 1 });
    expect(result.settleableOrderIds.sort()).toEqual([a.id, c.id].sort());
    expect(result.pendingReturnOrderIds).toEqual([b.id]);

    const after = data<Order>(await get(`/delivery/orders/${a.id}`));
    expect(after).toMatchObject({
      status: 'delivered',
      proof: 'statement',
      agentFee: 25,
    });
    expect(data<Order>(await get(`/delivery/orders/${b.id}`)).status).toBe(
      'failed',
    );

    // إعادة تطبيق نفس الكشف لا تكرر شيئاً
    const again = data<{ import: { appliedCount: number } }>(
      await post('/delivery/statements/apply', {
        agentId: carrier.id,
        rows,
        applyStatuses: true,
        applyFees: true,
      }),
    );
    expect(again.import.appliedCount).toBe(0);

    const list = data<{ data: { id: string }[] }>(
      await get('/delivery/statements'),
    );
    expect(list.data).toHaveLength(2);
    const record = data<{ rows: { reference: string; actions: string[] }[] }>(
      await get(`/delivery/statements/${result.import.id}`),
    );
    expect(record.rows[0].actions.sort()).toEqual(['deliver', 'fee']);

    // التسوية بأوردرات الكشف: المتوقع = المحصّل − رسوم الكشف
    const settlement = await post('/delivery/settlements', {
      agentId: carrier.id,
      orderIds: result.settleableOrderIds,
      receivedAmount: 155,
      method: 'bank_transfer',
    });
    expect(settlement.status).toBe(201);
    expect(data<{ expectedAmount: number }>(settlement).expectedAmount).toBe(
      155,
    );
  });

  it('reports agent performance, on-time rate, fail reasons, zones and cash aging', async () => {
    const ctx = await setup();
    const driver = data<{ id: string }>(
      await post('/delivery/agents', {
        type: 'driver',
        name: 'طيار التقارير',
        defaultFee: 10,
      }),
    );
    const mk = async (extra: object = {}) => {
      const o = await newOrder(ctx, { agentId: driver.id, ...extra });
      await post(`/delivery/orders/${o.id}/dispatch`);
      return o;
    };
    const late = await mk({
      promisedAt: new Date(Date.now() - 60_000).toISOString(),
    });
    const onTime = await mk();
    const refused = await mk();
    await post(`/delivery/orders/${late.id}/deliver`, {});
    await post(`/delivery/orders/${onTime.id}/deliver`, {
      code: onTime.deliveryCode,
    });
    await post(`/delivery/orders/${refused.id}/fail`, {
      reasonCode: 'customer_refused',
    });

    const byAgent = data<{ rows: Record<string, unknown>[] }>(
      await get('/reports/delivery/by-agent'),
    );
    expect(byAgent.rows[0]).toMatchObject({
      name: 'طيار التقارير',
      dispatched: 3,
      delivered: 2,
      failed: 1,
      successRate: 66.67,
      onTimeRate: 50,
      collected: 200,
      fees: 30,
    });

    const reasons = data<{ rows: Record<string, unknown>[] }>(
      await get('/reports/delivery/fail-reasons'),
    );
    expect(reasons.rows).toEqual([
      expect.objectContaining({
        reason: 'العميل رفض الاستلام',
        count: 1,
        share: 100,
        value: 100,
      }),
    ]);

    const zones = data<{ rows: Record<string, unknown>[] }>(
      await get('/reports/delivery/by-zone'),
    );
    expect(zones.rows[0]).toMatchObject({
      name: 'وسط البلد',
      dispatched: 3,
      agentFees: 30,
    });

    const aging = data<{
      rows: Record<string, unknown>[];
      totals: Record<string, number>;
    }>(await get('/reports/delivery/cash-aging'));
    expect(aging.rows[0]).toMatchObject({
      d2: 200,
      held: 200,
      returns: 1,
      returnsValue: 100,
    });

    const period = data<{ totals: Record<string, number> }>(
      await get('/reports/delivery/by-period'),
    );
    expect(period.totals).toMatchObject({
      created: 3,
      delivered: 2,
      failed: 1,
    });

    const catalog = data<{ key: string }[]>(await get('/reports/delivery'));
    expect(catalog.map((c) => c.key)).toEqual([
      'by-agent',
      'fail-reasons',
      'by-zone',
      'by-period',
      'cash-aging',
    ]);
  });
});
