/**
 * Multi-currency: the currencies wallets and cards can be kept in, how a rate
 * between two of them is quoted, and converting an amount at an explicit rate.
 *
 * - Every amount is in the currency of the wallet (or card) it belongs to,
 *   and amounts of different currencies are never added together. Reports
 *   show each currency on its own, or — only when asked — a consolidated
 *   view in one currency at a rate the user picked (reporting values, never
 *   stored).
 * - A rate is quoted for a pair BASE/QUOTE: 1 BASE = rate QUOTE (USD/EGP
 *   48.50: 1 USD = 48.50 EGP). Which of two currencies is the base follows
 *   the market convention (PAIR_PRIORITY), so a pair is always written the
 *   same way whichever way the money moves.
 * - Buying and selling are the bank's: the buying rate is what it pays for 1
 *   BASE (you sell BASE: USD → EGP), the selling rate what it charges for 1
 *   BASE (you buy BASE: EGP → USD). The mid (reference) rate is optional.
 * - A conversion rounds half-up to two decimals (the ledger's precision), and
 *   a record keeps both amounts: one of them is always the rounded
 *   conversion of the other at the recorded rate (isConsistentConversion).
 *
 * Adding a currency: list its code in SUPPORTED_CURRENCIES (a circulating ISO
 * currency with two decimals, like every ledger currency). Nothing else in the
 * app names a currency.
 */
import Decimal from 'decimal.js';
import { FinanceDecimal, Money, type MoneyInput, type MoneyString } from '../money';
import { isLedgerCurrency } from './catalog';

/** The currencies a wallet or card can be kept in, besides the account's own. */
export const SUPPORTED_CURRENCIES = ['EGP', 'USD', 'EUR', 'GBP', 'SAR', 'AED', 'QAR'] as const;

/**
 * The currencies this account's wallets and cards can use: the account's own
 * currency first (new wallets default to it), then the supported ones.
 */
export function walletCurrencies(accountCurrency: string): string[] {
  return [accountCurrency, ...SUPPORTED_CURRENCIES.filter((c) => c !== accountCurrency)];
}

export function isWalletCurrency(code: string, accountCurrency: string): boolean {
  return walletCurrencies(accountCurrency).includes(code) && isLedgerCurrency(code);
}

// ---------------------------------------------------------------- rates

/** Decimal places a rate keeps (NUMERIC(18,6)). */
export const RATE_SCALE = 6;
/** A rate as the API sends and accepts it: a positive decimal string, up to 6 decimals. */
export type RateString = string;
const RATE_PATTERN = /^\d{1,12}(\.\d{1,6})?$/;

export function isValidRate(value: unknown): value is RateString {
  return typeof value === 'string' && RATE_PATTERN.test(value.trim()) && new FinanceDecimal(value.trim()).gt(0);
}

/** A rate normalised the way the database returns it ("48.500000" → "48.5"), for display and comparison. */
export function normalizeRate(value: RateString): RateString {
  return new FinanceDecimal(value).toDecimalPlaces(RATE_SCALE, Decimal.ROUND_HALF_UP).toFixed();
}

export const sameRate = (a: RateString, b: RateString) => new FinanceDecimal(a).eq(new FinanceDecimal(b));

/** The bank's sides of a rate entry. */
export const RATE_SIDES = ['buy', 'sell', 'mid'] as const;
export type RateSide = (typeof RATE_SIDES)[number];
/** Which rate a conversion used: one side of a saved entry, or a rate typed for that operation. */
export const CONVERSION_RATE_SIDES = [...RATE_SIDES, 'custom'] as const;
export type ConversionRateSide = (typeof CONVERSION_RATE_SIDES)[number];

/** Market order of base currencies: EUR/USD, GBP/USD, USD/EGP, EUR/EGP… */
const PAIR_PRIORITY = ['EUR', 'GBP', 'AUD', 'NZD', 'USD', 'CAD', 'CHF'];

export interface CurrencyPair {
  /** 1 base = rate quote. */
  base: string;
  quote: string;
}

/**
 * How a rate between two currencies is quoted: the currency earlier in the
 * market order is the base (USD/EGP, not EGP/USD); between two currencies
 * outside it, the account's currency is the quote; otherwise alphabetical.
 */
export function ratePair(a: string, b: string, accountCurrency?: string): CurrencyPair {
  if (a === b) throw new RangeError(`A pair needs two currencies (${a})`);
  const ia = PAIR_PRIORITY.indexOf(a);
  const ib = PAIR_PRIORITY.indexOf(b);
  const aFirst = ia !== -1 || ib !== -1 ? ia !== -1 && (ib === -1 || ia < ib) : accountCurrency === b ? true : accountCurrency === a ? false : a < b;
  return aFirst ? { base: a, quote: b } : { base: b, quote: a };
}

export const pairLabel = (p: CurrencyPair) => `${p.base}/${p.quote}`;
export const samePair = (p: CurrencyPair, q: CurrencyPair) => p.base === q.base && p.quote === q.quote;

/**
 * Units of `to` for one unit of `from` at `rate`, quoted for `pair` (their
 * pair as written by ratePair — the default —, or as a record stored it).
 * Exact, unrounded; 1 within one currency.
 */
export function rateFactor(from: string, to: string, rate: RateString, pair?: CurrencyPair): Decimal {
  if (from === to) return new FinanceDecimal(1);
  const r = new FinanceDecimal(rate);
  if (!r.gt(0)) throw new RangeError('A rate must be positive');
  return (pair ?? ratePair(from, to)).base === from ? r : new FinanceDecimal(1).dividedBy(r);
}

