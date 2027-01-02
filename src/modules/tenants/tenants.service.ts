// src/modules/tenants/tenants.service.ts
import {
  BadRequestException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { InjectRepository, InjectEntityManager } from '@nestjs/typeorm';
import { Repository, EntityManager } from 'typeorm';

import { Tenant } from './entities/tenant.entity';
import { User } from '../users/entities/user.entity';
import { CreateTenantDto } from './dto/create-tenant.dto';
import { UpdateTenantDto } from './dto/update-tenant.dto';
import { SubscriptionsService } from '../subscriptions/subscriptions.service';
import { SubscriptionManagerService } from '../subscriptions/subscription-manager.service';
import {
  findCountry,
  getCountry,
  type CountryConfig,
} from '../../common/constants/countries';
import { taxViewOf, type TaxView } from '../../common/constants/tax';
import {
  assertCountryMovable,
  countryChangePreview,
  followNewTaxProfile,
  type CountryChangePreview,
} from './country-change';
import { normalizePhone } from '../../common/utils/phone.util';
import type { TenantLocale } from '../../common/types/auth.types';
import type { TenantBranding, TenantSeller } from './tenant-logo';
import { SubscriptionStatus } from '../../common/enums/subscription.enums';

/**
 * حالة الشركة كما تظهر لمالك المنصة: حالة آخر اشتراك، و`none` لشركة بلا اشتراك.
 */
export type TenantListStatus = SubscriptionStatus | 'none';

interface TenantSubscriptionSummary {
  /** الحالة الفعلية لآخر اشتراك (التجريبي/النشط الذي فات تاريخه = منتهٍ) */
  status: TenantListStatus;
  /** اسم خطة آخر اشتراك */
  planName: string | null;
  /** تاريخ انتهاء آخر اشتراك (فارغ = بلا نهاية) */
  subscriptionEndsAt: Date | null;
}

export type TenantListItem = Tenant & TenantSubscriptionSummary;

interface LatestSubscription {
  status: SubscriptionStatus;
  endDate: Date | null;
  planName: string | null;
}

/**
 * الانتهاء في الاشتراكات "كسول": الحالة في القاعدة تبقى تجريبي/نشط حتى يُفحص
 * الحساب. القائمة تعرض الحقيقة دون أن تكتب في القاعدة.
 */
function effectiveStatus(
  status: SubscriptionStatus,
  endDate: Date | null,
  now: Date,
): SubscriptionStatus {
  const running =
    status === SubscriptionStatus.ACTIVE || status === SubscriptionStatus.TRIAL;
  return running && endDate && endDate < now
    ? SubscriptionStatus.EXPIRED
    : status;
}

@Injectable()
export class TenantsService {
  constructor(
    @InjectRepository(Tenant)
    private readonly tenantRepository: Repository<Tenant>,
    @InjectEntityManager()
    private readonly entityManager: EntityManager,
    private readonly subscriptionsService: SubscriptionsService,
    private readonly subscriptionManager: SubscriptionManagerService,
  ) {}

  async create(
    createTenantDto: CreateTenantDto,
    manager?: EntityManager,
  ): Promise<Tenant> {
    const repo = manager
      ? manager.getRepository(Tenant)
      : this.tenantRepository;

    // العملة والمنطقة الزمنية تُشتقان من الدولة ولا تُقبلان من العميل
    const country = getCountry(createTenantDto.country);
    const tenantData = {
      companyName: createTenantDto.companyName,
      phone: this.normalizePhone(createTenantDto.phone, country),
      address: createTenantDto.address,
      country: country.code,
      currency: country.currency,
      language: createTenantDto.language ?? 'ar',
      timezone: country.timezone,
    };

    const tenant = repo.create(tenantData);
    const savedTenant = await repo.save(tenant);

    // ✅ تم تعديل المدة من 14 إلى 3 أيام هنا
    await this.subscriptionsService.createTrialSubscription(
      savedTenant.id,
      3,
      manager,
    );

    return savedTenant;
  }

  /**
   * قائمة الشركات لمالك المنصة، ومع كل شركة حالة آخر اشتراك لها
   * (استعلام واحد للكل لا استعلام لكل شركة).
   */
  async findAll(): Promise<TenantListItem[]> {
    const tenants = await this.tenantRepository.find({
      order: { created_at: 'DESC' },
    });
    return this.withSubscriptions(tenants);
  }

  /** شركة واحدة بنفس شكل صف القائمة (بعد إنشائها من لوحة مالك المنصة) */
  async findListItem(id: string): Promise<TenantListItem> {
    const [item] = await this.withSubscriptions([await this.findOne(id)], id);
    return item;
  }

  private async withSubscriptions(
    tenants: Tenant[],
    onlyTenantId?: string,
  ): Promise<TenantListItem[]> {
    const latest = await this.latestSubscriptions(onlyTenantId);
    const now = new Date();
    return tenants.map((tenant) => {
      const sub = latest.get(tenant.id);
      return Object.assign(tenant, {
        status: sub ? effectiveStatus(sub.status, sub.endDate, now) : 'none',
        planName: sub?.planName ?? null,
        subscriptionEndsAt: sub?.endDate ?? null,
      } satisfies TenantSubscriptionSummary);
    });
  }

  /** آخر اشتراك لكل شركة (الأحدث إنشاءً، وهو نفس ما يعتمد عليه الدخول) */
  private async latestSubscriptions(
    onlyTenantId?: string,
  ): Promise<Map<string, LatestSubscription>> {
    const rows = await this.entityManager.query<
      (LatestSubscription & { tenantId: string })[]
    >(
      `SELECT DISTINCT ON (s."tenantId")
              s."tenantId" AS "tenantId", s.status, s."endDate" AS "endDate",
              COALESCE(NULLIF(p."nameAr", ''), p.name) AS "planName"
         FROM subscriptions s
         LEFT JOIN plans p ON p.id = s."planId"
        WHERE $1::uuid IS NULL OR s."tenantId" = $1::uuid
        ORDER BY s."tenantId", s.created_at DESC`,
      [onlyTenantId ?? null],
    );
    return new Map(rows.map((row) => [row.tenantId, row]));
  }

  async findOne(id: string): Promise<Tenant> {
    const tenant = await this.tenantRepository.findOne({ where: { id } });
    if (!tenant) {
      throw new NotFoundException(`Tenant with ID ${id} not found`);
    }
    return tenant;
  }

  /** ما يمنع نقل الشركة لدولة أخرى وما يحتاج مراجعة بعده — بلا أي أثر */
  async countryChange(id: string, to: string): Promise<CountryChangePreview> {
    if (!findCountry(to)) throw new BadRequestException('الدولة غير مدعومة');
    const tenant = await this.findOne(id);
    return countryChangePreview(this.entityManager, id, tenant.country, to);
  }

  async update(id: string, updateTenantDto: UpdateTenantDto): Promise<Tenant> {
    const tenant = await this.findOne(id);
    const previous = tenant.country;
    const { country: countryCode, phone, ...rest } = updateTenantDto;
    Object.assign(tenant, rest);

    // تغيير الدولة ينقل معها العملة والمنطقة الزمنية
    const moved = !!countryCode && countryCode !== tenant.country;
    if (moved) {
      assertCountryMovable(
        await countryChangePreview(
          this.entityManager,
          id,
          previous,
          countryCode,
        ),
      );
      const next = getCountry(countryCode);
      tenant.country = next.code;
      tenant.currency = next.currency;
      tenant.timezone = next.timezone;
    }
    if (phone !== undefined) {
      tenant.phone = this.normalizePhone(phone, getCountry(tenant.country));
    }

    if (!moved) return this.tenantRepository.save(tenant);
    return this.entityManager.transaction(async (manager) => {
      const saved = await manager.save(tenant);
      await this.followNewLaborLaw(manager, id);
      await followNewTaxProfile(manager, id, previous, saved.country!);
      return saved;
    });
  }

  /**
   * قانون العمل (التأمينات، نهاية الخدمة، المسميات) يتبع الدولة تلقائياً؛ أما
   * النسب المخصصة ونظام كل موظف (قديم/جديد) فكانت لدولتها السابقة. ومن قفل
   * التأمينات بيده تبقى مقفولة: الانتقال لا يبدأ خصماً لم تقرره الشركة.
   */
  private async followNewLaborLaw(
    manager: EntityManager,
    tenantId: string,
  ): Promise<void> {
    {
      await manager.query(
        `UPDATE hr_settings
            SET "insuranceMode" = 'law', "insuranceBase" = NULL,
                "insuranceMinBase" = NULL, "insuranceMaxBase" = NULL,
                "insuranceEnabled" = CASE WHEN "insuranceEnabled" = false
                                          THEN false END,
                "incomeTaxEnabled" = CASE WHEN "incomeTaxEnabled" = false
                                          THEN false END,
                "minLoanAmount" = NULL
          WHERE "tenantId" = $1`,
        [tenantId],
      );
      await manager.query(
        `UPDATE salaries SET insurance_cohort = NULL, tax_opening = NULL
          WHERE tenant_id = $1`,
        [tenantId],
      );
    }
  }

  /** اسم الشركة وشعارها كما يُطبعان على الفواتير والتقارير */
  async branding(id: string): Promise<TenantBranding> {
    const tenant = await this.tenantRepository.findOne({
      where: { id },
      select: { id: true, companyName: true, logo_url: true },
    });
    if (!tenant) throw new NotFoundException('الشركة غير موجودة');
    // استعلام مباشر لا خدمة المبيعات: لا اعتماد دائري بين الموديولين
    const [seller] = await this.entityManager.query<TenantSeller[]>(
      `SELECT "sellerName" AS "name", "taxNumber", "commercialRegister",
              "address", "phone", "vatRegistered"
         FROM sales_settings WHERE "tenantId" = $1`,
      [id],
    );
    return {
      companyName: tenant.companyName,
      logo: tenant.logo_url ?? null,
      seller: seller ?? null,
    };
  }

  /** يرفع شعار الشركة أو يغيّره (null = يحذفه) */
  async setLogo(id: string, logo: string | null): Promise<TenantBranding> {
    await this.findOne(id);
    await this.tenantRepository.update({ id }, { logo_url: logo });
    return this.branding(id);
  }

  /** إعدادات دولة الشركة التي يحملها التوكن (عملة العرض، المنطقة الزمنية) */
  async findLocale(tenantId: string): Promise<TenantLocale> {
    const tenant = await this.tenantRepository.findOne({
      where: { id: tenantId },
      select: { id: true, country: true, currency: true, timezone: true },
    });
    const country = getCountry(tenant?.country);
    return {
      country: country.code,
      currency: tenant?.currency ?? country.currency,
      timezone: tenant?.timezone ?? country.timezone,
    };
  }

  /** دولة الشركة ومعها ملفها الضريبي (للواجهة — لا يدخل التوكن) */
  async findLocaleView(
    tenantId: string,
  ): Promise<TenantLocale & { tax: TaxView }> {
    const locale = await this.findLocale(tenantId);
    return { ...locale, tax: taxViewOf(locale.country) };
  }

  private normalizePhone(
    phone: string | undefined,
    country: CountryConfig,
  ): string | undefined {
    if (!phone?.trim()) return undefined;
    const normalized = normalizePhone(phone, country);
    if (!normalized) {
      throw new BadRequestException(
        `رقم الهاتف غير صالح لدولة ${country.nameAr} (+${country.dialCode})`,
      );
    }
    return normalized;
  }

  async remove(id: string): Promise<void> {
    return await this.entityManager.transaction(async (manager) => {
      const tenant = await manager.findOne(Tenant, { where: { id } });
      if (!tenant) {
        throw new NotFoundException(`Tenant with ID ${id} not found`);
      }

      await manager.softDelete(User, { tenantId: id });
      await manager.softDelete(Tenant, { id });
    });
  }

  /**
   * ✅ التحقق من نشاط الحساب يعتمد الآن كلياً على حالة الاشتراك
   */
  async isAccountActive(tenantId: string): Promise<boolean> {
    try {
      return await this.subscriptionManager.isSubscriptionActive(tenantId);
    } catch {
      // إذا لم يوجد اشتراك أو حدث خطأ، نعتبر الحساب غير نشط
      return false;
    }
  }
}
