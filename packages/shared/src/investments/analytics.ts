/**
 * Investment analytics on top of the engine: price-chart windows, today's
 * change, allocation / concentration and price-alert conditions. Pure
 * functions over recorded data only — nothing is interpolated, estimated or
 * invented, and every "not available" has a stated reason.
 */
import { type IsoDate, addDays } from '../dates';
import { FinanceDecimal, Money, type MoneyString, toPercentString } from '../money';
import { type PricePoint, type QuoteDataType, resolvePrice } from './engine';
import { t } from '../i18n';

// ---------------------------------------------------------------- price chart

export const PRICE_CHART_RANGES = ['1d', '1w', '1m', '3m', '6m', '1y', '3y', '5y'] as const;
/** 'all': every recorded price (offered by charts that list it, e.g. gold prices). */
export type PriceChartRange = (typeof PRICE_CHART_RANGES)[number] | 'all';
export const PRICE_CHART_RANGE_LABELS: Readonly<Record<PriceChartRange, string>> = {
  '1d': t('يوم'),
  '1w': t('أسبوع'),
  '1m': t('شهر'),
  '3m': t('3 أشهر'),
  '6m': t('6 أشهر'),
  '1y': t('سنة'),
  '3y': t('3 سنوات'),
  '5y': t('5 سنوات'),
  all: t('الكل'),
};
/** The gold price chart's periods (daily recorded prices: no one-day view, plus all history). */
export const GOLD_PRICE_CHART_RANGES = ['1w', '1m', '3m', '6m', '1y', 'all'] as const satisfies readonly PriceChartRange[];
/** Market index charts: daily closes (no one-day range), up to five years, plus all history. */
export const INDEX_CHART_RANGES = ['1w', '1m', '3m', '6m', '1y', '3y', '5y', 'all'] as const satisfies readonly PriceChartRange[];
const RANGE_DAYS: Readonly<Record<Exclude<PriceChartRange, '1d' | 'all'>, number>> = { '1w': 7, '1m': 30, '3m': 91, '6m': 182, '1y': 365, '3y': 1096, '5y': 1826 };
/**
 * How far back a price history is served for its chart: the longest period
 * plus a month, so the price recorded just before the period starts (the one
 * its change is measured from) is included too.
 */
export const PRICE_HISTORY_DAYS = RANGE_DAYS['5y'] + 31;

/**
 * Whether the recorded data starts after the period does (e.g. a five-year
 * period with three years of prices): the chart shows what exists, and its
 * change is measured from the first recorded price, never from an invented one.
 */
export function windowStartsLate(w: PriceChartWindow): boolean {
  return w.available && w.range !== 'all' && w.baseline.date > w.from;
}

/** One recorded price (one per date): a price you entered, or a provider's quote. */
export interface PriceChartPoint {
  date: IsoDate;
  price: string;
  source: 'manual' | 'provider';
  dataType: QuoteDataType;
  provider: string | null;
}

export type PriceChartWindow =
  | {
      available: true;
      range: PriceChartRange;
      /** Start of the period (the first point may be the last price recorded before it). */
      from: IsoDate;
      points: PriceChartPoint[];
      /** The price the change is measured from: the last one on or before `from`, else the first in the period. */
      baseline: PriceChartPoint;
      last: PriceChartPoint;
      /** last − baseline per share (4 decimals). */
      change: string;
      changePercent: string | null;
    }
  | { available: false; range: PriceChartRange; reason: 'intraday_required' | 'insufficient_data' };

/**
 * The points of one period. Recorded prices are daily (one per date), so the
 * one-day range needs intraday quotes and is never filled from daily data.
 */
export function priceChartWindow(points: readonly PriceChartPoint[], range: PriceChartRange, today: IsoDate): PriceChartWindow {
  if (range === '1d') return { available: false, range, reason: 'intraday_required' };
  const sorted = [...points].filter((p) => p.date <= today).sort((a, b) => a.date.localeCompare(b.date));
  // 'all' starts the day before the first recorded price, so every price is inside.
  const from = range === 'all' ? addDays(sorted[0]?.date ?? today, -1) : addDays(today, -RANGE_DAYS[range]);
  const inside = sorted.filter((p) => p.date > from);
  const before = sorted.filter((p) => p.date <= from).at(-1);
  const shown = before ? [before, ...inside] : inside;
  if (shown.length < 2) return { available: false, range, reason: 'insufficient_data' };
  const baseline = shown[0]!;
  const last = shown[shown.length - 1]!;
  const change = new FinanceDecimal(last.price).minus(baseline.price);
  const base = new FinanceDecimal(baseline.price);
  return {
    available: true,
    range,
    from,
    points: shown,
    baseline,
    last,
    change: change.toDecimalPlaces(4, FinanceDecimal.ROUND_HALF_UP).toFixed(4),
    changePercent: base.isZero() ? null : toPercentString(change.dividedBy(base)),
  };
}

