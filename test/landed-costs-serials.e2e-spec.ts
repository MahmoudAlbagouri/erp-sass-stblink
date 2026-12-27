import { INestApplication, ValidationPipe } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import { App } from 'supertest/types';
import { DataSource } from 'typeorm';
import { AppModule } from '../src/app.module';
import { warrantyEnd } from '../src/modules/inventory/serials.service';
import { createTenantFixture, TenantFixture } from './utils/fixtures';
import { truncateAllTables } from './utils/test-database';

/**
 * المرحلة الخامسة: التكاليف الإضافية للمشتريات (توزيعها، أثرها على متوسط
 * التكلفة ونصيب ما بيع، رصيد مورد الخدمة، القيد، الإلغاء، وخروج المرتجع
 * بالتكلفة الكاملة)، والأرقام التسلسلية والضمان (إلزامية عند الشراء، لا
 * يُرفض بها بيع، المرتجعات، والإلغاء).
 */
describe('Landed costs & serial numbers (e2e)', () => {
  let app: INestApplication<App>;
  let dataSource: DataSource;
  let tenant: TenantFixture;

  const FEATURES = [
    'products_module',
    'inventory_module',
    'purchasing_module',
    'sales_module',
    'accounting_module',
  ];
  const TODAY = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Riyadh',
  }).format(new Date());

  const api = () => request(app.getHttpServer());
  const auth = (token: string) => ({ Authorization: `Bearer ${token}` });
  const data = <T>(res: request.Response): T => (res.body as { data: T }).data;
  const get = (path: string) => api().get(path).set(auth(tenant.adminToken));
  const post = (path: string, body: object = {}) =>
    api().post(path).set(auth(tenant.adminToken)).send(body);
  const patch = (path: string, body: object = {}) =>
    api().patch(path).set(auth(tenant.adminToken)).send(body);

  interface Line {
    id: string;
    productId: string;
    landedUnitCost: number;
  }

  const product = async (name: string, extra: object = {}) => {
    const units = data<{ id: string }[]>(await get('/catalog/units'));
    const res = await post('/catalog/products', {
      name,
      baseUnitId: units[0].id,
      salePrice: 50,
      ...extra,
    });
    expect(res.status).toBe(201);
    return data<{ id: string }>(res).id;
  };

  const base = async () => {
    const warehouseId = data<{ id: string; type: string }[]>(
      await get('/inventory/warehouses'),
    ).find((w) => w.type === 'main')!.id;
    const supplierId = data<{ id: string }>(
      await post('/purchasing/suppliers', { name: 'مصنع الأجهزة' }),
    ).id;
    const customerId = data<{ id: string }>(
      await post('/sales/customers', { name: 'عميل الأجهزة' }),
    ).id;
    return { warehouseId, supplierId, customerId };
  };

  const buy = async (
    ctx: { warehouseId: string; supplierId: string },
    lines: object[],
    reference: string,
  ) => {
    const res = await post('/purchasing/invoices', {
      supplierId: ctx.supplierId,
      warehouseId: ctx.warehouseId,
      invoiceDate: TODAY,
      supplierReference: reference,
      lines,
    });
    expect(res.status).toBe(201);
    return data<{ id: string; lines: Line[] }>(res);
  };

  const sell = async (
    ctx: { warehouseId: string; customerId: string },
    lines: object[],
  ) => {
    const draft = await post('/sales/invoices', {
      customerId: ctx.customerId,
      warehouseId: ctx.warehouseId,
      invoiceDate: TODAY,
      lines,
    });
    expect(draft.status).toBe(201);
    const created = data<{
      id: string;
      total: number;
      lines: { id: string }[];
    }>(draft);
    const issued = await post(`/sales/invoices/${created.id}/issue`, {
      payments: [{ method: 'cash', amount: created.total }],
    });
    expect(issued.status).toBe(200);
    return created;
  };

  const avgCost = async (productId: string) => {
    const rows = data<{ data: { productId: string; avgCost: number }[] }>(
      await get('/inventory/stock?limit=100'),
    ).data;
    return rows.find((r) => r.productId === productId)?.avgCost;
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

  it('allocates landed costs into the average cost, expenses the sold share, and reverses on cancel', async () => {
    expect((await post('/accounting/activate', {})).status).toBe(201);
    const ctx = await base();
    const a = await product('شاشة 24');
    const b = await product('شاشة 32');
    const invoice = await buy(
      ctx,
      [
        { productId: a, quantity: 10, unitPrice: 10 },
        { productId: b, quantity: 10, unitPrice: 30 },
      ],
      'IMP-1',
    );
    const draftInvoice = await buy(
      ctx,
      [{ productId: a, quantity: 1, unitPrice: 10 }],
      'IMP-DRAFT',
    );
    expect((await post(`/purchasing/invoices/${invoice.id}/post`)).status).toBe(
      200,
    );
    // نصف الشاشات الصغيرة بيع قبل وصول فاتورة الشحن
    await sell(ctx, [{ productId: a, quantity: 5, unitPrice: 50 }]);

    const freight = data<{ id: string }>(
      await post('/purchasing/suppliers', { name: 'شركة الشحن البحري' }),
    ).id;
    const charges = [
      {
        type: 'freight',
        amount: 100,
        taxRate: 15,
        supplierId: freight,
        reference: 'BL-77',
      },
      { type: 'customs', amount: 40, paymentMethod: 'cash' },
    ];

    // ─── تحقق المدخلات ───
    expect(
      (
        await post('/purchasing/landed-costs', {
          date: TODAY,
          invoiceIds: [draftInvoice.id],
          charges,
        })
      ).status,
    ).toBe(400); // فاتورة غير معتمدة
    expect(
      (
        await post('/purchasing/landed-costs', {
          date: TODAY,
          invoiceIds: [invoice.id],
          charges: [
            {
              type: 'freight',
              amount: 10,
              supplierId: freight,
              paymentMethod: 'cash',
            },
          ],
        })
      ).status,
    ).toBe(400); // على الحساب ومدفوعة معاً
    expect(
      (
        await post('/purchasing/landed-costs', {
          date: TODAY,
          invoiceIds: [invoice.id],
          charges: [{ type: 'unknown', amount: 10, paymentMethod: 'cash' }],
        })
      ).status,
    ).toBe(400); // نوع خارج القائمة
    expect(
      (
        await post('/purchasing/landed-costs', {
          date: TODAY,
          method: 'manual',
          invoiceIds: [invoice.id],
          charges,
          allocations: [{ invoiceLineId: invoice.lines[0].id, amount: 10 }],
        })
      ).status,
    ).toBe(400); // التوزيع اليدوي لا يساوي المُوزَّع

    // ─── المسودة: التوزيع بالقيمة (100 : 300) بلا أثر ───
    const created = await post('/purchasing/landed-costs', {
      date: TODAY,
      invoiceIds: [invoice.id],
      charges,
    });
    expect(created.status).toBe(201);
    const lc = data<{
      id: string;
      number: string | null;
      allocatedTotal: number;
      taxTotal: number;
      allocations: { productId: string; amount: number }[];
    }>(created);
    expect(lc).toMatchObject({
      number: null,
      allocatedTotal: 140,
      taxTotal: 15,
    });
    const share = (id: string) =>
      lc.allocations.find((x) => x.productId === id)?.amount;
    expect(share(a)).toBe(35);
    expect(share(b)).toBe(105);
    expect(await avgCost(a)).toBe(10);

    // ─── الاعتماد: الباقي يرفع المتوسط، ونصيب ما بيع لتكلفة المبيعات ───
    const posted = await post(`/purchasing/landed-costs/${lc.id}/post`);
    expect(posted.status).toBe(200);
    expect(data(posted)).toMatchObject({
      number: 'LC-000001',
      status: 'posted',
      capitalizedTotal: 122.5,
      expensedTotal: 17.5,
    });
    expect(await avgCost(a)).toBe(13.5); // (5×10 + 17.5) ÷ 5
    expect(await avgCost(b)).toBe(40.5); // 30 + 105 ÷ 10
    const lines = data<{ lines: Line[] }>(
      await get(`/purchasing/invoices/${invoice.id}`),
    ).lines;
    expect(lines.find((l) => l.productId === b)?.landedUnitCost).toBe(10.5);

    // مورد الخدمة: المستحق له وكشفه
    const statement = data<{
      closingBalance: number;
      entries: { type: string; credit: number }[];
    }>(await get(`/purchasing/suppliers/${freight}/statement`));
    expect(statement.closingBalance).toBe(115);
    expect(statement.entries).toMatchObject([
      { type: 'landed_cost', credit: 115 },
    ]);

    // فاتورة عليها تكاليف معتمدة لا تُلغى قبلها
    expect(
      (await post(`/purchasing/invoices/${invoice.id}/cancel`)).status,
    ).toBe(400);

    // القيد: مخزون 122.5 + تكلفة مبيعات 17.5 + ضريبة 15 = 155
    await post('/accounting/sync');
    const journal = data<{ data: { sourceType: string; total: number }[] }>(
      await get('/accounting/journals?limit=100&sourceType=landed_cost'),
    ).data;
    expect(journal).toMatchObject([{ total: 155 }]);

    // مرتجع للمورد بالتكلفة الكاملة: متوسط الباقي لا يتشوّه
    const ret = await post('/purchasing/returns', {
      invoiceId: invoice.id,
      returnDate: TODAY,
      lines: [
        {
          invoiceLineId: lines.find((l) => l.productId === b)!.id,
          quantity: 2,
        },
      ],
    });
    expect(
      (await post(`/purchasing/returns/${data<{ id: string }>(ret).id}/post`))
        .status,
    ).toBe(200);
    expect(await avgCost(b)).toBe(40.5);

    // ─── الإلغاء: سبب "آخر" يحتاج ملاحظة، والأثر يُعكس على الرصيد الآن ───
    expect(
      (
        await post(`/purchasing/landed-costs/${lc.id}/cancel`, {
          reason: 'other',
        })
      ).status,
    ).toBe(400);
    const cancelled = await post(`/purchasing/landed-costs/${lc.id}/cancel`, {
      reason: 'amount_error',
    });
    expect(cancelled.status).toBe(200);
    expect(data(cancelled)).toMatchObject({
      status: 'cancelled',
      cancelReason: 'amount_error',
    });
    expect(await avgCost(a)).toBe(10);
    expect(await avgCost(b)).toBe(30);
    expect(
      data<{ closingBalance: number }>(
        await get(`/purchasing/suppliers/${freight}/statement`),
      ).closingBalance,
    ).toBe(0);
    await post('/accounting/sync');
    expect(
      data<{ total: number }>(
        await get('/accounting/journals?limit=100&sourceType=landed_cost'),
      ).total,
    ).toBe(2);
  });

  it('tracks serial numbers: required on purchase, never blocks a sale, returns and warranty', async () => {
    const ctx = await base();
    expect(
      (
        await post('/catalog/products', {
          name: 'خدمة تركيب',
          baseUnitId: data<{ id: string }[]>(await get('/catalog/units'))[0].id,
          salePrice: 10,
          type: 'service',
          tracksSerials: true,
        })
      ).status,
    ).toBe(400);
    const phone = await product('هاتف X', {
      tracksSerials: true,
      warrantyMonths: 12,
    });
    const plain = await product('شاحن');

    // ─── الشراء: العدد = الكمية، والرقم الموجود في المخزن يُرفض ───
    const first = await buy(
      ctx,
      [
        { productId: phone, quantity: 2, unitPrice: 800 },
        { productId: plain, quantity: 5, unitPrice: 20 },
      ],
      'PH-1',
    );
    expect((await post(`/purchasing/invoices/${first.id}/post`)).status).toBe(
      400,
    );
    expect(
      (
        await patch(`/purchasing/invoices/${first.id}`, {
          lines: [
            {
              productId: phone,
              quantity: 2,
              unitPrice: 800,
              serials: ['imei-001', '٣٥٦ 002', 'X', 'Y'],
            },
            { productId: plain, quantity: 5, unitPrice: 20 },
          ],
        })
      ).status,
    ).toBe(400); // أكثر من الكمية
    expect(
      (
        await patch(`/purchasing/invoices/${first.id}`, {
          lines: [
            {
              productId: phone,
              quantity: 2,
              unitPrice: 800,
              serials: ['imei-001', '٣٥٦ 002'],
            },
            { productId: plain, quantity: 5, unitPrice: 20, serials: ['NOPE'] },
          ],
        })
      ).status,
    ).toBe(200);
    expect((await post(`/purchasing/invoices/${first.id}/post`)).status).toBe(
      200,
    );
    const inStock = data<{ data: { serial: string; status: string }[] }>(
      await get(`/inventory/serials?productId=${phone}`),
    ).data;
    expect(inStock.map((s) => s.serial).sort()).toEqual(['356002', 'IMEI001']);
    expect(inStock.every((s) => s.status === 'in_stock')).toBe(true);

    const dup = await buy(
      ctx,
      [
        {
          productId: phone,
          quantity: 1,
          unitPrice: 800,
          serials: ['IMEI 001'],
        },
      ],
      'PH-2',
    );
    expect((await post(`/purchasing/invoices/${dup.id}/post`)).status).toBe(
      400,
    );

    // ─── البيع: الضمان يبدأ يوم البيع، والرقم غير المستلم لا يمنع البيع ───
    const sale = await sell(ctx, [
      { productId: phone, quantity: 1, unitPrice: 1000, serials: ['imei001'] },
      { productId: plain, quantity: 1, unitPrice: 50, serials: ['ignored'] },
    ]);
    const unknown = await sell(ctx, [
      {
        productId: phone,
        quantity: 1,
        unitPrice: 1000,
        serials: ['NOT-RECEIVED-9'],
      },
    ]);
    expect(unknown.id).toBeDefined();

    // الفاتورة الواحدة تعلّم أسطر الأصناف المتتبعة (لحقل الأرقام في التعديل والمرتجع)
    const saleLines = data<{
      lines: {
        productId: string;
        tracksSerials: boolean;
        serials: string[] | null;
      }[];
    }>(await get(`/sales/invoices/${sale.id}`)).lines;
    expect(saleLines).toMatchObject([
      { productId: phone, tracksSerials: true, serials: ['IMEI001'] },
      { productId: plain, tracksSerials: false },
    ]);
    // البحث عن صنف في المخزن يقول إن كان يتتبع أرقامه
    const lookup = data<{ productId: string; tracksSerials: boolean }[]>(
      await get(
        `/inventory/stock/lookup?warehouseId=${ctx.warehouseId}&search=${encodeURIComponent('هاتف')}`,
      ),
    );
    expect(lookup.find((r) => r.productId === phone)?.tracksSerials).toBe(true);

    const sold = data<{
      data: { id: string; serial: string; status: string }[];
    }>(await get(`/inventory/serials?search=imei001`)).data;
    expect(sold).toMatchObject([{ serial: 'IMEI001', status: 'sold' }]);
    const details = data<{
      warrantyEndsAt: string;
      warrantyActive: boolean;
      customerName: string;
      salesInvoiceNumber: string;
      events: { event: string; issue: string | null }[];
    }>(await get(`/inventory/serials/${sold[0].id}`));
    expect(details).toMatchObject({
      warrantyEndsAt: warrantyEnd(TODAY, 12),
      warrantyActive: true,
      customerName: 'عميل الأجهزة',
    });
    expect(details.salesInvoiceNumber).toBeTruthy();
    expect(details.events.map((e) => e.event)).toEqual(['received', 'sold']);

    const flagged = data<{ data: { id: string }[] }>(
      await get(`/inventory/serials?search=NOTRECEIVED9`),
    ).data;
    const flaggedEvents = data<{ events: { issue: string | null }[] }>(
      await get(`/inventory/serials/${flagged[0].id}`),
    ).events;
    expect(flaggedEvents).toMatchObject([{ issue: 'not_received' }]);
    // الصنف الذي لا يتتبع: الرقم يُهمل
    expect(
      data<{ total: number }>(await get(`/inventory/serials?search=IGNORED`))
        .total,
    ).toBe(0);

    // فحص قبل البيع (تنبيه فقط)
    const check = data<
      { serial: string; status: string; available: boolean }[]
    >(
      await post('/inventory/serials/check', {
        productId: phone,
        warehouseId: ctx.warehouseId,
        serials: ['IMEI001', '356002', 'nope'],
      }),
    );
    expect(check).toMatchObject([
      { serial: 'IMEI001', status: 'sold', available: false },
      { serial: '356002', status: 'in_stock', available: true },
      { serial: 'NOPE', status: 'unknown', available: false },
    ]);

    // ─── مرتجع العميل: يعود للمخزن ويسقط ضمانه ───
    const salesReturn = await post('/sales/returns', {
      invoiceId: sale.id,
      returnDate: TODAY,
      lines: [
        { invoiceLineId: sale.lines[0].id, quantity: 1, serials: ['IMEI001'] },
      ],
    });
    expect(salesReturn.status).toBe(201);
    expect(
      (
        await post(
          `/sales/returns/${data<{ id: string }>(salesReturn).id}/issue`,
          {},
        )
      ).status,
    ).toBe(200);
    expect(
      data<{ status: string; warrantyEndsAt: string | null }>(
        await get(`/inventory/serials/${sold[0].id}`),
      ),
    ).toMatchObject({ status: 'in_stock', warrantyEndsAt: null });

    // ─── مرتجع المورد: الرقم يجب أن يكون في المخزن ───
    // (تعديل المسودة استبدل أسطرها: السطر من الفاتورة كما اعتُمدت)
    const phoneLine = data<{ lines: Line[] }>(
      await get(`/purchasing/invoices/${first.id}`),
    ).lines.find((l) => l.productId === phone)!;
    const wrongReturn = await post('/purchasing/returns', {
      invoiceId: first.id,
      returnDate: TODAY,
      lines: [
        {
          invoiceLineId: phoneLine.id,
          quantity: 1,
          serials: ['NOT-RECEIVED-9'],
        },
      ],
    });
    expect(
      (
        await post(
          `/purchasing/returns/${data<{ id: string }>(wrongReturn).id}/post`,
        )
      ).status,
    ).toBe(400);
    const supplierReturn = await post('/purchasing/returns', {
      invoiceId: first.id,
      returnDate: TODAY,
      lines: [
        { invoiceLineId: phoneLine.id, quantity: 1, serials: ['356002'] },
      ],
    });
    expect(
      (
        await post(
          `/purchasing/returns/${data<{ id: string }>(supplierReturn).id}/post`,
        )
      ).status,
    ).toBe(200);
    expect(
      data<{ data: { status: string }[] }>(
        await get(`/inventory/serials?search=356002`),
      ).data,
    ).toMatchObject([{ status: 'supplier_returned' }]);

    // ─── إلغاء فاتورة شراء: أرقامها في المخزن تُشطب ───
    const cancelMe = await buy(
      ctx,
      [
        {
          productId: phone,
          quantity: 1,
          unitPrice: 800,
          serials: ['CANCEL-1'],
        },
      ],
      'PH-3',
    );
    await post(`/purchasing/invoices/${cancelMe.id}/post`);
    expect(
      (await post(`/purchasing/invoices/${cancelMe.id}/cancel`)).status,
    ).toBe(200);
    expect(
      data<{ total: number }>(await get('/inventory/serials?search=CANCEL1'))
        .total,
    ).toBe(0);

    // ─── تسجيل يدوي لرصيد قائم ───
    expect(
      (
        await post('/inventory/serials', {
          productId: plain,
          warehouseId: ctx.warehouseId,
          serials: ['A1'],
        })
      ).status,
    ).toBe(400);
    const registered = await post('/inventory/serials', {
      productId: phone,
      warehouseId: ctx.warehouseId,
      serials: ['OLD-1', 'OLD-2'],
    });
    expect(registered.status).toBe(201);
    expect(data<unknown[]>(registered)).toHaveLength(2);
  });
});
