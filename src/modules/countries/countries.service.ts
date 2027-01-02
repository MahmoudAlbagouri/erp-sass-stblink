// src/modules/countries/countries.service.ts
import {
  BadRequestException,
  Injectable,
  NotFoundException,
  OnModuleInit,
} from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import {
  COUNTRIES,
  findCountry,
  type CountryConfig,
} from '../../common/constants/countries';
import { getLabor, leaveTemplatesOf } from '../../common/constants/labor';
import {
  baseTaxProfile,
  countryToday,
  getTaxProfile,
  isCountryOpen,
  isEInvoicingOpen,
  setCountryOverrides,
  vatRateOf,
  type CountryOverride,
  type CountryTaxProfile,
} from '../../common/constants/tax';
import { DomainEvents } from '../../common/events/domain-events';
import type { UpdateCountryDto } from './dto/countries.dto';
import { CountrySetting } from './entities/country-setting.entity';

type Editable = Pick<
  CountryTaxProfile,
  'taxNumber' | 'vatRates' | 'invoiceTitles' | 'weeklyOffDays'
>;

/** ما يدعمه النظام في الدولة — من الكود نفسه، لا يُعدَّل من اللوحة */
interface CountrySupport {
  /** ربط حكومي للفواتير */
  eInvoicing: 'zatca' | null;
  /** التأمينات: تُحسب، أو تحتاج مراجعة الشركة أولاً، أو لا نظام لها */
  insurance: 'ready' | 'needs_review' | 'none';
  /** ضريبة الرواتب: تُحسب، أو لا ضريبة، أو عليها ضريبة لا يحسبها النظام بعد */
  incomeTax: 'ready' | 'none' | 'not_supported';
  /** قوالب الإجازات روجعت على قانون الدولة */
  leaveTemplates: boolean;
}

export interface CountryListItem {
  code: string;
  nameAr: string;
  currency: string;
  currencyNameAr: string;
  timezone: string;
  isOpen: boolean;
  eInvoicingOpen: boolean;
  /** النسبة السارية اليوم */
  vatRate: number;
  /** السارية الآن */
  current: Editable;
  /** الأصلية في النظام */
  defaults: Editable;
  /** الحقول التي عدّلها المالك */
  customized: (keyof Editable)[];
  support: CountrySupport;
  /** عدد الشركات المسجّلة بها */
  tenants: number;
  updatedAt: Date | null;
}

export interface StaleVat {
  fromRate: number;
  toRate: number;
  companies: { id: string; companyName: string; products: number }[];
}

const EDITABLE = [
  'taxNumber',
  'vatRates',
  'invoiceTitles',
  'weeklyOffDays',
] as const satisfies readonly (keyof Editable)[];

const editableOf = (profile: CountryTaxProfile): Editable => ({
  taxNumber: profile.taxNumber,
  vatRates: profile.vatRates,
  invoiceTitles: profile.invoiceTitles,
  weeklyOffDays: profile.weeklyOffDays,
});

@Injectable()
export class CountriesService implements OnModuleInit {
  constructor(
    @InjectRepository(CountrySetting)
    private readonly settings: Repository<CountrySetting>,
    private readonly events: DomainEvents,
  ) {}

  async onModuleInit(): Promise<void> {
    await this.reload();
  }

  /** ينقل المحفوظ إلى ذاكرة العملية: منها تقرأ بقية الموديولات بلا استعلام */
  async reload(): Promise<void> {
    const rows = await this.settings.find();
    setCountryOverrides(
      new Map<string, CountryOverride>(rows.map((row) => [row.code, row])),
    );
  }

  open(): { code: string; nameAr: string }[] {
    return COUNTRIES.filter((c) => isCountryOpen(c.code)).map(
      ({ code, nameAr }) => ({ code, nameAr }),
    );
  }

