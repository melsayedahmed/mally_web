/**
 * Assets & properties («الأصول والممتلكات»): real estate, vehicles, business
 * projects and other owned assets, valued by the user's own estimates.
 *
 * Valuation (one rule for every screen):
 * - current value: the latest estimate, of the whole asset (value basis
 *   "whole") or of the user's part only ("share");
 * - attributable value = whole × ownership % (or the share value as entered);
 * - total market value = the whole value (for a share: share ÷ ownership %);
 * - cost and unrealized gain/loss: only when a purchase price is known, on the
 *   same basis (the user's part of the price vs. the user's part of the value);
 * - counted in net worth: owned assets the user didn't leave out (sold and
 *   archived ones never are). An estimate is never income and never touches
 *   a wallet; a sale only records its date and price.
 *
 * Gold and silver, listed shares, certificates and wallets have their own
 * modules (their own values in net worth) and are never entered here.
 */
import { z } from 'zod';
import { t } from './i18n';
import { Money, type MoneyString, toPercentString } from './money';
import { isoDate, nonNegativeMoney, optionalIsoDate, optionalText, requiredText } from './validation/primitives';
import type { AssetPlanSummary } from './asset-plans';

/** Categories and their kinds. Adding a kind here is all a new asset type needs (the database stores keys). */
export const ASSET_CATEGORIES = {
  real_estate: {
    label: t('العقارات'),
    subtypes: {
      apartment: t('شقة'),
      villa: t('فيلا'),
      duplex: t('دوبلكس'),
      penthouse: t('بنتهاوس'),
      chalet: t('شاليه'),
      shop: t('محل'),
      office: t('مكتب إداري'),
      clinic: t('عيادة'),
      commercial_unit: t('وحدة تجارية أو إدارية'),
      land: t('أرض'),
      other_real_estate: t('عقار آخر'),
    },
  },
  vehicle: { label: t('السيارات والمركبات'), subtypes: { car: t('سيارة'), other_vehicle: t('مركبة أخرى') } },
  business: { label: t('المشروعات التجارية'), subtypes: { commercial_project: t('مشروع تجاري'), business_share: t('حصة في مشروع أو شركة') } },
  other: { label: t('أصول أخرى'), subtypes: { artwork: t('لوحة فنية'), watch: t('ساعة'), equipment: t('معدات وآلات'), other_valuable: t('ممتلكات ثمينة أخرى') } },
  /** The right to use a holiday unit for a period every year (inheritable), with its yearly maintenance. */
  time_share: { label: t('تايم شير'), subtypes: { time_share: t('تايم شير') } },
} as const satisfies Record<string, { label: string; subtypes: Record<string, string> }>;
export type AssetCategory = keyof typeof ASSET_CATEGORIES;
export const ASSET_CATEGORY_KEYS = Object.keys(ASSET_CATEGORIES) as [AssetCategory, ...AssetCategory[]];
export const ASSET_STATUSES = ['owned', 'sold', 'archived'] as const;
export type AssetStatus = (typeof ASSET_STATUSES)[number];
export const ASSET_STATUS_LABELS: Record<AssetStatus, string> = { owned: t('مملوك'), sold: t('مُباع'), archived: t('مؤرشف') };
export type AssetValueBasis = 'whole' | 'share';
export const AREA_UNITS = { sqm: t('متر مربع'), qirat: t('قيراط'), feddan: t('فدان') } as const;
export type AreaUnit = keyof typeof AREA_UNITS;
export const FINISHING_TYPES = { core_shell: t('بدون تشطيب'), semi_finished: t('نصف تشطيب'), fully_finished: t('تشطيب كامل'), furnished: t('مفروش') } as const;
export type FinishingType = keyof typeof FINISHING_TYPES;
/** Where a property is in its life (off-plan purchases are the norm in Egypt). */
export const PROPERTY_STATUSES = { off_plan: t('على الماكيت'), under_construction: t('تحت الإنشاء'), ready: t('جاهز للاستلام'), delivered: t('تم الاستلام'), rented: t('مؤجَّر'), resale: t('إعادة بيع') } as const;
export type PropertyStatus = keyof typeof PROPERTY_STATUSES;

