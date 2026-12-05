/** Investment insights: validation (shared by the API and the forms) and API types. */
import { z } from 'zod';
import type { IsoDate } from '../dates';
import { FinanceDecimal, Money, type MoneyString } from '../money';
import { entityId, isoDate, nonNegativeMoney, optionalEntityId, optionalIsoDate, optionalText, requiredText } from '../validation/primitives';
import { type InvestmentsOverview, type MarketDataState, type MarketDataStatus, indexPoints } from './schemas';
import { PRICE_PATTERN, QUANTITY_PATTERN, type QuoteDataType } from './engine';
import {
  DIVIDEND_PENDING_STATUSES,
  DIVIDEND_STATUSES,
  type BenchmarkReturn,
  type DividendEntry,
  type DividendStatus,
  type DividendSummary,
  type PeriodReturn,
  type RebalancePlan,
  type RebalanceResult,
  type ReinvestmentResult,
  type ReturnPeriod,
  type RiskAnalysis,
  type Volatility,
  type Drawdown,
  dividendGross,
} from './insights';
import { t as tl } from '../i18n';

const choice = <T extends readonly [string, ...string[]]>(values: T) => z.enum(values, { error: tl('اختر قيمة من القائمة') });
const requestId = z.uuid({ error: tl('قيمة غير صالحة') }).optional();
/** Optional fee / tax: empty means none. */
const zeroMoney = z
  .union([nonNegativeMoney, z.literal(''), z.null()])
  .optional()
  .transform((v) => (v ? v : '0.00'));

const positiveDecimal = (pattern: RegExp, message: string) =>
  z
    .union([z.string(), z.number()], { error: message })
    .transform((v) => String(v).trim())
    .refine((v) => pattern.test(v) && new FinanceDecimal(v).gt(0), { error: message })
    .transform((v) => new FinanceDecimal(v).toFixed(4));
const optional = <T extends z.ZodType<string, unknown>>(schema: T) =>
  z
    .union([schema, z.literal(''), z.null()])
    .optional()
    .transform((v) => (v ? (v as string) : null));

/** Percent with up to 2 decimals within [min, max] (negative allowed when min < 0). */
const percentIn = (min: number, max: number, message: string) =>
  z
    .union([z.string(), z.number()], { error: message })
    .transform((v) => String(v).trim())
    .refine((v) => /^-?\d{1,4}(\.\d{1,2})?$/.test(v) && new FinanceDecimal(v).gte(min) && new FinanceDecimal(v).lte(max), { error: message })
    .transform((v) => new FinanceDecimal(v).toFixed(2));

// ---------------------------------------------------------------- dividends

/** Dividend per share in EGP: positive, up to 4 decimal places. */
export const dividendPerShare = positiveDecimal(PRICE_PATTERN, tl('التوزيع للسهم رقم موجب بحد أقصى 4 منازل عشرية'));
const eligibleQuantity = positiveDecimal(QUANTITY_PATTERN, tl('عدد الأسهم المستحقة رقم موجب بحد أقصى 4 منازل عشرية'));

const dividendFields = {
  perShare: dividendPerShare,
  quantity: eligibleQuantity,
  fees: zeroMoney,
  /** Withholding tax on the dividend. */
  taxes: zeroMoney,
  exDate: optionalIsoDate,
  /** Record (registration) date, when known. */
  recordDate: optionalIsoDate,
  paymentDate: isoDate,
  notes: optionalText(500),
  /** Where the terms come from (announcement link or note). */
  sourceReference: optionalText(300),
  verification: choice(['unverified', 'user_verified'] as const).default('unverified'),
};
const dividendShape = (v: { perShare: string; quantity: string; fees: string; taxes: string; exDate: IsoDate | null; paymentDate: IsoDate }, ctx: z.RefinementCtx) => {
  // Fields that failed their own validation are already reported.
  const money = /^\d+(\.\d{1,2})?$/;
  if (![v.perShare, v.quantity].every((x) => typeof x === 'string' && /^\d+(\.\d+)?$/.test(x)) || ![v.fees, v.taxes].every((x) => typeof x === 'string' && money.test(x))) return;
  const gross = Money.of(dividendGross(v.perShare, v.quantity));
  if (!gross.isPositive()) ctx.addIssue({ code: 'custom', path: ['quantity'], message: tl('إجمالي التوزيع أقل من قرش') });
  else if (gross.minus(v.fees).minus(v.taxes).isNegative()) ctx.addIssue({ code: 'custom', path: ['taxes'], message: tl('الرسوم والضرائب أكبر من إجمالي التوزيع') });
  if (v.exDate && v.exDate > v.paymentDate) ctx.addIssue({ code: 'custom', path: ['exDate'], message: tl('تاريخ الاستحقاق قبل تاريخ الصرف أو في نفس اليوم') });
};

