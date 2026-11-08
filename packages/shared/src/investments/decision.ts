/**
 * Investment Decision Intelligence (pure, read-only): one current decision per
 * held stock, price targets, stop levels and partial-exit quantities.
 *
 * Built on figures the app already calculates: the holding (quantity, average
 * cost, unrealized result, weight) from the replay engine, the latest valid
 * price (an intraday reading included) with its provenance, and the daily
 * indicators of Stock Deep Analysis (one close per day, restated for splits).
 *
 * Rules, all stated here and shown on the page:
 * - No decision without data: no current price, a stale price, fewer than
 *   MIN_DECISION_PRICES daily closes or closes too far apart give
 *   WAIT_FOR_DATA (only your own stop rules still apply, as they need just
 *   the price and your cost).
 * - One indicator never decides: a sell needs a confirmed downtrend, bearish
 *   MACD, at least sellMinBearish bearish readings and no bullish one; a
 *   technical stop needs a bearish trend or momentum to confirm the break.
 * - Levels come from the closes before the latest recorded day, so today's
 *   price can be seen touching a target or breaking a stop. Touching a level
 *   is not a sale: nothing is executed or recorded.
 * - Targets are swing highs and the highest recorded close (structure), then
 *   one- and two-standard-deviation moves over 20 trading days (volatility)
 *   when structure gives fewer than two. A third target only from structure.
 * - Suggested quantities are whole shares and never exceed what you hold.
 *
 * Confidence is how much of the evidence agrees and how complete the data is,
 * not a probability of being right. Text is built by the page from the codes
 * and values returned here, in the reader's language.
 */
import { z } from 'zod';
import type { IsoDate } from '../dates';
import { t as tl } from '../i18n';
import { FinanceDecimal, Money, type MoneyString } from '../money';
import type { PriceBar, PriceProvenance, StockIndicators } from './intelligence';
import { INDICATOR_SETTINGS, swingLevels } from './intelligence';
import type { ConcentrationLevel } from './planning';
import type { RiskLevel } from './risk';
import type { SignalCode } from './scanner';

// ---------------------------------------------------------------- decisions and settings

export const DECISIONS = ['hold', 'hold_with_caution', 'partial_take_profit', 'sell', 'stop_loss', 'wait_for_data'] as const;
export type Decision = (typeof DECISIONS)[number];

export const DECISION_LABELS: Readonly<Record<Decision, string>> = {
  hold: tl('احتفاظ'),
  hold_with_caution: tl('احتفاظ بحذر'),
  partial_take_profit: tl('جني أرباح جزئي'),
  sell: tl('بيع'),
  stop_loss: tl('وقف الخسارة'),
  wait_for_data: tl('انتظار البيانات'),
};

/** How urgent each decision is (higher first). */
export const DECISION_URGENCY: Readonly<Record<Decision, number>> = { stop_loss: 5, sell: 4, partial_take_profit: 3, hold_with_caution: 2, wait_for_data: 1, hold: 0 };

export const DECISION_SETTINGS = {
  /** Daily closes needed for RSI, MACD (34), the 20-day average and support / resistance. */
  minPrices: 35,
  /** Daily closes for "good" data quality (the 50-day average and more history). */
  goodPrices: 60,
  /** A target or stop this close (%) counts as approaching. */
  approachPercent: 3,
  /** Below a level by more than this (%) counts as a break (the levels' own grouping tolerance). */
  breakPercent: INDICATOR_SETTINGS.levels.tolerancePercent,
  /** Volatility targets and stops: trading days of typical movement. */
  horizonDays: 20,
  volatilityStopMultiple: 2,
  /** A fall from the highest close beyond this (%) is bearish evidence. */
  drawdownPercent: -15,
  /** Annualised volatility (%) from which a holding needs caution. */
  highVolatility: 50,
  /** A sell needs a downtrend, bearish MACD, at least this many bearish readings and no bullish one. */
  sellMinBearish: 3,
  /** Bearish readings from which holding needs caution. */
  cautionBearish: 2,
} as const;

export interface ExitRules {
  /** Share of the holding to sell at each target (whole percent; together at most 100). */
  target1Exit: number;
  target2Exit: number;
  target3Exit: number;
  /** Your maximum loss from average cost (%): at or below it, the decision is STOP_LOSS. */
  stopLossPercent: string;
  /** Trailing stop distance below the highest close since you bought (%); null = off. */
  trailingStopPercent: string | null;
  /** The trailing stop starts once the highest close is this far above your cost (%). */
  trailingActivationPercent: string;
}

