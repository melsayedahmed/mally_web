/** EGX investments: validation (shared by the API and the forms) and API types. */
import { z } from 'zod';
import type { IsoDate } from '../dates';
import { FinanceDecimal, type MoneyString } from '../money';
import { entityId, isoDate, nonNegativeMoney, optionalEntityId, optionalText, positiveMoney, requiredText } from '../validation/primitives';
import {
  type HoldingFigures,
  INVESTMENT_FUNDING_MODES,
  INVESTMENT_PRICE_SOURCES,
  INVESTMENT_VALUATION_MODES,
  type InvestmentFundingMode,
  type InvestmentPriceSource,
  type InvestmentTxType,
  type InvestmentValuationMode,
  PRICE_PATTERN,
  type PerformancePoint,
  type PortfolioFigures,
  QUANTITY_PATTERN,
  type QuoteDataType,
  type SaleResult,
} from './engine';
import type { InvestmentAccountFigures } from './account';
import type { CorporateEvent } from './engine';
import type { CashSettlement } from './settlement';
import type { ConcentrationReport } from './planning';
import { type DayChange, INVESTMENT_ALERT_CONDITIONS, type InvestmentAlertCondition, type PortfolioAllocation, type PriceChartPoint } from './analytics';
import { t } from '../i18n';

const choice = <T extends readonly [string, ...string[]]>(values: T) => z.enum(values, { error: t('اختر قيمة من القائمة') });

/** What an asset is: a stock (priced per share), a fund (valued at its NAV per unit), an ETF, or other. */
export const INVESTMENT_ASSET_TYPES = ['stock', 'fund', 'etf', 'other'] as const;
export type InvestmentAssetType = (typeof INVESTMENT_ASSET_TYPES)[number];
export const INVESTMENT_ASSET_TYPE_LABELS: Readonly<Record<InvestmentAssetType, string>> = {
  stock: t('سهم'),
  fund: t('صندوق استثمار'),
  etf: t('صندوق مؤشرات متداول (ETF)'),
  other: t('أخرى'),
};
/** Funds have no market trades: their price is the NAV per unit (سعر الوثيقة), and no daily bars or chart signals. */
export const isFundLike = (type: InvestmentAssetType | null | undefined) => type === 'fund';
const requestId = z.uuid({ error: t('قيمة غير صالحة') }).optional();

const decimal = (pattern: RegExp, message: string) =>
  z
    .union([z.string(), z.number()], { error: message })
    .transform((v) => String(v).trim())
    .refine((v) => pattern.test(v) && new FinanceDecimal(v).gt(0), { error: message })
    .transform((v) => new FinanceDecimal(v).toFixed(4));

/** Number of shares: positive, up to 4 decimal places. */
export const shareQuantity = decimal(QUANTITY_PATTERN, t('عدد الأسهم رقم موجب بحد أقصى 4 منازل عشرية'));
/** Price per share in EGP: positive, up to 4 decimal places. */
export const sharePrice = decimal(PRICE_PATTERN, t('السعر رقم موجب بحد أقصى 4 منازل عشرية'));
/** An index value in points: positive, up to 4 decimal places. */
export const indexPoints = decimal(PRICE_PATTERN, t('قيمة المؤشر رقم موجب بحد أقصى 4 منازل عشرية'));

/** Ticker as listed on EGX (letters, digits, dot), stored upper-case; empty → none. */
export const tickerSymbol = z
  .union([z.string(), z.null()])
  .optional()
  .transform((v) => (v ?? '').trim().toUpperCase())
  .refine((v) => v === '' || /^[A-Z0-9.]{1,20}$/.test(v), { error: t('الرمز من حروف إنجليزية وأرقام فقط (حتى 20)') })
  .transform((v) => (v === '' ? null : v));

const zeroMoney = nonNegativeMoney.optional().transform((v) => v ?? '0.00');
const tradeTime = z
  .union([z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, { error: t('الوقت بصيغة HH:MM') }), z.literal(''), z.null()])
  .optional()
  .transform((v) => (v ? v : null));

