import { INestApplication, ValidationPipe } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { randomUUID } from 'crypto';
import request from 'supertest';
import { App } from 'supertest/types';
import { DataSource } from 'typeorm';
import { AppModule } from '../src/app.module';
import type { PosInvoiceLookup } from '../src/modules/pos/pos.service';
import { createTenantFixture, TenantFixture } from './utils/fixtures';
import { truncateAllTables } from './utils/test-database';

/**
 * مرتجع الكاشير الجزئي بالأرقام التسلسلية: بحث الفاتورة يعطي ما بقي عند
 * العميل، والكاشير يختار ما رجع. بلا أرقام: تعود تلقائياً إن كان المرتجع كل
 * ما بقي (لا لبس)، وإلا تبقى مبيعة. رقم ليس من الفاتورة يُسجَّل للمراجعة،
 * والتالف يُشطب. لا يُرفض مرتجع بسببها.
 */
describe('POS partial returns with serial numbers (e2e)', () => {
  let app: INestApplication<App>;
  let dataSource: DataSource;
  let tenant: TenantFixture;

  let phone: string;
  let plain: string;
  let warehouseId: string;
  let deviceId: string;
  let installationId: string;
  let deviceKey: string;
  let shiftId: string;

  const api = () => request(app.getHttpServer());
  const auth = (token: string) => ({ Authorization: `Bearer ${token}` });
  const data = <T>(res: request.Response): T => (res.body as { data: T }).data;
  const get = (path: string) => api().get(path).set(auth(tenant.adminToken));
  const post = (path: string, body: object = {}) =>
    api().post(path).set(auth(tenant.adminToken)).send(body);

  const asDevice = () => ({
    'x-pos-device': deviceId,
    'x-pos-key': deviceKey,
    'x-pos-installation': installationId,
  });
  const sync = async (...operations: object[]) =>
    data<{ results: { id: string; status: string; message?: string }[] }>(
      await api().post('/pos/device/sync').set(asDevice()).send({ operations }),
    ).results;
  const lookup = async (number: string) => {
    const res = await api()
      .get(`/pos/device/invoices/${number}`)
      .set(asDevice());
    expect(res.status).toBe(200);
    return data<PosInvoiceLookup>(res);
  };

  interface SerialRow {
    id: string;
    serial: string;
    status: string;
    warehouseId: string | null;
  }
  interface SerialDetails extends SerialRow {
    warrantyEndsAt: string | null;
    customerId: string | null;
    events: { event: string; issue: string | null; note: string | null }[];
  }

  const serial = async (code: string): Promise<SerialDetails> => {
    const rows = data<{ data: SerialRow[] }>(
      await get(`/inventory/serials?search=${code}&limit=100`),
    ).data;
    const row = rows.find((r) => r.serial === code);
    expect(row).toBeDefined();
    return data<SerialDetails>(await get(`/inventory/serials/${row!.id}`));
  };

  /** أسطر مرتجع بمعرّفه على الجهاز: الصنف والأرقام المحفوظة عليه */
  const returnLines = (uuid: string) =>
    dataSource.query<{ productId: string; serials: string[] | null }[]>(
      `SELECT l."productId", l."serials"
         FROM sales_return_lines l
         JOIN sales_returns r ON r."id" = l."returnId"
        WHERE r."uuid" = $1 AND r."status" = 'issued'
        ORDER BY l."productId" = $2 DESC`,
      [uuid, phone],
    );

  const refund = (lines: object[], amount: number) => {
    const uuid = randomUUID();
    return {
      uuid,
      op: {
        id: `return-${uuid}`,
        type: 'return',
        payload: {
          uuid,
          invoiceNumber: 'POS1-000001',
          issuedAt: new Date().toISOString(),
          shiftId,
          lines,
          refundMethod: 'cash',
          refundAmount: amount,
        },
      },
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
    tenant = await createTenantFixture(dataSource, {
      features: [
        'products_module',
        'inventory_module',
        'sales_module',
        'pos_module',
      ],
    });

    const units = data<{ id: string }[]>(await get('/catalog/units'));
    const product = async (body: object) => {
      const res = await post('/catalog/products', {
        baseUnitId: units[0].id,
        ...body,
      });
      expect(res.status).toBe(201);
      return data<{ id: string }>(res).id;
    };
    phone = await product({
      name: 'جوال',
      salePrice: 1000,
      tracksSerials: true,
      warrantyMonths: 12,
    });
    plain = await product({ name: 'جراب', salePrice: 50 });
    warehouseId = data<{ id: string; type: string }[]>(
      await get('/inventory/warehouses'),
    ).find((w) => w.type === 'main')!.id;
    expect(
      (
        await post('/inventory/adjustments', {
          warehouseId,
          type: 'opening',
          lines: [
            { productId: phone, quantity: 5, unitCost: 700 },
            { productId: plain, quantity: 10, unitCost: 20 },
          ],
        })
      ).status,
    ).toBe(201);
    expect(
      (
        await post('/inventory/serials', {
          productId: phone,
          warehouseId,
          serials: ['A1', 'A2', 'A3', 'A4', 'A5'],
        })
      ).status,
    ).toBe(201);

    deviceId = data<{ id: string }>(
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
          openingCash: 5000,
        },
      }),
    ).toMatchObject([{ status: 'ok' }]);

    const line = (
      productId: string,
      quantity: number,
      unitPrice: number,
      serials?: string[],
    ) => ({
      productId,
      quantity,
      unitPrice,
      discount: 0,
      taxRate: 0,
      subtotal: quantity * unitPrice,
      taxAmount: 0,
      total: quantity * unitPrice,
      ...(serials ? { serials } : {}),
    });
    expect(
      await sync({
        id: 'sale-1',
        type: 'sale',
        payload: {
          uuid: randomUUID(),
          number: 'POS1-000001',
          issuedAt: new Date().toISOString(),
          shiftId,
          pricesIncludeTax: true,
          lines: [
            line(phone, 3, 1000, ['A1', 'A2', 'A3']),
            line(phone, 1, 1000, ['A4']),
            line(plain, 2, 50),
          ],
          payments: [{ method: 'cash', amount: 4100 }],
        },
      }),
    ).toMatchObject([{ status: 'ok' }]);
  });

  afterAll(async () => {
    await app?.close();
  });

  it('offers what the customer still holds and returns the picked serials', async () => {
    const before = await lookup('pos1-000001');
    expect(before.lines).toMatchObject([
      {
        lineIndex: 0,
        tracksSerials: true,
        returnableSerials: ['A1', 'A2', 'A3'],
      },
      { lineIndex: 1, tracksSerials: true, returnableSerials: ['A4'] },
      { lineIndex: 2, tracksSerials: false, returnableSerials: [] },
    ]);
    const sold = await serial('A2');
    expect(sold).toMatchObject({ status: 'sold' });
    expect(sold.warrantyEndsAt).not.toBeNull();

    // ─── جزئي برقم اختاره الكاشير (بحروف صغيرة كما كُتب) ───
    const picked = refund(
      [{ lineIndex: 0, quantity: 1, serials: ['a2'] }],
      1000,
    );
    expect(await sync(picked.op)).toMatchObject([{ status: 'ok' }]);
    const back = await serial('A2');
    expect(back).toMatchObject({
      status: 'in_stock',
      warehouseId,
      warrantyEndsAt: null,
      customerId: null,
    });
    expect(back.events.at(-1)).toMatchObject({
      event: 'customer_returned',
      issue: null,
      note: null,
    });
    expect((await lookup('POS1-000001')).lines[0]).toMatchObject({
      returnedQuantity: 1,
      returnableSerials: ['A1', 'A3'],
    });

    // ─── بلا أرقام والكمية كل ما بقي من السطر (جهاز قديم): تعود كلها ───
    // وأرقام صنف لا يتتبعها تُمحى عن السطر
    const whole = refund(
      [
        { lineIndex: 1, quantity: 1 },
        { lineIndex: 2, quantity: 1, serials: ['junk'] },
      ],
      1050,
    );
    expect(await sync(whole.op)).toMatchObject([{ status: 'ok' }]);
    const a4 = await serial('A4');
    expect(a4).toMatchObject({ status: 'in_stock', warrantyEndsAt: null });
    expect(a4.events.at(-1)).toMatchObject({
      event: 'customer_returned',
      issue: null,
    });
    expect(a4.events.at(-1)!.note).toContain('تلقائياً');
    expect(await returnLines(whole.uuid)).toEqual([
      { productId: phone, serials: ['A4'] },
      { productId: plain, serials: null },
    ]);

    // ─── بلا أرقام وبقي أكثر مما رجع: لا تخمين — تبقى مبيعة ───
    const unclear = refund([{ lineIndex: 0, quantity: 1 }], 1000);
    expect(await sync(unclear.op)).toMatchObject([{ status: 'ok' }]);
    expect((await serial('A1')).status).toBe('sold');
    expect((await serial('A3')).status).toBe('sold');
    expect(await returnLines(unclear.uuid)).toEqual([
      { productId: phone, serials: null },
    ]);

    // ─── رقم ليس من الفاتورة، والقطعة رجعت تالفة: لا يُرفض، يُشطب ───
    const damaged = refund(
      [{ lineIndex: 0, quantity: 1, serials: ['A5'], condition: 'damaged' }],
      1000,
    );
    expect(await sync(damaged.op)).toMatchObject([{ status: 'ok' }]);
    const a5 = await serial('A5');
    expect(a5.status).toBe('written_off');
    expect(a5.events.slice(-2)).toMatchObject([
      { event: 'customer_returned', issue: 'not_on_invoice' },
      { event: 'written_off' },
    ]);

    // الرصيد: 5 − 4 مبيعة + 4 مرتجعة − 1 تالفة
    const levels = data<{ data: { productId: string; quantity: number }[] }>(
      await get(`/inventory/stock?warehouseId=${warehouseId}&limit=100`),
    ).data;
    const row = levels.find((l) => l.productId === phone);
    expect(Number(row?.quantity)).toBe(4);

    // فاتورة المكتب تعرض نفس ما بقي عند العميل
    const invoice = data<{ data: { id: string; number: string }[] }>(
      await get('/sales/invoices?search=POS1-000001'),
    ).data.find((i) => i.number === 'POS1-000001')!;
    const office = data<{
      lines: { sortOrder: number; returnableSerials?: string[] }[];
    }>(await get(`/sales/invoices/${invoice.id}`));
    expect(
      office.lines.find((l) => l.sortOrder === 0)?.returnableSerials,
    ).toEqual(['A1', 'A3']);
  });
});
