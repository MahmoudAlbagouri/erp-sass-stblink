import { INestApplication, ValidationPipe } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { randomUUID } from 'crypto';
import { existsSync, readFileSync } from 'fs';
import { resolve } from 'path';
import request from 'supertest';
import { App } from 'supertest/types';
import { DataSource } from 'typeorm';
import { AppModule } from '../src/app.module';
import { createTenantFixture, TenantFixture } from './utils/fixtures';
import { truncateAllTables } from './utils/test-database';

/**
 * عقد تطبيق الكاشير (Flutter): العمليات كما يولّدها التطبيق نفسه في وردية
 * كاملة بلا إنترنت (`wire_contract_test.dart` في stb_pos يكتبها) تُرفع هنا
 * كما هي، والسيرفر يقبلها كلها ويحفظ الفواتير بأرقامها ومبالغها.
 */
const DUMP = resolve(
  __dirname,
  '../../../mobile-developer/stb_pos/build/pos_contract_ops.json',
);
const PRODUCT = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const CASHIER = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';
/** صنف "رسوم التوصيل" وطاولة المطبخ: يحل محلهما ما في هذه القاعدة */
const FEE = 'ffffffff-ffff-4fff-8fff-ffffffffffff';
const TABLE = 'dddddddd-dddd-4ddd-8ddd-dddddddddddd';
/** مورد يسدده الكاشير من الدرج */
const SUPPLIER = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';

