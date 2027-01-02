import { INestApplication, ValidationPipe } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import { App } from 'supertest/types';
import { DataSource } from 'typeorm';
import { AppModule } from '../src/app.module';
import { CountriesService } from '../src/modules/countries/countries.service';
import {
  createTenantFixture,
  systemOwnerToken,
  TenantFixture,
} from './utils/fixtures';
import { truncateAllTables } from './utils/test-database';

/**
 * ملف الدولة: كل شركة تأخذ رقمها الضريبي وفاتورتها وعطلتها وربطها من دولتها،
 * ومالك النظام يتحكم في ذلك من لوحته.
 */
describe('Countries (e2e)', () => {
  let app: INestApplication<App>;
  let dataSource: DataSource;
  let tenant: TenantFixture;
  let owner: string;

  const api = () => request(app.getHttpServer());
  const data = <T>(res: request.Response): T => (res.body as { data: T }).data;
  const bearer = (token: string) => `Bearer ${token}`;
  const get = (path: string, token = tenant.adminToken) =>
    api().get(path).set('Authorization', bearer(token));
  const post = (path: string, body: object, token = tenant.adminToken) =>
    api().post(path).set('Authorization', bearer(token)).send(body);
  const patch = (path: string, body: object, token = tenant.adminToken) =>
    api().patch(path).set('Authorization', bearer(token)).send(body);

  const live = async (country: string, currency: string) => {
    await dataSource.query(
      `UPDATE tenants SET "country" = $2, "currency" = $3 WHERE "id" = $1`,
      [tenant.tenantId, country, currency],
    );
  };
  const product = async () => {
    const units = data<{ id: string }[]>(await get('/catalog/units'));
    return data<{ id: string; taxRateId: string }>(
      await post('/catalog/products', {
        name: 'قهوة',
        baseUnitId: units[0].id,
        salePrice: 100,
      }),
    );
  };
  /** فاتورة صادرة مدفوعة بالكامل */
  const issued = async () => {
    const { id: productId } = await product();
    const warehouseId = data<{ id: string; type: string }[]>(
      await get('/inventory/warehouses'),
    ).find((w) => w.type === 'main')!.id;
    await post('/inventory/adjustments', {
      warehouseId,
      type: 'opening',
      lines: [{ productId, quantity: 50, unitCost: 1 }],
    });
    const draft = data<{ id: string; total: number }>(
      await post('/sales/invoices', {
        warehouseId,
        invoiceDate: '2026-12-20',
        lines: [{ productId, quantity: 1, unitPrice: 100 }],
      }),
    );
    const res = await post(`/sales/invoices/${draft.id}/issue`, {
      payments: [{ method: 'cash', amount: draft.total }],
    });
    expect(res.status).toBe(200);
    return data<{ qrCode: string | null }>(res);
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
    // التعديلات محفوظة في ذاكرة العملية: تُفرَّغ مع القاعدة
    await app.get(CountriesService).reload();
    tenant = await createTenantFixture(dataSource, {
      features: [
        'products_module',
        'inventory_module',
        'sales_module',
        'purchasing_module',
      ],
    });
    owner = await systemOwnerToken(dataSource);
    await live('EG', 'EGP');
  });

  afterAll(async () => {
    await app?.close();
  });

  describe('owner control', () => {
    it('is closed to companies and lists every country to the owner', async () => {
      expect((await get('/countries')).status).toBe(403);
      expect((await patch('/countries/EG', { isOpen: false })).status).toBe(
        403,
      );
      expect((await get('/countries/EG/vat-preview')).status).toBe(403);
      expect(
        (await post('/countries/EG/apply-vat', { fromRate: 5 })).status,
      ).toBe(403);

      const rows = data<
        { code: string; tenants: number; support: { eInvoicing: unknown } }[]
      >(await get('/countries', owner));
      expect(rows.find((r) => r.code === 'EG')?.tenants).toBe(1);
      expect(
        rows.filter((r) => r.support.eInvoicing).map((r) => r.code),
      ).toEqual(['SA']);
    });

    it('closes a country to new companies and leaves existing ones working', async () => {
      const closed = await patch('/countries/EG', { isOpen: false }, owner);
      expect(closed.status).toBe(200);
      const open = data<{ code: string }[]>(await api().get('/countries/open'));
      expect(open.map((c) => c.code)).not.toContain('EG');
      const register = await api().post('/auth/register').send({
        companyName: 'شركة جديدة',
        country: 'EG',
        username: 'مدير',
        email: 'new@example.com',
        password: 'secret-123',
      });
      expect(register.status).toBe(400);
      expect((await get('/auth/me')).status).toBe(200);
    });

    it('edits the tax number rule, and null restores the original', async () => {
      const rule = {
        label: 'رقم التسجيل',
        minLength: 5,
        maxLength: 6,
        digitsOnly: true,
        hint: '5 أو 6 أرقام',
      };
      const changed = await patch('/countries/EG', { taxNumber: rule }, owner);
      expect(data(changed)).toMatchObject({
        customized: ['taxNumber'],
        current: { taxNumber: rule },
      });
      expect(
        (await post('/sales/customers', { name: 'أ', taxNumber: '12345' }))
          .status,
      ).toBe(201);
      const restored = await patch('/countries/EG', { taxNumber: null }, owner);
      expect(data(restored)).toMatchObject({
        customized: [],
        current: { taxNumber: { minLength: 9 } },
      });
    });

    it('refuses impossible settings', async () => {
      const wrong: object[] = [
        { vatRates: [{ from: '2026-02-31', rate: 14 }] },
        {
          vatRates: [
            { from: '2026-01-01', rate: 14 },
            { from: '2026-01-01', rate: 15 },
          ],
        },
        { weeklyOffDays: [7] },
        { weeklyOffDays: [] },
        {
          taxNumber: {
            label: 'أ',
            minLength: 9,
            maxLength: 5,
            digitsOnly: true,
            hint: '',
          },
        },
      ];
      for (const body of wrong) {
        expect((await patch('/countries/EG', body, owner)).status).toBe(400);
      }
      expect((await patch('/countries/XX', {}, owner)).status).toBe(404);
    });
  });

  describe('company behaviour', () => {
    it('sends each company its own tax view', async () => {
      interface Me {
        locale: {
          tax: {
            eInvoicing: string | null;
            taxNumber: { minLength: number };
          };
        };
      }
      const egypt = data<Me>(await get('/auth/me')).locale.tax;
      expect(egypt).toMatchObject({
        eInvoicing: null,
        taxNumber: { minLength: 9, maxLength: 9 },
      });
      await live('SA', 'SAR');
      const saudi = data<Me>(await get('/auth/me')).locale.tax;
      expect(saudi).toMatchObject({
        eInvoicing: 'zatca',
        taxNumber: { minLength: 15, maxLength: 15 },
      });
    });

    it('checks the tax number by the company country', async () => {
      const add = async (path: string, taxNumber: string) =>
        (await post(path, { name: `طرف ${taxNumber}`, taxNumber })).status;
      expect(await add('/sales/customers', '123456789')).toBe(201);
      expect(await add('/purchasing/suppliers', '123456789')).toBe(201);
      expect(await add('/sales/customers', '300000000000003')).toBe(400);
      expect(
        (await patch('/sales/settings', { taxNumber: '123-456-789' })).status,
      ).toBe(200);

      await live('SA', 'SAR');
      expect(await add('/sales/customers', '123456789')).toBe(400);
      expect(await add('/sales/customers', '300000000000003')).toBe(201);
    });

    it('keeps an old number that no longer fits when it is not touched', async () => {
      const { id } = data<{ id: string }>(
        await post('/sales/customers', {
          name: 'قديم',
          taxNumber: '123456789',
        }),
      );
      await dataSource.query(
        `UPDATE customers SET "taxNumber" = '12' WHERE "id" = $1`,
        [id],
      );
      expect(
        (
          await patch(`/sales/customers/${id}`, {
            name: 'اسم جديد',
            taxNumber: '12',
          })
        ).status,
      ).toBe(200);
      expect(
        (await patch(`/sales/customers/${id}`, { taxNumber: '13' })).status,
      ).toBe(400);
    });

    it('prints the Saudi QR on Saudi invoices only', async () => {
      await patch('/sales/settings', {
        sellerName: 'شركة',
        taxNumber: '123456789',
        vatRegistered: true,
      });
      expect((await issued()).qrCode).toBeNull();
    });

    it('refuses the ZATCA connection when the owner closed it', async () => {
      await live('SA', 'SAR');
      await patch('/countries/SA', { eInvoicingOpen: false }, owner);
      expect(data(await get('/zatca'))).toMatchObject({ open: false });
      const res = await post('/zatca/connect', {
        environment: 'simulation',
        otp: '123456',
      });
      expect(res.status).toBeGreaterThanOrEqual(400);
    });
  });

  describe('changing the company country', () => {
    const move = (country: string) =>
      patch(`/tenants/${tenant.tenantId}`, { country }, owner);

    it('moves a company with no money and brings its tax along', async () => {
      const { id } = await product();
      const preview = data<{ blockers: unknown[]; review: unknown[] }>(
        await get(`/tenants/${tenant.tenantId}/country-change/SA`, owner),
      );
      expect(preview.blockers).toEqual([]);
      expect(preview.review).toHaveLength(1);

      expect((await move('SA')).status).toBe(200);
      const [row] = await dataSource.query<
        { country: string; currency: string; rate: string }[]
      >(
        `SELECT t."country", t."currency", r."rate" FROM products p
           JOIN tenants t ON t."id" = p."tenantId"
           JOIN tax_rates r ON r."id" = p."taxRateId" WHERE p."id" = $1`,
        [id],
      );
      expect(row).toMatchObject({ country: 'SA', currency: 'SAR' });
      expect(Number(row.rate)).toBe(15);
    });

    it('refuses once money was recorded, and the company cannot ask', async () => {
      await issued();
      expect(
        (await get(`/tenants/${tenant.tenantId}/country-change/SA`)).status,
      ).toBe(403);
      const res = await move('SA');
      expect(res.status).toBe(409);
      const [row] = await dataSource.query<{ country: string }[]>(
        `SELECT "country" FROM tenants WHERE "id" = $1`,
        [tenant.tenantId],
      );
      expect(row.country).toBe('EG');
    });
  });

  it('applies a new VAT rate to existing companies and tells them', async () => {
    const { id } = await product();
    await patch(
      '/countries/EG',
      {
        vatRates: [
          { from: '2017-07-01', rate: 14 },
          { from: '2026-12-01', rate: 16 },
          { from: '2099-01-01', rate: 20 },
        ],
      },
      owner,
    );
    const preview = data<
      { fromRate: number; toRate: number; companies: { id: string }[] }[]
    >(await get('/countries/EG/vat-preview', owner));
    expect(preview).toHaveLength(1);
    expect(preview[0]).toMatchObject({ fromRate: 14, toRate: 16 });
    expect(preview[0].companies[0].id).toBe(tenant.tenantId);

    const [before] = await dataSource.query<{ updatedAt: Date }[]>(
      `SELECT "updatedAt" FROM products WHERE "id" = $1`,
      [id],
    );
    const applied = await post(
      '/countries/EG/apply-vat',
      { fromRate: 14 },
      owner,
    );
    expect(data(applied)).toEqual({ companies: 1, toRate: 16 });
    const [after] = await dataSource.query<{ updatedAt: Date; rate: string }[]>(
      `SELECT p."updatedAt", r."rate" FROM products p
         JOIN tax_rates r ON r."id" = p."taxRateId" WHERE p."id" = $1`,
      [id],
    );
    expect(Number(after.rate)).toBe(16);
    // الكاشير يسحب المتغيّر فقط: بلا هذا لا تصله النسبة
    expect(after.updatedAt.getTime()).toBeGreaterThan(
      before.updatedAt.getTime(),
    );
    expect(data(await get('/countries/EG/vat-preview', owner))).toEqual([]);
    expect(
      (await post('/countries/EG/apply-vat', { fromRate: 14 }, owner)).status,
    ).toBe(400);
  });

  it('prices a platform quotation in its own currency and tax', async () => {
    const created = await post(
      '/quotations',
      {
        customerName: 'عميل مصري',
        currency: 'EGP',
        taxRate: 0,
        items: [{ description: 'اشتراك', qty: 2, unitPrice: 1500.5 }],
      },
      owner,
    );
    expect(created.status).toBe(201);
    const body = data<{ grandTotal: string | number }>(created);
    expect(body).toMatchObject({ currency: 'EGP' });
    expect(Number(body.grandTotal)).toBe(3001);
  });
});