export const assetSubtypeLabel = (category: string, subtype: string): string =>
  (ASSET_CATEGORIES[category as AssetCategory]?.subtypes as Record<string, string> | undefined)?.[subtype] ?? subtype;
export const assetCategoryLabel = (category: string): string => ASSET_CATEGORIES[category as AssetCategory]?.label ?? category;

// ---------------------------------------------------------------- the kind's own optional fields

const text = (max: number) => optionalText(max);
const positiveDecimal = z
  .union([z.string(), z.number()])
  .transform((v) => String(v).trim())
  .refine((v) => /^\d{1,9}(\.\d{1,2})?$/.test(v) && Number(v) > 0, { error: t('قيمة غير صالحة') })
  .nullish()
  .transform((v) => v ?? null);
const wholeNumber = (min: number, max: number) => z.coerce.number().int({ error: t('قيمة غير صالحة') }).min(min, { error: t('قيمة غير صالحة') }).max(max, { error: t('قيمة غير صالحة') }).nullish().transform((v) => v ?? null);

const optionalDate = optionalIsoDate.optional().transform((v) => v ?? null);
const choiceOf = <K extends string>(o: Record<K, string>) => z.enum(Object.keys(o) as [K, ...K[]]).nullish().transform((v) => v ?? null);
/** Every asset: a description and, for "other" kinds, the user's own name for its type. */
const common = { description: text(1000), customType: text(60) };

const monthDay = z.string().regex(/^(0[1-9]|1[0-2])-(0[1-9]|[12][0-9]|3[01])$/, { error: t('اختر اليوم والشهر') });
/** A usage period of a Time Share, every year (month-day to month-day; it may cross the new year). */
export const timeSharePeriodSchema = z.object({ label: optionalText(60), from: monthDay, to: monthDay });
export type TimeSharePeriod = z.output<typeof timeSharePeriodSchema>;
/** Who inherits or benefits (an asset's own record — never an account of the app). */
export const assetBeneficiarySchema = z.object({
  name: requiredText(80),
  relation: optionalText(60),
  sharePercent: z
    .union([z.string(), z.number()])
    .transform((v) => String(v).trim())
    .refine((v) => v === '' || (/^\d{1,3}(\.\d{1,2})?$/.test(v) && Number(v) > 0 && Number(v) <= 100), { error: t('النسبة من 0 إلى 100') })
    .nullish()
    .transform((v) => (v ? v : null)),
  notes: optionalText(200),
});
export type AssetBeneficiary = z.output<typeof assetBeneficiarySchema>;
const money = nonNegativeMoney.nullish().transform((v) => v ?? null);