export const investmentPortfolioCreateSchema = z
  .object({
    name: requiredText(60),
    description: optionalText(500),
    /** Older clients only: each deposit / withdrawal now chooses its own funding (initialWalletId for the starting capital). */
    fundingMode: choice(INVESTMENT_FUNDING_MODES).default('standalone'),
    valuationMode: choice(INVESTMENT_VALUATION_MODES).default('holdings'),
    /** Optional starting capital (a deposit on initialDate). */
    initialCapital: z
      .union([positiveMoney, z.literal(''), z.null()])
      .optional()
      .transform((v) => (v ? v : null)),
    initialDate: isoDate,
    /** The wallet that pays the starting capital (none = independent funding). */
    initialWalletId: optionalEntityId,
    requestId,
  })
  .superRefine((v, ctx) => {
    if (v.initialWalletId && !v.initialCapital) ctx.addIssue({ code: 'custom', path: ['initialCapital'], message: t('حدد رأس المال الذي سيُخصم من المحفظة') });
  });
export type InvestmentPortfolioCreate = z.output<typeof investmentPortfolioCreateSchema>;

export const investmentPortfolioUpdateSchema = z.object({ name: requiredText(60), description: optionalText(500) });
/** T+N: business days until a sale's cash is available. */
/** The starting value (EGP) below which a period's time-weighted percentage is flagged; 0 = only the 10% rule. */
export const investmentPerformanceSettingsSchema = z.object({
  minStart: z
    .union([z.string(), z.number()], { error: t('أدخل مبلغًا من 0 إلى 100,000,000') })
    .transform((v) => String(v).trim().replace(/,/g, ''))
    .refine((v) => /^\d{1,9}(\.\d{1,2})?$/.test(v) && Number(v) <= 100_000_000, { error: t('أدخل مبلغًا من 0 إلى 100,000,000') }),
});
export const investmentSettlementDaysSchema = z.object({ settlementDays: z.coerce.number({ error: t('اختر عدد أيام التسوية') }).int().min(0, { error: t('بين 0 و3 أيام') }).max(3, { error: t('بين 0 و3 أيام') }) });
export type InvestmentPortfolioUpdate = z.output<typeof investmentPortfolioUpdateSchema>;

/** Changing how a portfolio is funded is always explicit. */
export const investmentFundingModeSchema = z.object({
  fundingMode: choice(INVESTMENT_FUNDING_MODES),
  confirm: z.literal(true, { error: t('أكّد تغيير طريقة التمويل') }),
});
export const investmentValuationModeSchema = z.object({ valuationMode: choice(INVESTMENT_VALUATION_MODES) });

/** Percent with up to 2 decimals, within [min, max]. */
const percent = (min: number, max: number, message: string) =>
  z
    .union([z.string(), z.number()], { error: message })
    .transform((v) => String(v).trim())
    .refine((v) => /^\d{1,4}(\.\d{1,2})?$/.test(v) && new FinanceDecimal(v).gte(min) && new FinanceDecimal(v).lte(max), { error: message })
    .transform((v) => new FinanceDecimal(v).toFixed(2));

/** Concentration warning threshold: one holding above this share of the portfolio is flagged. */
export const investmentConcentrationSchema = z.object({ limit: percent(5, 100, t('الحد نسبة بين 5% و100%')) });
export const investmentPortfolioStatusSchema = z.object({ status: choice(['active', 'archived'] as const) });

export const investmentAssetSchema = z
  .object({
    /** Required unless a catalogue security is chosen (its listed name is used then). */
    name: optionalText(120).transform((v) => (v ? v.replace(/\s+/g, ' ') : null)),
    symbol: tickerSymbol,
    /** A security from the verified provider catalogue (optional). */
    securityId: optionalEntityId,
    priceSource: choice(INVESTMENT_PRICE_SOURCES).default('manual'),
    /** Your own sector classification (optional; never filled in automatically). */
    sector: optionalText(60).transform((v) => (v ? v.replace(/\s+/g, ' ') : null)),
    /** Stock (default), fund (valued at its NAV per unit), ETF or other. */
    assetType: choice(INVESTMENT_ASSET_TYPES).default('stock'),
  })
  .superRefine((v, ctx) => {
    if (!v.name && !v.securityId) ctx.addIssue({ code: 'custom', path: ['name'], message: t('هذا الحقل مطلوب') });
    if (v.priceSource === 'provider' && !v.securityId) ctx.addIssue({ code: 'custom', path: ['priceSource'], message: t('السعر الآلي متاح فقط لسهم من قائمة الرموز الموثقة') });
  });
export type InvestmentAssetInput = z.output<typeof investmentAssetSchema>;

const base = { tradeDate: isoDate, tradeTime, notes: optionalText(500), requestId };