export const DEFAULT_EXIT_RULES: ExitRules = { target1Exit: 25, target2Exit: 25, target3Exit: 25, stopLossPercent: '15.00', trailingStopPercent: '10.00', trailingActivationPercent: '15.00' };

const exitPercent = z.coerce.number({ error: tl('نسبة البيع رقم صحيح من 0 إلى 100') }).int({ error: tl('نسبة البيع رقم صحيح من 0 إلى 100') }).min(0, { error: tl('نسبة البيع رقم صحيح من 0 إلى 100') }).max(100, { error: tl('نسبة البيع رقم صحيح من 0 إلى 100') });
const rulePercent = (min: number, max: number) =>
  z
    .string({ error: tl('أدخل نسبة مئوية') })
    .trim()
    .regex(/^\d{1,3}(\.\d{1,2})?$/, { error: tl('نسبة مئوية بحد أقصى منزلتين عشريتين') })
    .refine((v) => Number(v) >= min && Number(v) <= max, { error: tl('النسبة بين {0}% و{1}%', [min, max]) })
    .transform((v) => Number(v).toFixed(2));

/** PUT /investments/portfolios/:id/exit-rules — your partial profit-taking and stop rules. Saved only; never a trade. */
export const exitRulesSchema = z
  .object({
    target1Exit: exitPercent,
    target2Exit: exitPercent,
    target3Exit: exitPercent,
    stopLossPercent: rulePercent(1, 90),
    trailingStopPercent: z.preprocess((v) => (v === '' || v === undefined ? null : v), rulePercent(1, 50).nullable()),
    trailingActivationPercent: rulePercent(0, 500),
  })
  .refine((v) => v.target1Exit + v.target2Exit + v.target3Exit <= 100, { error: tl('مجموع نسب البيع عند الأهداف لا يتجاوز 100%'), path: ['target3Exit'] });
export type ExitRulesInput = z.infer<typeof exitRulesSchema>;

// ---------------------------------------------------------------- output types

export type EvidenceKey = 'trend' | 'macd' | 'rsi' | 'levels' | 'volume' | 'drawdown' | 'signals' | 'volatility' | 'concentration' | 'freshness';
export type EvidenceStance = 'bullish' | 'bearish' | 'caution' | 'neutral' | 'unavailable';

export interface DecisionEvidence {
  key: EvidenceKey;
  stance: EvidenceStance;
  /** A code the page words (e.g. 'uptrend', 'overbought', 'no_volume'). */
  code: string;
  /** The figures behind it, as shown. */
  values: string[];
}

export type DecisionReason =
  | 'no_price'
  | 'stale_price'
  | 'too_few_prices'
  | 'irregular_prices'
  | 'max_loss_hit'
  | 'trailing_stop_hit'
  | 'support_stop_hit'
  | 'thesis_invalidated'
  | 'protect_profits'
  | 'target_reached'
  | 'overbought_near_target'
  | 'trim_concentration'
  | 'bearish_readings'
  | 'concentration'
  | 'aging_price'
  | 'high_volatility'
  | 'near_stop'
  | 'stop_touched_unconfirmed'
  | 'overbought'
  | 'target_below_cost'
  | 'few_readings'
  | 'trend_intact'
  | 'weakness_temporary'
  | 'no_exit_evidence';

export type TargetMethod = 'resistance' | 'prior_high' | 'volatility';
export type StopMethod = 'support' | 'volatility';

export interface PriceTarget {
  n: 1 | 2 | 3;
  price: string;
  method: TargetMethod;
  /** Swing highs grouped into the level (resistance only). */
  touches: number | null;
  /** (target − average cost) ÷ average cost, %; null without a cost. */
  returnFromCost: string | null;
  /** (target − current price) ÷ current price, % (≤ 0 once reached). */
  distancePercent: string;
  /** Your rule: share of the holding to sell there (%), and the whole shares it is. */
  exitPercent: number;
  exitQuantity: string;
  /** The current price is at or above it (touched, not sold). */
  reached: boolean;
  approaching: boolean;
}

export interface StopLevel {
  price: string;
  method: StopMethod | 'max_loss' | 'trailing';
  /** (current − stop) ÷ current, % (≤ 0 once broken). */
  distancePercent: string;
  returnFromCost: string | null;
  triggered: boolean;
  approaching: boolean;
}