/** A dividend record. Status "received" also records the dividend transaction (actual cash and income). */
export const investmentDividendSchema = z
  .object({ assetId: entityId, status: choice(DIVIDEND_STATUSES).default('expected'), ...dividendFields, requestId })
  .superRefine(dividendShape);
export type InvestmentDividendInput = z.output<typeof investmentDividendSchema>;

/** Editing changes a record that is not received yet (undo the receipt first to change a received one). */
export const investmentDividendUpdateSchema = z.object({ status: choice(DIVIDEND_PENDING_STATUSES), ...dividendFields }).superRefine(dividendShape);
export type InvestmentDividendUpdate = z.output<typeof investmentDividendUpdateSchema>;

/**
 * Confirm receipt: records the dividend transaction on `date` — or, to avoid
 * a double count, links a dividend transaction you already recorded.
 */
/**
 * Correct a received dividend. Changed amounts, payment date, per-share or
 * eligible shares reverse its dividend transaction (kept with the reason) and
 * record the corrected one in its place, atomically; other fields are saved
 * on the record only.
 */
export const investmentDividendCorrectSchema = z.object({ ...dividendFields, reason: optionalText(300) }).superRefine(dividendShape);
export type InvestmentDividendCorrect = z.output<typeof investmentDividendCorrectSchema>;

export const investmentDividendReceiveSchema = z.object({ date: isoDate, linkTransactionId: optionalEntityId, requestId });
export const investmentDividendUndoSchema = z.object({ reason: requiredText(300) });

// ---------------------------------------------------------------- journal

export const JOURNAL_KINDS = ['buy', 'hold', 'sell', 'watch', 'review', 'other'] as const;
export type JournalKind = (typeof JOURNAL_KINDS)[number];
export const JOURNAL_KIND_LABELS: Readonly<Record<JournalKind, string>> = {
  buy: tl('سبب شراء'),
  hold: tl('سبب احتفاظ'),
  sell: tl('سبب بيع'),
  watch: tl('متابعة سهم'),
  review: tl('مراجعة قرار'),
  other: tl('ملاحظة'),
};
export const JOURNAL_HORIZONS = ['short', 'medium', 'long'] as const;
export type JournalHorizon = (typeof JOURNAL_HORIZONS)[number];
export const JOURNAL_HORIZON_LABELS: Readonly<Record<JournalHorizon, string>> = {
  short: tl('قصير (أقل من سنة)'),
  medium: tl('متوسط (1–3 سنوات)'),
  long: tl('طويل (أكثر من 3 سنوات)'),
};

const tags = z
  .array(z.string({ error: tl('وسم غير صالح') }), { error: tl('وسوم غير صالحة') })
  .max(10, { error: tl('حتى 10 وسوم') })
  .optional()
  .transform((list) => [...new Set((list ?? []).map((t) => t.trim().replace(/\s+/g, ' ')).filter(Boolean))])
  .refine((list) => list.every((t) => t.length <= 30), { error: tl('الوسم حتى 30 حرفاً') });

export const investmentJournalSchema = z.object({
  entryDate: isoDate,
  kind: choice(JOURNAL_KINDS),
  title: requiredText(120),
  assetId: optionalEntityId,
  transactionId: optionalEntityId,
  thesis: optionalText(4000),
  /** Your own price target (an assumption, not a forecast). */
  priceTarget: optional(positiveDecimal(PRICE_PATTERN, tl('السعر المستهدف رقم موجب بحد أقصى 4 منازل عشرية'))),
  horizon: z
    .union([choice(JOURNAL_HORIZONS), z.literal(''), z.null()])
    .optional()
    .transform((v) => (v ? v : null)),
  reviewDate: optionalIsoDate,
  risks: optionalText(4000),
  assumptions: optionalText(4000),
  followUp: optionalText(4000),
  outcome: optionalText(4000),
  lessons: optionalText(4000),
  tags,
});
export type InvestmentJournalInput = z.output<typeof investmentJournalSchema>;