/** Optional details per category (none is required; unknown keys are dropped). */
export const ASSET_DETAIL_SCHEMAS = {
  real_estate: z.object({
    ...common,
    location: text(200),
    area: positiveDecimal,
    areaUnit: choiceOf(AREA_UNITS),
    project: text(120),
    developer: text(120),
    district: text(80),
    city: text(80),
    governorate: text(80),
    building: text(40),
    unit: text(40),
    floor: text(20),
    rooms: wholeNumber(0, 100),
    bathrooms: wholeNumber(0, 50),
    finishing: choiceOf(FINISHING_TYPES),
    propertyStatus: choiceOf(PROPERTY_STATUSES),
    contractDate: optionalDate,
    expectedDelivery: optionalDate,
    actualDelivery: optionalDate,
  }),
  vehicle: z.object({ ...common, make: text(60), model: text(60), year: wholeNumber(1900, 2100), mileage: wholeNumber(0, 10_000_000) }),
  business: z.object({ ...common, location: text(200), businessType: text(80) }),
  other: z.object({ ...common, location: text(200), brand: text(80), model: text(80), serialNumber: text(80), acquisition: text(200) }),
  time_share: z.object({
    ...common,
    resort: text(120),
    location: text(200),
    unitName: text(80),
    unitNumber: text(40),
    maxPersons: wholeNumber(1, 50),
    usageAmount: wholeNumber(1, 366),
    usageUnit: z.enum(['days', 'weeks']).nullish().transform((v) => v ?? null),
    ownershipStart: optionalDate,
    ownershipEnd: optionalDate,
    maintenanceUsed: money,
    maintenanceUnused: money,
    maintenanceDueMonth: wholeNumber(1, 12),
    maintenanceDueDay: wholeNumber(1, 31),
    periods: z.array(timeSharePeriodSchema).max(12, { error: t('12 فترة على الأكثر') }).nullish().transform((v) => v ?? []),
    beneficiaries: z.array(assetBeneficiarySchema).max(20, { error: t('20 مستفيداً على الأكثر') }).nullish().transform((v) => v ?? []),
  }),
} as const satisfies Record<AssetCategory, z.ZodType>;
export type AssetDetailKey =
  | 'description'
  | 'customType'
  | 'location'
  | 'area'
  | 'areaUnit'
  | 'project'
  | 'developer'
  | 'district'
  | 'city'
  | 'governorate'
  | 'building'
  | 'unit'
  | 'floor'
  | 'rooms'
  | 'bathrooms'
  | 'finishing'
  | 'propertyStatus'
  | 'contractDate'
  | 'expectedDelivery'
  | 'actualDelivery'
  | 'make'
  | 'model'
  | 'year'
  | 'mileage'
  | 'businessType'
  | 'brand'
  | 'serialNumber'
  | 'acquisition'
  | 'resort'
  | 'unitName'
  | 'unitNumber'
  | 'maxPersons'
  | 'usageAmount'
  | 'usageUnit'
  | 'ownershipStart'
  | 'ownershipEnd'
  | 'maintenanceUsed'
  | 'maintenanceUnused'
  | 'maintenanceDueMonth'
  | 'maintenanceDueDay';
export type AssetDetails = Partial<Record<AssetDetailKey, string | number | null>> & { periods?: TimeSharePeriod[]; beneficiaries?: AssetBeneficiary[] };

// ---------------------------------------------------------------- input

const ownershipPercent = z
  .union([z.string(), z.number()])
  .transform((v) => String(v).trim())
  .refine((v) => /^\d{1,3}(\.\d{1,2})?$/.test(v) && Number(v) > 0 && Number(v) <= 100, { error: t('نسبة الملكية يجب أن تكون أكبر من 0 وحتى 100') });

const assetFields = {
  name: requiredText(120),
  purchaseDate: optionalIsoDate,
  purchasePrice: nonNegativeMoney.nullish().transform((v) => v ?? null),
  ownershipPercent: ownershipPercent.default('100'),
  valueBasis: z.enum(['whole', 'share']).optional(),
  includeInNetWorth: z.boolean().default(true),
  incomeSourceId: z.number().int().positive().nullish().transform((v) => v ?? null),
  details: z.record(z.string(), z.unknown()).default({}),
  notes: optionalText(2000),
};

/** Category and kind must match; details are checked by the category's schema (server and form). */
function refineKind(a: { category: string; subtype: string; details?: Record<string, unknown>; incomeSourceId?: number | null }, ctx: z.RefinementCtx) {
  const cat = ASSET_CATEGORIES[a.category as AssetCategory];
  if (!cat) return ctx.addIssue({ code: 'custom', message: t('نوع الأصل غير صالح'), path: ['category'] });
  if (!(a.subtype in cat.subtypes)) ctx.addIssue({ code: 'custom', message: t('نوع الأصل غير صالح'), path: ['subtype'] });
  const details = ASSET_DETAIL_SCHEMAS[a.category as AssetCategory].safeParse(a.details ?? {});
  if (!details.success) for (const i of details.error.issues) ctx.addIssue({ code: 'custom', message: i.message, path: ['details', ...i.path.map(String)] });
  if (a.incomeSourceId && a.category !== 'real_estate') ctx.addIssue({ code: 'custom', message: t('ربط مصدر دخل الإيجار متاح للعقارات فقط'), path: ['incomeSourceId'] });
}

