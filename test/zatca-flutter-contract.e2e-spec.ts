import { INestApplication, ValidationPipe } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { randomUUID } from 'crypto';
import { existsSync, readFileSync } from 'fs';
import { resolve } from 'path';
import request from 'supertest';
import { App } from 'supertest/types';
import { DataSource } from 'typeorm';
import { AppModule } from '../src/app.module';
import { ZatcaApiService } from '../src/modules/zatca/zatca-api.service';
import { ZatcaService } from '../src/modules/zatca/zatca.service';
import { FakeZatcaApi } from './utils/fake-zatca';
import { createTenantFixture } from './utils/fixtures';
import { truncateAllTables } from './utils/test-database';

/**
 * عقد توقيع تطبيق الكاشير (Flutter): طلب شهادته ومستندات اختباره وفواتيره
 * وإشعاره كما يولّدها التطبيق نفسه بلا إنترنت (`zatca_test.dart` في stb_pos)
 * تُرفع هنا كما هي: السيرفر يقبل التوقيع ويبلّغ الهيئة بالمستند نفسه.
 */
const DUMP = resolve(
  __dirname,
  '../../../mobile-developer/stb_pos/build/zatca_contract_ops.json',
);
const PRODUCT = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const UNIT = '99999999-9999-4999-8999-999999999999';

interface Dump {
  begin: { otp: string; csr: string };
  samples: object[];
  operations: { id: string; type: string; payload: object }[];
  expect: { number: string; qr: string; total: number }[];
}

(existsSync(DUMP) ? describe : describe.skip)(
  'Flutter ZATCA signing contract (e2e)',
  () => {
    let app: INestApplication<App>;
    let dataSource: DataSource;
    let token: string;
    const zatca = new FakeZatcaApi();

    const api = () => request(app.getHttpServer());
    const data = <T>(res: request.Response): T =>
      (res.body as { data: T }).data;
    const get = (path: string) =>
      api().get(path).set('Authorization', `Bearer ${token}`);
    const send = (method: 'post' | 'patch', path: string, body: object) =>
      api()[method](path).set('Authorization', `Bearer ${token}`).send(body);

    beforeAll(async () => {
      const moduleRef = await Test.createTestingModule({ imports: [AppModule] })
        .overrideProvider(ZatcaApiService)
        .useValue(zatca)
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
      await truncateAllTables(dataSource);
      const tenant = await createTenantFixture(dataSource, {
        features: [
          'products_module',
          'inventory_module',
          'sales_module',
          'pos_module',
        ],
      });
      token = tenant.adminToken;
      await dataSource.query(
        `UPDATE tenants SET "country" = 'SA', "currency" = 'SAR' WHERE "id" = $1`,
        [tenant.tenantId],
      );
    });

    afterAll(async () => {
      await app?.close();
    });

    it('accepts what the app signed and reports it untouched', async () => {
      await send('patch', '/sales/settings', {
        sellerName: 'مؤسسة "الريف" & أبناؤه',
        taxNumber: '300000000000003',
        commercialRegister: '1010010000',
        vatRegistered: true,
        nationalAddress: {
          street: 'طريق الملك فهد',
          buildingNumber: '1234',
          district: 'العليا',
          city: 'الرياض',
          postalCode: '12211',
        },
      });
      const connected = await send('post', '/zatca/connect', {
        environment: 'simulation',
        otp: FakeZatcaApi.GOOD_OTP,
      });
      expect(connected.status).toBe(200);

      const units = data<{ id: string }[]>(await get('/catalog/units'));
      const rates = data<{ id: string; rate: number }[]>(
        await get('/catalog/tax-rates'),
      );
      const productId = data<{ id: string }>(
        await send('post', '/catalog/products', {
          name: 'ماء',
          baseUnitId: units[0].id,
          salePrice: 1.09,
          taxRateId: rates.find((rate) => Number(rate.rate) === 15)!.id,
        }),
      ).id;
      const warehouseId = data<{ id: string; type: string }[]>(
        await get('/inventory/warehouses'),
      ).find((w) => w.type === 'main')!.id;
      await send('post', '/inventory/adjustments', {
        warehouseId,
        type: 'opening',
        lines: [{ productId, quantity: 50, unitCost: 1 }],
      });
      const deviceId = data<{ id: string }>(
        await send('post', '/pos/devices', {
          name: 'كاشير 1',
          code: 'POS1',
          warehouseId,
        }),
      ).id;
      const installationId = randomUUID();
      const headers = {
        'x-pos-device': deviceId,
        'x-pos-key': data<{ deviceKey: string }>(
          await send('post', `/pos/devices/${deviceId}/bind`, {
            installationId,
          }),
        ).deviceKey,
        'x-pos-installation': installationId,
      };
      const device = (path: string, body: object) =>
        api().post(`/pos/device${path}`).set(headers).send(body);

      const text = readFileSync(DUMP, 'utf8').split(PRODUCT).join(productId);
      zatca.reset();
      const begun = await device(
        '/zatca/begin',
        (JSON.parse(text) as Dump).begin,
      );
      expect(begun.status).toBe(200);
      const { unitId } = data<{ unitId: string }>(begun);
      const dump = JSON.parse(text.split(UNIT).join(unitId)) as Dump;

      const active = await device('/zatca/activate', {
        unitId,
        samples: dump.samples,
      });
      expect(active.status).toBe(200);
      // الهيئة تحققت من توقيع كل مستند اختبار بمفتاح الطلب نفسه
      expect(zatca.samples.map((s) => s.typeCode)).toEqual([
        '388',
        '381',
        '383',
      ]);

      const synced = await device('/sync', { operations: dump.operations });
      const { results } = data<{
        results: { id: string; status: string; message?: string }[];
      }>(synced);
      expect(results.filter((r) => r.status !== 'ok')).toEqual([]);

      await app.get(ZatcaService).processDue();
      const sent = zatca.submitted
        .map((s) => s.document)
        .sort((a, b) => a.counter - b.counter);
      // لم يوقّع السيرفر بدلاً من الشاشة: الأرقام والرموز والسلسلة هي المطبوعة
      expect(
        sent.map((d) => ({ number: d.number, qr: d.qr, total: d.payable })),
      ).toEqual(dump.expect);
      expect(sent.map((d) => d.counter)).toEqual([1, 2, 3]);
      const rows = await dataSource.query<{ qrCode: string; total: string }[]>(
        `SELECT "qrCode", "total" FROM sales_invoices ORDER BY "number"`,
      );
      expect(
        rows.map((r) => ({ qr: r.qrCode, total: Number(r.total) })),
      ).toEqual(
        dump.expect.slice(0, 2).map(({ qr, total }) => ({ qr, total })),
      );
    });
  },
);