// ---------------------------------------------------------------- what-if scenarios

const changePercent = percentIn(-100, 1000, tl('نسبة التغير بين −100% و1000%'));
export const investmentScenarioSchema = z
  .object({
    name: requiredText(60),
    globalPercent: optional(changePercent),
    items: z
      .array(
        z.object({
          assetId: entityId,
          kind: choice(['percent', 'price'] as const),
          value: z.union([z.string(), z.number()], { error: tl('قيمة غير صالحة') }).transform((v) => String(v).trim()),
        }),
        { error: tl('قائمة غير صالحة') },
      )
      .max(100, { error: tl('حتى 100 سهم') })
      .default([]),
  })
  .superRefine((v, ctx) => {
    const seen = new Set<number>();
    v.items.forEach((it, i) => {
      if (seen.has(it.assetId)) ctx.addIssue({ code: 'custom', path: ['items', i, 'assetId'], message: tl('السهم مكرر') });
      seen.add(it.assetId);
      const ok = it.kind === 'percent' ? changePercent.safeParse(it.value).success : PRICE_PATTERN.test(it.value) && new FinanceDecimal(it.value).gt(0);
      if (!ok) ctx.addIssue({ code: 'custom', path: ['items', i, 'value'], message: it.kind === 'percent' ? tl('نسبة التغير بين −100% و1000%') : tl('السعر رقم موجب بحد أقصى 4 منازل عشرية') });
    });
  })
  .transform((v) => ({
    ...v,
    items: v.items.map((it) => ({ ...it, value: it.kind === 'percent' ? new FinanceDecimal(it.value).toFixed(2) : new FinanceDecimal(it.value).toFixed(4) })),
  }));
export type InvestmentScenarioInput = z.output<typeof investmentScenarioSchema>;

// ---------------------------------------------------------------- rebalancing targets

const targetPercent = percentIn(0, 100, tl('النسبة بين 0% و100%'));
export const investmentRebalancePlanSchema = z
  .object({
    targets: z.array(z.object({ assetId: entityId, percent: targetPercent }), { error: tl('قائمة غير صالحة') }).max(100, { error: tl('حتى 100 سهم') }),
    cashPercent: optional(targetPercent),
    remainderToCash: z.boolean().default(false),
    wholeShares: z.boolean().default(true),
  })
  .superRefine((v, ctx) => {
    const seen = new Set<number>();
    v.targets.forEach((t, i) => {
      if (seen.has(t.assetId)) ctx.addIssue({ code: 'custom', path: ['targets', i, 'assetId'], message: tl('السهم مكرر') });
      seen.add(t.assetId);
    });
    // Invalid percentages are reported on their own fields; only valid ones are added up.
    const ok = (x: unknown): x is string => typeof x === 'string' && /^\d{1,3}(\.\d{1,2})?$/.test(x);
    const sum = v.targets.reduce((a, t) => (ok(t.percent) ? a.plus(t.percent) : a), new FinanceDecimal(ok(v.cashPercent) ? v.cashPercent : 0));
    if (sum.gt(100)) ctx.addIssue({ code: 'custom', path: ['targets'], message: tl('مجموع النسب {0}% أكبر من 100%', [sum.toFixed(2)]) });
  })
  .transform((v) => ({ ...v, remainderToCash: v.cashPercent === null && v.remainderToCash }));

// ---------------------------------------------------------------- queries

const optionalDate = isoDate.optional();
export const investmentAnalysisQuerySchema = z
  .object({ from: optionalDate, to: optionalDate })
  .refine((v) => !v.from || !v.to || v.from < v.to, { error: tl('بداية الفترة قبل نهايتها'), path: ['from'] });