/**
 * What a stand-alone fee was for. Trading commissions are not here: they stay on their purchase / sale. A platform
 * subscription (e.g. Thndr's monthly / yearly plan) is kept apart from commissions and other costs in every report.
 */
export const INVESTMENT_FEE_CATEGORIES = ['platform_subscription', 'settlement', 'bank', 'custody', 'other'] as const;
export type InvestmentFeeCategory = (typeof INVESTMENT_FEE_CATEGORIES)[number];
export const INVESTMENT_FEE_CATEGORY_LABELS: Readonly<Record<InvestmentFeeCategory, string>> = {
  platform_subscription: t('اشتراك منصة التداول (ثاندر وغيرها)'),
  settlement: t('رسوم تسوية'),
  bank: t('رسوم بنكية وتحويل'),
  custody: t('رسوم حفظ'),
  other: t('رسوم أخرى'),
};
const feeCategoryInput = z
  .preprocess((v) => (v === '' || v === undefined ? null : v), z.enum(INVESTMENT_FEE_CATEGORIES, { error: t('نوع الرسوم غير صالح') }).nullable())
  .optional()
  .transform((v) => v ?? null);
/** Classify a recorded stand-alone fee (only its category changes). */
export const investmentFeeCategorySchema = z.object({ feeCategory: feeCategoryInput });
const trade = { ...base, assetId: entityId, quantity: shareQuantity, unitPrice: sharePrice, fees: zeroMoney, taxes: zeroMoney };

export const investmentTransactionSchema = z.discriminatedUnion(
  'type',
  [
    z.object({
      type: z.literal('buy'),
      ...trade,
      /** Record a capital deposit of the purchase cost on the same date (stand-alone, no wallet). */
      fundFromNewCapital: z.boolean().default(false),
    }),
    z.object({ type: z.literal('sell'), ...trade }),
    /** assetId empty = an unassigned dividend (cash in, linked to its stock later). */
    z.object({ type: z.literal('dividend'), ...base, assetId: optionalEntityId, amount: positiveMoney, fees: zeroMoney, taxes: zeroMoney }),
    z.object({ type: z.literal('deposit'), ...base, amount: positiveMoney, walletId: optionalEntityId }),
    z.object({ type: z.literal('withdrawal'), ...base, amount: positiveMoney, walletId: optionalEntityId }),
    /** feeCategory: what the fee was for (the broker's subscription, settlement, bank, custody, other); empty = not classified. */
    z.object({ type: z.literal('fee'), ...base, amount: positiveMoney, assetId: optionalEntityId, feeCategory: feeCategoryInput }),
    z.object({ type: z.literal('tax'), ...base, amount: positiveMoney, assetId: optionalEntityId }),
  ],
  { error: t('نوع العملية غير صالح') },
);
export type InvestmentTransactionInput = z.output<typeof investmentTransactionSchema>;

export const investmentReverseSchema = z.object({ reason: requiredText(300) });
/** A transaction's note only: no amount, date or quantity changes (those go through a correction). */
export const investmentTransactionNotesSchema = z.object({ notes: optionalText(500) });
/** The stock an unassigned dividend came from (set once). */
export const dividendStockSchema = z.object({ assetId: entityId });
/** Correct a transaction: reverse it and record the corrected one, atomically. */
export const investmentCorrectSchema = z.object({ reason: requiredText(300), transaction: investmentTransactionSchema });

/** A reading's time of day: "HH:MM", or "HH:MM:SS" to the second (24-hour, application timezone). */
export const READING_TIME_PATTERN = /^([01]\d|2[0-3]):[0-5]\d(:[0-5]\d)?$/;
/** The one way a reading's time is written: "HH:MM" when its seconds are zero, else "HH:MM:SS" (sorts as text). */
export const canonicalReadingTime = (time: string): string => (time.length === 8 && time.endsWith(':00') ? time.slice(0, 5) : time);
/** A reading's time of day (see READING_TIME_PATTERN); empty = no time (the day's price). */
const readingTime = z.preprocess(
  (v) => (v === '' || v === undefined ? null : v),
  z
    .string()
    .regex(READING_TIME_PATTERN, { error: t('الوقت بصيغة HH:MM أو HH:MM:SS') })
    .transform(canonicalReadingTime)
    .nullable(),
);
/** An optional price of the day (open / high / low): empty → none. */
const optionalBarPrice = z.preprocess((v) => (v === '' || v === undefined ? null : v), sharePrice.nullable());
/** A day's traded volume in shares: a whole number ≥ 0 (thousands separators allowed); empty → none. */
export const optionalVolume = z.preprocess(
  (v) => (v === '' || v === undefined ? null : typeof v === 'string' ? v.replace(/[,\s]/g, '') : v),
  z
    .union([z.string(), z.number()], { error: t('حجم التداول رقم صحيح موجب') })
    .transform((v) => String(v).trim())
    .refine((v) => /^\d{1,20}$/.test(v), { error: t('حجم التداول رقم صحيح موجب') })
    .transform((v) => String(BigInt(v)))
    .nullable(),
);

