import { INestApplication, ValidationPipe } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import { App } from 'supertest/types';
import { DataSource } from 'typeorm';
import { AppModule } from '../src/app.module';
import { createTenantFixture, TenantFixture } from './utils/fixtures';
import { truncateAllTables } from './utils/test-database';

interface Report {
  key: string;
  period: { from: string; to: string } | null;
  asOf: string | null;
  columns: { key: string; label: string; type: string }[];
  rows: Record<string, string | number | null>[];
  totals: Record<string, number> | null;
}

/**
 * التقارير التجارية عبر HTTP: أرقام كل تقرير من دورة حقيقية (شراء، سداد، بيع،
 * تحصيل، مرتجع، آجل متأخر)، إخفاء التكلفة والربح، نطاق الفروع، والتصدير.
 */
describe('Commerce reports (e2e)', () => {
  let app: INestApplication<App>;
  let dataSource: DataSource;
  let tenant: TenantFixture;

  const FEATURES = [
    'products_module',
    'inventory_module',
    'purchasing_module',
    'sales_module',
    'reports_export',
    'multi_branch',
  ];
  const DAY = '2026-10-12';
  const PERIOD = `from=${DAY}&to=${DAY}`;

  const api = () => request(app.getHttpServer());
  const auth = (token: string) => ({ Authorization: `Bearer ${token}` });
  const data = <T>(res: request.Response): T => (res.body as { data: T }).data;
  const get = (path: string, token = tenant.adminToken) =>
    api().get(path).set(auth(token));
  const post = (path: string, body: object = {}, token = tenant.adminToken) =>
    api().post(path).set(auth(token)).send(body);
  const report = async (path: string, token = tenant.adminToken) => {
    const res = await get(`/reports/${path}`, token);
    expect(res.status).toBe(200);
    return data<Report>(res);
  };

  /** يوم قبل اليوم بعدد أيام (الأعمار تُقاس من اليوم الفعلي) */
  const daysAgo = (days: number) =>
    new Date(Date.now() - days * 86_400_000).toISOString().slice(0, 10);
  /**
   * فترة تضم يوم المستندات واليوم الفعلي معاً: المقبوض عند الإصدار والمردود
   * عند المرتجع بتاريخ يوم الإصدار الفعلي لا تاريخ الفاتورة.
   */
  const wide = () => {
    const from = [DAY, daysAgo(60)].sort()[0];
    const to = [DAY, daysAgo(-1)].sort()[1];
    return `from=${from}&to=${to}`;
  };

  /**
   * صنف (أ) يُشترى 100 بـ 1.5 ويُباع منه 10 ويُرد 5، وصنف (ب) رصيد افتتاحي
   * بلا حركة خروج (راكد)، وعميل ثانٍ عليه فاتورة آجلة عمرها 45 يوماً.
   */
  const scenario = async () => {
    const units = data<{ id: string }[]>(await get('/catalog/units'));
    const productId = data<{ id: string }>(
      await post('/catalog/products', {
        name: 'مياه 330 مل',
        baseUnitId: units[0].id,
        salePrice: 2.3,
      }),
    ).id;
    const idleId = data<{ id: string }>(
      await post('/catalog/products', {
        name: 'صنف راكد',
        baseUnitId: units[0].id,
        salePrice: 5,
      }),
    ).id;
    const warehouseId = data<{ id: string; type: string }[]>(
      await get('/inventory/warehouses'),
    ).find((w) => w.type === 'main')!.id;
    await post('/inventory/adjustments', {
      warehouseId,
      type: 'opening',
      lines: [{ productId: idleId, quantity: 20, unitCost: 2 }],
    });

    const supplierId = data<{ id: string }>(
      await post('/purchasing/suppliers', { name: 'مورد المياه' }),
    ).id;
    const purchase = data<{ id: string }>(
      await post('/purchasing/invoices', {
        supplierId,
        warehouseId,
        invoiceDate: DAY,
        lines: [{ productId, quantity: 100, unitPrice: 1.5 }],
      }),
    );
    expect(
      (await post(`/purchasing/invoices/${purchase.id}/post`)).status,
    ).toBe(200);
    await post('/purchasing/payments', {
      supplierId,
      invoiceId: purchase.id,
      paymentDate: DAY,
      amount: 100,
      method: 'bank_transfer',
    });

    const customerId = data<{ id: string }>(
      await post('/sales/customers', { name: 'مطعم الريف' }),
    ).id;
    const sale = data<{ id: string; lines: { id: string }[] }>(
      await post('/sales/invoices', {
        customerId,
        warehouseId,
        invoiceDate: DAY,
        lines: [{ productId, quantity: 10, unitPrice: 2.3 }],
      }),
    );
    expect(
      (
        await post(`/sales/invoices/${sale.id}/issue`, {
          payments: [{ method: 'cash', amount: 10 }],
        })
      ).status,
    ).toBe(200);
    await post('/sales/payments', {
      invoiceId: sale.id,
      paymentDate: DAY,
      amount: 13,
      method: 'bank_transfer',
    });
    const ret = data<{ id: string }>(
      await post('/sales/returns', {
        invoiceId: sale.id,
        returnDate: DAY,
        lines: [{ invoiceLineId: sale.lines[0].id, quantity: 5 }],
      }),
    );
    expect(
      (
        await post(`/sales/returns/${ret.id}/issue`, {
          refund: { method: 'cash', amount: 11.5 },
        })
      ).status,
    ).toBe(200);

    // عميل آجل: فاتورة 5 قطع (11.5) بلا دفع، عمرها 45 يوماً
    const lateId = data<{ id: string }>(
      await post('/sales/customers', { name: 'مطعم الوادي' }),
    ).id;
    const late = data<{ id: string }>(
      await post('/sales/invoices', {
        customerId: lateId,
        warehouseId,
        invoiceDate: daysAgo(45),
        lines: [{ productId, quantity: 5, unitPrice: 2.3 }],
      }),
    );
    expect((await post(`/sales/invoices/${late.id}/issue`, {})).status).toBe(
      200,
    );

    return { productId, warehouseId, customerId, supplierId };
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

  it('computes sales reports from issued documents only', async () => {
    await scenario();

    const catalog = data<{ key: string; filters: string[] }[]>(
      await get('/reports/sales'),
    );
    expect(catalog.map((c) => c.key)).toEqual(
      expect.arrayContaining(['by-period', 'by-product', 'customer-aging']),
    );

    // المبيعات 23 والمرتجع 11.5؛ قبل الضريبة 20 − 10؛ التكلفة 15 − 7.5
    const byPeriod = await report(`sales/by-period?${PERIOD}`);
    expect(byPeriod.period).toEqual({ from: DAY, to: DAY });
    expect(byPeriod.rows).toEqual([
      {
        period: DAY,
        invoices: 1,
        sales: 23,
        returns: 11.5,
        net: 11.5,
        netBeforeTax: 10,
        cost: 7.5,
        profit: 2.5,
      },
    ]);
    expect(byPeriod.totals).toMatchObject({ sales: 23, profit: 2.5 });

    const byProduct = await report(`sales/by-product?${PERIOD}`);
    expect(byProduct.rows).toEqual([
      expect.objectContaining({
        name: 'مياه 330 مل',
        quantity: 5,
        sales: 10,
        cost: 7.5,
        profit: 2.5,
        margin: 25,
      }),
    ]);

    // يوم الفاتورة وحده: التحصيل اللاحق فقط (13)
    const sameDay = await report(`sales/by-method?${PERIOD}`);
    expect(sameDay.totals).toEqual({
      count: 1,
      received: 13,
      refunded: 0,
      net: 13,
    });

    const byMethod = await report(`sales/by-method?${wide()}`);
    expect(byMethod.rows).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ count: 2, received: 10, refunded: 11.5 }),
        expect.objectContaining({ count: 1, received: 13, refunded: 0 }),
      ]),
    );
    expect(byMethod.totals).toEqual({
      count: 3,
      received: 23,
      refunded: 11.5,
      net: 11.5,
    });

    const collections = await report(`sales/collections?${wide()}`);
    expect(collections.rows).toHaveLength(3);
    expect(collections.totals).toEqual({ received: 23, refunded: 11.5 });

    const returns = await report(`sales/returns?${PERIOD}`);
    expect(returns.rows).toEqual([
      expect.objectContaining({
        number: 'CN-000001',
        customer: 'مطعم الريف',
        total: 11.5,
        refunded: 11.5,
      }),
    ]);

    const byCustomer = await report(`sales/by-customer?${PERIOD}`);
    expect(byCustomer.rows).toEqual([
      expect.objectContaining({
        name: 'مطعم الريف',
        invoices: 1,
        sales: 23,
        returns: 11.5,
        net: 11.5,
      }),
    ]);

    // عميل مسدَّد بالكامل لا يظهر؛ فاتورة الآجل عمرها 45 يوماً ← 31–60
    const aging = await report('sales/customer-aging');
    expect(aging.period).toBeNull();
    expect(aging.asOf).toEqual(expect.stringMatching(/^\d{4}-\d{2}-\d{2}$/));
    expect(aging.rows).toEqual([
      expect.objectContaining({
        name: 'مطعم الوادي',
        current: 0,
        d30: 0,
        d60: 11.5,
        open: 11.5,
        other: 0,
        balance: 11.5,
      }),
    ]);

    // يوم بلا شيء: لا أسطر، والإجماليات أصفار
    const empty = await report('sales/by-period?from=2026-10-13&to=2026-10-13');
    expect(empty.rows).toEqual([]);
    expect(empty.totals).toMatchObject({ sales: 0 });
  });

  it('computes purchasing and inventory reports', async () => {
    await scenario();

    const bySupplier = await report(`purchasing/by-supplier?${PERIOD}`);
    expect(bySupplier.rows).toEqual([
      expect.objectContaining({
        name: 'مورد المياه',
        invoices: 1,
        purchases: 172.5,
        paid: 100,
        remaining: 72.5,
      }),
    ]);

    const byProduct = await report(`purchasing/by-product?${PERIOD}`);
    expect(byProduct.rows).toEqual([
      expect.objectContaining({ quantity: 100, amount: 150, avgCost: 1.5 }),
    ]);

    const payments = await report(`purchasing/payments?${PERIOD}`);
    expect(payments.totals).toEqual({ amount: 100 });

    const aging = await report('purchasing/supplier-aging');
    expect(aging.rows).toHaveLength(1);
    const [row] = aging.rows;
    expect(row).toMatchObject({ open: 72.5, balance: 72.5, other: 0 });
    const buckets = ['current', 'd30', 'd60', 'd90', 'older'].reduce(
      (sum, key) => sum + Number(row[key]),
      0,
    );
    expect(buckets).toBe(72.5);

    // (أ): 100 − 10 + 5 − 5 = 90 بتكلفة 1.5، (ب): 20 بتكلفة 2
    const valuation = await report('inventory/valuation');
    expect(valuation.asOf).toEqual(expect.any(String));
    expect(valuation.rows).toEqual([
      expect.objectContaining({
        name: 'مياه 330 مل',
        quantity: 90,
        value: 135,
      }),
      expect.objectContaining({ name: 'صنف راكد', quantity: 20, value: 40 }),
    ]);
    expect(valuation.totals).toEqual({ value: 175 });

    const movement = await report(`inventory/movement-summary?${wide()}`);
    expect(movement.rows).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          name: 'مياه 330 مل',
          opening: 0,
          in: 105,
          out: 15,
          closing: 90,
        }),
      ]),
    );

    // (ب) لم يخرج منه شيء أبداً؛ (أ) آخر خروج له بتاريخ فاتورته (قبل 45
    // يوماً) لا بيوم تسجيلها — حركة المخزون بتاريخ المستند
    const stagnant = await report('inventory/stagnant?days=60');
    expect(stagnant.rows).toEqual([
      expect.objectContaining({ name: 'صنف راكد', lastOut: null, value: 40 }),
    ]);
    const idle30 = await report('inventory/stagnant?days=30');
    expect(idle30.rows).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          name: 'مياه 330 مل',
          lastOut: daysAgo(45),
        }),
      ]),
    );

    await dataSource.query(
      `UPDATE stock_levels SET "minQuantity" = 200 WHERE "quantity" = 90`,
    );
    const reorder = await report('inventory/reorder');
    expect(reorder.rows).toEqual([
      expect.objectContaining({
        name: 'مياه 330 مل',
        minQuantity: 200,
        shortage: 110,
      }),
    ]);
  });

  it('runs every catalogued report and exports it', async () => {
    await scenario();

    for (const area of ['sales', 'purchasing', 'inventory']) {
      const catalog = data<{ key: string; kind: string }[]>(
        await get(`/reports/${area}`),
      );
      expect(catalog.length).toBeGreaterThan(4);
      for (const { key, kind } of catalog) {
        const result = await report(`${area}/${key}?${wide()}`);
        expect(result.key).toBe(`${area}.${key}`);
        expect(result.columns.length).toBeGreaterThan(1);
        // تقارير "حتى اليوم" بلا فترة، وتقارير الفترة بلا asOf
        expect(result.period === null).toBe(kind === 'snapshot');

        const excel = await get(
          `/reports/${area}/${key}/export/excel?${wide()}`,
        );
        expect(excel.status).toBe(200);
      }
    }

    // فلتر الأيام معناه وقيمته الافتراضية من السيرفر
    const inventoryCatalog = data<{ key: string; days?: object }[]>(
      await get('/reports/inventory'),
    );
    expect(inventoryCatalog.find((c) => c.key === 'stagnant')?.days).toEqual({
      label: 'بلا خروج منذ (يوم)',
      default: 90,
    });

    const byBranch = await report(`sales/by-branch?${PERIOD}`);
    expect(byBranch.rows).toEqual([
      expect.objectContaining({ invoices: 1, sales: 23, net: 11.5 }),
    ]);
    const bySeller = await report(`sales/by-seller?${PERIOD}`);
    expect(bySeller.totals).toMatchObject({ invoices: 1, sales: 23 });
    const purchases = await report(`purchasing/by-period?${PERIOD}`);
    expect(purchases.rows).toEqual([
      expect.objectContaining({ purchases: 172.5, returns: 0, net: 172.5 }),
    ]);
  });

  it('guards reports by permission, profit visibility, branch and plan', async () => {
    await scenario();

    expect(
      (await get('/reports/sales', await tenant.tokenWith(['view_sales'])))
        .status,
    ).toBe(403);

    // بلا صلاحية الأرباح: لا أعمدة تكلفة ولا ربح ولا قيمها
    const seller = await tenant.tokenWith(['view_sales_reports']);
    const byProduct = await report(`sales/by-product?${PERIOD}`, seller);
    expect(byProduct.columns.map((c) => c.key)).not.toContain('profit');
    expect(byProduct.rows[0]).not.toHaveProperty('cost');
    expect(byProduct.totals).not.toHaveProperty('profit');

    expect((await get('/reports/sales/nope', seller)).status).toBe(404);
    expect(
      (await get('/reports/sales/by-period?from=2026-10-13&to=2026-10-12'))
        .status,
    ).toBe(400);

    // مستخدم فرع آخر بلا مبيعات: لا يرى مبيعات الفرع الرئيسي، ولا يختاره
    const branches = data<{ id: string; isMain: boolean }[]>(
      await get('/branches'),
    );
    const main = branches.find((b) => b.isMain)!;
    const north = data<{ id: string }>(
      await post('/branches', { name: 'فرع الشمال' }),
    );
    const northUser = await tenant.tokenWith(
      ['view_sales_reports'],
      [north.id],
    );
    expect((await report(`sales/by-period?${PERIOD}`, northUser)).rows).toEqual(
      [],
    );
    expect(
      (await get(`/reports/sales/by-period?branchId=${main.id}`, northUser))
        .status,
    ).toBe(403);

    // التصدير: ملف Excel، ويحتاج ميزة التصدير في الباقة
    const excel = await get(`/reports/sales/by-product/export/excel?${PERIOD}`);
    expect(excel.status).toBe(200);
    expect(excel.headers['content-type']).toContain('spreadsheetml');

    const noExport = await createTenantFixture(dataSource, {
      features: FEATURES.filter((f) => f !== 'reports_export'),
    });
    expect(
      (await get('/reports/sales/by-product/export/excel', noExport.adminToken))
        .status,
    ).toBe(403);
    const noSales = await createTenantFixture(dataSource, {
      features: ['reports_export', 'inventory_module', 'products_module'],
    });
    expect(
      (await get('/reports/sales/by-product/export/excel', noSales.adminToken))
        .status,
    ).toBe(403);
    expect(
      (await get('/reports/inventory/valuation', noSales.adminToken)).status,
    ).toBe(200);
  });
});