/**
 * `amount` of `from` in `to` at `rate` (1 BASE = rate QUOTE for `pair`),
 * rounded half-up to two decimals. Multiplies when `from` is the pair's base
 * (USD → EGP), divides otherwise (EGP → USD); within one currency the amount
 * itself.
 */
export function convertAmount(amount: MoneyInput, from: string, to: string, rate: RateString, pair?: CurrencyPair): Money {
  if (from === to) return Money.of(amount);
  const r = new FinanceDecimal(rate);
  return (pair ?? ratePair(from, to)).base === from ? Money.of(amount).times(r) : Money.of(amount).dividedBy(r);
}

/**
 * Whether two recorded amounts agree with a rate: one of them is the rounded
 * conversion of the other. (A typed received amount — e.g. what a card
 * payment must settle — makes the sent amount its conversion; a typed sent
 * amount makes the received one its conversion.)
 */
export function isConsistentConversion(amount: MoneyInput, from: string, toAmount: MoneyInput, to: string, rate: RateString, pair?: CurrencyPair): boolean {
  return convertAmount(amount, from, to, rate, pair).eq(toAmount) || convertAmount(toAmount, to, from, rate, pair).eq(amount);
}

/** The bank's side for money moving `from` → `to`: selling the pair's base takes its buying rate, buying it its selling rate. */
export function defaultRateSide(from: string, to: string, pair: CurrencyPair = ratePair(from, to)): RateSide {
  return pair.base === from ? 'buy' : 'sell';
}

/**
 * The other side of a conversion, as a record shows it: what left (or
 * reached) the other wallet, in its currency, and the rate applied
 * (1 rateBase = rate rateQuote).
 */
export interface ConversionSide {
  amount: MoneyString;
  currency: string;
  rate: RateString;
  rateBase: string;
  rateQuote: string;
}

/** A saved rate (Settings → Exchange rates). */
export interface ExchangeRateEntry {
  id: number;
  baseCurrency: string;
  quoteCurrency: string;
  effectiveDate: string;
  buyRate: RateString;
  sellRate: RateString;
  midRate: RateString | null;
  notes: string | null;
  createdAt: string;
  updatedAt: string;
  /** Transfers that applied this entry (an entry in use stays in the history). */
  usageCount: number;
  /** Fetched automatically (0143): the market's mid rate from a public rate service, named in `notes`. */
  auto: boolean;
}

export function rateOf(entry: Pick<ExchangeRateEntry, 'buyRate' | 'sellRate' | 'midRate'>, side: RateSide): RateString | null {
  return side === 'buy' ? entry.buyRate : side === 'sell' ? entry.sellRate : entry.midRate;
}

/**
 * The entry that applies to an operation on `date`: the latest one of the
 * pair effective on or before it (the most recently recorded first on the
 * same day); null when there is none — then a rate has to be entered, never
 * assumed.
 */
export function applicableRate<E extends Pick<ExchangeRateEntry, 'id' | 'baseCurrency' | 'quoteCurrency' | 'effectiveDate' | 'createdAt'>>(entries: readonly E[], pair: CurrencyPair, date: string): E | null {
  let best: E | null = null;
  for (const e of entries) {
    if (e.baseCurrency !== pair.base || e.quoteCurrency !== pair.quote || e.effectiveDate > date) continue;
    if (!best || e.effectiveDate > best.effectiveDate || (e.effectiveDate === best.effectiveDate && (e.createdAt > best.createdAt || (e.createdAt === best.createdAt && e.id > best.id)))) best = e;
  }
  return best;
}

// ---------------------------------------------------------------- report views

/** A rate given for a consolidated report: 1 base = rate quote. */
export interface PairRate extends CurrencyPair {
  rate: RateString;
}

/**
 * How a report is shown: one currency (only its own amounts — the default,
 * in the account's currency), or consolidated into `currency` at the rates
 * the user chose (`rates`): reporting values only, never stored.
 */
export interface CurrencyView {
  currency: string;
  /** Null for a single-currency view. */
  rates: PairRate[] | null;
}

/** "USD/EGP:48.75,EUR/EGP:52.1" → rates (no validation of the values beyond their form). */
export function parsePairRates(text: string): PairRate[] {
  return text
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean)
    .map((s) => {
      const m = /^([A-Z]{3})\/([A-Z]{3}):(.+)$/.exec(s);
      if (!m || m[1] === m[2] || !isValidRate(m[3]!)) throw new RangeError(`Invalid rate "${s}"`);
      return { base: m[1]!, quote: m[2]!, rate: m[3]!.trim() };
    });
}

export const formatPairRates = (rates: readonly PairRate[]) => rates.map((r) => `${r.base}/${r.quote}:${r.rate}`).join(',');

/**
 * Units of the view's currency for one unit of `currency`: 1 for the view's
 * own currency; for a consolidated view, from the rate of their pair; null
 * when the view leaves `currency` out (a single-currency view of another
 * currency, or a consolidated view without a rate for it).
 */
export function viewFactor(view: CurrencyView, currency: string): Decimal | null {
  if (currency === view.currency) return new FinanceDecimal(1);
  if (!view.rates) return null;
  const r = view.rates.find((x) => (x.base === currency && x.quote === view.currency) || (x.base === view.currency && x.quote === currency));
  if (!r) return null;
  return r.base === currency ? new FinanceDecimal(r.rate) : new FinanceDecimal(1).dividedBy(r.rate);
}