/** The day's open / high / low must contain the close and each other; an intraday reading (with a time) has none. */
export function barProblems(v: { price: string; priceTime?: string | null; open?: string | null; high?: string | null; low?: string | null; volume?: string | null }): { path: string; message: string }[] {
  const out: { path: string; message: string }[] = [];
  const has = (x: string | null | undefined): x is string => x !== null && x !== undefined;
  if (v.priceTime && (has(v.open) || has(v.high) || has(v.low) || has(v.volume))) out.push({ path: 'priceTime', message: t('الفتح والأعلى والأقل والحجم لسعر اليوم فقط (بدون وقت)') });
  const d = (x: string) => new FinanceDecimal(x);
  if (has(v.high) && has(v.low) && d(v.high).lt(v.low)) out.push({ path: 'high', message: t('الأعلى لا يقل عن الأقل') });
  if (has(v.high) && (d(v.high).lt(v.price) || (has(v.open) && d(v.high).lt(v.open)))) out.push({ path: 'high', message: t('الأعلى لا يقل عن الإغلاق أو الفتح') });
  if (has(v.low) && (d(v.low).gt(v.price) || (has(v.open) && d(v.low).gt(v.open)))) out.push({ path: 'low', message: t('الأقل لا يزيد عن الإغلاق أو الفتح') });
  return out;
}

/** A manual price: one per stock and day without a time, or any number of readings with different times. */
export const investmentPriceSchema = z
  .object({
    price: sharePrice,
    priceDate: isoDate,
    priceTime: readingTime,
    note: optionalText(300),
    open: optionalBarPrice.optional().transform((v) => v ?? null),
    high: optionalBarPrice.optional().transform((v) => v ?? null),
    low: optionalBarPrice.optional().transform((v) => v ?? null),
    volume: optionalVolume.optional().transform((v) => v ?? null),
    /** One id per price the app saves: the same price sent again (a retry after a lost answer) is not saved twice. */
    requestId,
  })
  .superRefine((v, ctx) => {
    for (const p of barProblems(v)) ctx.addIssue({ code: 'custom', path: [p.path], message: p.message });
  });
export type InvestmentPriceInput = z.output<typeof investmentPriceSchema>;

/**
 * What follows a saved price (sent beside the response's data): the portfolio's decision check and its figures.
 * 'done': both ran (decisionCheck says whether the check itself succeeded). 'failed': the price IS saved, but its
 * figures could not be built now (data is null) — call retry (POST, no body): it never saves the price again.
 */
export interface PriceWriteFollowUp {
  status: 'done' | 'failed';
  decisionCheck: 'done' | 'failed' | 'skipped' | 'unknown';
  /** The follow-up alone, to call again (null when nothing needs retrying). */
  retry: string | null;
}

export const investmentValuationSchema = z.object({ valuationDate: isoDate, value: nonNegativeMoney, note: optionalText(300) });
export type InvestmentValuationInput = z.output<typeof investmentValuationSchema>;

const optionalPrice = z
  .union([sharePrice, z.literal(''), z.null()])
  .optional()
  .transform((v) => (v ? v : null));
const optionalPercent = z
  .union([percent(0.01, 1000, t('النسبة بين 0.01% و1000%')), z.literal(''), z.null()])
  .optional()
  .transform((v) => (v ? v : null));