export interface TrailingStop extends StopLevel {
  peak: string;
  peakDate: IsoDate;
  /** The highest close must reach this before the trailing stop starts. */
  activationPrice: string;
  active: boolean;
}

export interface SuggestedAction {
  kind: 'none' | 'partial' | 'full';
  /** Whole shares (all of a holding under one share); never more than you hold. */
  quantity: string;
  /** At the current price, before fees and taxes. */
  value: MoneyString;
  percentOfHolding: string;
}

export type InvalidationCode =
  | 'close_below_stop'
  | 'below_max_loss'
  | 'below_trailing'
  | 'reaches_target'
  | 'falls_below_target'
  | 'trend_turns_down'
  | 'recovers_above_average'
  | 'recovers_above_stop'
  | 'more_prices'
  | 'fresh_price';

export interface Invalidation {
  code: InvalidationCode;
  price: string | null;
  count: number | null;
}

export interface HoldingDecision {
  assetId: number;
  name: string;
  symbol: string | null;
  decision: Decision;
  /** The main reason first. */
  reasons: DecisionReason[];
  evidence: DecisionEvidence[];
  bullish: number;
  bearish: number;
  /** Technical readings that had their data (trend, MACD, RSI, levels, volume, drawdown, signals). */
  assessed: number;
  confidence: 'high' | 'medium' | 'low';
  dataQuality: 'good' | 'fair' | 'poor';
  observations: number;
  price: string | null;
  priceDate: IsoDate | null;
  priceTime: string | null;
  provenance: PriceProvenance | null;
  quantity: string;
  averageCost: string | null;
  unrealized: MoneyString | null;
  unrealizedPercent: string | null;
  weight: string | null;
  concentration: ConcentrationLevel | null;
  targets: PriceTarget[];
  /** Why no target is given (too little data, or the price is above every recorded level). */
  targetsGap: 'too_few_prices' | 'above_all_levels' | null;
  stop: StopLevel | null;
  maxLossStop: StopLevel | null;
  trailing: TrailingStop | null;
  action: SuggestedAction;
  invalidation: Invalidation[];
  decidedAt: string;
  urgency: number;
}

// ---------------------------------------------------------------- input

export interface DecisionInput {
  assetId: number;
  name: string;
  symbol: string | null;
  quantity: string;
  averageCost: string | null;
  unrealized: MoneyString | null;
  unrealizedPercent: string | null;
  weight: string | null;
  concentration: ConcentrationLevel | null;
  /** Your high concentration limit for one stock (%). */
  concentrationHigh: string;
  /** The price valuing the holding now (the latest valid reading). */
  price: string | null;
  priceDate: IsoDate | null;
  priceTime: string | null;
  provenance: PriceProvenance | null;
  /** Daily closes, oldest first, restated for splits and bonus shares, through the current price's day. */
  bars: readonly PriceBar[];
  indicators: StockIndicators;
  bullishSignals: readonly SignalCode[];
  bearishSignals: readonly SignalCode[];
  /** Standard deviation of the daily step returns (%), and its annualised figure. */
  stepStdev: string | null;
  annualVolatility: string | null;
  /** First trade of the stock in the portfolio: the trailing stop's peak is counted from it. */
  openedOn: IsoDate | null;
  rules: ExitRules;
  decidedAt: string;
}

// ---------------------------------------------------------------- helpers

const S = DECISION_SETTINGS;
const d = (v: string | number) => new FinanceDecimal(v);
const p4 = (n: FinanceDecimal) => n.toDecimalPlaces(4, FinanceDecimal.ROUND_HALF_UP).toFixed(4);
const pct = (n: FinanceDecimal) => n.times(100).toDecimalPlaces(2, FinanceDecimal.ROUND_HALF_UP).toFixed(2);
const fixed = (n: number, places = 2) => n.toFixed(places);

/** Whole shares of `share` (0–1) of the holding; a holding under one share is sold whole. */
export function exitQuantity(quantity: string, share: FinanceDecimal): FinanceDecimal {
  const q = d(quantity);
  if (share.lte(0) || q.lte(0)) return d(0);
  if (q.lt(1)) return q;
  const n = q.times(share).floor();
  return FinanceDecimal.min(q, FinanceDecimal.max(n, share.gt(0) ? d(1) : d(0)));
}

