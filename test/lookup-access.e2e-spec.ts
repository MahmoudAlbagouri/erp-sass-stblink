import { INestApplication, ValidationPipe } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import { App } from 'supertest/types';
import { DataSource } from 'typeorm';
import { AppModule } from '../src/app.module';
import { FEATURES } from '../src/common/constants/features';
import { PERMS } from '../src/common/constants/permissions';
import { Branch } from '../src/modules/branches/entities/branch.entity';
import { Contract } from '../src/modules/contracts/entities/contract.entity';
import { Employee } from '../src/modules/employees/entities/employee.entity';
import { Role } from '../src/modules/roles/entities/role.entity';
import {
  createRole,
  createTenantFixture,
  createUserToken,
  TenantFixture,
} from './utils/fixtures';
import { truncateAllTables } from './utils/test-database';

type Row = Record<string, unknown> & { id: string };

/**
 * قوائم الاختيار (common/constants/lookup-access.ts): من يملك إجراءً يقرأ
 * القوائم التي يختار منها دون صلاحية «عرض» موديولها، ولا يصله ما هو حساس.
 */
describe('Lookup access (e2e)', () => {
  let app: INestApplication<App>;
  let dataSource: DataSource;
  let tenant: TenantFixture;
  let sequence = 0;

  const api = () => request(app.getHttpServer());
  const auth = (token: string) => ({ Authorization: `Bearer ${token}` });
  const data = <T>(res: request.Response): T => (res.body as { data: T }).data;
  const get = (path: string, token: string) => api().get(path).set(auth(token));
  const only = (...perms: { name: string }[]) =>
    tenant.tokenWith(perms.map((p) => p.name));

  const hire = async (extra: Partial<Employee> = {}) => {
    sequence += 1;
    return dataSource.getRepository(Employee).save({
      tenantId: tenant.tenantId,
      fullName: `موظف ${sequence}`,
      employeeCode: `LK${sequence}`,
      jobTitle: 'فني',
      phone: '0500000000',
      nationalId: '1234567890',
      nationalityType: 'saudi',
      status: 'active',
      ...extra,
    } as Partial<Employee>);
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
    for (let attempt = 1; ; attempt++) {
      await new Promise((resolve) => setTimeout(resolve, 200 * attempt));
      try {
        await truncateAllTables(dataSource);
        break;
      } catch (error) {
        if (attempt === 5) throw error;
      }
    }
    tenant = await createTenantFixture(dataSource, {
      features: Object.values(FEATURES).map((feature) => feature.name),
    });
  });

  afterAll(async () => {
    await app?.close();
  });

  describe('employees', () => {
    it('lets a custody officer pick an employee and issue, without opening employee files', async () => {
      const employee = await hire();
      const token = await only(PERMS.CUSTODY_MANAGE);

      const [option, ...rest] = data<Row[]>(
        await get('/employees/options', token).expect(200),
      );
      expect(rest).toHaveLength(0);
      // القائمة كاملة: أي حقل جديد يحتاج قراراً هنا
      expect(Object.keys(option).sort()).toEqual([
        'branchId',
        'createdAt',
        'departmentId',
        'departmentName',
        'employeeCode',
        'fullName',
        'id',
        'jobTitle',
        'shiftId',
        'status',
      ]);

      await get('/employees', token).expect(403);
      await get('/employees/filter', token).expect(403);
      await get(`/employees/${employee.id}`, token).expect(403);

      await api()
        .post('/custody')
        .set(auth(token))
        .send({ employeeId: option.id, category: 'laptop', name: 'لابتوب' })
        .expect(201);
      // صفحة العهد تفتح بصلاحية الإدارة وحدها: قائمتها كذلك
      const list = data<Row[]>(await get('/custody', token).expect(200));
      expect(list).toHaveLength(1);
    });

    it('is refused to a user with no action that picks an employee', async () => {
      await hire();
      await get('/employees/options', await only()).expect(403);
      await get('/employees/options', await only(PERMS.SALES_VIEW)).expect(403);
    });

    it('adds nationality and contract end only for the forms that need them', async () => {
      const employee = await hire();
      await dataSource.getRepository(Contract).save({
        tenantId: tenant.tenantId,
        employeeId: employee.id,
        startDate: '2026-01-01',
        endDate: '2026-12-31',
      } as unknown as Partial<Contract>);
      const optionFor = async (perm: { name: string }) =>
        data<Row[]>(
          await get('/employees/options', await only(perm)).expect(200),
        )[0];

      const salary = await optionFor(PERMS.SALARY_CREATE);
      expect(salary.nationalityType).toBe('saudi');
      expect(salary).not.toHaveProperty('contractEndDate');

      const eos = await optionFor(PERMS.EOS_CREATE);
      expect(String(eos.contractEndDate).slice(0, 10)).toBe('2026-12-31');
      expect(eos).not.toHaveProperty('nationalityType');
    });

    it('stays inside the user branches, own team and company', async () => {
      const branch = await dataSource.getRepository(Branch).save({
        tenantId: tenant.tenantId,
        name: 'فرع جدة',
        code: 'JED',
      } as Partial<Branch>);
      const inside = await hire({ branchId: branch.id });
      const outside = await hire();
      const other = await createTenantFixture(dataSource, {
        features: ['employees_module'],
      });
      await hire({ tenantId: other.tenantId });

      const branchToken = await tenant.tokenWith(
        [PERMS.CUSTODY_MANAGE.name],
        [branch.id],
      );
      const ids = async (token: string) =>
        data<Row[]>(await get('/employees/options', token).expect(200))
          .map((row) => row.id)
          .sort();
      expect(await ids(branchToken)).toEqual([inside.id]);
      expect(await ids(tenant.adminToken)).toEqual(
        [inside.id, outside.id].sort(),
      );

      const role = await createRole(dataSource, tenant.tenantId, [
        PERMS.CUSTODY_MANAGE.name,
      ]);
      await dataSource
        .getRepository(Role)
        .update(role.id, { dataScope: 'team' });
      const lead = await createUserToken(dataSource, {
        tenantId: tenant.tenantId,
        roleId: role.id,
      });
      await dataSource
        .getRepository(Employee)
        .update(outside.id, { user: { id: lead.userId } });
      expect(await ids(lead.token)).toEqual([outside.id]);
    });
  });

  describe('commerce', () => {
    it('gives a seller the customer without balance, credit limit or notes', async () => {
      await api()
        .post('/sales/customers')
        .set(auth(tenant.adminToken))
        .send({
          name: 'مؤسسة النور',
          phone: '0555555555',
          creditLimit: 5000,
          openingBalance: 700,
          paymentTermsDays: 30,
          notes: 'ملاحظة داخلية',
        })
        .expect(201);
      const first = async (token: string, query = '') =>
        data<{ data: Row[]; total: number }>(
          await get(`/sales/customers${query}`, token).expect(200),
        ).data[0];

      const seller = await only(PERMS.SALES_MANAGE);
      const row = await first(seller);
      expect(row).toMatchObject({ name: 'مؤسسة النور', paymentTermsDays: 30 });
      for (const field of ['balance', 'creditLimit', 'openingBalance', 'notes'])
        expect(row).not.toHaveProperty(field);
      await get(`/sales/customers/${row.id}`, seller).expect(403);
      await get(`/sales/customers/${row.id}/statement`, seller).expect(403);

      // من يقبض يرى ما عليه، ومن يعرض العملاء يرى الكل
      expect(
        await first(await only(PERMS.CUSTOMER_PAYMENT_MANAGE)),
      ).toMatchObject({ balance: 700 });
      expect(await first(await only(PERMS.CUSTOMER_VIEW))).toMatchObject({
        balance: 700,
        creditLimit: 5000,
      });
    });

    it('does not reveal who owes money through the balance filter', async () => {
      for (const [name, openingBalance] of [
        ['مدين', 100],
        ['بلا رصيد', 0],
      ])
        await api()
          .post('/sales/customers')
          .set(auth(tenant.adminToken))
          .send({ name, openingBalance })
          .expect(201);
      const count = async (token: string) =>
        data<{ total: number }>(
          await get('/sales/customers?withBalance=true', token).expect(200),
        ).total;
      expect(await count(tenant.adminToken)).toBe(1);
      expect(await count(await only(PERMS.SALES_MANAGE))).toBe(2);
    });

    it('gives a buyer the supplier without his balance', async () => {
      await api()
        .post('/purchasing/suppliers')
        .set(auth(tenant.adminToken))
        .send({ name: 'مورد الخليج', openingBalance: 900 })
        .expect(201);
      const first = async (perm: { name: string }) =>
        data<{ data: Row[] }>(
          await get('/purchasing/suppliers', await only(perm)).expect(200),
        ).data[0];
      const row = await first(PERMS.PURCHASE_MANAGE);
      expect(row.name).toBe('مورد الخليج');
      expect(row).not.toHaveProperty('balance');
      expect(row).not.toHaveProperty('openingBalance');
      expect(await first(PERMS.SUPPLIER_PAYMENT_MANAGE)).toMatchObject({
        balance: 900,
      });
    });

    it('lets a seller search stock with quantities but no cost', async () => {
      const admin = auth(tenant.adminToken);
      const [unit] = data<Row[]>(
        await api().get('/catalog/units').set(admin).expect(200),
      );
      const [tax] = data<Row[]>(
        await api().get('/catalog/tax-rates').set(admin).expect(200),
      );
      const product = data<Row>(
        await api()
          .post('/catalog/products')
          .set(admin)
          .send({
            name: 'طابعة',
            baseUnitId: unit.id,
            taxRateId: tax.id,
            salePrice: 100,
          })
          .expect(201),
      );
      const [warehouse] = data<Row[]>(
        await api().get('/inventory/warehouses').set(admin).expect(200),
      );
      await api()
        .post('/inventory/adjustments')
        .set(admin)
        .send({
          warehouseId: warehouse.id,
          type: 'opening',
          lines: [{ productId: product.id, quantity: 5, unitCost: 60 }],
        })
        .expect(201);

      const lookup = async (token: string) =>
        data<Row[]>(
          await get(
            `/inventory/stock/lookup?warehouseId=${warehouse.id}`,
            token,
          ).expect(200),
        )[0];
      const resolve = async (token: string) =>
        data<{ products: Row[] }>(
          await api()
            .post('/inventory/stock/resolve')
            .set(auth(token))
            .send({ productIds: [product.id], warehouseId: warehouse.id })
            .expect(200),
        ).products[0];

      const seller = await only(PERMS.SALES_MANAGE);
      expect(await lookup(seller)).toMatchObject({ quantity: 5, avgCost: 0 });
      expect(await resolve(seller)).toMatchObject({ quantity: 5, avgCost: 0 });
      const keeper = await only(PERMS.INVENTORY_VIEW);
      expect(await lookup(keeper)).toMatchObject({ avgCost: 60 });
      expect(await resolve(keeper)).toMatchObject({ avgCost: 60 });
      // الاختيار لا يفتح شاشات المخزون نفسها
      await get('/inventory/stock', seller).expect(403);
      await get('/inventory/movements', seller).expect(403);
    });
  });

  // كل سطر: صلاحية إجراء ← القوائم التي يختار منها نموذجه
  const CASES: [string, { name: string }, string[]][] = [
    [
      'onboarding',
      PERMS.EMPLOYEE_ONBOARD,
      ['/departments', '/shifts', '/roles'],
    ],
    ['user form', PERMS.USER_CREATE, ['/roles']],
    ['role form', PERMS.ROLE_UPDATE, ['/permissions']],
    ['performance', PERMS.PERFORMANCE_VIEW, ['/departments']],
    ['message', PERMS.NOTIFICATION_BROADCAST, ['/departments']],
    [
      'sales document',
      PERMS.SALES_MANAGE,
      [
        '/inventory/warehouses',
        '/catalog/products',
        '/catalog/units',
        '/catalog/tax-rates',
        '/catalog/price-lists',
        '/sales/settings',
      ],
    ],
    [
      'purchase document',
      PERMS.PURCHASE_MANAGE,
      ['/inventory/warehouses', '/catalog/products', '/catalog/categories'],
    ],
    [
      'delivery',
      PERMS.DELIVERY_VIEW,
      ['/inventory/warehouses', '/sales/settings'],
    ],
    ['billing settings', PERMS.SALES_SETTINGS_MANAGE, ['/sales/settings']],
    [
      'catalog settings',
      PERMS.CATALOG_SETTINGS_MANAGE,
      [
        '/catalog/categories',
        '/catalog/units',
        '/catalog/tax-rates',
        '/catalog/attributes',
      ],
    ],
    [
      'sales reports',
      PERMS.SALES_REPORTS_VIEW,
      ['/inventory/warehouses', '/catalog/categories', '/sales/customers'],
    ],
    ['pos devices', PERMS.POS_VIEW, ['/inventory/warehouses']],
    ['pos audit', PERMS.POS_AUDIT_VIEW, ['/pos/devices']],
    ['reservations', PERMS.RESERVATION_MANAGE, ['/pos/restaurant/tables']],
    ['kitchen stations', PERMS.KITCHEN_DISPLAY, ['/catalog/categories']],
    [
      'production order',
      PERMS.PRODUCTION_PLAN,
      ['/manufacturing/boms', '/inventory/warehouses', '/catalog/products'],
    ],
    ['recipes', PERMS.BOM_VIEW, ['/manufacturing/work-centers']],
    ['farm reports', PERMS.FARM_REPORTS_VIEW, ['/farms', '/farm-crops']],
    ['letters', PERMS.HR_LETTER_ISSUE, ['/hr-letters', '/employees/options']],
  ];

  it.each(CASES)(
    '%s: its permission alone opens the lists it picks from',
    async (_name, permission, paths) => {
      const token = await only(permission);
      for (const path of paths) {
        const res = await get(path, token);
        expect([path, res.status]).toEqual([path, 200]);
      }
    },
  );

  it('keeps every lookup closed to a user with no permissions', async () => {
    const token = await only();
    const paths = [...new Set(CASES.flatMap(([, , list]) => list))];
    for (const path of paths) {
      const res = await get(path, token);
      expect([path, res.status]).toEqual([path, 403]);
    }
  });
});