  async findAll(): Promise<CountryListItem[]> {
    const [rows, counts] = await Promise.all([
      this.settings.find(),
      this.settings.manager.query<{ country: string; count: number }[]>(
        `SELECT "country", COUNT(*)::int AS "count" FROM tenants
          WHERE "deleted_at" IS NULL GROUP BY 1`,
      ),
    ]);
    const saved = new Map(rows.map((row) => [row.code, row]));
    const tenants = new Map(counts.map((c) => [c.country, c.count]));
    return COUNTRIES.map((country) =>
      this.item(country, saved.get(country.code), tenants.get(country.code)),
    );
  }

  private item(
    country: CountryConfig,
    row: CountrySetting | undefined,
    tenants = 0,
  ): CountryListItem {
    const base = baseTaxProfile(country.code);
    const labor = getLabor(country.code);
    return {
      code: country.code,
      nameAr: country.nameAr,
      currency: country.currency,
      currencyNameAr: country.currencyNameAr,
      timezone: country.timezone,
      isOpen: isCountryOpen(country.code),
      eInvoicingOpen: isEInvoicingOpen(country.code),
      vatRate: vatRateOf(country.code),
      current: editableOf(getTaxProfile(country.code)),
      defaults: editableOf(base),
      customized: EDITABLE.filter((key) => row?.[key] != null),
      support: {
        eInvoicing: base.eInvoicing,
        insurance: !labor.insurance
          ? 'none'
          : labor.insurance.verified
            ? 'ready'
            : 'needs_review',
        incomeTax: labor.incomeTax
          ? 'ready'
          : labor.salaryTax
            ? 'not_supported'
            : 'none',
        leaveTemplates: leaveTemplatesOf(country.code).reviewed,
      },
      tenants,
      updatedAt: row?.updatedAt ?? null,
    };
  }

  private country(code: string): CountryConfig {
    const country = findCountry(code);
    if (!country) throw new NotFoundException('الدولة غير مدعومة');
    return country;
  }

  async update(
    code: string,
    dto: UpdateCountryDto,
    userId: string,
  ): Promise<CountryListItem> {
    const country = this.country(code);
    if (dto.taxNumber && dto.taxNumber.minLength > dto.taxNumber.maxLength) {
      throw new BadRequestException(
        'أقل عدد خانات للرقم الضريبي أكبر من أكثر عدد',
      );
    }
    for (const { from } of dto.vatRates ?? []) {
      // 2026-02-31 يمرّ من شكل التاريخ ولا يوجد
      if (new Date(`${from}T00:00:00Z`).toISOString().slice(0, 10) !== from) {
        throw new BadRequestException(`تاريخ السريان ${from} غير صحيح`);
      }
    }

    const row =
      (await this.settings.findOne({ where: { code: country.code } })) ??
      this.settings.create({
        code: country.code,
        isOpen: true,
        eInvoicingOpen: true,
      });
    if (dto.isOpen != null) row.isOpen = dto.isOpen;
    if (dto.eInvoicingOpen != null) row.eInvoicingOpen = dto.eInvoicingOpen;
    if (dto.taxNumber !== undefined) row.taxNumber = dto.taxNumber;
    if (dto.invoiceTitles !== undefined) row.invoiceTitles = dto.invoiceTitles;
    if (dto.weeklyOffDays !== undefined) {
      row.weeklyOffDays = dto.weeklyOffDays
        ? [...dto.weeklyOffDays].sort((a, b) => a - b)
        : null;
    }
    if (dto.vatRates !== undefined) {
      row.vatRates = dto.vatRates
        ? dto.vatRates
            .map(({ from, rate }) => ({ from, rate }))
            .sort((a, b) => a.from.localeCompare(b.from))
        : null;
    }
    row.updatedById = userId;
    await this.settings.save(row);
    await this.reload();

    const [{ count }] = await this.settings.manager.query<{ count: number }[]>(
      `SELECT COUNT(*)::int AS "count" FROM tenants
        WHERE "country" = $1 AND "deleted_at" IS NULL`,
      [country.code],
    );
    return this.item(
      country,
      await this.settings.findOneByOrFail({ code: country.code }),
      count,
    );
  }

