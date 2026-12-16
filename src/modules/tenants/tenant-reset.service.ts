// تصفير حساب شركة بطلب صاحبها (لمالك المنصة): تعود كأنها سجّلت الآن.
//
// يبقى: صف الشركة (الاسم، الشعار، الهاتف، العنوان، الدولة، العملة، المنطقة الزمنية)،
// واشتراكاتها، ومستخدمها المالك (بريده وكلمة مروره وجلساته).
// يُحذف فعلياً (لا حذف ناعم): كل صف آخر يحمل معرّف الشركة في أي جدول، والصفوف
// التابعة له في جداول بلا عمود شركة، وبقية مستخدميها، ومجلد ملفاتها. لذلك تبدأ
// الأرقام من أولها: كود الموظف ‎(…0001)‎ وأرقام المستندات — تُحسب من أعلى رقم
// موجود، والحذف الناعم كان يبقيه.
//
// المخطط يُقرأ وقت التشغيل (كل جدول فيه tenantId أو tenant_id ومفاتيحه)، فيشمل
// أي جدول يُضاف لاحقاً بلا تعديل هنا. كل شيء في معاملة واحدة، وقبل الحذف تُكتب
// الصفوف كلها في أرشيف مضغوط (jsonl.gz) ويُنقل مجلد الملفات بجانبه: إن خُلط
// الأمر تُسترجع منه يدوياً. الأرشيف يُحذف بعد 30 يوماً.
import {
  BadRequestException,
  ForbiddenException,
  Injectable,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import * as argon2 from 'argon2';
import {
  createWriteStream,
  cpSync,
  existsSync,
  mkdirSync,
  readdirSync,
  renameSync,
  rmSync,
  statSync,
} from 'fs';
import { join, resolve } from 'path';
import { DataSource, QueryRunner } from 'typeorm';
import { createGzip } from 'zlib';
import { DomainEvents } from '../../common/events/domain-events';
import { AuthzService } from '../authz/authz.service';

/** جداول لا تُمس: الشركة واشتراكاتها، والباقات، وسجل الهجرات */
const KEEP = new Set(['tenants', 'subscriptions', 'plans', 'migrations']);
/** أبرز ما يُحذف بأسماء مفهومة (والباقي يُجمع في «سجلات أخرى») */
const HIGHLIGHTS: Record<string, string> = {
  employees: 'موظف',
  users: 'مستخدم آخر',
  branches: 'فرع',
  employee_contracts: 'عقد',
  payrolls: 'مسير رواتب',
  leave_requests: 'طلب إجازة',
  attendance_logs: 'سجل حضور',
  products: 'منتج',
  customers: 'عميل',
  suppliers: 'مورد',
  sales_invoices: 'فاتورة مبيعات',
  purchase_invoices: 'فاتورة مشتريات',
  stock_movements: 'حركة مخزون',
  journal_entries: 'قيد محاسبي',
};
const ARCHIVE_DAYS = 30;
const FETCH = 2000;

export interface TenantResetPreview {
  tenantId: string;
  companyName: string;
  /** المستخدم الباقي: أول مدير للشركة (حساب التسجيل) */
  owner: { id: string; username: string; email: string };
  subscription: { status: string; endDate: string | null } | null;
  totalRows: number;
  highlights: { table: string; label: string; rows: number }[];
  /** ما ليس في `highlights` */
  otherRows: number;
  tables: { table: string; rows: number }[];
  files: { count: number; bytes: number };
  /** كود أول موظف بعد التصفير */
  nextEmployeeCode: string;
}

export interface TenantResetResult extends TenantResetPreview {
  /** اسم ملف الأرشيف على السيرفر (مجلد النسخ الاحتياطية) */
  archive: string;
  filesMoved: boolean;
}

interface ResetPlan {
  tenantId: string;
  ownerId: string;
  /** شرط الحذف لكل جدول بمعاملين مسمّيين :tenant و :owner */
  where: Map<string, string>;
  tenantTables: Set<string>;
}

/** نفس بادئة كود الموظف في employee-code.util.ts */
const employeeCodePrefix = (tenantId: string): string => {
  let hash = 0;
  for (let i = 0; i < tenantId.length; i++) {
    hash = (hash * 31 + tenantId.charCodeAt(i)) % 1000;
  }
  return hash.toString().padStart(3, '0');
};
const q = (name: string) => `"${name.replace(/"/g, '""')}"`;

/** يحوّل :tenant و :owner إلى معاملات مرقّمة بالقدر المستعمل منها */
const bind = (
  sql: string,
  values: Record<string, string>,
): [string, string[]] => {
  const order: string[] = [];
  const text = sql.replace(/:(tenant|owner)\b/g, (_, key: string) => {
    let i = order.indexOf(key);
    if (i < 0) i = order.push(key) - 1;
    return `$${i + 1}`;
  });
  return [text, order.map((key) => values[key])];
};

/** نتيجة استعلام مُنمَّطة (QueryRunner.query لا يقبل نوعاً) */
const select = <T>(
  runner: QueryRunner,
  sql: string,
  params?: unknown[],
): Promise<T> => runner.query(sql, params) as Promise<T>;

@Injectable()
export class TenantResetService {
  private readonly logger = new Logger(TenantResetService.name);

  constructor(
    @InjectDataSource() private readonly dataSource: DataSource,
    private readonly authz: AuthzService,
    private readonly events: DomainEvents,
  ) {}

  private filesRoot(): string {
    return resolve(process.env.FILES_DIR || join(process.cwd(), 'uploads'));
  }

  private backupsDir(): string {
    return resolve(
      process.env.BACKUPS_DIR || join(process.cwd(), 'backups'),
      'tenant-resets',
    );
  }

  /** ما سيُحذف وما يبقى — داخل معاملة تُلغى، فلا أثر */
  async preview(tenantId: string): Promise<TenantResetPreview> {
    const runner = this.dataSource.createQueryRunner();
    await runner.connect();
    await runner.startTransaction('REPEATABLE READ');
    try {
      const { preview } = await this.inspect(runner, tenantId);
      return preview;
    } finally {
      await runner.rollbackTransaction();
      await runner.release();
    }
  }

  async reset(
    tenantId: string,
    confirmName: string,
    password: string,
    actor: { id: string },
  ): Promise<TenantResetResult> {
    const admin = await this.dataSource.query<
      { password: string; username: string; isSystemAdmin: boolean }[]
    >(
      `SELECT password, username, "isSystemAdmin" FROM users WHERE id = $1 AND deleted_at IS NULL`,
      [actor.id],
    );
    if (
      !admin[0]?.isSystemAdmin ||
      !(await argon2.verify(admin[0].password, password).catch(() => false))
    ) {
      throw new ForbiddenException('كلمة المرور غير صحيحة');
    }

    const runner = this.dataSource.createQueryRunner();
    await runner.connect();
    // لقطة واحدة: الأرشيف هو ما يُحذف بالضبط
    await runner.startTransaction('REPEATABLE READ');
    let result: TenantResetResult;
    try {
      // تصفيران معاً لنفس الشركة: الثاني ينتظر
      await runner.query('SELECT pg_advisory_xact_lock(hashtext($1))', [
        `tenant-reset:${tenantId}`,
      ]);
      const { preview, plan } = await this.inspect(runner, tenantId);
      if (confirmName.trim() !== preview.companyName.trim()) {
        throw new BadRequestException('اسم الشركة غير مطابق — لم يُحذف شيء');
      }
      const archive = await this.writeArchive(runner, plan, preview);
      await this.deleteAll(runner, plan);
      await this.assertEmpty(runner, plan);
      await runner.commitTransaction();
      result = { ...preview, archive, filesMoved: false };
    } catch (error) {
      if (runner.isTransactionActive) await runner.rollbackTransaction();
      throw error;
    } finally {
      await runner.release();
    }

    // بعد الحفظ: ملفات الشركة إلى الأرشيف، والصلاحيات المخزّنة تُبطل فوراً
    result.filesMoved = this.moveFiles(tenantId, result.archive);
    this.authz.invalidateTenant(tenantId);
    this.authz.invalidateUserSessions(result.owner.id);
    this.pruneArchives();
    this.logger.warn(
      `صُفّر حساب «${result.companyName}» (${tenantId}) بواسطة ${admin[0].username}: ${result.totalRows} سجلاً`,
    );
    this.events.emit('tenant.reset', {
      tenantId,
      companyName: result.companyName,
      actorName: admin[0].username,
      ownerEmail: result.owner.email,
      totalRows: result.totalRows,
      archive: result.archive,
    });
    return result;
  }

  // ─── المخطط والعدّ ────────────────────────────────────────────────────────
  private async inspect(
    runner: QueryRunner,
    tenantId: string,
  ): Promise<{ preview: TenantResetPreview; plan: ResetPlan }> {
    const tenant = (
      await select<{ id: string; companyName: string }[]>(
        runner,
        `SELECT id, "companyName" FROM tenants WHERE id::text = $1 AND deleted_at IS NULL`,
        [tenantId],
      )
    )[0];
    if (!tenant) throw new NotFoundException('الشركة غير موجودة');

    // المالك الباقي: أول مدير شركة أُنشئ (حساب التسجيل)
    const owner = (
      await select<{ id: string; username: string; email: string }[]>(
        runner,
        `SELECT id, username, email FROM users
          WHERE tenant_id::text = $1 AND "isSuperAdmin" AND NOT "isSystemAdmin"
            AND deleted_at IS NULL
          ORDER BY created_at ASC LIMIT 1`,
        [tenantId],
      )
    )[0];
    if (!owner) {
      throw new BadRequestException(
        'لا يوجد مدير لهذه الشركة يبقى بعد التصفير',
      );
    }
    const subscription = (
      await select<{ status: string; endDate: Date | null }[]>(
        runner,
        `SELECT status, "endDate" FROM subscriptions WHERE "tenantId"::text = $1
          ORDER BY created_at DESC LIMIT 1`,
        [tenantId],
      )
    )[0];

    const plan = await this.planOf(runner, tenantId, owner.id);
    const values = { tenant: tenantId, owner: owner.id };
    const tables: { table: string; rows: number }[] = [];
    for (const [table, condition] of plan.where) {
      const [sql, params] = bind(
        `SELECT count(*)::int AS n FROM ${q(table)} WHERE ${condition}`,
        values,
      );
      const [{ n }] = await select<{ n: number }[]>(runner, sql, params);
      if (n) tables.push({ table, rows: n });
    }
    tables.sort((a, b) => b.rows - a.rows);
    // الجداول بلا صفوف لا تُحذف ولا تُؤرشف
    for (const table of [...plan.where.keys()]) {
      if (!tables.some((row) => row.table === table)) plan.where.delete(table);
    }

    const highlights = Object.entries(HIGHLIGHTS)
      .map(([table, label]) => ({
        table,
        label,
        rows: tables.find((row) => row.table === table)?.rows ?? 0,
      }))
      .filter((row) => row.rows > 0);
    const totalRows = tables.reduce((sum, row) => sum + row.rows, 0);

    return {
      plan,
      preview: {
        tenantId,
        companyName: tenant.companyName,
        owner,
        subscription: subscription
          ? {
              status: subscription.status,
              endDate: subscription.endDate
                ? new Date(subscription.endDate).toISOString().slice(0, 10)
                : null,
            }
          : null,
        totalRows,
        highlights,
        otherRows:
          totalRows - highlights.reduce((sum, row) => sum + row.rows, 0),
        tables,
        files: this.filesOf(tenantId),
        nextEmployeeCode: `${employeeCodePrefix(tenantId)}0001`,
      },
    };
  }

  /** شرط الحذف لكل جدول: جداول الشركة بمعرّفها، والتابعة بما تشير إليه */
  private async planOf(
    runner: QueryRunner,
    tenantId: string,
    ownerId: string,
  ): Promise<ResetPlan> {
    const tenantCols = new Map<string, string>();
    for (const row of await select<
      { table_name: string; column_name: string }[]
    >(
      runner,
      `SELECT c.table_name, c.column_name FROM information_schema.columns c
         JOIN information_schema.tables t
           ON t.table_name = c.table_name AND t.table_schema = c.table_schema
        WHERE c.table_schema = 'public' AND t.table_type = 'BASE TABLE'
          AND c.column_name IN ('tenantId', 'tenant_id')
        ORDER BY c.table_name, c.column_name`,
    )) {
      if (!tenantCols.has(row.table_name)) {
        tenantCols.set(row.table_name, row.column_name);
      }
    }
    const allTables = (
      await select<{ table_name: string }[]>(
        runner,
        `SELECT table_name FROM information_schema.tables
          WHERE table_schema = 'public' AND table_type = 'BASE TABLE'`,
      )
    ).map((row) => row.table_name);
    const fks = await select<
      { src: string; src_col: string; dst: string; dst_col: string }[]
    >(
      runner,
      `SELECT src.relname AS src, sa.attname AS src_col,
              dst.relname AS dst, da.attname AS dst_col
         FROM pg_constraint k
         JOIN pg_class src ON src.oid = k.conrelid
         JOIN pg_class dst ON dst.oid = k.confrelid
         JOIN pg_namespace n ON n.oid = src.relnamespace AND n.nspname = 'public'
         JOIN pg_attribute sa ON sa.attrelid = k.conrelid AND sa.attnum = k.conkey[1]
         JOIN pg_attribute da ON da.attrelid = k.confrelid AND da.attnum = k.confkey[1]
        WHERE k.contype = 'f' AND array_length(k.conkey, 1) = 1`,
    );

    const where = new Map<string, string>();
    for (const [table, col] of tenantCols) {
      if (KEEP.has(table)) continue;
      where.set(
        table,
        table === 'users'
          ? `${q(col)}::text = :tenant AND id::text <> :owner`
          : `${q(col)}::text = :tenant`,
      );
    }
    // الجداول التابعة بلا عمود شركة: صفوف تشير إلى صف سيُحذف (مستويات متتالية)
    const children = allTables.filter(
      (table) => !tenantCols.has(table) && !KEEP.has(table),
    );
    for (let level = 0; level < 6; level++) {
      let changed = false;
      for (const child of children) {
        const parts = fks
          .filter(
            (fk) => fk.src === child && fk.dst !== child && where.has(fk.dst),
          )
          .map(
            (fk) =>
              `${q(fk.src_col)} IN (SELECT ${q(fk.dst_col)} FROM ${q(fk.dst)} WHERE ${where.get(fk.dst)})`,
          );
        const next = parts.length ? parts.join(' OR ') : null;
        if (next && where.get(child) !== next) {
          where.set(child, next);
          changed = true;
        }
      }
      if (!changed) break;
    }
    return {
      tenantId,
      ownerId,
      where,
      tenantTables: new Set(tenantCols.keys()),
    };
  }

  // ─── الأرشيف ثم الحذف ────────────────────────────────────────────────────
  /** كل صف سيُحذف سطراً JSON في ملف مضغوط، قبل الحذف وبنفس المعاملة */
  private async writeArchive(
    runner: QueryRunner,
    plan: ResetPlan,
    preview: TenantResetPreview,
  ): Promise<string> {
    const dir = this.backupsDir();
    mkdirSync(dir, { recursive: true });
    const stamp = new Date().toISOString().replace(/[:.]/g, '-');
    const name = `${plan.tenantId}-${stamp}.jsonl.gz`;
    const gzip = createGzip();
    const file = createWriteStream(join(dir, name));
    const done = new Promise<void>((ok, fail) => {
      file.on('finish', ok);
      file.on('error', fail);
      gzip.on('error', fail);
    });
    gzip.pipe(file);
    const write = (line: string) =>
      new Promise<void>((ok) => {
        if (gzip.write(`${line}\n`)) ok();
        else gzip.once('drain', ok);
      });

    await write(
      JSON.stringify({
        kind: 'tenant-reset',
        at: new Date().toISOString(),
        tenantId: plan.tenantId,
        companyName: preview.companyName,
        owner: preview.owner,
        tables: preview.tables,
      }),
    );
    const values = { tenant: plan.tenantId, owner: plan.ownerId };
    for (const [table, condition] of plan.where) {
      const [sql, params] = bind(
        `DECLARE tenant_reset_cursor NO SCROLL CURSOR FOR
           SELECT row_to_json(x)::text AS j FROM ${q(table)} x WHERE ${condition}`,
        values,
      );
      await runner.query(sql, params);
      for (;;) {
        const rows = await select<{ j: string }[]>(
          runner,
          `FETCH ${FETCH} FROM tenant_reset_cursor`,
        );
        // الصف نص JSON من Postgres كما هو (row_to_json)
        for (const row of rows) {
          await write(`{"t":${JSON.stringify(table)},"r":${row.j}}`);
        }
        if (rows.length < FETCH) break;
      }
      await runner.query('CLOSE tenant_reset_cursor');
    }
    gzip.end();
    await done;
    return name;
  }

  /** التابعة أولاً (قبل أن تختفي أصولها)، ثم جولات حتى لا يبقى مفتاح يمنع */
  private async deleteAll(runner: QueryRunner, plan: ResetPlan): Promise<void> {
    const values = { tenant: plan.tenantId, owner: plan.ownerId };
    const tables = [...plan.where.keys()];
    let pending = [
      ...tables.filter((table) => !plan.tenantTables.has(table)),
      ...tables.filter((table) => plan.tenantTables.has(table)),
    ];
    while (pending.length) {
      const blocked: string[] = [];
      const reasons: string[] = [];
      for (const table of pending) {
        const [sql, params] = bind(
          `DELETE FROM ${q(table)} WHERE ${plan.where.get(table)}`,
          values,
        );
        await runner.query('SAVEPOINT tenant_reset_step');
        try {
          await runner.query(sql, params);
          await runner.query('RELEASE SAVEPOINT tenant_reset_step');
        } catch (error) {
          await runner.query('ROLLBACK TO SAVEPOINT tenant_reset_step');
          // 23503: مفتاح يشير لما سيُحذف · 23001: مفتاح RESTRICT — الجولة التالية
          const failed = error as {
            code?: string;
            driverError?: { code?: string };
          };
          const code = failed.driverError?.code ?? failed.code;
          if (code !== '23503' && code !== '23001') throw error;
          blocked.push(table);
          reasons.push(`${table}: ${(error as Error).message}`);
        }
      }
      if (blocked.length === pending.length) {
        this.logger.error(`تصفير متوقف:\n${reasons.join('\n')}`);
        throw new BadRequestException(
          `تعذّر التصفير بسبب ارتباطات في ${blocked.join('، ')} — لم يُحذف شيء`,
        );
      }
      pending = blocked;
    }
  }

  /** لا يبقى من الشركة إلا مالكها واشتراكاتها */
  private async assertEmpty(runner: QueryRunner, plan: ResetPlan) {
    const cols = await select<{ table_name: string; column_name: string }[]>(
      runner,
      `SELECT c.table_name, min(c.column_name) AS column_name
         FROM information_schema.columns c
         JOIN information_schema.tables t
           ON t.table_name = c.table_name AND t.table_schema = c.table_schema
        WHERE c.table_schema = 'public' AND t.table_type = 'BASE TABLE'
          AND c.column_name IN ('tenantId', 'tenant_id')
        GROUP BY c.table_name`,
    );
    const left: string[] = [];
    for (const { table_name: table, column_name: col } of cols) {
      if (KEEP.has(table)) continue;
      const [{ n }] = await select<{ n: number }[]>(
        runner,
        `SELECT count(*)::int AS n FROM ${q(table)} WHERE ${q(col)}::text = $1`,
        [plan.tenantId],
      );
      if (n !== (table === 'users' ? 1 : 0)) left.push(`${table}: ${n}`);
    }
    if (left.length) {
      throw new BadRequestException(
        `بقيت سجلات (${left.join('، ')}) — لم يُحذف شيء`,
      );
    }
  }

  // ─── الملفات ─────────────────────────────────────────────────────────────
  private filesOf(tenantId: string): { count: number; bytes: number } {
    const dir = join(this.filesRoot(), tenantId);
    const total = { count: 0, bytes: 0 };
    const walk = (path: string) => {
      for (const entry of readdirSync(path, { withFileTypes: true })) {
        const full = join(path, entry.name);
        if (entry.isDirectory()) walk(full);
        else {
          total.count++;
          total.bytes += statSync(full).size;
        }
      }
    };
    if (existsSync(dir)) walk(dir);
    return total;
  }

  /** مجلد ملفات الشركة بجانب أرشيفها (لا حذف): إن تعذّر بقي مكانه بلا أثر */
  private moveFiles(tenantId: string, archive: string): boolean {
    const from = join(this.filesRoot(), tenantId);
    if (!existsSync(from)) return true;
    const to = join(
      this.backupsDir(),
      archive.replace(/\.jsonl\.gz$/, '-files'),
    );
    try {
      try {
        renameSync(from, to);
      } catch {
        // قرص آخر: نسخ ثم حذف
        cpSync(from, to, { recursive: true });
        rmSync(from, { recursive: true, force: true });
      }
      return true;
    } catch (error) {
      this.logger.error(
        `تعذّر نقل ملفات ${tenantId}: ${(error as Error).message}`,
      );
      return false;
    }
  }

  /** أرشيفات أقدم من 30 يوماً تُحذف */
  private pruneArchives(): void {
    const dir = this.backupsDir();
    const before = Date.now() - ARCHIVE_DAYS * 24 * 60 * 60 * 1000;
    try {
      for (const name of readdirSync(dir)) {
        const full = join(dir, name);
        if (statSync(full).mtimeMs < before) {
          rmSync(full, { recursive: true, force: true });
        }
      }
    } catch (error) {
      this.logger.warn(`تنظيف أرشيف التصفير: ${(error as Error).message}`);
    }
  }
}
