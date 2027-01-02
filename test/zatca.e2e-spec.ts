import { INestApplication, ValidationPipe } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { randomUUID } from 'crypto';
import request from 'supertest';
import { App } from 'supertest/types';
import { DataSource } from 'typeorm';
import { AppModule } from '../src/app.module';
import { ZatcaScanner } from '../src/modules/notifications/scanners/zatca.scanner';
import {
  buildCsr,
  complianceSamples,
  FIRST_PREVIOUS_HASH,
  newPrivateKey,
  publicKeyDer,
  readCertificate,
  settleTax,
  signDocument,
  type Signer,
  type ZatcaLine,
  type ZatcaParty,
} from '../src/modules/zatca/core';
import { ZatcaApiService } from '../src/modules/zatca/zatca-api.service';
import { ZatcaService } from '../src/modules/zatca/zatca.service';
import { FakeZatcaApi } from './utils/fake-zatca';
import { createTenantFixture, TenantFixture } from './utils/fixtures';
import { truncateAllTables } from './utils/test-database';

/**
 * المرحلة الثانية من الفوترة الإلكترونية: ربط الشركة والأجهزة، وتوقيع كل
 * فاتورة ومرتجع وسلسلتها، وإرسالها واعتمادها ورفضها وإعادة إصدارها.
 */