(existsSync(DUMP) ? describe : describe.skip)(
  'Flutter POS wire contract (e2e)',
  () => {
    let app: INestApplication<App>;
    let dataSource: DataSource;
    let tenant: TenantFixture;

    const api = () => request(app.getHttpServer());
    const auth = { Authorization: '' };
    const data = <T>(res: request.Response): T =>
      (res.body as { data: T }).data;
    const get = (path: string) => api().get(path).set(auth);
    const post = (path: string, body: object = {}) =>
      api().post(path).set(auth).send(body);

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
      await truncateAllTables(dataSource);
      tenant = await createTenantFixture(dataSource, {
        features: [
          'products_module',
          'inventory_module',
          'sales_module',
          'pos_module',
          'delivery_module',
          'restaurant_module',
          'purchasing_module',
        ],
      });
      auth.Authorization = `Bearer ${tenant.adminToken}`;
    });

    afterAll(async () => {
      await app?.close();
    });

    it('accepts every operation the app queued, in order', async () => {
      const units = data<{ id: string }[]>(await get('/catalog/units'));
      const rates = data<{ id: string; rate: number }[]>(
        await get('/catalog/tax-rates'),
      );
      const vat = rates.find((rate) => Number(rate.rate) === 15);
      const productId = data<{ id: string }>(
        await post('/catalog/products', {
          name: 'ماء',
          baseUnitId: units[0].id,
          salePrice: 2.5,
          ...(vat ? { taxRateId: vat.id } : {}),
        }),
      ).id;
      const warehouseId = data<{ id: string; type: string }[]>(
        await get('/inventory/warehouses'),
      ).find((w) => w.type === 'main')!.id;
      await post('/inventory/adjustments', {
        warehouseId,
        type: 'opening',
        lines: [{ productId, quantity: 50, unitCost: 1 }],
      });
      const deviceId = data<{ id: string }>(
        await post('/pos/devices', {
          name: 'كاشير 1',
          code: 'POS1',
          warehouseId,
        }),
      ).id;
      const cashierId = data<{ id: string }>(
        await post('/pos/cashiers', {
          name: 'سارة',
          pin: '1234',
          canReturn: true,
          isSupervisor: true,
        }),
      ).id;
      const installationId = randomUUID();
      const deviceKey = data<{ deviceKey: string }>(
        await post(`/pos/devices/${deviceId}/bind`, { installationId }),
      ).deviceKey;

      const headers = {
        'x-pos-device': deviceId,
        'x-pos-key': deviceKey,
        'x-pos-installation': installationId,
      };
      // صنف رسوم التوصيل يُنشأ مع أول تنزيل للجهاز
      const feeProductId = data<{ delivery: { feeProductId: string } }>(
        await api().get('/pos/device/bootstrap').set(headers),
      ).delivery.feeProductId;
      const tableId = data<{ id: string }>(
        await post('/pos/restaurant/tables', { name: 'T1', seats: 4 }),
      ).id;
      const supplierId = data<{ id: string }>(
        await post('/purchasing/suppliers', { name: 'مؤسسة التوريد' }),
      ).id;

      const dump = JSON.parse(
        readFileSync(DUMP, 'utf8')
          .split(PRODUCT)
          .join(productId)
          .split(CASHIER)
          .join(cashierId)
          .split(FEE)
          .join(feeProductId)
          .split(TABLE)
          .join(tableId)
          .split(SUPPLIER)
          .join(supplierId),
      ) as {
        operations: { id: string; type: string; payload: object }[];
        expect: Record<
          'cash' | 'credit' | 'delivery' | 'dineIn',
          { number: string; total: string }
        >;
        quote: string;
        /** غائب في ملف من نسخة تطبيق أقدم */
        payments?: Record<
          'receipt' | 'supplier',
          { number: string; amount: string }
        >;
      };
      const synced = await api()
        .post('/pos/device/sync')
        .set(headers)
        .send({ operations: dump.operations });
      expect(synced.status).toBe(200);
      const results = data<{
        results: { id: string; status: string; message?: string }[];
      }>(synced).results;
      // إغلاق الطاولة يسلّم الجاهز فقط: بونات لم تجهز بعد = "duplicate" (مقبول)
      expect(
        results.filter(
          (r) =>
            r.status !== 'ok' &&
            !(r.status === 'duplicate' && r.id.startsWith('kitchen-close-')),
        ),
      ).toEqual([]);
      expect(results).toHaveLength(dump.operations.length);

      for (const sale of Object.values(dump.expect)) {
        const invoice = await api()
          .get(`/pos/device/invoices/${sale.number}`)
          .set(headers);
        expect(invoice.status).toBe(200);
        expect(Number(data<{ total: number }>(invoice).total)).toBe(
          Number(sale.total),
        );
      }

      // فاتورة الصالة: سياق الطلب (طاولة وضيوف ووقت الفتح) والإضافة على السطر
      if (dump.expect.dineIn) {
        const [dine] = await dataSource.query<
          {
            id: string;
            orderType: string;
            tableId: string;
            guestCount: number;
            orderOpenedAt: Date | null;
          }[]
        >(
          `SELECT id, "orderType", "tableId", "guestCount", "orderOpenedAt"
             FROM sales_invoices WHERE "tenantId" = $1 AND number = $2`,
          [tenant.tenantId, dump.expect.dineIn.number],
        );
        expect(dine).toMatchObject({
          orderType: 'dine_in',
          tableId,
          guestCount: 3,
        });
        expect(dine.orderOpenedAt).not.toBeNull();
        const [dineLine] = await dataSource.query<
          { modifiers: { name: string; priceDelta: number }[] }[]
        >(`SELECT modifiers FROM sales_invoice_lines WHERE "invoiceId" = $1`, [
          dine.id,
        ]);
        expect(dineLine.modifiers).toEqual([
          expect.objectContaining({ name: 'ثلج', priceDelta: 0.5 }),
        ]);
      }

      // عرض السعر وصل وتحوّل لفاتورة التوصيل، ولها أوردر توصيل
      const quote = await api()
        .get(`/pos/device/quotes/${dump.quote}`)
        .set(headers);
      expect(quote.status).toBe(200);
      expect(
        data<{ status: string; convertedInvoiceNumber: string }>(quote),
      ).toMatchObject({
        status: 'converted',
        convertedInvoiceNumber: dump.expect.delivery.number,
      });
      const orders = await get('/delivery/orders');
      expect(orders.status).toBe(200);
      expect(JSON.stringify(orders.body)).toContain('حي النخيل، شارع 5');

      // المرتجع: سببه من القائمة، والسطر التالف يُشطب (تسوية تالفة)
      const returnOp = dump.operations.find((op) => op.type === 'return');
      if (
        returnOp &&
        (returnOp.payload as { reasonCode?: string }).reasonCode
      ) {
        // الأول (التالف) — والتطبيق قد يرفع بعده مرتجعاً جزئياً بأرقام
        const [ret] = await dataSource.query<
          { id: string; reasonCode: string | null }[]
        >(
          `SELECT id, "reasonCode" FROM sales_returns
            WHERE "tenantId" = $1 AND "reasonCode" = 'defective'`,
          [tenant.tenantId],
        );
        expect(ret?.reasonCode).toBe('defective');
        const lines = await dataSource.query<{ condition: string }[]>(
          `SELECT "condition" FROM sales_return_lines WHERE "returnId" = $1`,
          [ret.id],
        );
        expect(lines.map((l) => l.condition)).toEqual(['damaged']);
        const [damage] = await dataSource.query<{ reason: string }[]>(
          `SELECT "reason" FROM stock_movements
            WHERE "tenantId" = $1 AND "type" = 'adjustment'`,
          [tenant.tenantId],
        );
        expect(damage?.reason).toBe('damage');
      }

      // مرتجع بأرقام القطع (IMEI): قُبل، والرقم على صنف لا يتتبع أرقامه يُمحى
      const withSerials = dump.operations.find(
        (op) =>
          op.type === 'return' &&
          (op.payload as { lines: { serials?: string[] }[] }).lines.some(
            (l) => l.serials?.length,
          ),
      );
      if (withSerials) {
        const lines = await dataSource.query<{ serials: string[] | null }[]>(
          `SELECT l."serials" FROM sales_return_lines l
             JOIN sales_returns r ON r."id" = l."returnId"
            WHERE r."uuid" = $1`,
          [(withSerials.payload as { uuid: string }).uuid],
        );
        expect(lines).toEqual([{ serials: null }]);
      }

      // القبض من العميل والسداد للمورد على الدرج: برقم الجهاز وعلى الوردية
      if (dump.payments) {
        const [receipt] = await dataSource.query<
          { amount: string; customerId: string | null; shiftId: string }[]
        >(
          `SELECT amount, "customerId", "shiftId" FROM customer_payments
            WHERE "tenantId" = $1 AND number = $2`,
          [tenant.tenantId, dump.payments.receipt.number],
        );
        expect(Number(receipt.amount)).toBe(
          Number(dump.payments.receipt.amount),
        );
        expect(receipt.customerId).not.toBeNull();
        expect(receipt.shiftId).not.toBeNull();
        const [paid] = await dataSource.query<
          { amount: string; supplierId: string; shiftId: string }[]
        >(
          `SELECT amount, "supplierId", "shiftId" FROM supplier_payments
            WHERE "tenantId" = $1 AND number = $2`,
          [tenant.tenantId, dump.payments.supplier.number],
        );
        expect(paid).toMatchObject({ supplierId, shiftId: receipt.shiftId });
        expect(Number(paid.amount)).toBe(Number(dump.payments.supplier.amount));
      }

      // الرفع مرة ثانية (انقطاع بعد الإرسال) لا يكرر شيئاً
      const again = await api()
        .post('/pos/device/sync')
        .set(headers)
        .send({ operations: dump.operations });
      const repeated = data<{ results: { status: string }[] }>(again).results;
      expect(
        repeated.every((r) => r.status === 'duplicate' || r.status === 'ok'),
      ).toBe(true);
    });
  },
);