export const assetCreateSchema = z
  .object({
    category: z.string(),
    subtype: z.string(),
    ...assetFields,
    currentValue: nonNegativeMoney,
    /** Date of the first estimate (defaults to today). */
    valuedOn: optionalIsoDate,
  })
  .superRefine(refineKind)
  .transform((a) => ({
    ...a,
    category: a.category as AssetCategory,
    valueBasis: a.valueBasis ?? defaultValueBasis(a.category as AssetCategory),
    details: ASSET_DETAIL_SCHEMAS[a.category as AssetCategory].parse(a.details) as AssetDetails,
  }));
export type AssetCreateInput = z.input<typeof assetCreateSchema>;
export type AssetCreate = z.output<typeof assetCreateSchema>;

/** Edit everything but the value (estimates go through a revaluation, so the history stays complete) and the status. */
export const assetUpdateSchema = z
  .object({ category: z.string(), subtype: z.string(), ...assetFields, valueBasis: z.enum(['whole', 'share']) })
  .superRefine(refineKind)
  .transform((a) => ({ ...a, category: a.category as AssetCategory, details: ASSET_DETAIL_SCHEMAS[a.category as AssetCategory].parse(a.details) as AssetDetails }));
export type AssetUpdate = z.output<typeof assetUpdateSchema>;

export const assetRevalueSchema = z.object({ value: nonNegativeMoney, valuedOn: isoDate, note: optionalText(500) });
export type AssetRevalue = z.output<typeof assetRevalueSchema>;

export const assetSellSchema = z.object({ soldOn: isoDate, salePrice: nonNegativeMoney.nullish().transform((v) => v ?? null) });
export type AssetSell = z.output<typeof assetSellSchema>;

export const assetStatusSchema = z.object({ status: z.enum(['owned', 'archived']) });

/** A business is usually valued as the user's share; everything else as the whole asset. */
export const defaultValueBasis = (category: AssetCategory): AssetValueBasis => (category === 'business' ? 'share' : 'whole');

// ---------------------------------------------------------------- figures

export interface AssetFigures {
  /** The user's part of the current value. */
  attributableValue: MoneyString;
  /** The whole asset's value (implied from the share when only the share is known). */
  totalMarketValue: MoneyString;
  /** The user's part of the purchase price (null: no price recorded). */
  attributableCost: MoneyString | null;
  unrealizedGain: MoneyString | null;
  unrealizedGainPercent: string | null;
  /** Sold: sale price − the user's part of the purchase price. */
  realizedGain: MoneyString | null;
}

export function assetFigures(a: { currentValue: MoneyInputLike; purchasePrice: MoneyInputLike | null; ownershipPercent: string; valueBasis: AssetValueBasis; status: AssetStatus; salePrice: MoneyInputLike | null }): AssetFigures {
  const pct = Money.of(a.ownershipPercent);
  const share = (v: MoneyInputLike) => (a.valueBasis === 'whole' ? Money.of(v).times(pct.toString()).dividedBy(100) : Money.of(v));
  const attributable = share(a.currentValue);
  const total = a.valueBasis === 'whole' ? Money.of(a.currentValue) : Money.of(a.currentValue).times(100).dividedBy(pct.toString());
  const cost = a.purchasePrice === null ? null : share(a.purchasePrice);
  const gain = cost === null || a.status === 'sold' ? null : attributable.minus(cost);
  return {
    attributableValue: attributable.toString(),
    totalMarketValue: total.toString(),
    attributableCost: cost?.toString() ?? null,
    unrealizedGain: gain?.toString() ?? null,
    unrealizedGainPercent: gain && cost ? toPercentString(gain.ratioTo(cost)) : null,
    realizedGain: a.status === 'sold' && a.salePrice !== null && cost !== null ? Money.of(a.salePrice).minus(cost).toString() : null,
  };
}
type MoneyInputLike = string;

/** Counted in net worth and in current holdings. */
export const assetCounts = (a: { status: AssetStatus; includeInNetWorth: boolean }) => a.status === 'owned' && a.includeInNetWorth;