describe('ZATCA integration (e2e)', () => {
  let app: INestApplication<App>;
  let dataSource: DataSource;
  let tenant: TenantFixture;
  const zatca = new FakeZatcaApi();

  const ADDRESS = {
    street: 'طريق الملك فهد',
    buildingNumber: '1234',
    district: 'العليا',
    city: 'الرياض',
    postalCode: '12345',
  };
  const SELLER_VAT = '300000000000003';
  const BUYER_VAT = '311111111111113';

  const api = () => request(app.getHttpServer());
  const auth = (token: string) => ({ Authorization: `Bearer ${token}` });
  const data = <T>(res: request.Response): T => (res.body as { data: T }).data;
  const get = (path: string, token = tenant.adminToken) =>
    api().get(path).set(auth(token));
  const post = (path: string, body: object = {}, token = tenant.adminToken) =>
    api().post(path).set(auth(token)).send(body);
  const patch = (path: string, body: object) =>
    api().patch(path).set(auth(tenant.adminToken)).send(body);

  interface Invoice {
    id: string;
    number: string;
    total: number;
    subtotal: number;
    taxTotal: number;
    qrCode: string | null;
    zatcaStatus: string | null;
    invoiceType: string;
    lines: { id: string }[];
  }
  interface DocumentRow {
    id: string;
    sourceId: string;
    number: string;
    standard: boolean;
    status: string;
    messages: { message: string }[];
    unitName: string;
  }

  let productId: string;
  let warehouseId: string;

  const settings = (extra: object = {}) =>
    patch('/sales/settings', {
      sellerName: 'مؤسسة الأفق',
      taxNumber: SELLER_VAT,
      commercialRegister: '1010101010',
      vatRegistered: true,
      nationalAddress: ADDRESS,
      ...extra,
    });
  const connect = (otp = FakeZatcaApi.GOOD_OTP) =>
    post('/zatca/connect', { environment: 'simulation', otp });
  const customer = async (extra: object = {}) =>
    data<{ id: string }>(
      await post('/sales/customers', {
        name: 'شركة النور',
        taxNumber: BUYER_VAT,
        nationalAddress: ADDRESS,
        ...extra,
      }),
    ).id;
  const draft = async (customerId?: string, lines?: object[]) =>
    data<Invoice>(
      await post('/sales/invoices', {
        customerId,
        warehouseId,
        invoiceDate: '2026-12-20',
        lines: lines ?? [{ productId, quantity: 2, unitPrice: 11.5 }],
      }),
    );
  const issue = (id: string, amount?: number) =>
    post(
      `/sales/invoices/${id}/issue`,
      amount === undefined
        ? { payments: [] }
        : { payments: [{ method: 'cash', amount }] },
    );
  const invoice = async (id: string) =>
    data<Invoice>(await get(`/sales/invoices/${id}`));
  const documents = async (query = '', token = tenant.adminToken) =>
    data<{ data: DocumentRow[] }>(await get(`/zatca/documents${query}`, token))
      .data;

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
  });

  beforeEach(async () => {
    await truncateAllTables(dataSource);
    zatca.reset();
    tenant = await createTenantFixture(dataSource, {
      features: [
        'products_module',
        'inventory_module',
        'sales_module',
        'pos_module',
      ],
    });
    await dataSource.query(
      `UPDATE tenants SET "country" = 'SA', "currency" = 'SAR' WHERE "id" = $1`,
      [tenant.tenantId],
    );
    const units = data<{ id: string }[]>(await get('/catalog/units'));
    productId = data<{ id: string }>(
      await post('/catalog/products', {
        name: 'قهوة عربية',
        baseUnitId: units[0].id,
        salePrice: 11.5,
      }),
    ).id;
    warehouseId = data<{ id: string; type: string }[]>(
      await get('/inventory/warehouses'),
    ).find((w) => w.type === 'main')!.id;
    await post('/inventory/adjustments', {
      warehouseId,
      type: 'opening',
      lines: [{ productId, quantity: 500, unitCost: 1 }],
    });
  });

  afterAll(async () => {
    await app?.close();
  });

  it('lists what is missing and refuses to connect before it is complete', async () => {
    await patch('/sales/settings', {
      sellerName: 'مؤسسة الأفق',
      taxNumber: SELLER_VAT,
      vatRegistered: true,
    });
    const overview = data<{ ready: boolean; missing: string[] }>(
      await get('/zatca'),
    );
    expect(overview.ready).toBe(false);
    expect(overview.missing).toEqual(
      expect.arrayContaining([
        'السجل التجاري',
        'عنوان المنشأة: الشارع',
        'عنوان المنشأة: الرمز البريدي',
      ]),
    );
    expect((await connect()).status).toBe(400);

    await settings();
    const wrong = await connect('000000');
    expect(wrong.status).toBe(400);
    expect(JSON.stringify(wrong.body)).toContain('رمز التفعيل غير صحيح');

    const res = await connect();
    expect(res.status).toBe(200);
    expect(data(res)).toMatchObject({
      ready: true,
      server: { status: 'active', environment: 'simulation' },
    });
    // الأسرار لا تخرج في أي رد
    expect(JSON.stringify(res.body)).not.toMatch(/privateKey|secret|token/i);
    // ستة مستندات اختبار: مبسطة وضريبية، فاتورة ودائن ومدين
    expect(zatca.samples).toHaveLength(6);
  });

  it('leaves unconnected companies exactly as they were', async () => {
    await settings();
    const res = await issue((await draft()).id, 23);
    expect(res.status).toBe(200);
    expect(data<Invoice>(res).qrCode).toEqual(expect.any(String));
    expect(data<Invoice>(res).zatcaStatus ?? null).toBeNull();
    expect(await documents()).toHaveLength(0);
  });

  it('signs, chains and reports simplified invoices and their returns', async () => {
    await settings();
    await connect();
    const first = await draft();
    const issued = await issue(first.id, 23);
    expect(issued.status).toBe(200);
    expect(data(issued)).toMatchObject({
      invoiceType: 'simplified',
      zatcaStatus: 'accepted',
    });
    const second = await draft();
    await issue(second.id, 23);
    const ret = await post('/sales/returns', {
      invoiceId: first.id,
      returnDate: '2026-12-21',
      reason: 'تالف',
      lines: [{ invoiceLineId: first.lines[0].id, quantity: 1 }],
    });
    const returnId = data<{ id: string }>(ret).id;
    const returned = await post(`/sales/returns/${returnId}/issue`, {
      refund: { method: 'cash', amount: 11.5 },
    });
    expect([200, 201]).toContain(returned.status);
    expect(data(returned)).toMatchObject({
      zatcaStatus: 'accepted',
      qrCode: expect.any(String) as string,
    });

    // عدّاد بلا فجوات، وكل مستند يحمل بصمة سابقه
    const sent = zatca.submitted.map((s) => s.document);
    expect(sent.map((d) => d.counter)).toEqual([1, 2, 3]);
    expect(sent[0].previousHash).toBe(FIRST_PREVIOUS_HASH);
    expect(sent[1].previousHash).toBe(sent[0].hash);
    expect(sent[2].previousHash).toBe(sent[1].hash);
    expect(sent[2]).toMatchObject({ typeCode: '381', payable: 11.5 });
    expect(zatca.submitted[0].path).toBe('/invoices/reporting/single');
    expect(zatca.submitted[2].xml).toContain((await invoice(first.id)).number);
    expect((await invoice(first.id)).qrCode).toBe(sent[0].qr);
  });

  it('keeps the chain intact when invoices are issued at the same moment', async () => {
    await settings();
    await connect();
    const drafts = await Promise.all(Array.from({ length: 6 }, () => draft()));
    const results = await Promise.all(drafts.map((d) => issue(d.id, 23)));
    expect(results.map((r) => r.status)).toEqual(Array(6).fill(200));
    const sent = zatca.submitted
      .map((s) => s.document)
      .sort((a, b) => a.counter - b.counter);
    expect(sent.map((d) => d.counter)).toEqual([1, 2, 3, 4, 5, 6]);
    for (let i = 1; i < sent.length; i++) {
      expect(sent[i].previousHash).toBe(sent[i - 1].hash);
    }
  });

  it('clears tax invoices before they carry a QR, and refuses incomplete ones at the office', async () => {
    await settings();
    await connect();
    const incomplete = await customer({
      name: 'بلا عنوان',
      nationalAddress: null,
    });
    const blockedDraft = await draft(incomplete);
    const refused = await issue(blockedDraft.id);
    expect(refused.status).toBe(400);
    expect(JSON.stringify(refused.body)).toContain('عنوان العميل: الشارع');
    expect(await invoice(blockedDraft.id)).toMatchObject({ number: null });

    const ready = await draft(await customer());
    const issued = await issue(ready.id);
    expect(issued.status).toBe(200);
    expect(data(issued)).toMatchObject({
      invoiceType: 'standard',
      zatcaStatus: 'accepted',
      qrCode: Buffer.from('cleared-qr').toString('base64'),
    });
    expect(zatca.submitted[0].path).toBe('/invoices/clearance/single');

    const [row] = await documents();
    const xml = data<{ filename: string; xml: string }>(
      await get(`/zatca/documents/${row.id}/xml`),
    );
    expect(xml.filename).toMatch(new RegExp(`^${SELLER_VAT}_\\d{8}T\\d{6}_`));
    expect(xml.xml).toContain(Buffer.from('cleared-qr').toString('base64'));
  });

  it('hides the QR while ZATCA is unreachable, then clears it later', async () => {
    await settings();
    await connect();
    zatca.replies = [{ status: 0, body: {} }];
    const created = await draft(await customer());
    const issued = await issue(created.id);
    expect(issued.status).toBe(200);
    expect(data(issued)).toMatchObject({
      zatcaStatus: 'pending',
      qrCode: null,
    });

    // موعد المحاولة التالية لم يحن
    await app.get(ZatcaService).processDue();
    expect(await invoice(created.id)).toMatchObject({ zatcaStatus: 'pending' });
    const [row] = await documents('?status=pending');
    expect((await post(`/zatca/documents/${row.id}/retry`)).status).toBe(200);
    expect(await invoice(created.id)).toMatchObject({
      zatcaStatus: 'accepted',
    });
    // الإرسال الثاني لنفس المستند لا يستهلك عدّاداً
    expect(zatca.submitted.map((s) => s.document.counter)).toEqual([1]);
  });

  it('re-issues a rejected document with a new identity after the fix', async () => {
    await settings();
    await connect();
    zatca.replies = [
      {
        status: 400,
        body: {
          validationResults: {
            errorMessages: [{ code: 'BR-KSA-63', message: 'عنوان خاطئ' }],
          },
        },
      },
    ];
    const created = await draft(await customer());
    await issue(created.id);
    expect(await invoice(created.id)).toMatchObject({
      zatcaStatus: 'rejected',
      qrCode: null,
    });
    await app.get(ZatcaScanner).scanTenant(tenant.tenantId);
    const alerts = await dataSource.query<{ type: string }[]>(
      `SELECT "type" FROM notifications WHERE "type" = 'zatca_alerts'`,
    );
    expect(alerts.length).toBeGreaterThan(0);

    const [row] = await documents();
    expect(row.messages[0].message).toBe('عنوان خاطئ');
    await post(`/zatca/documents/${row.id}/retry`);
    const after = await documents();
    expect(after).toHaveLength(1);
    expect(after[0]).toMatchObject({ status: 'accepted', number: row.number });
    expect(after[0].id).not.toBe(row.id);
    // المرفوض يبقى في السلسلة: العدّاد يكمل بعده
    expect(zatca.submitted[0].document.counter).toBe(2);
    expect((await post(`/zatca/documents/${after[0].id}/retry`)).status).toBe(
      400,
    );
  });

  it('settles halalas so the invoice, the XML and the books agree', async () => {
    await settings();
    await connect();
    const created = await draft(
      undefined,
      Array.from({ length: 6 }, () => ({
        productId,
        quantity: 1,
        unitPrice: 1.09,
      })),
    );
    await issue(created.id, created.total);
    const saved = await invoice(created.id);
    expect(saved.zatcaStatus).toBe('accepted');
    expect(saved.taxTotal).toBeCloseTo(
      Math.round(saved.subtotal * 15) / 100,
      2,
    );
    expect(zatca.submitted[0].document.payable).toBe(saved.total);
  });

  it('isolates companies and respects permissions', async () => {
    await settings();
    await connect();
    await issue((await draft()).id, 23);
    const [row] = await documents();
    const other = await createTenantFixture(dataSource, {
      features: ['products_module', 'inventory_module', 'sales_module'],
    });
    expect(await documents('', other.adminToken)).toHaveLength(0);
    expect(
      (await get(`/zatca/documents/${row.id}/xml`, other.adminToken)).status,
    ).toBe(404);
    const viewer = await tenant.tokenWith(['sales:invoices:view']);
    expect((await get('/zatca', viewer)).status).toBe(403);
    expect(
      (
        await post(
          '/zatca/connect',
          { environment: 'simulation', otp: FakeZatcaApi.GOOD_OTP },
          viewer,
        )
      ).status,
    ).toBe(403);
  });

  describe('cashier devices', () => {
    let headers: Record<string, string>;
    let deviceId: string;
    let shiftId: string;
    let key: Uint8Array;
    let signer: Signer;
    let chain: { unitId: string; counter: number; hash: string };
    let seller: ZatcaParty;
    let sequence: number;

    interface State {
      connected: boolean;
      seller: ZatcaParty;
      request: Parameters<typeof buildCsr>[0];
      unit: {
        id: string;
        certificate: string;
        lastCounter: number;
        lastHash: string;
      } | null;
    }

    const bind = async () => {
      const installationId = randomUUID();
      const bound = data<{ deviceKey: string }>(
        await post(`/pos/devices/${deviceId}/bind`, { installationId }),
      );
      headers = {
        'x-pos-device': deviceId,
        'x-pos-key': bound.deviceKey,
        'x-pos-installation': installationId,
      };
    };
    const state = async () =>
      data<State>(await api().get('/pos/device/zatca').set(headers));
    const devicePost = (path: string, body: object) =>
      api().post(`/pos/device${path}`).set(headers).send(body);
    const sync = async (...operations: object[]) =>
      data<{ results: { status: string; message?: string }[] }>(
        await devicePost('/sync', { operations }),
      ).results;

    /** ما يفعله الكاشير: مفتاحه عنده، ويوقّع مستندات الاختبار بنفسه */
    const activate = async () => {
      const before = await state();
      key = newPrivateKey();
      const begun = await devicePost('/zatca/begin', {
        csr: buildCsr(
          {
            ...before.request,
            environment: 'simulation',
            simplifiedOnly: true,
          },
          key,
        ),
        otp: FakeZatcaApi.GOOD_OTP,
      });
      expect(begun.status).toBe(200);
      const trial = data<{ unitId: string; certificate: string }>(begun);
      const trialSigner = {
        privateKey: key,
        publicKey: publicKeyDer(key),
        certificate: readCertificate(trial.certificate),
      };
      const done = await devicePost('/zatca/activate', {
        unitId: trial.unitId,
        samples: complianceSamples(
          before.seller,
          trialSigner,
          randomUUID,
          true,
        ).map(({ uuid, hash, xml }) => ({ uuid, hash, xml })),
      });
      expect(done.status).toBe(200);
      const ready = data<State>(done);
      seller = ready.seller;
      signer = {
        ...trialSigner,
        certificate: readCertificate(ready.unit!.certificate),
      };
      chain = {
        unitId: ready.unit!.id,
        counter: ready.unit!.lastCounter,
        hash: ready.unit!.lastHash,
      };
    };

    const sign = (
      number: string,
      lines: ZatcaLine[],
      issuedAt: string,
      credit?: { reference: string },
    ) => {
      const signed = signDocument(
        {
          kind: credit ? 'credit' : 'invoice',
          standard: false,
          uuid: randomUUID(),
          number,
          issuedAt: new Date(issuedAt),
          counter: ++chain.counter,
          previousHash: chain.hash,
          seller,
          buyer: null,
          pricesIncludeTax: true,
          paymentCode: '10',
          reference: credit?.reference ?? null,
          reason: credit ? 'إرجاع بضاعة' : null,
          lines,
        },
        signer,
      );
      chain.hash = signed.hash;
      return {
        zatca: { unitId: chain.unitId, xml: signed.xml },
        qr: signed.qr,
      };
    };

    const sale = (extra: object = {}, signed = true) => {
      const number = `POS1-${String(++sequence).padStart(6, '0')}`;
      const issuedAt = new Date().toISOString();
      const [line] = settleTax(
        [
          {
            name: 'قهوة عربية',
            quantity: 2,
            taxCategory: 'S',
            taxRate: 15,
            subtotal: 20,
            taxAmount: 3,
            total: 23,
          },
        ],
        true,
      );
      const document = signed ? sign(number, [line], issuedAt) : null;
      const uuid = randomUUID();
      return {
        uuid,
        number,
        qr: document?.qr,
        operation: {
          id: `sale-${uuid}`,
          type: 'sale',
          payload: {
            uuid,
            number,
            issuedAt,
            shiftId,
            pricesIncludeTax: true,
            lines: [
              {
                productId,
                quantity: 2,
                unitPrice: 11.5,
                discount: 0,
                taxRate: 15,
                subtotal: line.subtotal,
                taxAmount: line.taxAmount,
                total: 23,
              },
            ],
            payments: [{ method: 'cash', amount: 23 }],
            ...(document ? { zatca: document.zatca } : {}),
            ...extra,
          },
        },
      };
    };
    const byNumber = async (number: string) => {
      const [row] = await dataSource.query<
        { zatcaStatus: string; qrCode: string | null }[]
      >(
        `SELECT "zatcaStatus", "qrCode" FROM sales_invoices WHERE "number" = $1`,
        [number],
      );
      return row;
    };

    beforeEach(async () => {
      sequence = 0;
      await settings();
      await connect();
      deviceId = data<{ id: string }>(
        await post('/pos/devices', {
          name: 'كاشير 1',
          code: 'POS1',
          warehouseId,
        }),
      ).id;
      await bind();
      shiftId = randomUUID();
      await sync({
        id: `open-${shiftId}`,
        type: 'shift.open',
        payload: {
          id: shiftId,
          openedAt: new Date(Date.now() - 3_600_000).toISOString(),
          openingCash: 0,
        },
      });
      zatca.reset();
    });

    it('keeps what the cashier printed: its own QR, counter and chain', async () => {
      expect((await state()).unit).toBeNull();
      await activate();
      expect(zatca.samples).toHaveLength(3);

      const sales = [sale(), sale()];
      const results = await sync(...sales.map((s) => s.operation));
      expect(results.map((r) => r.status)).toEqual(['ok', 'ok']);
      await app.get(ZatcaService).processDue();
      for (const one of sales) {
        expect(await byNumber(one.number)).toEqual({
          zatcaStatus: 'accepted',
          qrCode: one.qr,
        });
      }
      expect(zatca.submitted.map((s) => s.document.counter).sort()).toEqual([
        1, 2,
      ]);
      expect((await state()).unit).toMatchObject({
        lastCounter: 2,
        lastHash: chain.hash,
      });

      // إعادة رفع نفس العملية: لا مستند ثانٍ
      await sync(sales[0].operation);
      expect(await documents()).toHaveLength(2);

      // مرتجع وقّعه الجهاز برقمه
      const credit = sign(
        'POS1-R000001',
        [
          {
            name: 'قهوة عربية',
            quantity: 1,
            taxCategory: 'S',
            taxRate: 15,
            subtotal: 10,
            taxAmount: 1.5,
            total: 11.5,
          },
        ],
        new Date().toISOString(),
        { reference: sales[0].number },
      );
      const [returned] = await sync({
        id: `return-${randomUUID()}`,
        type: 'return',
        payload: {
          uuid: randomUUID(),
          invoiceNumber: sales[0].number,
          issuedAt: new Date().toISOString(),
          shiftId,
          lines: [{ lineIndex: 0, quantity: 1 }],
          refundMethod: 'cash',
          refundAmount: 11.5,
          zatca: credit.zatca,
        },
      });
      expect(returned.status).toBe('ok');
      await app.get(ZatcaService).processDue();
      expect(zatca.submitted.at(-1)!.document).toMatchObject({
        number: 'POS1-R000001',
        typeCode: '381',
        counter: 3,
      });
    });

    it('never rejects a printed sale: unsigned or damaged ones are signed by the server', async () => {
      await activate();
      const unsigned = sale({}, false);
      const damaged = sale({
        zatca: { unitId: 'not-a-uuid', xml: '<Invoice/>' },
      });
      const wrongAmount = sale();
      const [line] = wrongAmount.operation.payload.lines;
      Object.assign(line, {
        quantity: 1,
        subtotal: 10,
        taxAmount: 1.5,
        total: 11.5,
      });
      wrongAmount.operation.payload.payments = [
        { method: 'cash', amount: 11.5 },
      ];
      const results = await sync(
        unsigned.operation,
        damaged.operation,
        wrongAmount.operation,
      );
      expect(results.map((r) => r.status)).toEqual(['ok', 'ok', 'ok']);
      await app.get(ZatcaService).processDue();
      for (const one of [unsigned, damaged, wrongAmount]) {
        expect((await byNumber(one.number)).zatcaStatus).toBe('accepted');
      }
      const names = (await documents()).map((d) => d.unitName);
      expect(new Set(names).size).toBe(1);
      expect(names[0]).toContain('ERP');
    });

    it('clears a business sale on the server and tells the device', async () => {
      await activate();
      const customerId = await customer();
      const business = sale({ customerId }, false);
      const [result] = await sync(business.operation);
      expect(result.status).toBe('ok');
      const answer = data<{ document: { status: string; qrCode: string } }>(
        await api()
          .get(`/pos/device/zatca/documents/${business.uuid}`)
          .set(headers),
      );
      expect(answer.document).toMatchObject({
        status: 'accepted',
        qrCode: Buffer.from('cleared-qr').toString('base64'),
      });

      // منشأة ينقصها عنوان: البيع مسجّل والمستند موقوف حتى يُستكمل
      const incomplete = await customer({
        name: 'بلا عنوان',
        taxNumber: '322222222222223',
        nationalAddress: null,
      });
      const waiting = sale({ customerId: incomplete }, false);
      expect((await sync(waiting.operation))[0].status).toBe('ok');
      expect((await byNumber(waiting.number)).zatcaStatus).toBe('blocked');
      const overview = data<{ incompleteCustomers: { id: string }[] }>(
        await get('/zatca'),
      );
      expect(overview.incompleteCustomers.map((c) => c.id)).toEqual([
        incomplete,
      ]);
      await patch(`/sales/customers/${incomplete}`, {
        nationalAddress: ADDRESS,
      });
      const [row] = await documents('?status=blocked');
      await post(`/zatca/documents/${row.id}/retry`);
      expect((await byNumber(waiting.number)).zatcaStatus).toBe('accepted');
    });

    it('drops the signing unit when the screen is replaced', async () => {
      await activate();
      await post(`/pos/devices/${deviceId}/unbind`);
      await bind();
      expect((await state()).unit).toBeNull();
      const overview = data<{ devices: { unitId: string | null }[] }>(
        await get('/zatca'),
      );
      expect(overview.devices[0].unitId).toBeNull();
    });
  });
});
