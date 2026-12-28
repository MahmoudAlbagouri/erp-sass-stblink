import { INestApplication, ValidationPipe } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { mkdtempSync, rmSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import request from 'supertest';
import { App } from 'supertest/types';
import { DataSource } from 'typeorm';
import { AppModule } from '../src/app.module';
import { FilesCleanupService } from '../src/modules/files/files-cleanup.service';
import type { FileView } from '../src/modules/files/entities/stored-file.entity';
import type {
  PriceReviewItem,
  SupplierItems,
} from '../src/modules/purchasing/purchase-entry.service';
import type { ResolvedProducts } from '../src/modules/inventory/product-entry.service';
import { createTenantFixture, TenantFixture } from './utils/fixtures';
import { truncateAllTables } from './utils/test-database';

/**
 * إدخال فاتورة الشراء: آخر سعر من المورد، فحص تكرار رقم فاتورته، تعريف الأصناف
 * دفعة واحدة، مطابقة إجمالي الورقة، المرفقات، ومراجعة أسعار البيع.
 */
describe('Purchase invoice entry (e2e)', () => {
  let app: INestApplication<App>;
  let dataSource: DataSource;
  let tenant: TenantFixture;
  let filesDir: string;

  const FEATURES = [
    'products_module',
    'inventory_module',
    'purchasing_module',
    'branches_module',
  ];
  const PNG = Buffer.from([
    0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0,
  ]);

  const api = () => request(app.getHttpServer());
  const auth = (token: string) => ({ Authorization: `Bearer ${token}` });
  const data = <T>(res: request.Response): T => (res.body as { data: T }).data;
  const get = (path: string, token = tenant.adminToken) =>
    api().get(path).set(auth(token));
  const post = (path: string, body: object = {}, token = tenant.adminToken) =>
    api().post(path).set(auth(token)).send(body);
  const patch = (path: string, body: object, token = tenant.adminToken) =>
    api().patch(path).set(auth(token)).send(body);

  const upload = async (token = tenant.adminToken) =>
    data<FileView[]>(
      await api()
        .post('/files/purchase')
        .set(auth(token))
        .attach('files', PNG, {
          filename: 'فاتورة.png',
          contentType: 'image/png',
        })
        .expect(201),
    )[0];

  interface Setup {
    pieceId: string;
    cartonId: string;
    productId: string;
    supplierId: string;
    warehouseId: string;
  }

  const setup = async (): Promise<Setup> => {
    const units = data<{ id: string }[]>(await get('/catalog/units'));
    const [piece, carton] = units;
    const product = await post('/catalog/products', {
      name: 'مياه 330 مل',
      sku: 'WATER-330',
      baseUnitId: piece.id,
      salePrice: 2.3,
      barcodes: [
        { barcode: '6281000000017' },
        { barcode: '6281000000024', unitId: carton.id },
      ],
      units: [{ unitId: carton.id, factor: 24 }],
    });
    expect(product.status).toBe(201);
    const supplier = await post('/purchasing/suppliers', {
      name: 'مؤسسة التوريد',
    });
    const warehouses = data<{ id: string; type: string }[]>(
      await get('/inventory/warehouses'),
    );
    return {
      pieceId: piece.id,
      cartonId: carton.id,
      productId: data<{ id: string }>(product).id,
      supplierId: data<{ id: string }>(supplier).id,
      warehouseId: warehouses.find((w) => w.type === 'main')!.id,
    };
  };

  const draft = async (
    s: Setup,
    line: object,
    extra: object = {},
  ): Promise<{ id: string }> => {
    const res = await post('/purchasing/invoices', {
      supplierId: s.supplierId,
      warehouseId: s.warehouseId,
      invoiceDate: '2026-10-12',
      lines: [{ productId: s.productId, ...line }],
      ...extra,
    });
    expect(res.status).toBe(201);
    return data(res);
  };
  const buy = async (s: Setup, line: object, extra: object = {}) => {
    const created = await draft(s, line, extra);
    await post(`/purchasing/invoices/${created.id}/post`).expect(200);
    return created;
  };

  beforeAll(async () => {
    filesDir = mkdtempSync(join(tmpdir(), 'erp-purchase-files-'));
    process.env.FILES_DIR = filesDir;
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
    rmSync(filesDir, { recursive: true, force: true });
  });

  it('returns the last price of each item from this supplier only', async () => {
    const s = await setup();
    const items = async () =>
      data<SupplierItems>(
        await get(`/purchasing/suppliers/${s.supplierId}/items`),
      );
    expect(await items()).toEqual({ vatRegistered: true, items: [] });

    await buy(s, { quantity: 10, unitPrice: 1 });
    await buy(
      s,
      { unitId: s.cartonId, quantity: 2, unitPrice: 27.6, discount: 0 },
      { invoiceDate: '2026-10-14', pricesIncludeTax: true },
    );
    // أقدم تاريخاً ولو اعتُمدت بعدها، ومسودة: لا تغيّران آخر سعر
    await buy(s, { quantity: 1, unitPrice: 9 }, { invoiceDate: '2026-10-01' });
    await draft(
      s,
      { quantity: 1, unitPrice: 7 },
      { invoiceDate: '2026-10-20' },
    );

    const result = await items();
    expect(result.items).toHaveLength(1);
    expect(result.items[0]).toMatchObject({
      productId: s.productId,
      unitId: s.cartonId,
      factor: 24,
      unitPrice: 27.6,
      pricesIncludeTax: true,
      netBasePrice: 1, // 27.6 شاملة = 24 قبل الضريبة للكرتونة
      invoiceDate: '2026-10-14',
      timesBought: 3,
    });

    const other = data<{ id: string }>(
      await post('/purchasing/suppliers', { name: 'مورد آخر' }),
    );
    expect(
      data<SupplierItems>(await get(`/purchasing/suppliers/${other.id}/items`))
        .items,
    ).toEqual([]);
  });

  it('flags a duplicate supplier reference while typing, except the open draft', async () => {
    const s = await setup();
    const created = await draft(
      s,
      { quantity: 1, unitPrice: 1 },
      { supplierReference: 'Inv-77' },
    );
    const check = async (query: string) =>
      data<{ reference: string; duplicate: { id: string } | null }>(
        await get(
          `/purchasing/suppliers/${s.supplierId}/reference-check?${query}`,
        ),
      );

    expect(await check('reference=inv-77')).toMatchObject({
      reference: 'inv-77',
      duplicate: { id: created.id, status: 'draft', total: 1.15 },
    });
    expect(
      (await check(`reference=inv-77&excludeId=${created.id}`)).duplicate,
    ).toBeNull();
    expect((await check('reference=inv-78')).duplicate).toBeNull();
  });

  it('resolves pasted codes: barcode with its unit, SKU, and exact name', async () => {
    const s = await setup();
    for (let i = 0; i < 2; i++) {
      await post('/catalog/products', {
        name: 'صنف مكرر',
        baseUnitId: s.pieceId,
        salePrice: 1,
      }).expect(201);
    }

    const res = await post('/purchasing/products/resolve', {
      codes: ['6281000000024', 'water-330', 'مياه 330 مل', 'صنف مكرر', 'x-9'],
    });
    expect(res.status).toBe(200);
    const { matches, products } = data<ResolvedProducts>(res);
    const found = { productId: s.productId, ambiguous: false };
    expect(matches).toEqual([
      { code: '6281000000024', ...found, unitId: s.cartonId },
      { code: 'water-330', ...found, unitId: null },
      { code: 'مياه 330 مل', ...found, unitId: null },
      { code: 'صنف مكرر', productId: null, unitId: null, ambiguous: true },
      { code: 'x-9', productId: null, unitId: null, ambiguous: false },
    ]);
    expect(products).toHaveLength(1);
    expect(products[0]).toMatchObject({
      id: s.productId,
      avgCost: 0,
      taxRate: { rate: 15 },
      units: [{ unitId: s.cartonId, factor: 24 }],
    });
  });

  it('keeps the paper total without blocking, and clears emptied fields', async () => {
    const s = await setup();
    const created = await draft(
      s,
      { quantity: 10, unitPrice: 1 },
      {
        supplierTotal: 12,
        supplierReference: 'A-1',
        note: 'ملاحظة',
        dueDate: '2026-11-01',
      },
    );
    expect(created).toMatchObject({ supplierTotal: 12, total: 11.5 });

    const kept = data(
      await patch(`/purchasing/invoices/${created.id}`, {
        pricesIncludeTax: false,
      }),
    );
    expect(kept).toMatchObject({ supplierReference: 'A-1', supplierTotal: 12 });

    const cleared = await patch(`/purchasing/invoices/${created.id}`, {
      supplierReference: null,
      note: null,
      dueDate: null,
      supplierTotal: null,
    });
    expect(cleared.status).toBe(200);
    expect(data(cleared)).toMatchObject({
      supplierReference: null,
      note: null,
      dueDate: null,
      supplierTotal: null,
    });

    // الفرق مع الورقة لا يمنع الاعتماد
    await patch(`/purchasing/invoices/${created.id}`, {
      supplierTotal: 999,
    }).expect(200);
    await post(`/purchasing/invoices/${created.id}/post`).expect(200);
  });

  it('honours a tax picked for the line, and keeps serials when lines are not sent', async () => {
    const s = await setup();
    const rates = data<{ id: string; rate: number }[]>(
      await get('/catalog/tax-rates'),
    );
    const zero = rates.find((rate) => rate.rate === 0)!;
    const phone = data<{ id: string }>(
      await post('/catalog/products', {
        name: 'جوال',
        baseUnitId: s.pieceId,
        salePrice: 100,
        tracksSerials: true,
      }),
    );
    const created = await draft(
      { ...s, productId: phone.id },
      {
        quantity: 1,
        unitPrice: 50,
        taxRateId: zero.id,
        serials: ['IMEI-1'],
      },
    );
    expect(created).toMatchObject({ total: 50, taxTotal: 0 });

    const updated = data<{ total: number; lines: { serials: string[] }[] }>(
      await patch(`/purchasing/invoices/${created.id}`, { note: 'x' }),
    );
    expect(updated.total).toBe(50);
    expect(updated.lines[0].serials).toEqual(['IMEI1']);
  });

  it('attaches the paper invoice, also after posting, and guards other tenants files', async () => {
    const s = await setup();
    const first = await upload();
    const created = await draft(
      s,
      { quantity: 1, unitPrice: 1 },
      { attachmentFileIds: [first.id] },
    );
    interface WithFiles {
      attachments: FileView[];
      lines: unknown[];
    }
    const read = async () =>
      data<WithFiles>(await get(`/purchasing/invoices/${created.id}`));
    expect((await read()).attachments).toMatchObject([
      { id: first.id, name: 'فاتورة.png' },
    ]);
    expect((await read()).attachments[0].url).toContain('sig=');

    // تعديل لا يذكر المرفقات يبقيها
    await patch(`/purchasing/invoices/${created.id}`, { note: 'x' });
    expect((await read()).attachments).toHaveLength(1);

    await post(`/purchasing/invoices/${created.id}/post`).expect(200);
    const second = await upload();
    await patch(`/purchasing/invoices/${created.id}/attachments`, {
      attachmentFileIds: [first.id, second.id],
    }).expect(200);
    expect((await read()).attachments).toHaveLength(2);
    expect((await read()).lines).toHaveLength(1);

    // المرتبط لا يُحذف بالتنظيف، والمزال يُحذف
    const cleanup = app.get(FilesCleanupService);
    const later = new Date(Date.now() + 60_000);
    expect(await cleanup.removeOrphans(later)).toBe(0);
    await patch(`/purchasing/invoices/${created.id}/attachments`, {
      attachmentFileIds: [second.id],
    }).expect(200);
    expect(await cleanup.removeOrphans(later)).toBe(1);

    const other = await createTenantFixture(dataSource, { features: FEATURES });
    const foreign = await upload(other.adminToken);
    await patch(`/purchasing/invoices/${created.id}/attachments`, {
      attachmentFileIds: [foreign.id],
    }).expect(400);
    await patch(
      `/purchasing/invoices/${created.id}/attachments`,
      { attachmentFileIds: [] },
      other.adminToken,
    ).expect(404);
  });

  it('reviews sale prices after a cost increase', async () => {
    const s = await setup();
    const review = async (id: string) =>
      data<PriceReviewItem[]>(
        await get(`/purchasing/invoices/${id}/price-review`),
      );

    const first = await buy(s, { quantity: 10, unitPrice: 1 });
    // أول شراء والسعر (2 قبل الضريبة) يغطي التكلفة: لا شيء يُراجع
    expect(await review(first.id)).toEqual([]);

    const open = await draft(s, { quantity: 10, unitPrice: 1.5 });
    await get(`/purchasing/invoices/${open.id}/price-review`).expect(400);
    await post(`/purchasing/invoices/${open.id}/post`).expect(200);
    expect(await review(open.id)).toMatchObject([
      {
        productId: s.productId,
        salePrice: 2.3,
        previousCost: 1,
        newCost: 1.5,
        changePercent: 50,
        belowCost: false,
        suggestedPrice: 3.45,
      },
    ]);

    const loss = await buy(
      s,
      { unitId: s.cartonId, quantity: 1, unitPrice: 60 },
      { invoiceDate: '2026-10-15' },
    );
    expect(await review(loss.id)).toMatchObject([
      { previousCost: 1.5, newCost: 2.5, belowCost: true },
    ]);

    // نزلت التكلفة: لا مراجعة
    const cheap = await buy(
      s,
      { quantity: 1, unitPrice: 1.2 },
      { invoiceDate: '2026-10-16' },
    );
    expect(await review(cheap.id)).toEqual([]);
  });

  it('checks permissions and tenant isolation', async () => {
    const s = await setup();
    const invoice = await buy(s, { quantity: 1, unitPrice: 1 });
    const viewer = await tenant.tokenWith(['view_purchases']);
    const stranger = await tenant.tokenWith(['view_products']);
    const other = await createTenantFixture(dataSource, { features: FEATURES });

    const items = `/purchasing/suppliers/${s.supplierId}/items`;
    await get(items, viewer).expect(200);
    await get(items, stranger).expect(403);
    await get(items, other.adminToken).expect(404);
    await get(
      `/purchasing/invoices/${invoice.id}/price-review`,
      other.adminToken,
    ).expect(404);
    await post('/purchasing/products/resolve', { codes: ['x'] }, viewer).expect(
      403,
    );
    expect(
      data<ResolvedProducts>(
        await post(
          '/purchasing/products/resolve',
          { codes: ['WATER-330'], productIds: [s.productId] },
          other.adminToken,
        ),
      ).products,
    ).toEqual([]);
    expect(
      data<{ duplicate: unknown }>(
        await get(
          `/purchasing/suppliers/${s.supplierId}/reference-check?reference=x`,
          other.adminToken,
        ),
      ).duplicate,
    ).toBeNull();
  });
});