const alertRule = {
  condition: choice(INVESTMENT_ALERT_CONDITIONS),
  /** price_above / price_below / near_price (the stop-loss or target it watches). */
  targetPrice: optionalPrice,
  /** change_up / change_down: the price the change is measured from, and by how much (near_price: how close; day_move: how big a move). */
  referencePrice: optionalPrice,
  changePercent: optionalPercent,
  note: optionalText(200),
};
/** Which fields each alert rule uses. */
export const ALERT_RULE_FIELDS: Readonly<Record<InvestmentAlertCondition, { target: boolean; reference: boolean; percent: boolean }>> = {
  price_above: { target: true, reference: false, percent: false },
  price_below: { target: true, reference: false, percent: false },
  change_up: { target: false, reference: true, percent: true },
  change_down: { target: false, reference: true, percent: true },
  near_price: { target: true, reference: false, percent: true },
  day_move: { target: false, reference: false, percent: true },
};
const alertShape = (v: { condition: InvestmentAlertCondition; targetPrice: string | null; referencePrice: string | null; changePercent: string | null }, ctx: z.RefinementCtx) => {
  const f = ALERT_RULE_FIELDS[v.condition];
  if (f.target && !v.targetPrice) ctx.addIssue({ code: 'custom', path: ['targetPrice'], message: t('أدخل السعر المستهدف') });
  if (f.reference && !v.referencePrice) ctx.addIssue({ code: 'custom', path: ['referencePrice'], message: t('أدخل السعر المرجعي') });
  if (f.percent && !v.changePercent) ctx.addIssue({ code: 'custom', path: ['changePercent'], message: t('أدخل نسبة التغير') });
  if ((v.condition === 'change_down' || v.condition === 'near_price' || v.condition === 'day_move') && v.changePercent && new FinanceDecimal(v.changePercent).gte(100)) {
    ctx.addIssue({ code: 'custom', path: ['changePercent'], message: v.condition === 'change_down' ? t('نسبة الانخفاض أقل من 100%') : t('النسبة أقل من 100%') });
  }
};
const clearUnused = <T extends { condition: InvestmentAlertCondition; targetPrice: string | null; referencePrice: string | null; changePercent: string | null }>(v: T): T => {
  const f = ALERT_RULE_FIELDS[v.condition];
  return { ...v, targetPrice: f.target ? v.targetPrice : null, referencePrice: f.reference ? v.referencePrice : null, changePercent: f.percent ? v.changePercent : null };
};

/** A price alert on one stock of a portfolio (owned or only watched). */
export const investmentAlertSchema = z.object({ assetId: entityId, ...alertRule }).superRefine(alertShape).transform(clearUnused);
export type InvestmentAlertInput = z.output<typeof investmentAlertSchema>;
/** Editing an alert changes its rule (the stock stays) and arms it again. */
export const investmentAlertUpdateSchema = z.object(alertRule).superRefine(alertShape).transform(clearUnused);
export type InvestmentAlertUpdate = z.output<typeof investmentAlertUpdateSchema>;
export const investmentAlertEnabledSchema = z.object({ enabled: z.boolean({ error: t('قيمة غير صالحة') }) });

export const marketSecuritySearchSchema = z.object({ q: z.string().trim().max(40, { error: t('نص البحث طويل') }).default('') });

// ---------------------------------------------------------------- API types

export interface InvestmentPortfolio {
  id: number;
  name: string;
  description: string | null;
  currency: 'EGP';
  fundingMode: InvestmentFundingMode;
  valuationMode: InvestmentValuationMode;
  status: 'active' | 'archived';
  /** Concentration warning threshold for one stock, percent of the portfolio (e.g. "25.00"). */
  concentrationLimit: string;
  /** Higher-severity threshold for one stock (e.g. "40.00"). */
  concentrationHighLimit: string;
  /** Warning threshold for one sector (your classification), e.g. "50.00". */
  sectorLimit: string;
  /** Business days until a sale's cash is available (T+0 … T+3). */
  settlementDays: number;
  /**
   * Performance: a period starting below this value (EGP) has its time-weighted return also measured from the first
   * day the portfolio reached it ("0" turns the absolute minimum off; 10% of the period's peak capital still applies).
   */
  performanceMinStart: string;
  createdAt: string;
  updatedAt: string;
}

/** A listed EGX security from the configured provider's symbol list (never typed in by hand). */
export interface MarketSecurity {
  id: number;
  exchange: 'EGX';
  symbol: string;
  nameEn: string | null;
  nameAr: string | null;
  isin: string | null;
  currency: string;
  provider: string;
  /** The source's classification (English; shown translated): e.g. Finance / Regional Banks. */
  sector?: string | null;
  industry?: string | null;
  verifiedAt: string;
}