/** Whole shares for each target's rule, in order, never more in total than you hold. */
export function targetQuantities(quantity: string, exits: readonly number[]): FinanceDecimal[] {
  let left = d(quantity);
  return exits.map((e) => {
    const want = exitQuantity(quantity, d(e).dividedBy(100));
    const take = FinanceDecimal.min(want, left);
    left = left.minus(take);
    return take;
  });
}

const action = (kind: SuggestedAction['kind'], qty: FinanceDecimal, quantity: string, price: string | null): SuggestedAction => {
  const q = d(quantity);
  const capped = FinanceDecimal.min(qty, q);
  return {
    kind: capped.gt(0) ? kind : 'none',
    quantity: capped.toString(),
    value: price ? Money.fromDecimal(capped.times(price)).toString() : Money.zero().toString(),
    percentOfHolding: q.gt(0) ? pct(capped.dividedBy(q)) : '0.00',
  };
};

const stopOf = (price: FinanceDecimal, current: FinanceDecimal, method: StopLevel['method'], cost: string | null): StopLevel => {
  const dist = current.minus(price).dividedBy(current);
  return {
    price: p4(price),
    method,
    distancePercent: pct(dist),
    returnFromCost: cost && d(cost).gt(0) ? pct(price.minus(cost).dividedBy(cost)) : null,
    triggered: current.lte(price),
    approaching: current.gt(price) && dist.times(100).lte(S.approachPercent),
  };
};

// ---------------------------------------------------------------- the decision

