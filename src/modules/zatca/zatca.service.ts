// src/modules/zatca/zatca.service.ts
// مستندات الهيئة: تُوقَّع داخل معاملة الإصدار وتُرسل بعدها من طابور.
import {
  BadRequestException,
  Injectable,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import { randomUUID } from 'crypto';
import { DataSource, EntityManager, IsNull } from 'typeorm';
import { Cron } from '@nestjs/schedule';
import { decryptSecret } from '../../common/utils/secret-cipher.util';
import {
  certificateOfToken,
  fromBase64,
  inspectDocument,
  publicKeyDer,
  qrOfXml,
  readCertificate,
  signDocument,
  type Signer,
} from './core';
import {
  ZatcaDocument,
  ZatcaUnit,
  type ZatcaDocumentStatus,
  type ZatcaSource,
} from './entities/zatca.entity';
import {
  type SubmissionResult,
  ZatcaApiService,
  type ZatcaCredentials,
} from './zatca-api.service';
import { loadSource, type SourceDocument } from './zatca-source';

/** ما وقّعه جهاز الكاشير وطبعه */
export interface DeviceSignedDocument {
  unitId: string;
  xml: string;
}

const SOURCE_TABLE: Record<ZatcaSource, string> = {
  invoice: 'sales_invoices',
  return: 'sales_returns',
};
/** حجز المستند أثناء إرساله: أطول من مهلة الاتصال، فلا يُرسل مرتين معاً */
const CLAIM_SECONDS = 90;
const BATCH = 25;
const PARALLEL = 5;
const MAX_BACKOFF_MINUTES = 30;
/** مستند ينقصه بيان: يُجرَّب كل مدة، وفوراً عند طلب إعادة المحاولة */
const BLOCKED_RETRY_MINUTES = 10;

@Injectable()
export class ZatcaService {
  private readonly logger = new Logger(ZatcaService.name);
  private running = false;

  constructor(
    @InjectDataSource() private readonly dataSource: DataSource,
    private readonly api: ZatcaApiService,
  ) {}

  /** هل الشركة مربوطة (وحدة السيرفر عاملة)؟ */
  async isConnected(
    tenantId: string,
    manager: EntityManager = this.dataSource.manager,
  ): Promise<boolean> {
    return manager.exists(ZatcaUnit, {
      where: { tenantId, deviceId: IsNull(), status: 'active' },
    });
  }

  // ══════════════════════════ التوقيع ══════════════════════════

  /**
   * يسجّل مستند الفاتورة أو المرتجع داخل معاملة إصداره. شركة غير مربوطة ← لا
   * شيء. `strict`: إصدار من المكتب، يُرفض إن نقصه بيان إلزامي (المسودة بلا أثر
   * فتُستكمل). غير ذلك (كاشير، توصيل) وقع فعلاً: يُحفظ موقوفاً بما ينقصه.
   */
  async enqueue(
    manager: EntityManager,
    tenantId: string,
    sourceType: ZatcaSource,
    sourceId: string,
    options: { strict?: boolean; signed?: DeviceSignedDocument | null } = {},
  ): Promise<void> {
    const server = await this.lockServerUnit(manager, tenantId);
    if (!server) return;
    const source = await loadSource(manager, tenantId, sourceType, sourceId);
    if (options.strict && source.missing.length) {
      throw new BadRequestException(
        `بيانات تطلبها هيئة الزكاة والضريبة ناقصة: ${[...new Set(source.missing)].join('، ')}`,
      );
    }
    if (options.signed && !source.draft.standard) {
      const stored = await this.storeDeviceDocument(
        manager,
        tenantId,
        sourceType,
        sourceId,
        source,
        options.signed,
      );
      if (stored) return;
    }
    await this.sign(manager, server, sourceType, sourceId, source);
  }

  private lockServerUnit(
    manager: EntityManager,
    tenantId: string,
  ): Promise<ZatcaUnit | null> {
    // القفل يجعل مستندات الوحدة تتوالى واحداً واحداً: عدّاد بلا فجوات
    return manager
      .createQueryBuilder(ZatcaUnit, 'unit')
      .setLock('pessimistic_write')
      .addSelect(['unit.privateKeyEnc', 'unit.token'])
      .where('unit.tenantId = :tenantId', { tenantId })
      .andWhere(`unit.deviceId IS NULL AND unit.status = 'active'`)
      .getOne();
  }

  private async sign(
    manager: EntityManager,
    unit: ZatcaUnit,
    sourceType: ZatcaSource,
    sourceId: string,
    source: SourceDocument,
    /** مستند موقوف استُكملت بياناته: يُكمَّل صفه نفسه */
    existingId?: string,
  ): Promise<ZatcaDocument> {
    const base = {
      ...(existingId ? { id: existingId } : {}),
      tenantId: unit.tenantId,
      unitId: unit.id,
      sourceType,
      sourceId,
      number: source.draft.number,
      standard: source.draft.standard,
      issuedAt: source.draft.issuedAt,
      uuid: randomUUID(),
    };
    const missing = [...new Set(source.missing)];
    let document: ZatcaDocument;
    if (missing.length) {
      document = await manager.save(
        manager.create(ZatcaDocument, {
          ...base,
          status: 'blocked',
          messages: missing.map((message) => ({
            type: 'error' as const,
            code: 'missing',
            message,
          })),
          nextAttemptAt: minutesFromNow(BLOCKED_RETRY_MINUTES),
        }),
      );
    } else {
      const counter = unit.lastCounter + 1;
      const signed = signDocument(
        {
          ...source.draft,
          uuid: base.uuid,
          counter,
          previousHash: unit.lastHash,
        },
        signerOf(unit),
      );
      document = await manager.save(
        manager.create(ZatcaDocument, {
          ...base,
          counter,
          previousHash: unit.lastHash,
          hash: signed.hash,
          xml: signed.xml,
          qrCode: signed.qr,
          status: 'pending',
          messages: [],
          nextAttemptAt: null,
        }),
      );
      unit.lastCounter = counter;
      unit.lastHash = signed.hash;
      await manager.update(
        ZatcaUnit,
        { id: unit.id },
        { lastCounter: counter, lastHash: signed.hash },
      );
    }
    await this.stampSource(
      manager,
      document,
      // الضريبية لا رمز لها قبل اعتماد الهيئة: المطبوع قبله إيصال مؤقت
      document.standard ? null : (document.qrCode ?? undefined),
    );
    return document;
  }

  /**
   * مستند وقّعه الجهاز وطبعه: يُحفظ كما هو بعد التحقق من توقيعه ومن أنه لهذه
   * الفاتورة. false = لا يصلح (بيانات تالفة أو جهاز غير مربوط) فيوقّعه السيرفر.
   */
  private async storeDeviceDocument(
    manager: EntityManager,
    tenantId: string,
    sourceType: ZatcaSource,
    sourceId: string,
    source: SourceDocument,
    signed: DeviceSignedDocument,
  ): Promise<boolean> {
    const unit = await manager
      .createQueryBuilder(ZatcaUnit, 'unit')
      .setLock('pessimistic_write')
      .addSelect('unit.token')
      // نص لا uuid: معرّف تالف من جهاز لا يُفشل تسجيل بيع وقع
      .where('unit.id::text = :id AND unit.tenantId = :tenantId', {
        id: signed.unitId,
        tenantId,
      })
      .andWhere('unit.deviceId IS NOT NULL')
      .getOne();
    const info =
      unit?.token &&
      inspectDocument(
        signed.xml,
        readCertificate(certificateOfToken(unit.token)).publicKey,
      );
    const payable = source.draft.lines.reduce((sum, l) => sum + l.total, 0);
    const taken =
      info &&
      (await manager.exists(ZatcaDocument, {
        where: { unitId: unit.id, counter: info.counter },
      }));
    if (
      !info ||
      taken ||
      info.standard ||
      info.typeCode !== (sourceType === 'invoice' ? '388' : '381') ||
      // رقم المرتجع يعطيه السيرفر، فلا يعرفه الجهاز وقت التوقيع
      (sourceType === 'invoice' && info.number !== source.draft.number) ||
      Math.abs(info.payable - payable) > 0.02
    ) {
      this.logger.warn(
        `Device document for ${sourceType} ${sourceId} was not usable; signing on the server`,
      );
      return false;
    }
    const document = await manager.save(
      manager.create(ZatcaDocument, {
        tenantId,
        unitId: unit.id,
        sourceType,
        sourceId,
        number: info.number.slice(0, 30),
        standard: false,
        issuedAt: source.draft.issuedAt,
        uuid: info.uuid,
        counter: info.counter,
        previousHash: info.previousHash,
        hash: info.hash,
        xml: signed.xml,
        qrCode: info.qr,
        status: 'pending',
        messages: [],
      }),
    );
    if (info.counter > unit.lastCounter) {
      await manager.update(
        ZatcaUnit,
        { id: unit.id },
        { lastCounter: info.counter, lastHash: info.hash },
      );
    }
    await this.stampSource(manager, document, info.qr);
    return true;
  }

  /** الحالة على الفاتورة أو المرتجع نفسه، ورمزه إن تغيّر (undefined = كما هو) */
  private async stampSource(
    manager: EntityManager,
    document: ZatcaDocument,
    qrCode?: string | null,
  ): Promise<void> {
    await manager.query(
      `UPDATE ${SOURCE_TABLE[document.sourceType]}
          SET "zatcaStatus" = $3,
              "qrCode" = CASE WHEN $4::boolean THEN $5::text ELSE "qrCode" END
        WHERE "id" = $1 AND "tenantId" = $2`,
      [
        document.sourceId,
        document.tenantId,
        document.status,
        qrCode !== undefined,
        qrCode ?? null,
      ],
    );
  }

  // ══════════════════════════ الإرسال ══════════════════════════

  /** ما حان وقته: كل 10 ثوانٍ. دورة جارية لا تتكرر فوق نفسها */
  @Cron('*/10 * * * * *')
  async run(): Promise<void> {
    if (this.running || process.env.NODE_ENV === 'test') return;
    this.running = true;
    try {
      await this.processDue();
    } catch (error) {
      this.logger.error('ZATCA queue failed', error as Error);
    } finally {
      this.running = false;
    }
  }

  async processDue(): Promise<number> {
    const due = await this.dataSource.query<{ id: string }[]>(
      `SELECT "id" FROM zatca_documents
        WHERE "status" IN ('pending', 'blocked')
          AND ("nextAttemptAt" IS NULL OR "nextAttemptAt" <= now())
        ORDER BY "standard" DESC, "issuedAt" LIMIT ${BATCH}`,
    );
    for (let i = 0; i < due.length; i += PARALLEL) {
      await Promise.all(
        due.slice(i, i + PARALLEL).map(({ id }) => this.processSafe(id)),
      );
    }
    return due.length;
  }

  /** يرسل مستند الفاتورة الآن (بعد إصدارها): لا يُفشل الإصدار أبداً */
  async submitSource(sourceType: ZatcaSource, sourceId: string): Promise<void> {
    const document = await this.current(sourceType, sourceId).catch(() => null);
    if (document?.status === 'pending') await this.processSafe(document.id);
  }

  private async processSafe(id: string): Promise<void> {
    try {
      await this.process(id);
    } catch (error) {
      this.logger.error(`ZATCA document ${id} failed`, error as Error);
    }
  }

  private async process(id: string): Promise<void> {
    // الحجز في استعلام واحد: الطابور وإصدار متزامن لا يرسلان المستند معاً
    const claimed: [{ status: ZatcaDocumentStatus }[], number] =
      await this.dataSource.query(
        `UPDATE zatca_documents
            SET "nextAttemptAt" = now() + interval '${CLAIM_SECONDS} seconds',
                "attempts" = "attempts" + 1
          WHERE "id" = $1 AND "status" IN ('pending', 'blocked')
            AND ("nextAttemptAt" IS NULL OR "nextAttemptAt" <= now())
        RETURNING "status"`,
        [id],
      );
    if (!claimed[0].length) return;
    if (claimed[0][0].status === 'blocked' && !(await this.unblock(id))) return;

    const document = await this.dataSource.manager
      .createQueryBuilder(ZatcaDocument, 'doc')
      .addSelect('doc.xml')
      .where('doc.id = :id', { id })
      .getOneOrFail();
    const credentials = await this.credentials(document.unitId);
    if (!credentials) {
      await this.apply(document, {
        outcome: 'retry',
        messages: [
          {
            type: 'error',
            code: 'secret',
            message:
              'تعذّرت قراءة بيانات الربط المحفوظة — أعد ربط الشركة مع الهيئة',
          },
        ],
      });
      return;
    }
    const payload = {
      uuid: document.uuid,
      hash: document.hash!,
      xml: document.xml!,
      standard: document.standard,
    };
    await this.apply(
      document,
      credentials.environment === 'sandbox'
        ? await this.api.checkCompliance(credentials, payload)
        : await this.api.submit(credentials, payload),
    );
  }

  /** مستند موقوف: يُوقَّع إن استُكملت بياناته */
  private unblock(id: string): Promise<boolean> {
    return this.dataSource.transaction(async (manager) => {
      const document = await manager.findOneByOrFail(ZatcaDocument, { id });
      const unit = await this.lockServerUnit(manager, document.tenantId);
      if (!unit) return false;
      const source = await loadSource(
        manager,
        document.tenantId,
        document.sourceType,
        document.sourceId,
      );
      redate(source);
      const signed = await this.sign(
        manager,
        unit,
        document.sourceType,
        document.sourceId,
        source,
        id,
      );
      return signed.status === 'pending';
    });
  }

  private async credentials(unitId: string): Promise<ZatcaCredentials | null> {
    const unit = await this.dataSource.manager
      .createQueryBuilder(ZatcaUnit, 'unit')
      .addSelect(['unit.token', 'unit.secretEnc'])
      .where('unit.id = :unitId', { unitId })
      .getOneOrFail();
    const secret = decryptSecret(unit.secretEnc);
    return secret && unit.token
      ? { environment: unit.environment, token: unit.token, secret }
      : null;
  }

  private async apply(
    document: ZatcaDocument,
    result: SubmissionResult,
  ): Promise<void> {
    await this.dataSource.transaction(async (manager) => {
      if (result.outcome === 'retry') {
        const minutes = Math.min(
          2 ** Math.min(document.attempts - 1, 10),
          MAX_BACKOFF_MINUTES,
        );
        await manager.update(
          ZatcaDocument,
          // رد متأخر لا يمس مستنداً حُسم
          { id: document.id, status: 'pending' },
          {
            messages: result.messages,
            nextAttemptAt: minutesFromNow(minutes),
          },
        );
        return;
      }
      document.status = result.outcome;
      const clearedXml = result.clearedXml
        ? new TextDecoder().decode(fromBase64(result.clearedXml))
        : null;
      const accepted = result.outcome !== 'rejected';
      const qrCode =
        (clearedXml && qrOfXml(clearedXml)) || document.qrCode || null;
      await manager.update(
        ZatcaDocument,
        { id: document.id },
        {
          status: result.outcome,
          messages: result.messages,
          decidedAt: new Date(),
          nextAttemptAt: null,
          ...(clearedXml ? { clearedXml } : {}),
          ...(accepted ? { qrCode } : {}),
        },
      );
      await this.stampSource(
        manager,
        document,
        document.standard && accepted ? qrCode : undefined,
      );
    });
  }

  /**
   * ما ردّت به الهيئة لفاتورة ضريبية باعها جهاز كاشير. الجهاز ينتظرها ليطبعها،
   * فتُرسل الآن إن لم تُرسل بعد. null = لا مستند لها.
   */
  async deviceDocument(
    tenantId: string,
    invoiceUuid: string,
  ): Promise<Pick<ZatcaDocument, 'status' | 'qrCode' | 'messages'> | null> {
    const [invoice] = await this.dataSource.query<{ id: string }[]>(
      `SELECT "id" FROM sales_invoices WHERE "tenantId" = $1 AND "uuid" = $2`,
      [tenantId, invoiceUuid],
    );
    if (!invoice) return null;
    await this.submitSource('invoice', invoice.id);
    const document = await this.current('invoice', invoice.id, tenantId);
    return (
      document && {
        status: document.status,
        // الضريبية لا رمز لها عند العميل قبل اعتمادها
        qrCode:
          document.standard &&
          !['accepted', 'warning'].includes(document.status)
            ? null
            : document.qrCode,
        messages: document.messages,
      }
    );
  }

  // ══════════════════════════ المتابعة ══════════════════════════

  /** المستند القائم لفاتورة أو مرتجع (null = لا مستند) */
  current(
    sourceType: ZatcaSource,
    sourceId: string,
    tenantId?: string,
  ): Promise<ZatcaDocument | null> {
    return this.dataSource.manager
      .createQueryBuilder(ZatcaDocument, 'doc')
      .where('doc.sourceType = :sourceType AND doc.sourceId = :sourceId', {
        sourceType,
        sourceId,
      })
      .andWhere(`doc.status <> 'superseded'`)
      .andWhere(tenantId ? 'doc.tenantId = :tenantId' : 'true', { tenantId })
      .getOne();
  }

  /**
   * إعادة المحاولة بعد التصحيح: المرفوض يُكتب من جديد (معرّف وعدّاد جديدان)
   * بالبيانات الحالية، والموقوف والمنتظر يُجرَّبان الآن.
   */
  async retry(id: string, tenantId: string): Promise<ZatcaDocument> {
    const nextId = await this.dataSource.transaction(async (manager) => {
      const document = await manager.findOne(ZatcaDocument, {
        where: { id, tenantId },
        lock: { mode: 'pessimistic_write' },
      });
      if (!document) throw new NotFoundException('المستند غير موجود');
      if (document.status === 'pending' || document.status === 'blocked') {
        // لو كان يُرسل الآن فتكرار إرساله لا يضر: الهيئة تحسبه مرة بمعرّفه
        await manager.update(ZatcaDocument, { id }, { nextAttemptAt: null });
        return id;
      }
      if (document.status !== 'rejected') {
        throw new BadRequestException('المستند مقبول لدى الهيئة بالفعل');
      }
      const unit = await this.lockServerUnit(manager, tenantId);
      if (!unit) {
        throw new BadRequestException('الشركة غير مربوطة مع الهيئة');
      }
      const source = await loadSource(
        manager,
        tenantId,
        document.sourceType,
        document.sourceId,
      );
      await manager.update(ZatcaDocument, { id }, { status: 'superseded' });
      redate(source);
      const next = await this.sign(
        manager,
        unit,
        document.sourceType,
        document.sourceId,
        source,
      );
      return next.id;
    });
    await this.processSafe(nextId);
    return this.dataSource.manager.findOneByOrFail(ZatcaDocument, {
      id: nextId,
    });
  }

  /** ملف الفاتورة XML: نسخة الهيئة المعتمدة إن وُجدت */
  async xml(
    id: string,
    tenantId: string,
  ): Promise<{ filename: string; xml: string }> {
    const document = await this.dataSource.manager
      .createQueryBuilder(ZatcaDocument, 'doc')
      .addSelect(['doc.xml', 'doc.clearedXml'])
      .innerJoinAndSelect('doc.unit', 'unit')
      .where('doc.id = :id AND doc.tenantId = :tenantId', { id, tenantId })
      .getOne();
    const xml = document?.clearedXml ?? document?.xml;
    if (!document || !xml) throw new NotFoundException('ملف المستند غير موجود');
    // تسمية الهيئة: الرقم الضريبي_التاريخTالوقت_الرقم (بتوقيت السعودية)
    const at = new Date(document.issuedAt.getTime() + 3 * 3_600_000)
      .toISOString()
      .slice(0, 19)
      .replace(/[-:]/g, '');
    return {
      filename: `${document.unit!.taxNumber}_${at}_${document.number.replace(/[^A-Za-z0-9]/g, '-')}.xml`,
      xml: `<?xml version="1.0" encoding="UTF-8"?>\n${xml.replace(/^<\?xml[^>]*\?>\s*/, '')}`,
    };
  }
}

/**
 * فاتورة ضريبية لم تُعتمد ليست فاتورة بعد عند الهيئة: تأخذ تاريخ إعادة
 * إصدارها، ويبقى تاريخ التوريد كما وقع. المبسطة تبقى بتاريخ بيعها.
 */
function redate(source: SourceDocument): void {
  if (!source.draft.standard) return;
  source.draft.suppliedAt = source.draft.issuedAt;
  source.draft.issuedAt = new Date();
}

const minutesFromNow = (minutes: number): Date =>
  new Date(Date.now() + minutes * 60_000);

export function signerOf(
  unit: Pick<ZatcaUnit, 'privateKeyEnc' | 'token'>,
): Signer {
  const key = decryptSecret(unit.privateKeyEnc);
  if (!key || !unit.token) {
    throw new BadRequestException(
      'تعذّرت قراءة مفتاح الربط مع هيئة الزكاة والضريبة — أعد ربط الشركة من إعداداته',
    );
  }
  const privateKey = fromBase64(key);
  return {
    privateKey,
    publicKey: publicKeyDer(privateKey),
    certificate: readCertificate(certificateOfToken(unit.token)),
  };
}