  // ═════════════════════ تغيّر نسبة الضريبة على القائمين ═════════════════════

  /** شركات ما زالت ضريبتها الأساسية بنسبة سبقت السارية اليوم */
  async previewVat(code: string): Promise<StaleVat[]> {
    const country = this.country(code);
    const { vatRates } = getTaxProfile(country.code);
    const today = countryToday(country.code);
    const toRate = vatRateOf(country.code);
    const past = [
      ...new Set(
        vatRates
          .filter((entry) => entry.from <= today && entry.rate !== toRate)
          .map((entry) => entry.rate),
      ),
    ].filter((rate) => rate > 0);
    if (!past.length || toRate <= 0) return [];

    const rows = await this.settings.manager.query<
      { id: string; companyName: string; rate: string; products: number }[]
    >(
      `SELECT t."id", t."companyName", r."rate",
              COUNT(p."id")::int AS "products"
         FROM tax_rates r
         JOIN tenants t ON t."id" = r."tenantId" AND t."deleted_at" IS NULL
         LEFT JOIN products p ON p."taxRateId" = r."id" AND p."deletedAt" IS NULL
        WHERE t."country" = $1 AND r."deletedAt" IS NULL
          AND r."category" = 'S' AND r."rate" = ANY($2::numeric[])
        GROUP BY 1, 2, 3 ORDER BY 2`,
      [country.code, past],
    );
    return past
      .map((fromRate) => ({
        fromRate,
        toRate,
        companies: rows
          .filter((row) => Number(row.rate) === fromRate)
          .map(({ id, companyName, products }) => ({
            id,
            companyName,
            products,
          })),
      }))
      .filter((group) => group.companies.length > 0);
  }

  /**
   * ينقل ضريبة شركات الدولة من نسبة سابقة إلى السارية اليوم. الفواتير الصادرة
   * تحمل نسبتها منسوخة على أسطرها فلا تتغير؛ والأصناف تُعلَّم متغيّرة لتصل
   * النسبة الجديدة أجهزة الكاشير مع أول مزامنة.
   */
  async applyVat(
    code: string,
    fromRate: number,
  ): Promise<{ companies: number; toRate: number }> {
    const stale = (await this.previewVat(code)).find(
      (group) => group.fromRate === fromRate,
    );
    if (!stale) {
      throw new BadRequestException('لا شركات تعمل بهذه النسبة السابقة');
    }
    const { toRate } = stale;
    const ids = stale.companies.map((company) => company.id);

    await this.settings.manager.transaction(async (manager) => {
      const changed = await manager.query<[{ id: string }[], number]>(
        `UPDATE tax_rates r
            SET "rate" = $3, "updatedAt" = now(),
                "name" = CASE WHEN EXISTS (
                    SELECT 1 FROM tax_rates o
                     WHERE o."tenantId" = r."tenantId" AND o."id" <> r."id"
                       AND o."deletedAt" IS NULL
                       AND o."name" = replace(r."name", $4, $5))
                  THEN r."name" ELSE replace(r."name", $4, $5) END
          WHERE r."tenantId" = ANY($1::uuid[]) AND r."deletedAt" IS NULL
            AND r."category" = 'S' AND r."rate" = $2
        RETURNING r."id"`,
        [ids, fromRate, toRate, `${fromRate}%`, `${toRate}%`],
      );
      await manager.query(
        `UPDATE products SET "updatedAt" = now()
          WHERE "taxRateId" = ANY($1::uuid[])`,
        [changed[0].map((row) => row.id)],
      );
    });

    for (const tenantId of ids) {
      this.events.emit('tenant.vat_changed', { tenantId, fromRate, toRate });
    }
    return { companies: ids.length, toRate };
  }
}