export const investmentReinvestmentQuerySchema = z
  .object({
    from: optionalDate,
    to: optionalDate,
    wholeShares: z
      .enum(['true', 'false'], { error: tl('قيمة غير صالحة') })
      .optional()
      .transform((v) => v !== 'false'),
  })
  .refine((v) => !v.from || !v.to || v.from < v.to, { error: tl('بداية الفترة قبل نهايتها'), path: ['from'] });
export const marketNewsQuerySchema = z.object({
  portfolioId: z.coerce.number({ error: tl('قيمة غير صالحة') }).int().positive().optional(),
  symbol: z
    .string()
    .trim()
    .toUpperCase()
    .regex(/^[A-Z0-9.]{1,20}$/, { error: tl('رمز غير صالح') })
    .optional(),
  from: optionalDate,
  to: optionalDate,
});

// ---------------------------------------------------------------- benchmarks

/**
 * The EGX sector classification (the sectors the exchange groups listed companies into). Used for your stocks' sectors
 * (concentration) and for the sector indices below. Never assigned to a stock automatically: you choose it.
 */
export const EGX_SECTORS = [
  { code: 'BANKS', ar: tl('البنوك'), en: 'Banks' },
  { code: 'NBFS', ar: tl('خدمات مالية غير مصرفية'), en: 'Non-bank Financial Services' },
  { code: 'BASIC', ar: tl('الموارد الأساسية'), en: 'Basic Resources' },
  { code: 'INDUSTRIAL', ar: tl('خدمات ومنتجات صناعية وسيارات'), en: 'Industrial Goods, Services and Automobiles' },
  { code: 'REALESTATE', ar: tl('العقارات'), en: 'Real Estate' },
  { code: 'TRAVEL', ar: tl('السياحة والترفيه'), en: 'Travel and Leisure' },
  { code: 'FOOD', ar: tl('الأغذية والمشروبات والتبغ'), en: 'Food, Beverages and Tobacco' },
  { code: 'HEALTH', ar: tl('الرعاية الصحية والأدوية'), en: 'Health Care and Pharmaceuticals' },
  { code: 'CONSTRUCTION', ar: tl('المقاولات والإنشاءات الهندسية'), en: 'Contracting and Construction Engineering' },
  { code: 'BUILDING', ar: tl('مواد البناء'), en: 'Building Materials' },
  { code: 'TRADE', ar: tl('التجارة والموزعون'), en: 'Trade and Distributors' },
  { code: 'ITMEDIA', ar: tl('الاتصالات والإعلام وتكنولوجيا المعلومات'), en: 'IT, Media and Communication Services' },
  { code: 'TEXTILE', ar: tl('المنسوجات والسلع المعمرة'), en: 'Textile and Durables' },
  { code: 'TRANSPORT', ar: tl('خدمات النقل والشحن'), en: 'Shipping and Transportation Services' },
  { code: 'EDUCATION', ar: tl('خدمات تعليمية'), en: 'Education Services' },
  { code: 'ENERGY', ar: tl('الطاقة والخدمات المساندة'), en: 'Energy and Support Services' },
  { code: 'PAPER', ar: tl('الورق ومواد التعبئة والتغليف'), en: 'Paper and Packaging' },
  { code: 'UTILITIES', ar: tl('المرافق'), en: 'Utilities' },
] as const;
export type EgxSectorCode = (typeof EGX_SECTORS)[number]['code'];

export type MarketBenchmarkKind = 'price_index' | 'total_return_index';
export type MarketBenchmarkGroup = 'main' | 'shariah' | 'sector';

/**
 * Indices you can follow and compare against. Their values come from a market-data provider when one is active, or
 * from what you enter yourself (one at a time, in bulk, pasted from Excel or a CSV file) — never invented.
 */