// ---------------------------------------------------------------- API shapes

export interface AssetItem extends AssetFigures {
  id: number;
  category: AssetCategory;
  subtype: string;
  name: string;
  purchaseDate: string | null;
  purchasePrice: MoneyString | null;
  currentValue: MoneyString;
  valuedOn: string | null;
  valueBasis: AssetValueBasis;
  ownershipPercent: string;
  status: AssetStatus;
  soldOn: string | null;
  salePrice: MoneyString | null;
  includeInNetWorth: boolean;
  incomeSourceId: number | null;
  incomeSourceName: string | null;
  details: AssetDetails;
  notes: string | null;
  /** Another owned asset of the same category with the same name (a possible duplicate). */
  duplicateOf: number | null;
  /** Its payment plan's totals (null: no plan). */
  plan: AssetPlanSummary | null;
  createdAt: string;
  updatedAt: string;
}

export interface AssetValuation {
  id: number;
  valuedOn: string;
  previousValue: MoneyString | null;
  newValue: MoneyString;
  note: string | null;
  createdAt: string;
}

export interface AssetDetail {
  asset: AssetItem;
  valuations: AssetValuation[];
  /** Rent recorded as income under the linked income source (read only). */
  rental: { incomeSourceId: number; incomeSourceName: string; total: MoneyString; last12Months: MoneyString; count: number } | null;
}

export interface AssetsSummary {
  /** Owned assets counted in net worth. */
  count: number;
  /** Owned assets the user left out of net worth. */
  excludedCount: number;
  attributableValue: MoneyString;
  totalMarketValue: MoneyString;
  byCategory: { category: AssetCategory; count: number; attributableValue: MoneyString }[];
  /** What is left of the price of the counted assets bought in installments — a liability in net worth. */
  installmentsRemaining: MoneyString;
  /** The value at the end of each of the last five calendar years (the current one: today), oldest first. */
  history: AssetYearValue[];
}

/** How many calendar years the value chart covers (this year and the four before it). */
export const ASSET_HISTORY_YEARS = 5;

/**
 * Your share of the assets' value at one date, from the estimates recorded by
 * then — never today's estimate carried back. An asset counts from its first
 * estimate dated on or before that day until it is sold.
 */
export interface AssetYearValue {
  year: number;
  /** 31 December, or today for the current year. */
  asOf: string;
  /** The total of the assets with an estimate by then; null when no asset that may have been held then has one. */
  value: MoneyString | null;
  /** Assets held then with an estimate recorded by then (in the value). */
  valued: number;
  /** Assets that may have been held then without any estimate recorded by then (not in the value). */
  missing: number;
}

export interface AssetsOverview {
  assets: AssetItem[];
  summary: AssetsSummary;
}

export const EMPTY_ASSETS_SUMMARY: AssetsSummary = { count: 0, excludedCount: 0, attributableValue: '0.00', totalMarketValue: '0.00', byCategory: [], installmentsRemaining: '0.00', history: [] };

/** Totals of the assets that count, by category (every category listed, in order). */
export function summarizeAssets(items: (Pick<AssetItem, 'category' | 'status' | 'includeInNetWorth' | 'attributableValue' | 'totalMarketValue'> & { plan?: AssetPlanSummary | null })[], history: AssetsSummary['history'] = []): AssetsSummary {
  const counted = items.filter(assetCounts);
  return {
    count: counted.length,
    excludedCount: items.filter((a) => a.status === 'owned' && !a.includeInNetWorth).length,
    attributableValue: Money.sum(counted.map((a) => a.attributableValue)).toString(),
    totalMarketValue: Money.sum(counted.map((a) => a.totalMarketValue)).toString(),
    byCategory: ASSET_CATEGORY_KEYS.map((category) => {
      const inCat = counted.filter((a) => a.category === category);
      return { category, count: inCat.length, attributableValue: Money.sum(inCat.map((a) => a.attributableValue)).toString() };
    }),
    installmentsRemaining: Money.sum(counted.map((a) => a.plan?.principalRemaining ?? '0')).toString(),
    history,
  };
}