/** One holding's decision. Same data and rules → same decision. */
export function holdingDecision(i: DecisionInput): HoldingDecision {
  const base = {
    assetId: i.assetId,
    name: i.name,
    symbol: i.symbol,
    observations: i.bars.length,
    price: i.price,
    priceDate: i.priceDate,
    priceTime: i.priceTime,
    provenance: i.provenance,
    quantity: i.quantity,
    averageCost: i.averageCost,
    unrealized: i.unrealized,
    unrealizedPercent: i.unrealizedPercent,
    weight: i.weight,
    concentration: i.concentration,
    decidedAt: i.decidedAt,
  };
  const none = action('none', d(0), i.quantity, i.price);
  if (!i.price || !i.provenance) {
    return { ...base, decision: 'wait_for_data', reasons: ['no_price'], evidence: [], bullish: 0, bearish: 0, assessed: 0, confidence: 'low', dataQuality: 'poor', targets: [], targetsGap: 'too_few_prices', stop: null, maxLossStop: null, trailing: null, action: none, invalidation: [{ code: 'fresh_price', price: null, count: null }], urgency: DECISION_URGENCY.wait_for_data };
  }

  const current = d(i.price);
  const cost = i.averageCost && d(i.averageCost).gt(0) ? i.averageCost : null;
  const stale = i.provenance.freshness === 'stale';
  const ind = i.indicators;
  const irregular = [ind.rsi, ind.macd, ind.sma20].some((r) => !r.available && r.reason === 'irregular_prices');
  const enough = i.bars.length >= S.minPrices && !irregular;
  // Levels from the closes before the latest recorded day (today's price is compared with them).
  const last = i.bars.at(-1);
  const history = last && i.priceDate && last.date === i.priceDate ? i.bars.slice(0, -1) : [...i.bars];
  const prevClose = history.at(-1)?.close ?? null;
  const sd = i.stepStdev !== null ? Number(i.stepStdev) / 100 : null;

  // Your own rules: the maximum loss from cost and the trailing stop.
  const maxLossStop = cost ? stopOf(d(cost).times(d(1).minus(d(i.rules.stopLossPercent).dividedBy(100))), current, 'max_loss', cost) : null;
  let trailing: TrailingStop | null = null;
  if (cost && i.rules.trailingStopPercent !== null) {
    const since = i.bars.filter((b) => !i.openedOn || b.date >= i.openedOn);
    const peakBar = since.reduce<PriceBar | null>((m, b) => (!m || b.close > m.close ? b : m), null);
    if (peakBar) {
      const peak = FinanceDecimal.max(d(peakBar.close), current);
      const activation = d(cost).times(d(1).plus(d(i.rules.trailingActivationPercent).dividedBy(100)));
      const level = peak.times(d(1).minus(d(i.rules.trailingStopPercent).dividedBy(100)));
      const active = peak.gte(activation);
      const s = stopOf(level, current, 'trailing', cost);
      trailing = { ...s, triggered: active && s.triggered, approaching: active && s.approaching, peak: p4(peak), peakDate: current.gt(peakBar.close) && i.priceDate ? i.priceDate : peakBar.date, activationPrice: p4(activation), active };
    }
  }

  // Structural levels and the technical stop.
  const levels = history.length >= INDICATOR_SETTINGS.levels.needed && prevClose !== null ? swingLevels(history) : null;
  let stop: StopLevel | null = null;
  if (levels && prevClose !== null) {
    const support = [...levels.lows].reverse().find((l) => l.price < prevClose);
    if (support) stop = stopOf(d(support.price).times(d(1).minus(d(S.breakPercent).dividedBy(100))), current, 'support', cost);
    else if (sd !== null) stop = stopOf(d(prevClose).times(d(1).minus(d(sd * S.volatilityStopMultiple))), current, 'volatility', cost);
  }

  // Targets above the previous close: structure first, then volatility.
  const targets: PriceTarget[] = [];
  let targetsGap: HoldingDecision['targetsGap'] = null;
  if (levels && prevClose !== null && enough) {
    const tol = 1 + INDICATOR_SETTINGS.levels.tolerancePercent / 100;
    const struct: { price: number; method: TargetMethod; touches: number | null }[] = levels.highs.filter((h) => h.price > prevClose).map((h) => ({ price: h.price, method: 'resistance', touches: h.touches }));
    const high = history.reduce((m, b) => Math.max(m, b.close), 0);
    if (high > prevClose && !struct.some((s) => Math.max(s.price, high) <= Math.min(s.price, high) * tol)) struct.push({ price: high, method: 'prior_high', touches: null });
    struct.sort((a, b) => a.price - b.price);
    const picked = struct.slice(0, 3);
    if (picked.length < 2 && sd !== null) {
      for (const k of [1, 2]) {
        if (picked.length >= 2) break;
        const v = prevClose * (1 + sd * Math.sqrt(S.horizonDays) * k);
        if (!picked.length || v > picked.at(-1)!.price * tol) picked.push({ price: v, method: 'volatility', touches: null });
      }
    }
    const exits = [i.rules.target1Exit, i.rules.target2Exit, i.rules.target3Exit].slice(0, picked.length);
    const qty = targetQuantities(i.quantity, exits);
    picked.forEach((t, k) => {
      const price = d(t.price);
      const dist = price.minus(current).dividedBy(current);
      targets.push({
        n: (k + 1) as 1 | 2 | 3,
        price: p4(price),
        method: t.method,
        touches: t.touches,
        returnFromCost: cost ? pct(price.minus(cost).dividedBy(cost)) : null,
        distancePercent: pct(dist),
        exitPercent: exits[k]!,
        exitQuantity: qty[k]!.toString(),
        reached: current.gte(price),
        approaching: current.lt(price) && dist.times(100).lte(S.approachPercent),
      });
    });
    if (!targets.length) targetsGap = 'above_all_levels';
  } else targetsGap = 'too_few_prices';

  // Evidence: each reading on its own, from the daily indicators.
  const ev: DecisionEvidence[] = [];
  const p = Number(i.price);
  const { sma20, sma50, macd, rsi, obv } = ind;
  if (sma20.available && sma50.available) {
    const up = p > sma50.value && sma20.value > sma50.value;
    const down = p < sma50.value && sma20.value < sma50.value;
    ev.push({ key: 'trend', stance: up ? 'bullish' : down ? 'bearish' : 'neutral', code: up ? 'uptrend' : down ? 'downtrend' : 'mixed', values: [fixed(sma20.value, 4), fixed(sma50.value, 4)] });
  } else if (sma20.available) {
    ev.push({ key: 'trend', stance: p >= sma20.value ? 'bullish' : 'bearish', code: p >= sma20.value ? 'above_sma20' : 'below_sma20', values: [fixed(sma20.value, 4)] });
  } else ev.push({ key: 'trend', stance: 'unavailable', code: 'too_few_prices', values: [] });
  if (macd.available) ev.push({ key: 'macd', stance: macd.value.histogram >= 0 ? 'bullish' : 'bearish', code: macd.value.histogram >= 0 ? 'macd_above' : 'macd_below', values: [fixed(macd.value.macd, 4), fixed(macd.value.signal, 4)] });
  else ev.push({ key: 'macd', stance: 'unavailable', code: macd.reason, values: [] });
  if (rsi.available) {
    const v = rsi.value;
    const code = v >= INDICATOR_SETTINGS.rsi.high ? 'overbought' : v <= INDICATOR_SETTINGS.rsi.low ? 'oversold' : v >= 50 ? 'rsi_strong' : 'rsi_weak';
    ev.push({ key: 'rsi', stance: code === 'overbought' ? 'caution' : code === 'oversold' ? 'neutral' : code === 'rsi_strong' ? 'bullish' : 'bearish', code, values: [fixed(v)] });
  } else ev.push({ key: 'rsi', stance: 'unavailable', code: rsi.reason, values: [] });
  const supportBroken = stop?.method === 'support' && stop.triggered;
  if (!levels) ev.push({ key: 'levels', stance: 'unavailable', code: 'too_few_prices', values: [] });
  else if (supportBroken) ev.push({ key: 'levels', stance: 'bearish', code: 'support_broken', values: [stop!.price] });
  else if (targets.some((t) => t.approaching || t.reached)) ev.push({ key: 'levels', stance: 'caution', code: 'at_resistance', values: [targets.find((t) => t.approaching || t.reached)!.price] });
  else ev.push({ key: 'levels', stance: 'neutral', code: 'between_levels', values: stop ? [stop.price] : [] });
  if (obv.available) ev.push({ key: 'volume', stance: obv.value.trend === 'rising' ? 'bullish' : obv.value.trend === 'falling' ? 'bearish' : 'neutral', code: `obv_${obv.value.trend}`, values: [] });
  else ev.push({ key: 'volume', stance: 'unavailable', code: obv.reason, values: [] });
  if (i.bars.length >= 2) {
    const peak = i.bars.reduce((m, b) => Math.max(m, b.close), 0);
    const dd = peak > 0 ? (p / peak - 1) * 100 : 0;
    ev.push({ key: 'drawdown', stance: dd <= S.drawdownPercent ? 'bearish' : 'neutral', code: dd <= S.drawdownPercent ? 'deep_drawdown' : 'drawdown_ok', values: [fixed(Math.min(dd, 0))] });
  } else ev.push({ key: 'drawdown', stance: 'unavailable', code: 'too_few_prices', values: [] });
  if (enough) {
    const bull = i.bullishSignals.length;
    const bear = i.bearishSignals.length;
    ev.push({ key: 'signals', stance: bear > bull ? 'bearish' : bull > bear ? 'bullish' : 'neutral', code: bear > bull ? 'bearish_signals' : bull > bear ? 'bullish_signals' : 'no_signals', values: [String(bull), String(bear)] });
  } else ev.push({ key: 'signals', stance: 'unavailable', code: 'too_few_prices', values: [] });
  const vol = i.annualVolatility !== null ? Number(i.annualVolatility) : null;
  ev.push(vol === null ? { key: 'volatility', stance: 'unavailable', code: 'too_few_prices', values: [] } : { key: 'volatility', stance: vol >= S.highVolatility ? 'caution' : 'neutral', code: vol >= S.highVolatility ? 'high_volatility' : 'normal_volatility', values: [fixed(vol)] });
  ev.push({ key: 'concentration', stance: i.concentration ? 'caution' : 'neutral', code: i.concentration ? `concentration_${i.concentration}` : 'concentration_ok', values: i.weight ? [i.weight] : [] });
  ev.push({ key: 'freshness', stance: i.provenance.freshness === 'aging' || stale ? 'caution' : 'neutral', code: i.provenance.freshness, values: [String(i.provenance.ageDays)] });

  const technical = ev.filter((e) => ['trend', 'macd', 'rsi', 'levels', 'volume', 'drawdown', 'signals'].includes(e.key));
  const bearish = technical.filter((e) => e.stance === 'bearish').length;
  const bullish = technical.filter((e) => e.stance === 'bullish').length;
  const assessed = technical.filter((e) => e.stance !== 'unavailable').length;
  const stance = (k: EvidenceKey) => ev.find((e) => e.key === k)?.stance;
  const downtrend = ev.find((e) => e.key === 'trend')?.code === 'downtrend';
  const momentumDown = stance('trend') === 'bearish' || stance('macd') === 'bearish';
  const inProfit = i.unrealizedPercent !== null && Number(i.unrealizedPercent) > 0;
  const dataQuality: HoldingDecision['dataQuality'] = !enough || stale ? 'poor' : i.bars.length >= S.goodPrices && sma50.available && i.provenance.freshness !== 'aging' ? 'good' : 'fair';

  const finish = (decision: Decision, reasons: DecisionReason[], act: SuggestedAction, agreeing: number, invalidation: Invalidation[]): HoldingDecision => {
    const confidence: HoldingDecision['confidence'] = dataQuality === 'poor' ? 'low' : agreeing >= 3 && dataQuality === 'good' ? 'high' : agreeing >= 2 ? 'medium' : 'low';
    const near = targets.some((t) => t.approaching) || [stop, maxLossStop, trailing].some((s) => s?.approaching);
    return { ...base, decision, reasons, evidence: ev, bullish, bearish, assessed, confidence, dataQuality, targets, targetsGap, stop, maxLossStop, trailing, action: act, invalidation, urgency: DECISION_URGENCY[decision] * 10 + (near ? 1 : 0) };
  };
  const all = action('full', d(i.quantity), i.quantity, i.price);
  const firstOpen = targets.find((t) => !t.reached);

  // 1. Your stop rules: they need only a current price and your cost.
  if (!stale && maxLossStop?.triggered) return finish('stop_loss', ['max_loss_hit'], all, Math.max(bearish, 3), [{ code: 'recovers_above_stop', price: maxLossStop.price, count: null }]);
  if (!stale && trailing?.triggered) return finish('stop_loss', ['trailing_stop_hit', 'protect_profits'], all, Math.max(bearish, 3), [{ code: 'recovers_above_stop', price: trailing.price, count: null }]);

  // 2. Not enough data for anything else.
  if (stale || !enough) {
    const reasons: DecisionReason[] = stale ? ['stale_price'] : irregular ? ['irregular_prices'] : ['too_few_prices'];
    const inv: Invalidation[] = stale ? [{ code: 'fresh_price', price: null, count: null }] : [{ code: 'more_prices', price: null, count: irregular ? null : S.minPrices - i.bars.length }];
    if (maxLossStop) inv.push({ code: 'below_max_loss', price: maxLossStop.price, count: null });
    return finish('wait_for_data', reasons, none, 0, inv);
  }

  // 3. A technical stop broken, confirmed by trend or momentum.
  if (stop?.triggered && momentumDown) return finish('stop_loss', ['support_stop_hit'], all, bearish, [{ code: 'recovers_above_stop', price: stop.price, count: null }]);

  // 4. The reason to own it no longer holds: a confirmed downtrend, falling momentum, nothing bullish.
  if (downtrend && stance('macd') === 'bearish' && bearish >= S.sellMinBearish && bullish === 0) {
    return finish('sell', [inProfit ? 'protect_profits' : 'thesis_invalidated', 'bearish_readings'], all, bearish, [{ code: 'recovers_above_average', price: sma50.available ? fixed(sma50.value, 4) : null, count: null }]);
  }

  // 5. Taking part of a profit.
  const reached = targets.filter((t) => t.reached);
  const overbought = ev.find((e) => e.key === 'rsi')?.code === 'overbought';
  const high = Number(i.concentrationHigh);
  if (inProfit && reached.length) {
    const qty = reached.reduce((n, t) => n.plus(t.exitQuantity), d(0));
    const inv: Invalidation[] = [{ code: 'falls_below_target', price: reached.at(-1)!.price, count: null }];
    if (firstOpen) inv.push({ code: 'reaches_target', price: firstOpen.price, count: null });
    if (qty.gt(0)) return finish('partial_take_profit', ['target_reached'], action('partial', qty, i.quantity, i.price), Math.max(bullish, 2), inv);
  }
  if (inProfit && overbought && targets[0]?.approaching) {
    return finish('partial_take_profit', ['overbought_near_target'], action('partial', d(targets[0].exitQuantity), i.quantity, i.price), 2, [{ code: 'reaches_target', price: targets[0].price, count: null }]);
  }
  if (inProfit && i.concentration === 'high' && i.weight !== null && Number(i.weight) > high) {
    const share = d(1).minus(d(high).dividedBy(i.weight));
    const qty = FinanceDecimal.min(d(i.quantity), d(i.quantity).lt(1) ? d(i.quantity) : d(i.quantity).times(share).ceil());
    return finish('partial_take_profit', ['trim_concentration'], action('partial', qty, i.quantity, i.price), 2, firstOpen ? [{ code: 'reaches_target', price: firstOpen.price, count: null }] : []);
  }

  // 6. Holding, with or without caution.
  const caution: DecisionReason[] = [];
  if (bearish >= S.cautionBearish) caution.push('bearish_readings');
  if (stop?.triggered) caution.push('stop_touched_unconfirmed');
  else if (stop?.approaching || maxLossStop?.approaching || trailing?.approaching) caution.push('near_stop');
  if (reached.length && !inProfit) caution.push('target_below_cost');
  if (overbought) caution.push('overbought');
  if (i.concentration) caution.push('concentration');
  if (vol !== null && vol >= S.highVolatility) caution.push('high_volatility');
  if (i.provenance.freshness === 'aging') caution.push('aging_price');
  if (assessed < 4) caution.push('few_readings');
  const inv: Invalidation[] = [];
  if (stop) inv.push({ code: 'close_below_stop', price: stop.price, count: null });
  if (maxLossStop) inv.push({ code: 'below_max_loss', price: maxLossStop.price, count: null });
  if (trailing?.active) inv.push({ code: 'below_trailing', price: trailing.price, count: null });
  if (firstOpen) inv.push({ code: 'reaches_target', price: firstOpen.price, count: null });
  if (!downtrend && sma50.available) inv.push({ code: 'trend_turns_down', price: fixed(sma50.value, 4), count: null });
  if (caution.length) return finish('hold_with_caution', caution, none, Math.max(bullish, bearish), inv);
  const why: DecisionReason[] = bullish >= 2 ? ['trend_intact'] : [];
  if (i.unrealizedPercent !== null && Number(i.unrealizedPercent) < 0) why.push('weakness_temporary');
  if (!why.length) why.push('no_exit_evidence');
  return finish('hold', why, none, bullish, inv);
}