export interface MarketQuote {
  securityId: number;
  symbol: string;
  price: string;
  currency: string;
  marketDate: IsoDate;
  marketTime: string | null;
  retrievedAt: string;
  provider: string;
  dataType: QuoteDataType;
  stale: boolean;
}

export interface InvestmentAsset {
  id: number;
  portfolioId: number;
  name: string;
  symbol: string | null;
  securityId: number | null;
  priceSource: InvestmentPriceSource;
  /** Your own sector classification, if you entered one. */
  sector: string | null;
  /** Stock, fund (priced at its NAV per unit), ETF or other. */
  assetType: InvestmentAssetType;
  security: MarketSecurity | null;
  /** Its prices arrive automatically (a listed stock the price sources read): typing them is not needed. */
  autoPrices?: AutoPriceInfo | null;
  createdAt: string;
}

/** A stock or index whose prices arrive automatically: who reads them, from which day, and the last time one arrived. */
export interface AutoPriceInfo {
  source: string;
  /** The first day with an automatic price; prices from this day on are not typed. */
  since: IsoDate;
  /** When the last price arrived. */
  lastAt: string;
}

export interface InvestmentTransaction {
  id: number;
  portfolioId: number;
  assetId: number | null;
  assetName: string | null;
  type: InvestmentTxType;
  tradeDate: IsoDate;
  tradeTime: string | null;
  quantity: string | null;
  unitPrice: string | null;
  grossAmount: MoneyString;
  fees: MoneyString;
  taxes: MoneyString;
  /** Cash effect (buy: paid in total; sell / dividend: received after costs). */
  netAmount: MoneyString;
  notes: string | null;
  /** Linked mode: the wallet the money came from / went to. */
  walletId: number | null;
  walletName: string | null;
  correctsId: number | null;
  reversedAt: string | null;
  reversalReason: string | null;
  createdAt: string;
  /** The subscription application this belongs to (payment, refund, delivered shares, kept charges, or the wallet move that funded / received it). */
  subscriptionId: number | null;
  /** Bank / broker reference of a subscription payment or refund, or a rights sale. */
  externalReference: string | null;
  /** cloud_deposit / cloud_withdrawal: the savings-cloud transaction this cash transfer belongs to. */
  cloudTransactionId: number | null;
  /** A stand-alone fee: what it was for (null = not classified). */
  feeCategory: InvestmentFeeCategory | null;
}

export interface InvestmentPriceRecord {
  id: number;
  assetId: number;
  price: string;
  priceDate: IsoDate;
  /** The reading's time of day ("HH:MM", or "HH:MM:SS" to the second; application timezone), or null for a day's price without a time. */
  priceTime: string | null;
  note: string | null;
  /** The day's open / high / low / volume, when entered (end-of-day prices only). */
  open: string | null;
  high: string | null;
  low: string | null;
  volume: string | null;
  /** How it was entered: one at a time, the bulk screen, pasted from Excel, a CSV file, or automatically ('auto'). */
  entryMethod: PriceEntryMethod;
  /** An automatic price: the service it came from. */
  autoSource?: string | null;
  createdAt: string;
  updatedAt: string;
}

export const PRICE_ENTRY_METHODS = ['single', 'bulk', 'paste', 'csv', 'auto'] as const;
export type PriceEntryMethod = (typeof PRICE_ENTRY_METHODS)[number];

export interface InvestmentValuation {
  id: number;
  portfolioId: number;
  valuationDate: IsoDate;
  value: MoneyString;
  note: string | null;
  createdAt: string;
  updatedAt: string;
}

export type MarketDataState = 'not_configured' | 'pending_license' | 'active';

export interface MarketDataStatus {
  state: MarketDataState;
  provider: string | null;
  providerName: string | null;
  dataType: QuoteDataType | null;
  /** Verified securities in the catalogue. */
  securities: number;
  lastRun: { kind: string; status: 'ok' | 'partial' | 'failed'; finishedAt: string; detail: string | null } | null;
}

export interface InvestmentHolding extends HoldingFigures {
  asset: InvestmentAsset;
  /** The latest manual price and the latest provider quote, whichever values the holding (see asset.priceSource). */
  manualPrice: InvestmentPriceRecord | null;
  providerQuote: MarketQuote | null;
}

export interface InvestmentPortfolioSummary {
  portfolio: InvestmentPortfolio;
  figures: PortfolioFigures;
  /** The account as one whole: cash, reserved, stocks and savings clouds (see account.ts). */
  account: InvestmentAccountFigures;
  openHoldings: number;
  /** Wallets money moved to / from (linked mode). */
  linkedWallets: { id: number; name: string }[];
}

