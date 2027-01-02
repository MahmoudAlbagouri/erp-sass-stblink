// src/modules/tenants/country-change.ts
// نقل شركة إلى دولة أخرى. الدولة تحدد العملة والضريبة وقانون العمل: مبلغ سُجّل
// بعملة لا يصير بعملة أخرى، فالنقل مسموح لشركة لم تسجّل حركة مالية بعد.
import { ConflictException } from '@nestjs/common';
import type { EntityManager } from 'typeorm';
import { getCountry } from '../../common/constants/countries';
import { getTaxProfile, vatRateOf } from '../../common/constants/tax';

const BY_ID = '"tenantId" = $1::uuid';
/** المسودة المحذوفة لا تمنع */
const LIVE = `${BY_ID} AND "deletedAt" IS NULL`;
const BY_SNAKE = 'tenant_id = $1::uuid';
const BY_TEXT = 'tenant_id = $1::text';

/** سجلات فيها مبالغ وقعت فعلاً: وجود أي منها يمنع النقل */
const MONEY_RECORDS: { label: string; table: string; where: string }[] = [
  ['فواتير بيع', 'sales_invoices', LIVE],
  ['مقبوضات عملاء', 'customer_payments', LIVE],
  ['فواتير شراء', 'purchase_invoices', LIVE],
  ['مدفوعات موردين', 'supplier_payments', LIVE],
  ['حركات مخزون', 'stock_movements', BY_ID],
  ['ورديات كاشير', 'pos_shifts', BY_ID],
  ['المحاسبة مفعّلة', 'accounting_settings', BY_ID],
  ['مسيرات رواتب', 'payrolls', BY_SNAKE],
  ['قروض', 'loans', BY_TEXT],
  ['سلف', 'advances', BY_TEXT],
  ['تصفيات نهاية خدمة', 'settlements', BY_TEXT],
  ['الربط مع هيئة الزكاة', 'zatca_units', LIVE],
].map(([label, table, where]) => ({ label, table, where }));

export interface CountryChangePreview {
  from: { code: string; nameAr: string; currency: string };
  to: { code: string; nameAr: string; currency: string };
  /** ما يمنع النقل (فارغة = مسموح) */
  blockers: { label: string; count: number }[];
  /** ما يبقى كما كُتب بالعملة السابقة ويحتاج مراجعة بعد النقل */
  review: { label: string; count: number }[];
}

export async function countryChangePreview(
  manager: EntityManager,
  tenantId: string,
  fromCode: string | null | undefined,
  toCode: string,
): Promise<CountryChangePreview> {
  // الأسماء ثابتة أعلاه، ولا شيء من المستخدم في نص الاستعلام. وعمود الشركة
  // نص في جداول الموارد البشرية وuuid في غيرها، فلكل منها شكله
  const counts = await manager.query<{ label: string; count: number }[]>(
    [
      ...MONEY_RECORDS.map(
        ({ label, table, where }) =>
          `SELECT '${label}' AS "label", COUNT(*)::int AS "count"
             FROM "${table}" WHERE ${where}`,
      ),
    ].join(' UNION ALL '),
    [tenantId],
  );
  const review = await manager.query<{ label: string; count: number }[]>(
    `SELECT 'أسعار أصناف' AS "label", COUNT(*)::int AS "count"
       FROM products WHERE "tenantId" = $1::uuid AND "deletedAt" IS NULL
     UNION ALL
     SELECT 'رواتب موظفين', COUNT(*)::int FROM salaries WHERE tenant_id = $1::text`,
    [tenantId],
  );
  const view = (code?: string | null) => {
    const { code: known, nameAr, currency } = getCountry(code);
    return { code: known, nameAr, currency };
  };
  const filled = (row: { count: number }) => row.count > 0;
  return {
    from: view(fromCode),
    to: view(toCode),
    blockers: counts.filter(filled),
    review: review.filter(filled),
  };
}

export function assertCountryMovable(preview: CountryChangePreview): void {
  if (!preview.blockers.length) return;
  const list = preview.blockers
    .map(({ label, count }) => `${label} (${count})`)
    .join('، ');
  throw new ConflictException(
    `لا يمكن نقل الشركة إلى ${preview.to.nameAr}: سُجّلت عليها مبالغ بعملة ${preview.from.nameAr} — ${list}. صفّر حسابها أولاً أو أنشئ شركة جديدة.`,
  );
}

/**
 * يُنقل مع الدولة ما كان يتبع القديمة: ضريبة الأصناف، التسجيل الضريبي ورقمه،
 * وعطلة الأسبوع إن بقيت على افتراضي الدولة السابقة.
 */
export async function followNewTaxProfile(
  manager: EntityManager,
  tenantId: string,
  fromCode: string | null | undefined,
  toCode: string,
): Promise<void> {
  const oldRate = vatRateOf(fromCode);
  const newRate = vatRateOf(toCode);

  const [{ used }] = await manager.query<{ used: boolean }[]>(
    `SELECT EXISTS (
       SELECT 1 FROM products p JOIN tax_rates r ON r."id" = p."taxRateId"
        WHERE r."tenantId" = $1) AS "used"`,
    [tenantId],
  );
  if (!used) {
    // تُنشأ من جديد حسب الدولة الجديدة عند أول فتح (ensureDefaults)
    await manager.query(`DELETE FROM tax_rates WHERE "tenantId" = $1`, [
      tenantId,
    ]);
  } else if (newRate > 0) {
    await manager.query(
      `UPDATE tax_rates
          SET "rate" = $3, "name" = replace("name", $4, $5),
              "updatedAt" = now()
        WHERE "tenantId" = $1 AND "deletedAt" IS NULL
          AND "category" = 'S' AND "rate" = $2`,
      [tenantId, oldRate, newRate, `${oldRate}%`, `${newRate}%`],
    );
  }

  await manager.query(
    `UPDATE sales_settings
        SET "vatRegistered" = false, "taxNumber" = NULL, "updatedAt" = now()
      WHERE "tenantId" = $1`,
    [tenantId],
  );
  await manager.query(
    `UPDATE attendance_settings SET weekly_off_days = $3::smallint[]
      WHERE tenant_id = $1 AND weekly_off_days = $2::smallint[]`,
    [
      tenantId,
      [...getTaxProfile(fromCode).weeklyOffDays],
      [...getTaxProfile(toCode).weeklyOffDays],
    ],
  );
}