// ---------------------------------------------------------------- today's change

export type DayChangeReason = 'no_holdings' | 'manual_prices' | 'stale' | 'different_sessions' | 'missing_previous';

export interface DayChange {
  available: boolean;
  /** Σ quantity × (latest − previous session's price). */
  value: MoneyString | null;
  percent: string | null;
  /** The session the change is for, and the one it is measured from. */
  date: IsoDate | null;
  previousDate: IsoDate | null;
  reason: DayChangeReason | null;
}

/**
 * Today's profit or loss on the open holdings — only from provider market
 * quotes of the same, current session with a previous session to compare to.
 * A price you typed in is not market data, so any holding valued by a manual
 * price (or by an old quote) makes the figure unavailable rather than partial.
 */
export function dayChange(holdings: readonly { quantity: string; points: readonly PricePoint[] }[], today: IsoDate): DayChange {
  const none = (reason: DayChangeReason): DayChange => ({ available: false, value: null, percent: null, date: null, previousDate: null, reason });
  const open = holdings.filter((h) => new FinanceDecimal(h.quantity).gt(0));
  if (!open.length) return none('no_holdings');
  let value = Money.zero();
  let base = Money.zero();
  let date: IsoDate | null = null;
  let previousDate: IsoDate | null = null;
  for (const h of open) {
    const sorted = [...h.points].sort((a, b) => a.date.localeCompare(b.date));
    const last = sorted.at(-1);
    if (!last || last.source !== 'provider') return none('manual_prices');
    if (resolvePrice(last, today)!.stale) return none('stale');
    if (date !== null && last.date !== date) return none('different_sessions');
    date = last.date;
    const prev = sorted.at(-2);
    if (!prev || prev.source !== 'provider') return none('missing_previous');
    if (previousDate === null || prev.date > previousDate) previousDate = prev.date;
    value = value.plus(Money.fromDecimal(new FinanceDecimal(h.quantity).times(new FinanceDecimal(last.price).minus(prev.price))));
    base = base.plus(Money.fromDecimal(new FinanceDecimal(h.quantity).times(prev.price)));
  }
  return { available: true, value: value.toString(), percent: toPercentString(value.ratioTo(base)), date, previousDate, reason: null };
}

// ---------------------------------------------------------------- allocation and concentration

export const DEFAULT_CONCENTRATION_LIMIT = '25.00';

export interface AllocationHolding {
  assetId: number;
  name: string;
  symbol: string | null;
  marketValue: MoneyString;
  costBasis: MoneyString;
  /** False: no price yet — left out of every percentage and reported separately. */
  priced: boolean;
}

export interface AllocationItem {
  assetId: number;
  name: string;
  symbol: string | null;
  value: MoneyString;
  /** Share of the priced portfolio (priced stocks + cash), percent. */
  weight: string;
  /** Share of the priced stocks only, percent. */
  weightOfStocks: string;
  overLimit: boolean;
}

export interface PortfolioAllocation {
  available: boolean;
  /** Priced stocks + cash: the base of every percentage. */
  total: MoneyString;
  stocksValue: MoneyString;
  cash: MoneyString;
  stocksWeight: string | null;
  cashWeight: string | null;
  /** Largest first. */
  items: AllocationItem[];
  /** Open holdings without a price: not in any percentage. */
  excluded: { assetId: number; name: string; symbol: string | null; costBasis: MoneyString }[];
  excludedCost: MoneyString;
  limit: string;
  overLimit: number;
  /** Combined share of the three largest holdings in the priced portfolio. */
  top3Weight: string | null;
  /** 1 ÷ Σ(share of stocks)²: how many equally sized holdings the stock mix behaves like (a concentration measure, not a forecast). */
  effectiveHoldings: string | null;
}

/**
 * Where the portfolio's money sits, by market value. Percentages use one
 * consistent base — priced holdings plus portfolio cash — so a holding
 * without a price never distorts them; its cost is disclosed instead. There
 * are no liabilities in a portfolio, and cash is shown apart from shares.
 */