// ---------------------------------------------------------------- portfolio summary

export interface DecisionSummary {
  counts: Record<Decision, number>;
  /** Holdings with a target reached or within APPROACH of one. */
  approachingTargets: number;
  /** Holdings at STOP_LOSS or within APPROACH of a stop. */
  stopWarnings: number;
  concentrated: { assetId: number; name: string; weight: string; level: ConcentrationLevel }[];
  /** Stocks' share of the portfolio's value (%). */
  exposure: string | null;
  /** Holdings needing attention, most urgent first. */
  attention: { assetId: number; name: string; decision: Decision; reason: DecisionReason }[];
}

export function decisionSummary(rows: readonly HoldingDecision[], stocksValue: MoneyString, value: MoneyString | null): DecisionSummary {
  const counts = Object.fromEntries(DECISIONS.map((k) => [k, 0])) as Record<Decision, number>;
  for (const r of rows) counts[r.decision]++;
  const ordered = [...rows].sort((a, b) => b.urgency - a.urgency || a.name.localeCompare(b.name));
  return {
    counts,
    approachingTargets: rows.filter((r) => r.targets.some((t) => t.approaching || t.reached)).length,
    stopWarnings: rows.filter((r) => r.decision === 'stop_loss' || [r.stop, r.maxLossStop, r.trailing].some((s) => s?.approaching || s?.triggered)).length,
    concentrated: rows.filter((r) => r.concentration && r.weight).map((r) => ({ assetId: r.assetId, name: r.name, weight: r.weight!, level: r.concentration! })),
    exposure: value !== null && d(value).gt(0) ? pct(d(stocksValue).dividedBy(value)) : null,
    attention: ordered.filter((r) => r.decision !== 'hold').map((r) => ({ assetId: r.assetId, name: r.name, decision: r.decision, reason: r.reasons[0]! })),
  };
}

/** A change worth a notification: into or out of an exit decision (caution and waiting for data change quietly). */
export function materialChange(from: Decision | null, to: Decision): boolean {
  if (from === null || from === to) return false;
  const exit = (x: Decision) => x === 'partial_take_profit' || x === 'sell' || x === 'stop_loss';
  if (to === 'wait_for_data' || from === 'wait_for_data') return false;
  return exit(to) || exit(from);
}

export interface DecisionReport {
  portfolioId: number;
  name: string;
  calculatedAt: string;
  rules: ExitRules;
  summary: DecisionSummary;
  holdings: (HoldingDecision & { previous: Decision | null; changedAt: string | null })[];
  /** The Risk & Exit Manager's score (same report). */
  risk: { score: number | null; level: RiskLevel; coverage: number };
}
