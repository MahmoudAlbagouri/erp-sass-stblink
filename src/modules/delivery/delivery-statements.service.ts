// src/modules/delivery/delivery-statements.service.ts
import {
  BadRequestException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import Decimal from 'decimal.js';
import { DataSource, IsNull, Repository } from 'typeorm';
import {
  Paginated,
  paginated,
  resolvePagination,
} from '../../common/dto/pagination.dto';
import { sumMoney } from '../../common/utils/document-totals.util';
import { moneyDecimalsOf, roundMoney } from '../../common/utils/money.util';
import {
  type Cell,
  readSpreadsheet,
} from '../../common/utils/spreadsheet.util';
import { restrictToScopedWarehouses } from '../branches/branch-scope';
import { DeliveryService } from './delivery.service';
import {
  ApplyStatementDto,
  ReconcileStatementDto,
  STATEMENT_MAX_ROWS,
  StatementImportQueryDto,
} from './dto/delivery.dto';
import {
  DeliveryAgent,
  DeliveryAgentType,
  DeliveryOrder,
  DeliveryOrderStatus,
  DeliveryStatementImport,
  type StatementRowResult,
} from './entities/delivery.entity';

/** أعمدة الكشف كما خُمّنت من عناوينه (رقم العمود أو null) */
export interface StatementColumns {
  reference: number | null;
  status: number | null;
  collected: number | null;
  fee: number | null;
}

export interface StatementPreview {
  headers: string[];
  /** صفوف البيانات (بلا صف العناوين) كما في الملف */
  rows: (string | number | null)[][];
  suggested: StatementColumns;
}

/** سطر بعد المطابقة: نتيجته + حالة الأوردر الآن */
export interface ReconciledRow extends StatementRowResult {
  orderStatus: DeliveryOrderStatus | null;
  codAmount: number | null;
  agentFee: number | null;
  settled: boolean;
}

export interface StatementReconciliation {
  agent: { id: string; name: string; type: DeliveryAgentType };
  rows: ReconciledRow[];
  summary: {
    rows: number;
    matched: number;
    unmatched: number;
    /** المحصّل حسب الكشف */
    collectedTotal: number;
    /** المتوقع تحصيله لنفس الأوردرات (المسلّمة أو التي سيُسجَّل تسليمها) */
    expectedCollected: number;
    /** رسوم الشركة حسب الكشف */
    feesTotal: number;
    toDeliver: number;
    toFail: number;
    feeChanges: number;
    /** أسطر بها فرق أو تعارض يحتاج نظرة */
    issues: number;
  };
}

export interface StatementApplyResult extends StatementReconciliation {
  import: DeliveryStatementImport;
  /** أوردرات جاهزة للتسوية الآن (منتهية، غير مسوّاة، مع هذه الجهة) */
  settleableOrderIds: string[];
  /** أوردرات سُجّل أنها لم تُسلَّم: تُستلم بضاعتها في المخزن قبل تسويتها */
  pendingReturnOrderIds: string[];
}

interface MatchedOrder {
  id: string;
  number: string;
  status: DeliveryOrderStatus;
  codAmount: number;
  agentFee: number;
  settlementId: string | null;
  returnId: string | null;
  trackingNumber: string | null;
  invoiceNumber: string | null;
}

const HEADERS = {
  // الرسوم قبل المحصّل: "رسوم التحصيل" عمود رسوم لا تحصيل
  fee: /رسوم|عمول|أجر|اجر|تكلفة|fee|charge|commission|shipping cost/i,
  reference:
    /بوليص|شحن[ةه]|رقم\s*الطلب|رقم\s*الأوردر|مرجع|awb|waybill|tracking|shipment|order\s*(no|id|#|number)|reference|ref/i,
  status: /حال|status|state/i,
  collected: /محصل|محصّل|تحصيل|المبلغ|قيمة|cod|collected|amount|total/i,
};

/**
 * كشف شركة الشحن: ملف Excel/CSV كما ترسله الشركة (كل شركة بأعمدتها)، يُطابَق
 * على أوردراتها برقم البوليصة أو رقم الأوردر أو رقم الفاتورة:
 *
 * 1. parse: يقرأ الملف ويخمّن الأعمدة — المستخدم يصحح الاختيار في الشاشة.
 * 2. reconcile: مطابقة بلا أي كتابة — ما الذي سيتغير وأين الفروق.
 * 3. apply: يسجّل التسليم/عدم التسليم لأوردرات في الطريق، ويعتمد رسوم الكشف
 *    تكلفةً على كل أوردر، ويحفظ الكشف بنتائجه (الفروق كما كانت يومها).
 *
 * التسوية نفسها تبقى مستند التسوية المعتاد: الشاشة تفتحه بأوردرات الكشف.
 */
@Injectable()
export class DeliveryStatementsService {
  constructor(
    @InjectRepository(DeliveryStatementImport)
    private readonly imports: Repository<DeliveryStatementImport>,
    @InjectRepository(DeliveryAgent)
    private readonly agents: Repository<DeliveryAgent>,
    private readonly delivery: DeliveryService,
    private readonly dataSource: DataSource,
  ) {}

  /** يقرأ ملف الكشف: العناوين وصفوف البيانات وتخمين الأعمدة */
  async parse(file?: Express.Multer.File): Promise<StatementPreview> {
    const rows = await readSpreadsheet(file, {
      maxRows: STATEMENT_MAX_ROWS + 1,
    });
    const headerIndex = rows.findIndex(
      (row) =>
        row.filter((c) => typeof c === 'string' && /\D/.test(c)).length >= 2,
    );
    const start = headerIndex >= 0 && headerIndex < 10 ? headerIndex : 0;
    const width = Math.max(...rows.map((r) => r.length));
    const headers = Array.from({ length: width }, (_, i) =>
      headerIndex >= 0 ? text(rows[start][i]) || `عمود ${i + 1}` : `عمود ${i + 1}`,
    );
    const body = (headerIndex >= 0 ? rows.slice(start + 1) : rows).map(
      (row) => Array.from({ length: width }, (_, i) => plain(row[i])),
    );
    return { headers, rows: body, suggested: guessColumns(headers) };
  }

  /** مطابقة الكشف على أوردرات الجهة — بلا أي كتابة */
  async reconcile(
    tenantId: string,
    dto: ReconcileStatementDto,
  ): Promise<StatementReconciliation> {
    const agent = await this.agents.findOne({
      where: { id: dto.agentId, tenantId },
      withDeleted: true,
    });
    if (!agent) throw new NotFoundException('جهة التوصيل غير موجودة');
    const decimals = await moneyDecimalsOf(this.dataSource.manager, tenantId);
    const refs = [...new Set(dto.rows.map((r) => refKey(r.reference)))];
    const orders = await this.matchOrders(tenantId, agent.id, refs);

    const seen = new Set<string>();
    const rows: ReconciledRow[] = dto.rows.map((input, index) => {
      const key = refKey(input.reference);
      const order =
        orders.find((o) => o.trackingNumber && refKey(o.trackingNumber) === key) ??
        orders.find((o) => refKey(o.number) === key) ??
        orders.find(
          (o) => o.invoiceNumber && refKey(o.invoiceNumber) === key,
        );
      const statementStatus = statusOf(input.status);
      const collected =
        input.collected == null ? null : roundMoney(input.collected, decimals);
      const fee = input.fee == null ? null : roundMoney(input.fee, decimals);
      const base: ReconciledRow = {
        row: index + 1,
        reference: input.reference.trim(),
        orderId: order?.id ?? null,
        orderNumber: order?.number ?? null,
        statementStatus,
        collected,
        fee,
        actions: [],
        issue: null,
        orderStatus: order?.status ?? null,
        codAmount: order ? Number(order.codAmount) : null,
        agentFee: order ? Number(order.agentFee) : null,
        settled: !!order?.settlementId,
      };
      if (!order) {
        return { ...base, issue: `لا يوجد أوردر بهذا المرجع مع "${agent.name}"` };
      }
      if (seen.has(order.id)) {
        return { ...base, issue: 'مكرر في الكشف — طُبّق أول سطر فقط' };
      }
      seen.add(order.id);
      if (order.settlementId) {
        return { ...base, issue: 'سُوّي من قبل' };
      }
      return { ...base, ...plan(order, statementStatus, collected, fee) };
    });

    return { agent: { id: agent.id, name: agent.name, type: agent.type }, rows, summary: summarize(rows) };
  }

  /** يطبّق الكشف (الحالات والرسوم حسب الاختيار) ويحفظه بنتائجه */
  async apply(
    tenantId: string,
    dto: ApplyStatementDto,
    userId?: string,
  ): Promise<StatementApplyResult> {
    const plan = await this.reconcile(tenantId, dto);
    if (!dto.applyStatuses && !dto.applyFees) {
      throw new BadRequestException('اختر ما يُطبَّق: الحالات أو الرسوم');
    }
    let applied = 0;
    for (const row of plan.rows) {
      if (!row.orderId || !row.actions.length) continue;
      const done: string[] = [];
      try {
        if (dto.applyFees && row.actions.includes('fee') && row.fee != null) {
          await this.dataSource.manager.update(
            DeliveryOrder,
            { id: row.orderId, tenantId, settlementId: IsNull() },
            { agentFee: row.fee },
          );
          done.push('fee');
        }
        if (dto.applyStatuses && row.actions.includes('deliver')) {
          await this.delivery.deliver(row.orderId, tenantId, undefined, {
            via: 'statement',
            userId,
          });
          done.push('deliver');
        }
        if (dto.applyStatuses && row.actions.includes('fail')) {
          await this.delivery.fail(
            row.orderId,
            {
              reasonCode: 'other',
              reason: `مرتجع حسب كشف ${plan.agent.name}`,
            },
            tenantId,
            userId,
          );
          done.push('fail');
        }
      } catch (error) {
        row.issue = (error as Error).message?.slice(0, 200) ?? 'تعذّر التطبيق';
      }
      row.actions = done;
      if (done.length) applied++;
    }
    const record = await this.imports.save(
      this.imports.create({
        tenantId,
        agentId: plan.agent.id,
        fileName: dto.fileName?.trim() || null,
        rowsCount: plan.summary.rows,
        matchedCount: plan.summary.matched,
        unmatchedCount: plan.summary.unmatched,
        appliedCount: applied,
        collectedTotal: plan.summary.collectedTotal,
        expectedCollected: plan.summary.expectedCollected,
        feesTotal: plan.summary.feesTotal,
        rows: plan.rows.map(
          ({ orderStatus: _s, codAmount: _c, agentFee: _a, settled: _d, ...row }) => row,
        ),
        createdById: userId ?? null,
      }),
    );

    const ids = plan.rows.map((r) => r.orderId).filter((id): id is string => !!id);
    const after = ids.length
      ? await this.dataSource.manager.find(DeliveryOrder, {
          where: ids.map((id) => ({ id, tenantId })),
          select: ['id', 'status', 'settlementId', 'returnId', 'agentId'],
        })
      : [];
    const mine = after.filter((o) => o.agentId === plan.agent.id && !o.settlementId);
    return {
      ...plan,
      summary: summarize(plan.rows),
      import: record,
      settleableOrderIds: mine
        .filter(
          (o) =>
            o.status === DeliveryOrderStatus.DELIVERED ||
            (o.status === DeliveryOrderStatus.FAILED && !!o.returnId),
        )
        .map((o) => o.id),
      pendingReturnOrderIds: mine
        .filter((o) => o.status === DeliveryOrderStatus.FAILED && !o.returnId)
        .map((o) => o.id),
    };
  }

  async findAll(
    tenantId: string,
    query: StatementImportQueryDto,
  ): Promise<Paginated<DeliveryStatementImport>> {
    const { page, limit, skip } = resolvePagination(query);
    const [data, total] = await this.imports.findAndCount({
      where: { tenantId, ...(query.agentId ? { agentId: query.agentId } : {}) },
      relations: { agent: true },
      select: {
        id: true,
        agentId: true,
        fileName: true,
        rowsCount: true,
        matchedCount: true,
        unmatchedCount: true,
        appliedCount: true,
        collectedTotal: true,
        expectedCollected: true,
        feesTotal: true,
        createdAt: true,
        createdById: true,
        agent: { id: true, name: true, type: true },
      },
      order: { createdAt: 'DESC' },
      skip,
      take: limit,
    });
    return paginated(data, total, page, limit);
  }

  async findOne(id: string, tenantId: string): Promise<DeliveryStatementImport> {
    const record = await this.imports.findOne({
      where: { id, tenantId },
      relations: { agent: true },
    });
    if (!record) throw new NotFoundException('الكشف غير موجود');
    return record;
  }

  /** أوردرات الجهة التي يطابقها مرجع من الكشف (البوليصة أو الأوردر أو الفاتورة) */
  private async matchOrders(
    tenantId: string,
    agentId: string,
    refs: string[],
  ): Promise<MatchedOrder[]> {
    if (!refs.length) return [];
    const qb = this.dataSource.manager
      .createQueryBuilder(DeliveryOrder, 'o')
      .leftJoin('o.invoice', 'invoice')
      .select([
        'o.id AS "id"',
        'o.number AS "number"',
        'o.status AS "status"',
        'o.codAmount AS "codAmount"',
        'o.agentFee AS "agentFee"',
        'o.settlementId AS "settlementId"',
        'o.returnId AS "returnId"',
        'o.trackingNumber AS "trackingNumber"',
        'invoice.number AS "invoiceNumber"',
      ])
      .where('o.tenantId = :tenantId AND o.agentId = :agentId', {
        tenantId,
        agentId,
      })
      .andWhere('o.deletedAt IS NULL')
      .andWhere(
        `(${sqlKey('o.trackingNumber')} IN (:...refs)
          OR ${sqlKey('o.number')} IN (:...refs)
          OR ${sqlKey('invoice.number')} IN (:...refs))`,
        { refs },
      );
    restrictToScopedWarehouses(qb, 'o.warehouseId');
    const rows = await qb.getRawMany<MatchedOrder>();
    return rows.map((r) => ({
      ...r,
      codAmount: Number(r.codAmount),
      agentFee: Number(r.agentFee),
    }));
  }
}

// ═════════════════════════════ المطابقة ═════════════════════════════

/** ما سيُفعل بسطر مطابق، والفرق إن وُجد */
function plan(
  order: MatchedOrder,
  status: 'delivered' | 'returned' | null,
  collected: number | null,
  fee: number | null,
): Pick<StatementRowResult, 'actions' | 'issue'> {
  const actions: string[] = [];
  const issues: string[] = [];
  const out = order.status === DeliveryOrderStatus.OUT;

  if (status === 'delivered') {
    if (out) actions.push('deliver');
    else if (order.status === DeliveryOrderStatus.FAILED) {
      issues.push('الكشف: مسلَّم — النظام: لم يُسلَّم');
    } else if (order.status !== DeliveryOrderStatus.DELIVERED) {
      issues.push(`الكشف: مسلَّم — الأوردر لم يخرج بعد`);
    }
  } else if (status === 'returned') {
    if (out) actions.push('fail');
    else if (order.status === DeliveryOrderStatus.DELIVERED) {
      issues.push('الكشف: مرتجع — النظام: مسلَّم');
    }
  }

  if (fee != null && !new Decimal(fee).eq(order.agentFee)) actions.push('fee');

  const willBeDelivered =
    order.status === DeliveryOrderStatus.DELIVERED || actions.includes('deliver');
  if (collected != null && willBeDelivered && !new Decimal(collected).eq(order.codAmount)) {
    issues.push(`المحصّل في الكشف ${collected} والمتوقع ${order.codAmount}`);
  }
  if (collected != null && collected > 0 && status === 'returned') {
    issues.push('مرتجع وعليه مبلغ محصّل في الكشف');
  }
  return { actions, issue: issues.join(' — ') || null };
}

function summarize(rows: ReconciledRow[]): StatementReconciliation['summary'] {
  const matched = rows.filter((r) => r.orderId);
  return {
    rows: rows.length,
    matched: matched.length,
    unmatched: rows.length - matched.length,
    collectedTotal: sumMoney(rows.map((r) => r.collected ?? 0)),
    expectedCollected: sumMoney(
      matched
        .filter(
          (r) =>
            !r.settled &&
            (r.orderStatus === DeliveryOrderStatus.DELIVERED ||
              r.actions.includes('deliver')),
        )
        .map((r) => r.codAmount ?? 0),
    ),
    feesTotal: sumMoney(rows.map((r) => r.fee ?? 0)),
    toDeliver: rows.filter((r) => r.actions.includes('deliver')).length,
    toFail: rows.filter((r) => r.actions.includes('fail')).length,
    feeChanges: rows.filter((r) => r.actions.includes('fee')).length,
    issues: rows.filter((r) => r.issue).length,
  };
}

/** حالة الشركة كما كتبتها ← مسلَّم / مرتجع / غير معروف */
export function statusOf(raw?: string | null): 'delivered' | 'returned' | null {
  const t = (raw ?? '').toLowerCase().replace(/[ًٌٍَُِّْـ]/g, '').trim();
  if (!t) return null;
  // المرتجع أولاً: "تم الإرجاع" و"لم يتم التسليم" فيهما كلمات التسليم
  if (
    /(مرتجع|مرتد|راجع|ارجاع|إرجاع|رفض|لم يتم|لم يسلم|ملغ|return|rto|refus|reject|cancel|undeliver|not deliver|failed)/.test(
      t,
    )
  ) {
    return 'returned';
  }
  if (/(تم التسليم|تم التوصيل|سلم|مسلم|استلم|delivered|completed|done|success)/.test(t)) {
    return 'delivered';
  }
  return null;
}

/**
 * مفتاح المطابقة: بلا مسافات ولا فواصل (- _ / .) وبأحرف كبيرة — "awb 1002"
 * في الكشف هو "AWB-1002" في النظام
 */
const refKey = (value: string): string =>
  value.replace(/[\s\-_/.]+/g, '').toUpperCase();

/** نفس مفتاح المطابقة لعمود في الاستعلام */
const sqlKey = (column: string): string =>
  `UPPER(REGEXP_REPLACE(${column}, '[[:space:]_./-]+', '', 'g'))`;

function guessColumns(headers: string[]): StatementColumns {
  const taken = new Set<number>();
  const find = (pattern: RegExp): number | null => {
    const index = headers.findIndex((h, i) => !taken.has(i) && pattern.test(h));
    if (index < 0) return null;
    taken.add(index);
    return index;
  };
  const fee = find(HEADERS.fee);
  const reference = find(HEADERS.reference);
  const status = find(HEADERS.status);
  const collected = find(HEADERS.collected);
  return { reference, status, collected, fee };
}

function text(cell: Cell | undefined): string {
  if (cell === null || cell === undefined) return '';
  if (cell instanceof Date) return cell.toISOString().slice(0, 10);
  return String(cell).trim();
}

function plain(cell: Cell | undefined): string | number | null {
  if (cell === null || cell === undefined) return null;
  if (cell instanceof Date) return cell.toISOString().slice(0, 10);
  return cell;
}