export interface InvestmentPortfolioDetail extends InvestmentPortfolioSummary {
  assets: InvestmentAsset[];
  holdings: InvestmentHolding[];
  transactions: InvestmentTransaction[];
  valuations: InvestmentValuation[];
  /** Each stock's latest recorded price, newest first (the whole list is paged: GET /api/investments/portfolios/:id/prices). */
  prices: InvestmentPriceRecord[];
  /** How many prices the portfolio has recorded in all. */
  priceCount: number;
  performance: PerformancePoint[];
  market: MarketDataStatus;
  /** Each sale's cost of the shares sold and realized result (weighted average cost). */
  sales: SaleResult[];
  /** By market value; unpriced holdings are excluded from percentages and disclosed. */
  allocation: PortfolioAllocation;
  /** Today's change — provider market quotes of the current session only. */
  dayChange: DayChange;
  /** Stock and sector concentration against the portfolio's thresholds. */
  concentration: ConcentrationReport;
  /** Applied corporate actions (bonus, split, spin-off) as the engine replays them — every replay of this history includes them. */
  corporateEvents: CorporateEvent[];
  /** Cash split into available and still settling (T+N); the cash total is unchanged. */
  settlement: CashSettlement;
}

/** Recorded prices of one stock, for its chart. */
export interface InvestmentPriceHistory {
  assetId: number;
  /** Which source values the holding (and draws the main line). */
  valuedBy: 'manual' | 'provider';
  points: PriceChartPoint[];
  /** The other source's prices, for reference (e.g. manual entries of a provider-priced stock). */
  reference: PriceChartPoint[];
  /** Your recorded purchases and sales (prices you entered, not exchange executions). */
  trades: { id: number; date: IsoDate; type: 'buy' | 'sell'; quantity: string; unitPrice: string }[];
  averageCost: string | null;
  market: MarketDataStatus;
}

export type InvestmentAlertStatus = 'active' | 'triggered' | 'disabled';

export interface InvestmentAlert {
  id: number;
  assetId: number;
  portfolioId: number;
  portfolioName: string;
  assetName: string;
  symbol: string | null;
  condition: InvestmentAlertCondition;
  /** The price the alert fires at (computed for percentage alerts; the watched price for near_price; null for day_move). */
  targetPrice: string | null;
  referencePrice: string | null;
  changePercent: string | null;
  note: string | null;
  enabled: boolean;
  status: InvestmentAlertStatus;
  createdAt: string;
  updatedAt: string;
  /** Only prices recorded after this moment can trigger the alert. */
  armedAt: string;
  triggeredAt: string | null;
  triggeredPrice: string | null;
  triggeredPriceDate: IsoDate | null;
  triggeredSource: 'manual' | 'provider' | null;
  lastCheckedAt: string | null;
  /** The stock's current price (the one that values it), with when it was recorded. */
  currentPrice: { price: string; date: IsoDate; source: 'manual' | 'provider'; stale: boolean; observedAt: string } | null;
  /** The current price already meets the rule (it fires on the next qualifying update). */
  meetsNow: boolean;
}

export interface InvestmentsOverview {
  portfolios: InvestmentPortfolioSummary[];
  /** Active portfolios only; each figure sums the portfolios that have it. */
  totals: {
    portfolios: number;
    value: MoneyString;
    contributions: MoneyString;
    netInvested: MoneyString;
    /** Cost of the shares still held (each holding belongs to exactly one portfolio, so nothing is counted twice). */
    costBasis: MoneyString;
    /** Shares still held × latest price (unpriced positions at cost). */
    holdingsValue: MoneyString;
    openHoldings: number;
    totalReturn: MoneyString;
    returnPercent: string | null;
    realized: MoneyString;
    unrealized: MoneyString;
    dividends: MoneyString;
    cash: MoneyString;
    /** Paid for subscriptions, not yet shares, kept charges or refunds (part of value, never market value). */
    subscriptionFunds: MoneyString;
    /** Portfolios left out of value / return (manual mode without a valuation yet). */
    unvalued: number;
    /** Active portfolios' accounts combined (cash + reserved + stocks + clouds). */
    account: InvestmentAccountFigures & { unvalued: number };
  };
  recent: InvestmentTransaction[];
  market: MarketDataStatus;
}
