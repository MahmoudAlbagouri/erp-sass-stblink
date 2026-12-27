import { INestApplication, ValidationPipe } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import { App } from 'supertest/types';
import { DataSource } from 'typeorm';
import { AppModule } from '../src/app.module';
import { createTenantFixture, TenantFixture } from './utils/fixtures';
import { truncateAllTables } from './utils/test-database';

/**
 * نقل الأرقام التسلسلية في التحويلات (إرسال ← في الطريق، استلام بأرقام أو
 * بلا أرقام، المفقود، الإلغاء) والجرد (ما وُجد، المفقود، ما تحرّك بعد العدّ).
 * لا يُرفض بها مستند: ما يخالف يُكتب issue على الحدث.
 */
describe('Serial numbers in transfers & stocktakes (e2e)', () => {
  let app: INestApplication<App>;
  let dataSource: DataSource;
  let tenant: TenantFixture;

  const FEATURES = ['products_module', 'inventory_module'];

  const api = () => request(app.getHttpServer());
  const auth = (token: string) => ({ Authorization: `Bearer ${token}` });
  const data = <T>(res: request.Response): T => (res.body as { data: T }).data;
  const get = (path: string) => api().get(path).set(auth(tenant.adminToken));
  const post = (path: string, body: object = {}) =>
    api().post(path).set(auth(tenant.adminToken)).send(body);

  interface SerialRow {
    id: string;
    serial: string;
    status: string;
    warehouseId: string | null;
  }
  interface SerialEventRow {
    event: string;
    issue: string | null;
    referenceNumber: string | null;
    warehouseId: string | null;
  }
  interface TransferLine {
    productId: string;
    serials: string[] | null;
    receivedSerials: string[] | null;
  }

  const product = async (name: string, tracksSerials = true) => {
    const units = data<{ id: string }[]>(await get('/catalog/units'));
    const res = await post('/catalog/products', {
      name,
      baseUnitId: units[0].id,
      salePrice: 1000,
      tracksSerials,
    });
    expect(res.status).toBe(201);
    return data<{ id: string }>(res).id;
  };

  const warehouses = async () => {
    const main = data<{ id: string; type: string }[]>(
      await get('/inventory/warehouses'),
    ).find((w) => w.type === 'main')!.id;
    const branch = await post('/inventory/warehouses', { name: 'فرع جدة' });
    expect(branch.status).toBe(201);
    return { main, branch: data<{ id: string }>(branch).id };
  };

  /** رصيد افتتاحي بالكمية، ثم أرقامه مسجّلة في نفس المخزن */
  const stockWith = async (
    productId: string,
    warehouseId: string,
    serials: string[],
  ) => {
    expect(
      (
        await post('/inventory/adjustments', {
          warehouseId,
          type: 'opening',
          lines: [{ productId, quantity: serials.length, unitCost: 700 }],
        })
      ).status,
    ).toBe(201);
    expect(
      (await post('/inventory/serials', { productId, warehouseId, serials }))
        .status,
    ).toBe(201);
  };

  const serial = async (code: string): Promise<SerialRow> => {
    const rows = data<{ data: SerialRow[] }>(
      await get(`/inventory/serials?search=${code}&limit=100`),
    ).data;
    const row = rows.find((r) => r.serial === code);
    expect(row).toBeDefined();
    return row!;
  };

  const events = async (code: string): Promise<SerialEventRow[]> =>
    data<{ events: SerialEventRow[] }>(
      await get(`/inventory/serials/${(await serial(code)).id}`),
    ).events;

  const transfer = async (
    from: string,
    to: string,
    lines: object[],
  ): Promise<string> => {
    const res = await post('/inventory/transfers', {
      fromWarehouseId: from,
      toWarehouseId: to,
      lines,
    });
    expect(res.status).toBe(201);
    return data<{ id: string }>(res).id;
  };

  const linesOf = async (id: string) =>
    data<{ lines: TransferLine[] }>(await get(`/inventory/transfers/${id}`))
      .lines;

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

  it('moves serials through a transfer: in transit, received, not sent, missing', async () => {
    const { main, branch } = await warehouses();
    const phone = await product('هاتف X');
    await stockWith(phone, main, ['A1', 'A2', 'A3', 'A4', 'A5']);

    // A9 غير مسجّل: يُرسل ولا يُرفض (issue للمراجعة)
    const id = await transfer(main, branch, [
      { productId: phone, quantity: 3, serials: ['a1', 'a 2', 'A9', 'A1'] },
    ]);
    expect((await linesOf(id))[0].serials).toEqual(['A1', 'A2', 'A9']);

    expect((await post(`/inventory/transfers/${id}/send`)).status).toBe(200);
    expect(await serial('A1')).toMatchObject({
      status: 'in_transit',
      warehouseId: main,
    });
    expect((await events('A9')).at(-1)).toMatchObject({
      event: 'transfer_sent',
      issue: 'not_received',
      referenceNumber: 'TR-000001',
    });
    // في الطريق: لا يُباع من المرسِل
    const check = data<
      { serial: string; status: string; available: boolean }[]
    >(
      await post('/inventory/serials/check', {
        productId: phone,
        warehouseId: main,
        serials: ['A1'],
      }),
    );
    expect(check).toEqual([
      expect.objectContaining({ status: 'in_transit', available: false }),
    ]);

    // استُلم 2: A1 (مرسَل) وA3 (لم يُرسل — وُجد في الشحنة)
    const received = await post(`/inventory/transfers/${id}/receive`, {
      lines: [
        {
          productId: phone,
          receivedQuantity: 2,
          shortageReason: 'lost',
          serials: ['A1', 'a3'],
        },
      ],
    });
    expect(received.status).toBe(200);
    expect((await linesOf(id))[0].receivedSerials).toEqual(['A1', 'A3']);

    expect(await serial('A1')).toMatchObject({
      status: 'in_stock',
      warehouseId: branch,
    });
    expect((await events('A1')).map((e) => [e.event, e.issue])).toEqual([
      ['registered', null],
      ['transfer_sent', null],
      ['transfer_received', null],
    ]);
    expect(await serial('A3')).toMatchObject({
      status: 'in_stock',
      warehouseId: branch,
    });
    expect((await events('A3')).at(-1)).toMatchObject({
      event: 'transfer_received',
      issue: 'not_sent',
      warehouseId: branch,
    });
    // المرسَل الذي لم يصل: مفقود، وآخر مخزن معروف هو المرسِل
    for (const code of ['A2', 'A9']) {
      expect(await serial(code)).toMatchObject({
        status: 'missing',
        warehouseId: main,
      });
      expect((await events(code)).at(-1)).toMatchObject({
        event: 'transfer_missing',
        referenceNumber: 'TR-000001',
      });
    }
    expect(
      data<{ total: number }>(await get('/inventory/serials?status=missing'))
        .total,
    ).toBe(2);
  });

  it('receives without a serial list, cancels in transit, and accepts serials scanned only on receipt', async () => {
    const { main, branch } = await warehouses();
    const phone = await product('هاتف Y');
    await stockWith(phone, main, ['S1', 'S2', 'S3', 'S4', 'S5', 'S6']);

    // كامل بلا قائمة: كل المرسَل وصل
    const full = await transfer(main, branch, [
      { productId: phone, quantity: 2, serials: ['S1', 'S2'] },
    ]);
    await post(`/inventory/transfers/${full}/send`);
    expect((await post(`/inventory/transfers/${full}/receive`)).status).toBe(
      200,
    );
    expect((await linesOf(full))[0].receivedSerials).toEqual(['S1', 'S2']);
    expect(await serial('S2')).toMatchObject({
      status: 'in_stock',
      warehouseId: branch,
    });
    expect((await events('S2')).at(-1)).toMatchObject({
      event: 'transfer_received',
      issue: null,
    });

    // ناقص بلا قائمة: يدخل كله المستلِم بـ unconfirmed (الجرد يحسم)
    const short = await transfer(main, branch, [
      { productId: phone, quantity: 2, serials: ['S3', 'S4'] },
    ]);
    await post(`/inventory/transfers/${short}/send`);
    expect(
      (
        await post(`/inventory/transfers/${short}/receive`, {
          lines: [
            { productId: phone, receivedQuantity: 1, shortageReason: 'lost' },
          ],
        })
      ).status,
    ).toBe(200);
    expect((await linesOf(short))[0].receivedSerials).toBeNull();
    for (const code of ['S3', 'S4']) {
      expect(await serial(code)).toMatchObject({
        status: 'in_stock',
        warehouseId: branch,
      });
      expect((await events(code)).at(-1)).toMatchObject({
        issue: 'unconfirmed',
      });
    }

    // إلغاء وهو في الطريق: يعود للمرسِل
    const cancelled = await transfer(main, branch, [
      { productId: phone, quantity: 1, serials: ['S5'] },
    ]);
    await post(`/inventory/transfers/${cancelled}/send`);
    expect(await serial('S5')).toMatchObject({ status: 'in_transit' });
    expect(
      (await post(`/inventory/transfers/${cancelled}/cancel`)).status,
    ).toBe(200);
    expect(await serial('S5')).toMatchObject({
      status: 'in_stock',
      warehouseId: main,
    });
    expect((await events('S5')).at(-1)).toMatchObject({
      event: 'transfer_cancelled',
      warehouseId: main,
    });

    // صنف لا يتتبع أرقامه: ما كُتب له يُهمل ولا يُحفظ على التحويل
    const charger = await product('شاحن', false);
    const plain = await transfer(main, branch, [
      { productId: charger, quantity: 1, serials: ['JUNK-1'] },
    ]);
    expect((await linesOf(plain))[0].serials).toBeNull();

    // أُرسل بلا أرقام (شاشة قديمة) وعدّها المستلِم: تنتقل بلا مخالفة
    const old = await transfer(main, branch, [
      { productId: phone, quantity: 1 },
    ]);
    expect((await linesOf(old))[0].serials).toBeNull();
    await post(`/inventory/transfers/${old}/send`);
    expect(await serial('S6')).toMatchObject({
      status: 'in_stock',
      warehouseId: main,
    });
    await post(`/inventory/transfers/${old}/receive`, {
      lines: [{ productId: phone, receivedQuantity: 1, serials: ['S6'] }],
    });
    expect(await serial('S6')).toMatchObject({
      status: 'in_stock',
      warehouseId: branch,
    });
    expect((await events('S6')).at(-1)).toMatchObject({
      event: 'transfer_received',
      issue: null,
    });
  });

  it('reconciles serials on stocktake: found, missing, moved after the count, counted zero', async () => {
    const { main, branch } = await warehouses();
    const phone = await product('هاتف Z');
    const tablet = await product('لوحي');
    await stockWith(phone, main, ['K1', 'K2', 'K3', 'K4']);
    await stockWith(phone, branch, ['K9']);
    await stockWith(tablet, main, ['T1']);

    const stocktakeId = data<{ id: string }>(
      await post('/inventory/stocktakes', { warehouseId: main, lines: [] }),
    ).id;
    // العدّ بعد تسجيل الأرقام كلها؛ ما يُسجَّل بعده "تحرّك بعد العدّ"
    const countedAt = new Date().toISOString();
    const counted = await post(`/inventory/stocktakes/${stocktakeId}/counts`, {
      counts: [
        {
          productId: phone,
          countedQuantity: 3,
          countedAt,
          serials: ['k1', 'K2', 'K9'],
        },
        // عُدّ صفراً: لا رقم منه هنا مهما لم تُكتب أرقام
        { productId: tablet, countedQuantity: 0, countedAt },
      ],
    });
    expect(counted.status).toBe(200);
    expect(
      data<{
        stocktake: { lines: { productId: string; serials: string[] | null }[] };
      }>(counted).stocktake.lines.find((l) => l.productId === phone)?.serials,
    ).toEqual(['K1', 'K2', 'K9']);

    // بعد العدّ: دخل K5 (حالته الآن أصدق من العدّ — لا يُعلَّم مفقوداً)
    await post('/inventory/serials', {
      productId: phone,
      warehouseId: main,
      serials: ['K5'],
    });

    expect(
      (await post(`/inventory/stocktakes/${stocktakeId}/post`)).status,
    ).toBe(200);

    expect(await serial('K1')).toMatchObject({
      status: 'in_stock',
      warehouseId: main,
    });
    expect((await events('K1')).map((e) => e.event)).toEqual(['registered']);
    expect(await serial('K9')).toMatchObject({
      status: 'in_stock',
      warehouseId: main,
    });
    expect((await events('K9')).at(-1)).toMatchObject({
      event: 'stocktake_found',
      issue: 'other_warehouse',
      referenceNumber: 'ST-000001',
    });
    for (const code of ['K3', 'K4', 'T1']) {
      expect(await serial(code)).toMatchObject({
        status: 'missing',
        warehouseId: main,
      });
      expect((await events(code)).at(-1)).toMatchObject({
        event: 'stocktake_missing',
      });
    }
    expect(await serial('K5')).toMatchObject({ status: 'in_stock' });

    // جرد تالٍ يجد K3: يعود للمخزن ومعه أنه كان مفقوداً
    const second = data<{ id: string; lines: { serials: string[] | null }[] }>(
      await post('/inventory/stocktakes', {
        warehouseId: main,
        lines: [
          {
            productId: phone,
            countedQuantity: 5,
            serials: ['K1', 'K2', 'K3', 'K5', 'K9'],
          },
        ],
      }),
    );
    expect(second.lines[0].serials).toEqual(['K1', 'K2', 'K3', 'K5', 'K9']);
    expect((await post(`/inventory/stocktakes/${second.id}/post`)).status).toBe(
      200,
    );
    expect(await serial('K3')).toMatchObject({
      status: 'in_stock',
      warehouseId: main,
    });
    expect((await events('K3')).at(-1)).toMatchObject({
      event: 'stocktake_found',
      issue: 'was_missing',
    });
    expect(await serial('K4')).toMatchObject({ status: 'missing' });
  });
});