export function portfolioAllocation(holdings: readonly AllocationHolding[], cash: MoneyString, limit: string = DEFAULT_CONCENTRATION_LIMIT): PortfolioAllocation {
  const priced = holdings.filter((h) => h.priced && Money.of(h.marketValue).isPositive());
  const excluded = holdings.filter((h) => !h.priced).map(({ assetId, name, symbol, costBasis }) => ({ assetId, name, symbol, costBasis }));
  const stocksValue = Money.sum(priced.map((h) => h.marketValue));
  const cashMoney = Money.of(cash).isNegative() ? Money.zero() : Money.of(cash);
  const total = stocksValue.plus(cashMoney);
  const limitD = new FinanceDecimal(limit);
  const items: AllocationItem[] = priced
    .map((h) => {
      const share = Money.of(h.marketValue).ratioTo(total);
      return {
        assetId: h.assetId,
        name: h.name,
        symbol: h.symbol,
        value: Money.of(h.marketValue).toString(),
        weight: toPercentString(share)!,
        weightOfStocks: toPercentString(Money.of(h.marketValue).ratioTo(stocksValue))!,
        overLimit: share !== null && share.times(100).gt(limitD),
      };
    })
    .sort((a, b) => Money.of(b.value).compare(a.value) || a.name.localeCompare(b.name, 'ar'));
  const hhi = priced.reduce((sum, h) => {
    const w = Money.of(h.marketValue).ratioTo(stocksValue);
    return w ? sum.plus(w.times(w)) : sum;
  }, new FinanceDecimal(0));
  return {
    available: items.length > 0,
    total: total.toString(),
    stocksValue: stocksValue.toString(),
    cash: cashMoney.toString(),
    stocksWeight: toPercentString(stocksValue.ratioTo(total)),
    cashWeight: toPercentString(cashMoney.ratioTo(total)),
    items,
    excluded,
    excludedCost: Money.sum(excluded.map((e) => e.costBasis)).toString(),
    limit: limitD.toFixed(2),
    overLimit: items.filter((i) => i.overLimit).length,
    top3Weight: items.length ? toPercentString(Money.sum(items.slice(0, 3).map((i) => i.value)).ratioTo(total)) : null,
    effectiveHoldings: hhi.isZero() ? null : new FinanceDecimal(1).dividedBy(hhi).toDecimalPlaces(1, FinanceDecimal.ROUND_HALF_UP).toFixed(1),
  };
}

// ---------------------------------------------------------------- price alerts

export const INVESTMENT_ALERT_CONDITIONS = ['price_above', 'price_below', 'change_up', 'change_down', 'near_price', 'day_move'] as const;
export type InvestmentAlertCondition = (typeof INVESTMENT_ALERT_CONDITIONS)[number];
export const INVESTMENT_ALERT_LABELS: Readonly<Record<InvestmentAlertCondition, string>> = {
  price_above: t('السعر يصل إلى أو يتجاوز'),
  price_below: t('السعر ينخفض إلى أو أقل من'),
  change_up: t('ارتفاع بنسبة من سعر مرجعي'),
  change_down: t('انخفاض بنسبة من سعر مرجعي'),
  near_price: t('السعر يقترب من سعر محدد (وقف خسارة أو هدف)'),
  day_move: t('حركة يومية أكبر من نسبة'),
};

export interface AlertRule {
  condition: InvestmentAlertCondition;
  targetPrice: string | null;
  referencePrice: string | null;
  changePercent: string | null;
}

/**
 * The price an alert is about (4 decimals): the target itself (also the price a near_price alert watches), or
 * reference × (1 ± percent ÷ 100). null for day_move, which has no fixed price (it compares with the previous close).
 */
export function alertTargetPrice(rule: AlertRule): string | null {
  if (rule.condition === 'day_move') return null;
  if (rule.condition === 'price_above' || rule.condition === 'price_below' || rule.condition === 'near_price') return new FinanceDecimal(rule.targetPrice!).toFixed(4);
  const factor = new FinanceDecimal(rule.changePercent!).dividedBy(100);
  const ref = new FinanceDecimal(rule.referencePrice!);
  const target = rule.condition === 'change_up' ? ref.times(factor.plus(1)) : ref.times(new FinanceDecimal(1).minus(factor));
  return target.toDecimalPlaces(4, FinanceDecimal.ROUND_HALF_UP).toFixed(4);
}

/**
 * Whether `price` meets the rule: at or beyond the target in the rule's direction; for near_price within the
 * percentage of the target (either side); for day_move a move of at least the percentage from `previousClose`
 * (the stock's recorded close before the price's day — without one, a daily move can't be measured).
 */
export function alertConditionMet(rule: AlertRule, price: string, previousClose: string | null = null): boolean {
  const p = new FinanceDecimal(price);
  const pct = rule.changePercent ? new FinanceDecimal(rule.changePercent) : null;
  if (rule.condition === 'day_move') {
    if (!previousClose || !pct) return false;
    const prev = new FinanceDecimal(previousClose);
    return prev.gt(0) && p.minus(prev).abs().dividedBy(prev).times(100).gte(pct);
  }
  const target = new FinanceDecimal(alertTargetPrice(rule)!);
  if (rule.condition === 'near_price') return pct !== null && p.minus(target).abs().lte(target.times(pct).dividedBy(100));
  return rule.condition === 'price_above' || rule.condition === 'change_up' ? p.gte(target) : p.lte(target);
}

/** A daily move in percent (2 decimals, signed) from the previous close, or null without one. */
export function dayMovePercent(price: string, previousClose: string | null): string | null {
  if (!previousClose || !new FinanceDecimal(previousClose).gt(0)) return null;
  return new FinanceDecimal(price).dividedBy(previousClose).minus(1).times(100).toDecimalPlaces(2, FinanceDecimal.ROUND_HALF_UP).toFixed(2);
}