export const MARKET_BENCHMARKS = [
  {
    id: 'EGX30',
    name: 'EGX 30',
    currency: 'EGP',
    kind: 'price_index',
    group: 'main',
    description: tl('مؤشر أكبر 30 شركة في البورصة المصرية من حيث السيولة والنشاط — مؤشر أسعار لا يشمل توزيعات الأرباح'),
  },
  {
    id: 'EGX70EWI',
    name: 'EGX 70 EWI',
    currency: 'EGP',
    kind: 'price_index',
    group: 'main',
    description: tl('مؤشر 70 شركة تلي شركات EGX30 في البورصة المصرية، بأوزان متساوية — مؤشر أسعار لا يشمل توزيعات الأرباح'),
  },
  {
    id: 'EGX30TR',
    name: 'EGX 30 Total Return',
    currency: 'EGP',
    kind: 'total_return_index',
    group: 'main',
    description: tl('نفس شركات EGX30 مع إعادة استثمار توزيعات الأرباح — المقارنة العادلة لمحفظة تحصل على كوبونات'),
  },
  {
    id: 'EGX30CAPPED',
    name: 'EGX 30 Capped',
    currency: 'EGP',
    kind: 'price_index',
    group: 'main',
    description: tl('شركات EGX30 بحد أقصى لوزن الشركة الواحدة — مؤشر أسعار'),
  },
  {
    id: 'EGX100EWI',
    name: 'EGX 100 EWI',
    currency: 'EGP',
    kind: 'price_index',
    group: 'main',
    description: tl('أكبر 100 شركة (EGX30 وEGX70 معاً) بأوزان متساوية — مؤشر أسعار'),
  },
  {
    id: 'EGX33SHARIAH',
    name: 'EGX 33 Shariah',
    currency: 'EGP',
    kind: 'price_index',
    group: 'shariah',
    description: tl('33 شركة متوافقة مع أحكام الشريعة من بين شركات EGX100 — مؤشر أسعار'),
  },
  ...EGX_SECTORS.map((s) => ({
    id: `SEC${s.code}` as `SEC${EgxSectorCode}`,
    name: `EGX ${s.en}`,
    currency: 'EGP' as const,
    kind: 'price_index' as const,
    group: 'sector' as const,
    description: s.ar,
  })),
] as const;
export type MarketBenchmarkId = (typeof MARKET_BENCHMARKS)[number]['id'];
/** The indices in one group, in display order. */
export const benchmarksIn = (group: MarketBenchmarkGroup) => MARKET_BENCHMARKS.filter((b) => b.group === group);
export const marketBenchmarkIdSchema = z.enum(MARKET_BENCHMARKS.map((b) => b.id) as [MarketBenchmarkId, ...MarketBenchmarkId[]], { error: tl('مؤشر غير معروف') });
/** A value you enter for an index on a trading day (index points, up to 4 decimals). */
export const marketIndexManualCloseSchema = z.object({ date: isoDate, close: indexPoints });
export type MarketIndexManualCloseInput = z.output<typeof marketIndexManualCloseSchema>;
/** :id and :date of an entered value. */
export const marketIndexDayParamSchema = z.object({ id: z.string().trim().toUpperCase().pipe(marketBenchmarkIdSchema), date: isoDate });

/** :id of an index route (case-insensitive). */
export const marketIndexParamSchema = z.object({ id: z.string().trim().toUpperCase().pipe(marketBenchmarkIdSchema) });

/**
 * How far a stored index close has been checked against the provider: seen
 * once; returned again unchanged by a later refresh; or returned later with a
 * different value (the first stored value is kept and the other one shown).
 */
export const INDEX_VERIFICATION_LABELS = {
  unverified: tl('كما وصل من المزود'),
  confirmed: tl('أكده المزود في تحديث لاحق'),
  conflict: tl('المزود أعاد لاحقاً قيمة مختلفة'),
} as const;
export type IndexVerification = keyof typeof INDEX_VERIFICATION_LABELS;

// ---------------------------------------------------------------- API types

