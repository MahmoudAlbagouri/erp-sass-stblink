// src/modules/zatca/zatca-onboarding.service.ts
// ربط الوحدات مع الهيئة: رمز تفعيل ← شهادة اختبار ← مستندات الاختبار ← الشهادة.
import {
  BadRequestException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import { randomUUID } from 'crypto';
import { DataSource, IsNull } from 'typeorm';
import { isEInvoicingOpen } from '../../common/constants/tax';
import {
  decryptSecret,
  encryptSecret,
} from '../../common/utils/secret-cipher.util';
import {
  buildCsr,
  certificateOfToken,
  complianceSamples,
  FIRST_PREVIOUS_HASH,
  newPrivateKey,
  publicKeyDer,
  readCertificate,
  toBase64,
  toHex,
  type ComplianceSample,
  type ZatcaEnvironment,
  type ZatcaParty,
} from './core';
import { ZatcaUnit } from './entities/zatca.entity';
import {
  type IssuedCertificate,
  ZatcaApiService,
  type ZatcaCredentials,
  ZatcaOnboardingError,
} from './zatca-api.service';
import {
  missingSeller,
  type SellerRow,
  sellerParty,
  sellerRow,
} from './zatca-source';

const SOLUTION = '1-STB|2-ERP';
const DEVICE_SAMPLES = 3;

export interface DeviceIdentity {
  id: string;
  tenantId: string;
  name: string;
  code: string;
}

/** ما يحتاجه الجهاز ليوقّع بنفسه */
export interface DeviceZatcaState {
  /** الشركة مربوطة: فواتيرها تحتاج توقيعاً */
  connected: boolean;
  environment: ZatcaEnvironment | null;
  seller: ZatcaParty | null;
  /** حقول طلب الشهادة، عدا المفتاح */
  request: {
    commonName: string;
    serialNumber: string;
    taxNumber: string;
    organizationUnit: string;
    organizationName: string;
    location: string;
    industry: string;
  } | null;
  unit: {
    id: string;
    certificate: string;
    lastCounter: number;
    lastHash: string;
    expiresAt: string | null;
  } | null;
}

@Injectable()
export class ZatcaOnboardingService {
  constructor(
    @InjectDataSource() private readonly dataSource: DataSource,
    private readonly api: ZatcaApiService,
  ) {}

  // ══════════════════════════ الحالة ══════════════════════════

  /** صفحة «الربط مع الهيئة»: الجاهزية، الوحدات، وحال المستندات */
  async overview(tenantId: string) {
    const manager = this.dataSource.manager;
    const seller = await sellerRow(manager, tenantId);
    const [server, devices, counts, customers, taxes, [late]] =
      await Promise.all([
        manager.findOne(ZatcaUnit, {
          where: { tenantId, deviceId: IsNull(), status: 'active' },
        }),
        manager.query<
          {
            id: string;
            name: string;
            code: string;
            lastSeenAt: Date | null;
            unitId: string | null;
            activatedAt: Date | null;
            expiresAt: Date | null;
            environment: string | null;
            documents: number;
          }[]
        >(
          `SELECT d."id", d."name", d."code", d."lastSeenAt",
                  u."id" AS "unitId", u."activatedAt", u."expiresAt", u."environment",
                  COALESCE(u."lastCounter", 0) AS "documents"
             FROM pos_devices d
             LEFT JOIN zatca_units u ON u."deviceId" = d."id" AND u."status" = 'active'
            WHERE d."tenantId" = $1 AND d."deletedAt" IS NULL AND d."isActive"
            ORDER BY d."name"`,
          [tenantId],
        ),
        manager.query<{ status: string; count: number }[]>(
          `SELECT "status", COUNT(*)::int AS "count" FROM zatca_documents
            WHERE "tenantId" = $1 AND "status" <> 'superseded' GROUP BY "status"`,
          [tenantId],
        ),
        manager.query<{ id: string; code: string; name: string }[]>(
          // منشآت ينقصها عنوان أو رقم صحيح: فاتورتها الضريبية لن تصدر
          `SELECT "id", "code", "name" FROM customers
            WHERE "tenantId" = $1 AND "deletedAt" IS NULL AND "isActive"
              AND (COALESCE("taxNumber", '') <> ''
                   OR ("idScheme" IS NOT NULL AND "idScheme" NOT IN ('NAT','GCC','IQA','PAS')))
              AND ((COALESCE("taxNumber", '') <> '' AND "taxNumber" !~ '^3\\d{13}3$')
                   OR COALESCE("nationalAddress"->>'street', '') = ''
                   OR COALESCE("nationalAddress"->>'buildingNumber', '') = ''
                   OR COALESCE("nationalAddress"->>'district', '') = ''
                   OR COALESCE("nationalAddress"->>'city', '') = ''
                   OR COALESCE("nationalAddress"->>'postalCode', '') = '')
            ORDER BY "name" LIMIT 200`,
          [tenantId],
        ),
        manager.query<{ id: string; name: string }[]>(
          `SELECT "id", "name" FROM tax_rates
            WHERE "tenantId" = $1 AND "deletedAt" IS NULL AND "isActive"
              AND "category" <> 'S' AND "exemptionCode" IS NULL ORDER BY "name"`,
          [tenantId],
        ),
        manager.query<{ count: number }[]>(
          `SELECT COUNT(*)::int AS "count" FROM zatca_documents
            WHERE "tenantId" = $1 AND "status" IN ('pending', 'blocked')
              AND NOT "standard" AND "issuedAt" < now() - interval '24 hours'`,
          [tenantId],
        ),
      ]);
    const missing = this.blockers(seller);
    return {
      applicable: seller.country === 'SA' && seller.vatRegistered,
      // مالك المنصة يوقف الربط الجديد؛ المربوط يكمل ويجدّد شهادته
      open: isEInvoicingOpen(seller.country),
      ready: missing.length === 0,
      missing,
      environments: allowedEnvironments(),
      server,
      // تغيّر الرقم الضريبي بعد الربط: الشهادة لا تخصه
      taxNumberChanged: !!server && server.taxNumber !== seller.taxNumber,
      devices,
      documents: Object.fromEntries(counts.map((c) => [c.status, c.count])),
      overdue: late.count,
      incompleteCustomers: customers,
      incompleteTaxRates: taxes,
    };
  }

  private blockers(seller: SellerRow): string[] {
    const missing = missingSeller(seller);
    if (seller.country !== 'SA') {
      missing.unshift('الربط للمنشآت السعودية فقط');
    }
    if (seller.currency !== 'SAR') missing.unshift('عملة الشركة ريال سعودي');
    if (!seller.vatRegistered) {
      missing.unshift('تفعيل التسجيل في ضريبة القيمة المضافة');
    }
    return missing;
  }

  private async readySeller(tenantId: string): Promise<SellerRow> {
    const seller = await sellerRow(this.dataSource.manager, tenantId);
    const missing = this.blockers(seller);
    if (missing.length) {
      throw new BadRequestException(
        `استكمل بيانات المنشأة أولاً: ${missing.join('، ')}`,
      );
    }
    return seller;
  }

  // ══════════════════════════ وحدة السيرفر ══════════════════════════

  private hasServer(tenantId: string): Promise<boolean> {
    return this.dataSource.manager.exists(ZatcaUnit, {
      where: { tenantId, deviceId: IsNull() },
    });
  }

  /** ربط الشركة (أو تجديد شهادتها): وحدة جديدة تحل محل العاملة */
  async connect(
    tenantId: string,
    environment: ZatcaEnvironment,
    otp: string,
  ): Promise<void> {
    if (!allowedEnvironments().includes(environment)) {
      throw new BadRequestException('بيئة الربط غير متاحة');
    }
    const row = await this.readySeller(tenantId);
    if (!isEInvoicingOpen(row.country) && !(await this.hasServer(tenantId))) {
      throw new BadRequestException(
        'الربط مع هيئة الزكاة متوقف مؤقتاً للشركات الجديدة — تواصل مع الدعم',
      );
    }
    const party = sellerParty(row);
    const id = randomUUID();
    const name = `${row.companyName} - ERP`.slice(0, 120);
    const serialNumber = `${SOLUTION}|3-${id}`;
    const privateKey = newPrivateKey();

    const issued = await guarded(async () => {
      const csr = buildCsr(
        { environment, commonName: name, serialNumber, ...requestFields(row) },
        privateKey,
      );
      const trial = await this.api.complianceCertificate(environment, csr, otp);
      const signer = {
        privateKey,
        publicKey: publicKeyDer(privateKey),
        certificate: readCertificate(certificateOfToken(trial.token)),
      };
      return this.finish(
        environment,
        trial,
        complianceSamples(party, signer, randomUUID, false),
      );
    });
    assertOwnKey(issued, publicKeyDer(privateKey));

    await this.dataSource.transaction(async (manager) => {
      // القفل: فاتورة تصدر الآن تكمل بالوحدة القديمة ثم يُستبدل
      await manager.query(
        `SELECT 1 FROM zatca_units WHERE "tenantId" = $1 AND "deviceId" IS NULL FOR UPDATE`,
        [tenantId],
      );
      await manager.update(
        ZatcaUnit,
        { tenantId, deviceId: IsNull(), status: 'active' },
        { status: 'revoked' },
      );
      await manager.save(
        manager.create(ZatcaUnit, {
          id,
          tenantId,
          deviceId: null,
          name,
          serialNumber,
          environment,
          taxNumber: row.taxNumber!,
          privateKeyEnc: encryptSecret(toBase64(privateKey)),
          lastCounter: 0,
          lastHash: FIRST_PREVIOUS_HASH,
          ...activated(issued),
        }),
      );
    });
  }

  /** مستندات الاختبار ثم الشهادة الفعلية */
  private async finish(
    environment: ZatcaEnvironment,
    trial: IssuedCertificate,
    samples: ComplianceSample[],
  ): Promise<IssuedCertificate> {
    const credentials: ZatcaCredentials = { environment, ...trial };
    for (const sample of samples) {
      const result = await this.api.checkCompliance(credentials, sample);
      if (result.outcome === 'retry') {
        throw new ZatcaOnboardingError(
          'منصة فاتورة لا ترد الآن — حاول بعد قليل',
        );
      }
      if (result.outcome === 'rejected') {
        throw new ZatcaOnboardingError(
          `لم يجتز مستند الاختبار فحص الهيئة: ${result.messages
            .filter((m) => m.type === 'error')
            .map((m) => m.message)
            .join('، ')}`,
        );
      }
    }
    // بيئة المطورين تردّ شهادة ثابتة لا تخص المفتاح: نكمل فيها بشهادة الاختبار
    return environment === 'sandbox'
      ? trial
      : this.api.productionCertificate(credentials, trial.requestId);
  }

  // ══════════════════════════ أجهزة الكاشير ══════════════════════════

  async deviceState(device: DeviceIdentity): Promise<DeviceZatcaState> {
    const { tenantId } = device;
    const manager = this.dataSource.manager;
    const server = await manager.findOne(ZatcaUnit, {
      where: { tenantId, deviceId: IsNull(), status: 'active' },
    });
    if (!server) {
      return {
        connected: false,
        environment: null,
        seller: null,
        request: null,
        unit: null,
      };
    }
    const row = await sellerRow(manager, tenantId);
    const [branch] = await manager.query<
      { nationalAddress: SellerRow['nationalAddress'] }[]
    >(
      `SELECT b."nationalAddress" FROM pos_devices d
         JOIN warehouses w ON w."id" = d."warehouseId"
         JOIN branches b ON b."id" = w."branchId"
        WHERE d."id" = $1`,
      [device.id],
    );
    const unit = await manager
      .createQueryBuilder(ZatcaUnit, 'unit')
      .addSelect('unit.token')
      .where(`unit.deviceId = :id AND unit.status = 'active'`, {
        id: device.id,
      })
      .getOne();
    return {
      connected: true,
      environment: server.environment,
      seller: sellerParty(row, branch?.nationalAddress),
      request: {
        commonName: `${device.code} - ${device.name}`.slice(0, 120),
        serialNumber: `${SOLUTION}-POS|3-${device.id}`,
        ...requestFields(row),
      },
      // ربط قديم ببيئة أو رقم ضريبي آخر: يحتاج رمزاً جديداً
      unit:
        unit?.token &&
        unit.environment === server.environment &&
        unit.taxNumber === row.taxNumber
          ? {
              id: unit.id,
              certificate: readCertificate(certificateOfToken(unit.token))
                .base64,
              lastCounter: unit.lastCounter,
              lastHash: unit.lastHash,
              expiresAt: unit.expiresAt?.toISOString() ?? null,
            }
          : null,
    };
  }

  /** الخطوة 1: الجهاز يرسل طلبه ورمز التفعيل، ومفتاحه الخاص لا يغادره */
  async beginDevice(
    device: DeviceIdentity,
    csr: string,
    otp: string,
  ): Promise<{ unitId: string; certificate: string }> {
    const state = await this.deviceState(device);
    if (!state.connected || !state.request) {
      throw new BadRequestException(
        'اربط الشركة أولاً من لوحة التحكم (الربط مع هيئة الزكاة)، ثم الأجهزة',
      );
    }
    await this.readySeller(device.tenantId);
    const trial = await guarded(() =>
      this.api.complianceCertificate(state.environment!, csr, otp),
    );
    const manager = this.dataSource.manager;
    await manager.delete(ZatcaUnit, { deviceId: device.id, status: 'pending' });
    const unit = await manager.save(
      manager.create(ZatcaUnit, {
        tenantId: device.tenantId,
        deviceId: device.id,
        name: state.request.commonName,
        serialNumber: state.request.serialNumber,
        environment: state.environment!,
        taxNumber: state.request.taxNumber,
        status: 'pending',
        token: trial.token,
        secretEnc: encryptSecret(trial.secret),
        requestId: trial.requestId,
        lastCounter: 0,
        lastHash: FIRST_PREVIOUS_HASH,
      }),
    );
    return {
      unitId: unit.id,
      certificate: readCertificate(certificateOfToken(trial.token)).base64,
    };
  }

  /** الخطوة 2: مستندات الاختبار التي وقّعها الجهاز، ثم شهادته الفعلية */
  async activateDevice(
    device: DeviceIdentity,
    unitId: string,
    samples: Omit<ComplianceSample, 'standard'>[],
  ): Promise<DeviceZatcaState> {
    const manager = this.dataSource.manager;
    const unit = await manager
      .createQueryBuilder(ZatcaUnit, 'unit')
      .addSelect(['unit.token', 'unit.secretEnc'])
      .where(
        `unit.id = :unitId AND unit.deviceId = :deviceId AND unit.status = 'pending'`,
        { unitId, deviceId: device.id },
      )
      .getOne();
    const secret = decryptSecret(unit?.secretEnc);
    if (!unit?.token || !secret) {
      throw new NotFoundException('طلب ربط الجهاز غير موجود — ابدأ من جديد');
    }
    if (samples.length !== DEVICE_SAMPLES) {
      throw new BadRequestException('مستندات الاختبار ناقصة');
    }
    const trial = { token: unit.token, secret, requestId: unit.requestId! };
    const issued = await guarded(() =>
      this.finish(
        unit.environment,
        trial,
        samples.map((sample) => ({ ...sample, standard: false })),
      ),
    );
    assertOwnKey(
      issued,
      readCertificate(certificateOfToken(trial.token)).publicKey,
    );
    await this.dataSource.transaction(async (tx) => {
      await tx.update(
        ZatcaUnit,
        { deviceId: device.id, status: 'active' },
        { status: 'revoked' },
      );
      await tx.update(ZatcaUnit, { id: unit.id }, activated(issued));
    });
    return this.deviceState(device);
  }

  /** فك ربط شاشة بجهازها: مفتاحها ضاع معها، فوحدتها لا توقّع بعد الآن */
  async revokeDevice(deviceId: string): Promise<void> {
    await this.dataSource.manager.update(
      ZatcaUnit,
      { deviceId, status: 'active' },
      { status: 'revoked' },
    );
  }
}

/** بيئة المطورين للتجربة الداخلية فقط: مستنداتها لا تصل الهيئة */
export function allowedEnvironments(): ZatcaEnvironment[] {
  return process.env.NODE_ENV === 'production'
    ? ['production', 'simulation']
    : ['production', 'simulation', 'sandbox'];
}

function requestFields(row: SellerRow) {
  const address = row.nationalAddress;
  return {
    taxNumber: row.taxNumber!,
    organizationUnit: row.sellerName!.slice(0, 64),
    organizationName: row.sellerName!.slice(0, 64),
    location:
      `${address?.buildingNumber ?? ''} ${address?.postalCode ?? ''} ${address?.city ?? ''}`
        .trim()
        .slice(0, 100),
    industry: row.industry?.trim() || 'Trading',
  };
}

function activated(issued: IssuedCertificate) {
  const certificate = readCertificate(certificateOfToken(issued.token));
  return {
    status: 'active' as const,
    token: issued.token,
    secretEnc: encryptSecret(issued.secret),
    requestId: issued.requestId,
    activatedAt: new Date(),
    expiresAt: new Date(certificate.notAfter),
  };
}

function assertOwnKey(issued: IssuedCertificate, publicKey: Uint8Array): void {
  const certificate = readCertificate(certificateOfToken(issued.token));
  if (toHex(certificate.publicKey) !== toHex(publicKey)) {
    throw new BadRequestException('شهادة الهيئة لا تخص مفتاح هذه الوحدة');
  }
}

async function guarded<T>(work: () => Promise<T>): Promise<T> {
  try {
    return await work();
  } catch (error) {
    if (error instanceof ZatcaOnboardingError) {
      throw new BadRequestException(error.message);
    }
    throw error;
  }
}