export interface InvestmentDividendRecord {
  id: number;
  portfolioId: number;
  assetId: number;
  assetName: string;
  symbol: string | null;
  status: DividendStatus;
  perShare: string;
  quantity: string;
  gross: MoneyString;
  fees: MoneyString;
  taxes: MoneyString;
  net: MoneyString;
  exDate: IsoDate | null;
  recordDate: IsoDate | null;
  paymentDate: IsoDate;
  notes: string | null;
  /** The dividend transaction (received only). */
  transactionId: number | null;
  source: 'manual' | 'provider';
  sourceReference: string | null;
  verification: 'unverified' | 'user_verified' | 'provider_verified';
  cancelledAt: string | null;
  cancelReason: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface InvestmentDividendsView {
  portfolioId: number;
  records: InvestmentDividendRecord[];
  /** Records and dividend transactions recorded directly, newest first. */
  entries: (DividendEntry & { assetName: string; symbol: string | null })[];
  summary: DividendSummary;
  /** Net dividends in the portfolio figures (equals summary.received.net). */
  figuresDividends: MoneyString;
  /** Received dividend transactions not linked to a record (can be linked when confirming a record). */
  unlinkedTransactions: { id: number; assetId: number; date: IsoDate; net: MoneyString }[];
  /** Received dividends recorded without their stock, oldest first after sorting by the page; link each to its stock once. */
  unassigned: { id: number; date: IsoDate; gross: MoneyString; fees: MoneyString; taxes: MoneyString; net: MoneyString; notes: string | null }[];
}

export interface InvestmentJournalEntry {
  id: number;
  portfolioId: number;
  entryDate: IsoDate;
  kind: JournalKind;
  title: string;
  assetId: number | null;
  assetName: string | null;
  symbol: string | null;
  transactionId: number | null;
  transaction: { id: number; type: string; tradeDate: IsoDate; quantity: string | null; unitPrice: string | null; reversed: boolean } | null;
  thesis: string | null;
  priceTarget: string | null;
  horizon: JournalHorizon | null;
  reviewDate: IsoDate | null;
  risks: string | null;
  assumptions: string | null;
  followUp: string | null;
  outcome: string | null;
  lessons: string | null;
  tags: string[];
  createdAt: string;
  updatedAt: string;
}

export interface InvestmentScenario {
  id: number;
  portfolioId: number;
  name: string;
  globalPercent: string | null;
  items: { assetId: number; kind: 'percent' | 'price'; value: string }[];
  createdAt: string;
  updatedAt: string;
}

export interface InvestmentRebalanceView {
  portfolioId: number;
  /** Null until targets are saved. */
  plan: (RebalancePlan & { updatedAt: string }) | null;
  /** The saved plan at current prices (the same calculation the page shows while editing). */
  result: RebalanceResult | null;
}

export type BenchmarkState = MarketDataState | 'no_symbol' | 'no_data';

export interface BenchmarkStatus {
  id: MarketBenchmarkId;
  name: string;
  currency: string;
  kind: MarketBenchmarkKind;
  group: MarketBenchmarkGroup;
  description: string;
  /** Your own latest entered value (shown when no provider supplies the index). */
  manualLast?: { date: IsoDate; close: string } | null;
  state: BenchmarkState;
  provider: string | null;
  providerName: string | null;
  dataType: QuoteDataType | null;
  /** Latest stored close and the one before it. */
  last: { date: IsoDate; close: string } | null;
  previous: { date: IsoDate; close: string } | null;
  change: string | null;
  changePercent: string | null;
  /** When the closes were last retrieved. */
  retrievedAt: string | null;
}

/** One stored index close (index points), as the provider reported it. */
export interface MarketIndexObservation {
  date: IsoDate;
  close: string;
  /** Only when the provider supplies them. */
  open: string | null;
  high: string | null;
  low: string | null;
  dataType: QuoteDataType;
  /** When the value was first retrieved (it is never rewritten). */
  retrievedAt: string;
  /** When a later refresh last compared it with the provider. */
  checkedAt: string | null;
  verification: IndexVerification;
  /** The different value a later refresh returned (verification = conflict). */
  conflictClose: string | null;
}

/** A value you entered for an index on a day; its changes are kept in order. */
export interface MarketIndexManualClose {
  date: IsoDate;
  close: string;
  updatedAt: string;
  updates: { recordedAt: string; action: 'set' | 'remove'; close: string | null }[];
}

/**
 * An index's stored closes, oldest first (trading days only: nothing is
 * filled in): the provider's (points, while it is active and licensed) and
 * the values you entered yourself (manual), kept apart.
 */
export interface MarketIndexHistory {
  status: BenchmarkStatus;
  unit: 'points';
  points: MarketIndexObservation[];
  manual: MarketIndexManualClose[];
}

export interface InvestmentPeriodComparison extends PeriodReturn {
  period: ReturnPeriod | 'custom';
  benchmark: BenchmarkReturn | null;
  /** Portfolio − benchmark, percentage points. */
  difference: string | null;
}

export interface StockRisk {
  assetId: number;
  name: string;
  symbol: string | null;
  /** Share of the priced portfolio (priced stocks + cash), percent. */
  weight: string | null;
  priceSource: 'manual' | 'provider';
  observations: number;
  volatility: Volatility;
  maxDrawdown: Drawdown;
}

export interface InvestmentPerformanceAnalysis {
  portfolioId: number;
  currency: 'EGP';
  asOf: IsoDate;
  valuationMode: 'holdings' | 'manual';
  periods: InvestmentPeriodComparison[];
  custom: InvestmentPeriodComparison | null;
  benchmark: BenchmarkStatus;
  risk: RiskAnalysis;
  stocks: StockRisk[];
  coverage: {
    firstDate: IsoDate | null;
    lastDate: IsoDate | null;
    /** Recorded values in the series. */
    points: number;
    openHoldings: number;
    unpricedHoldings: number;
    staleHoldings: number;
    /** At least one open holding is valued by a price you typed in. */
    manualPrices: boolean;
    /** The latest price or quote time behind the figures. */
    lastUpdate: string | null;
  };
}

export interface InvestmentReinvestmentAnalysis {
  portfolioId: number;
  from: IsoDate | null;
  to: IsoDate;
  wholeShares: boolean;
  stocks: (ReinvestmentResult & { assetId: number; name: string; symbol: string | null })[];
  totals: { retained: MoneyString; reinvested: MoneyString; difference: MoneyString; stocks: number };
}

export interface MarketNewsArticle {
  id: number;
  headline: string;
  source: string | null;
  url: string;
  publishedAt: string;
  /** When the app fetched it (not the publication time). */
  retrievedAt: string;
  symbols: string[];
  /** Your stocks the article is about. */
  related: { assetId: number; name: string; symbol: string; portfolioId: number; portfolioName: string }[];
}

export interface MarketNewsView {
  state: MarketDataState;
  provider: string | null;
  providerName: string | null;
  /** When the news list was last refreshed (and how). */
  lastRun: { status: 'ok' | 'partial' | 'failed'; finishedAt: string; detail: string | null } | null;
  /** Your stocks with a verified ticker (only those can be matched to articles). */
  trackedSymbols: number;
  articles: MarketNewsArticle[];
}

export interface DashboardHolding {
  portfolioId: number;
  portfolioName: string;
  assetId: number;
  name: string;
  symbol: string | null;
  quantity: string;
  price: { price: string; date: IsoDate; source: 'manual' | 'provider'; dataType: QuoteDataType; stale: boolean } | null;
  /** Latest session vs the previous one — provider quotes only. */
  dayChange: { value: string; percent: string | null; previousDate: IsoDate } | null;
  marketValue: MoneyString;
  priced: boolean;
  unrealized: MoneyString | null;
  unrealizedPercent: string | null;
}

export interface InvestmentDashboard {
  asOf: IsoDate;
  /** Exactly the totals of GET /api/investments (same calculation). */
  totals: InvestmentsOverview['totals'];
  holdings: DashboardHolding[];
  /** Received dividends (net) — income already in the portfolios. */
  dividends: { ytd: MoneyString; last12m: MoneyString; all: MoneyString };
  /** All active portfolios combined, time-weighted. */
  performance: {
    period: ReturnPeriod;
    twr: string | null;
    available: boolean;
    startsAtInception: boolean;
    endDate: IsoDate | null;
    /** Return on invested capital (gain ÷ peak capital), percent — the primary figure; and the gain itself. */
    capitalReturn?: string | null;
    gain?: string | null;
    smallStart?: PeriodReturn['smallStart'];
  }[];
  /** Portfolios left out of the combined performance (manual valuation not recorded from the start). */
  performanceExcluded: number;
  indices: BenchmarkStatus[];
  news: MarketNewsView;
  market: MarketDataStatus;
  /** Latest price date behind the holdings and whether any is a manual price. */
  prices: { latestDate: IsoDate | null; manual: number; provider: number; stale: number; unpriced: number };
}
