import type { BetaReading, SectorWeight, SharpeReading } from './risk-metrics';
/**
 * Risk & Exit Manager (pure, read-only).
 *
 * An explainable portfolio risk score, each holding's risk, and hypothetical
 * exit planning: stop-loss, take-profit, risk/reward, position sizing and
 * market stress scenarios. Everything here takes figures the app already
 * calculates (replay engine, concentration report, recorded prices, the
 * performance analysis' volatility and drawdown) and returns new numbers —
 * never a transaction, a price or a stored record.
 *
 * Missing data is never read as zero risk: a factor without its data is
 * reported as unavailable, and no level is given while less than
 * MIN_SCORE_COVERAGE of the weight has data. The score is a transparent
 * weighted sum of reference scales stated below; it is an estimate of
 * exposure on recorded data, not a validated prediction.
 *
 * Text is built by the page from the codes and values returned here, in the
 * reader's language.
 */
import { FinanceDecimal, Money, type MoneyString, toPercentString } from '../money';
import type { IsoDate } from '../dates';
import type { Drawdown, Volatility } from './insights';
import type { InvestmentAlertCondition } from './analytics';
import type { ConcentrationLevel, ConcentrationSettings } from './planning';
import type { IntelligenceHolding, PriceBar, PriceFreshness, Reading } from './intelligence';
import type { SignalCode } from './scanner';
import type { MarketDataStatus } from './schemas';

// ---------------------------------------------------------------- levels and weights

export type RiskLevel = 'low' | 'moderate' | 'high' | 'critical' | 'insufficient';

/** Score bands (0–100): below 25 low, below 50 moderate, below 75 high, else critical. */
export const RISK_LEVEL_BANDS = { moderate: 25, high: 50, critical: 75 } as const;

export const RISK_FACTORS = ['concentration', 'sector', 'volatility', 'drawdown', 'freshness', 'technical', 'liquidity'] as const;
export type RiskFactorKey = (typeof RISK_FACTORS)[number];

/** Each factor's share of the score (sum 100). */
export const RISK_FACTOR_WEIGHTS: Readonly<Record<RiskFactorKey, number>> = {
  concentration: 25,
  sector: 10,
  volatility: 20,
  drawdown: 15,
  freshness: 15,
  technical: 10,
  liquidity: 5,
};

/** Below this share of the weight with data (%), no score or level is given. */
export const MIN_SCORE_COVERAGE = 60;

/** Reference scales: the value at which a factor scores 100. */
export const RISK_SCALES = {
  /** Annualised volatility (%). */
  volatility: 60,
  /** Maximum drawdown (% fall from a peak). */
  drawdown: 40,
  /** Share without a reliable price (%) is doubled: 50% scores 100. */
  freshnessMultiplier: 2,
  /** Days to sell a position at 10% of its average daily traded value. */
  liquidityDays: 20,
  liquidityParticipation: 0.1,
} as const;

/** Holding thresholds. */
export const HOLDING_RISK = {
  lossPercent: -10,
  largeLossPercent: -20,
  largeMoveVolatility: 50,
  largeMoveDrawdown: -30,
} as const;

/** The fewest recorded value steps before the drawdown counts in the score (fewer: too little history to say). */
export const MIN_DRAWDOWN_OBSERVATIONS = 5;
/** The fewest recorded prices for the technical checks (RSI needs 15). */
export const TECHNICAL_MIN_PRICES = 15;
/** Technical factor: available when holdings worth at least this share of the stocks' value were assessed (%). */
export const TECHNICAL_MIN_COVERAGE = 50;

const round = (n: number, places = 0) => Number(n.toFixed(places));
const clamp100 = (n: number) => Math.max(0, Math.min(100, n));
const num = (s: string | null | undefined) => (s === null || s === undefined ? null : Number(s));

export function levelOf(score: number): Exclude<RiskLevel, 'insufficient'> {
  if (score >= RISK_LEVEL_BANDS.critical) return 'critical';
  if (score >= RISK_LEVEL_BANDS.high) return 'high';
  if (score >= RISK_LEVEL_BANDS.moderate) return 'moderate';
  return 'low';
}

// ---------------------------------------------------------------- factor scales (pure, 0–100)

/** Largest stock weight against your own limits: 0–40 up to the warning limit, 40–70 up to the high limit, 70–100 above it (100 at 100%). */
export function concentrationScale(weight: number, warning: number, high: number): number {
  if (weight <= warning) return clamp100((40 * weight) / warning);
  if (weight <= high) return clamp100(40 + (30 * (weight - warning)) / Math.max(high - warning, 0.0001));
  return clamp100(70 + (30 * (weight - high)) / Math.max(100 - high, 0.0001));
}

/** Largest sector weight against your sector limit: 0–50 up to it, 50–100 above it (100 at 100%). */
export function sectorScale(weight: number, warning: number): number {
  if (weight <= warning) return clamp100((50 * weight) / warning);
  return clamp100(50 + (50 * (weight - warning)) / Math.max(100 - warning, 0.0001));
}

export const volatilityScale = (annualized: number) => clamp100((annualized / RISK_SCALES.volatility) * 100);
export const drawdownScale = (percent: number) => clamp100((Math.abs(percent) / RISK_SCALES.drawdown) * 100);
export const freshnessScale = (unreliable: number) => clamp100(unreliable * RISK_SCALES.freshnessMultiplier);
export const technicalScale = (bearishShare: number) => clamp100(bearishShare);
export const liquidityScale = (days: number) => clamp100((days / RISK_SCALES.liquidityDays) * 100);

// ---------------------------------------------------------------- portfolio score

export type RiskMissing = 'no_holdings' | 'no_prices' | 'sectors_unclassified' | 'too_few_values' | 'irregular_values' | 'too_few_prices' | 'no_volume';

export interface RiskFactor {
  key: RiskFactorKey;
  weight: number;
  available: boolean;
  /** 0–100 on the factor's scale; null when unavailable. */
  score: number | null;
  /** Points out of the factor's weight (weight × score ÷ 100). */
  contribution: number | null;
  /** What the factor was calculated from (codes the page labels). */
  inputs: { key: string; value: string }[];
  missing: RiskMissing | null;
}

export interface RiskScore {
  /** 0–100 over the factors with data; null below MIN_SCORE_COVERAGE. */
  score: number | null;
  level: RiskLevel;
  /** Share of the weight with data (%). */
  coverage: number;
  /** The score from the available factors, shown only as partial when coverage is too low. */
  partial: number | null;
  factors: RiskFactor[];
}

export interface RiskScoreInput {
  openHoldings: number;
  pricedHoldings: number;
  settings: ConcentrationSettings;
  largest: { name: string; weight: string } | null;
  sector: { complete: boolean; largest: { label: string; weight: string } | null };
  /** Share without a reliable current price (concentration report). */
  unreliableWeight: string | null;
  volatility: Volatility;
  drawdown: Drawdown & { observations: number };
  /** Values are market values; assessed = holdings with enough prices for the technical checks. */
  technical: { stocksValue: string; assessedValue: string; bearishValue: string; bearishHoldings: number };
  /** Days to sell each priced holding; null for a holding without reliable volume. */
  liquidity: { days: (number | null)[]; worst: { name: string; days: number } | null };
}

const factor = (key: RiskFactorKey, score: number | null, inputs: RiskFactor['inputs'], missing: RiskMissing | null): RiskFactor => {
  const weight = RISK_FACTOR_WEIGHTS[key];
  if (score === null) return { key, weight, available: false, score: null, contribution: null, inputs, missing };
  const s = round(score);
  return { key, weight, available: true, score: s, contribution: round((weight * s) / 100, 1), inputs, missing: null };
};

/** The explainable score: Σ (weight × factor score) ÷ Σ weight of the factors with data. Same data → same score. */
export function portfolioRiskScore(i: RiskScoreInput): RiskScore {
  const none = i.openHoldings === 0 ? 'no_holdings' : null;
  const noPrices = none ?? (i.pricedHoldings === 0 ? 'no_prices' : null);
  const st = i.settings;

  const concentration = i.largest && !noPrices
    ? factor('concentration', concentrationScale(Number(i.largest.weight), Number(st.stockWarning), Number(st.stockHigh)), [
        { key: 'largest_weight', value: i.largest.weight },
        { key: 'stock_warning', value: st.stockWarning },
        { key: 'stock_high', value: st.stockHigh },
      ], null)
    : factor('concentration', null, [], noPrices ?? 'no_prices');

  const sector = !noPrices && i.sector.complete && i.sector.largest
    ? factor('sector', sectorScale(Number(i.sector.largest.weight), Number(st.sectorWarning)), [
        { key: 'largest_sector_weight', value: i.sector.largest.weight },
        { key: 'sector_warning', value: st.sectorWarning },
      ], null)
    : factor('sector', null, [], noPrices ?? 'sectors_unclassified');

  const vol = i.volatility;
  const volatility = !none && vol.available && vol.annualized !== null
    ? factor('volatility', volatilityScale(Number(vol.annualized)), [
        { key: 'annualized', value: vol.annualized },
        { key: 'observations', value: String(vol.observations) },
      ], null)
    : factor('volatility', null, [{ key: 'observations', value: String(vol.observations) }], none ?? (vol.reason === 'irregular' ? 'irregular_values' : 'too_few_values'));

  const dd = i.drawdown;
  const drawdown = !none && dd.available && dd.percent !== null && dd.observations >= MIN_DRAWDOWN_OBSERVATIONS
    ? factor('drawdown', drawdownScale(Number(dd.percent)), [
        { key: 'max_drawdown', value: dd.percent },
        { key: 'observations', value: String(dd.observations) },
      ], null)
    : factor('drawdown', null, [{ key: 'observations', value: String(dd.observations) }], none ?? 'too_few_values');

  const freshness = !none && i.unreliableWeight !== null
    ? factor('freshness', freshnessScale(Number(i.unreliableWeight)), [{ key: 'unreliable_weight', value: i.unreliableWeight }], null)
    : factor('freshness', null, [], none ?? 'no_prices');

  const stocks = Number(i.technical.stocksValue);
  const assessedShare = stocks > 0 ? (Number(i.technical.assessedValue) / stocks) * 100 : 0;
  const bearishShare = Number(i.technical.assessedValue) > 0 ? (Number(i.technical.bearishValue) / Number(i.technical.assessedValue)) * 100 : 0;
  const technicalInputs = [
    { key: 'assessed_share', value: assessedShare.toFixed(2) },
    { key: 'bearish_share', value: bearishShare.toFixed(2) },
    { key: 'bearish_holdings', value: String(i.technical.bearishHoldings) },
  ];
  const technical = !noPrices && assessedShare >= TECHNICAL_MIN_COVERAGE
    ? factor('technical', technicalScale(bearishShare), technicalInputs, null)
    : factor('technical', null, technicalInputs.slice(0, 1), noPrices ?? 'too_few_prices');

  const days = i.liquidity.days;
  const liquidity = !noPrices && days.length > 0 && days.every((d) => d !== null) && i.liquidity.worst
    ? factor('liquidity', liquidityScale(i.liquidity.worst.days), [{ key: 'worst_days', value: i.liquidity.worst.days.toFixed(1) }], null)
    : factor('liquidity', null, [], noPrices ?? 'no_volume');

  const factors = [concentration, sector, volatility, drawdown, freshness, technical, liquidity];
  const available = factors.filter((f) => f.available);
  const coverage = available.reduce((n, f) => n + f.weight, 0);
  const partial = coverage > 0 ? round((available.reduce((n, f) => n + f.contribution!, 0) / coverage) * 100) : null;
  if (coverage < MIN_SCORE_COVERAGE || partial === null) return { score: null, level: 'insufficient', coverage, partial, factors };
  return { score: partial, level: levelOf(partial), coverage, partial, factors };
}

// ---------------------------------------------------------------- holdings

export type HoldingRiskFlagCode = 'concentration_high' | 'concentration_warning' | 'large_loss' | 'loss' | 'bearish_signals' | 'large_moves' | 'stale_price' | 'no_price';

export interface HoldingRiskFlag {
  code: HoldingRiskFlagCode;
  points: number;
  /** The value behind it (percent, count). */
  value: string | null;
}

export interface HoldingRiskInput {
  priced: boolean;
  weight: string | null;
  level: ConcentrationLevel | null;
  unrealizedPercent: string | null;
  freshness: PriceFreshness | null;
  bearishSignals: number;
  annualVolatility: string | null;
  maxDrawdown: string | null;
}

/** Points per finding: 0 low, 1 moderate, 2–3 high, 4 or more critical. No price: insufficient data. */
export function holdingRisk(i: HoldingRiskInput): { level: RiskLevel; points: number; flags: HoldingRiskFlag[] } {
  if (!i.priced) return { level: 'insufficient', points: 0, flags: [{ code: 'no_price', points: 0, value: null }] };
  const flags: HoldingRiskFlag[] = [];
  if (i.level === 'high') flags.push({ code: 'concentration_high', points: 2, value: i.weight });
  else if (i.level === 'warning') flags.push({ code: 'concentration_warning', points: 1, value: i.weight });
  const loss = num(i.unrealizedPercent);
  if (loss !== null && loss <= HOLDING_RISK.largeLossPercent) flags.push({ code: 'large_loss', points: 2, value: i.unrealizedPercent });
  else if (loss !== null && loss <= HOLDING_RISK.lossPercent) flags.push({ code: 'loss', points: 1, value: i.unrealizedPercent });
  if (i.bearishSignals > 0) flags.push({ code: 'bearish_signals', points: 1, value: String(i.bearishSignals) });
  const vol = num(i.annualVolatility);
  const dd = num(i.maxDrawdown);
  if ((vol !== null && vol >= HOLDING_RISK.largeMoveVolatility) || (dd !== null && dd <= HOLDING_RISK.largeMoveDrawdown)) {
    flags.push({ code: 'large_moves', points: 1, value: vol !== null && vol >= HOLDING_RISK.largeMoveVolatility ? i.annualVolatility : i.maxDrawdown });
  }
  if (i.freshness === 'stale') flags.push({ code: 'stale_price', points: 1, value: null });
  const points = flags.reduce((n, f) => n + f.points, 0);
  const level: RiskLevel = points >= 4 ? 'critical' : points >= 2 ? 'high' : points === 1 ? 'moderate' : 'low';
  return { level, points, flags };
}

export const isElevated = (level: RiskLevel) => level === 'high' || level === 'critical';

// ---------------------------------------------------------------- drawdown helpers

/** The rise needed to get back to a peak after a fall of `percent` (≤ 0), percent. Null at −100%. */
export function recoveryNeeded(percent: string | null): string | null {
  if (percent === null) return null;
  const fall = new FinanceDecimal(percent).dividedBy(100);
  if (fall.lte(-1)) return null;
  return toPercentString(new FinanceDecimal(1).dividedBy(fall.plus(1)).minus(1));
}

export interface CurrentDrawdown {
  available: boolean;
  peak: number | null;
  peakDate: IsoDate | null;
  last: number | null;
  /** Last close vs the highest close in the window, percent (≤ 0). */
  percent: string | null;
}

/** A stock's fall from its highest recorded close (restated bars) to its last. Needs two prices. */
export function currentDrawdown(bars: readonly PriceBar[]): CurrentDrawdown {
  if (bars.length < 2) return { available: false, peak: null, peakDate: null, last: null, percent: null };
  let peak = bars[0]!;
  for (const b of bars) if (b.close > peak.close) peak = b;
  const last = bars.at(-1)!;
  return { available: true, peak: peak.close, peakDate: peak.date, last: last.close, percent: toPercentString(new FinanceDecimal(last.close).dividedBy(peak.close).minus(1)) };
}

/** The portfolio's current fall from its peak, on the time-weighted index series. */
export function seriesDrawdown(series: readonly { date: IsoDate; index: string; drawdown: string }[]): { peakIndex: string | null; peakDate: IsoDate | null; currentIndex: string | null; current: string | null } {
  if (!series.length) return { peakIndex: null, peakDate: null, currentIndex: null, current: null };
  let peak = series[0]!;
  for (const s of series) if (Number(s.index) >= Number(peak.index)) peak = s;
  const last = series.at(-1)!;
  return { peakIndex: peak.index, peakDate: peak.date, currentIndex: last.index, current: last.drawdown };
}

// ---------------------------------------------------------------- planning (hypothetical)

export type PlanError =
  | 'invalid_number'
  | 'not_positive'
  | 'percent_range'
  | 'stop_not_below_price'
  | 'target_not_above_price'
  | 'entry_not_above_stop'
  | 'risk_percent_range'
  | 'risk_below_one_share';

export type PlanResult<T> = ({ ok: true } & T) | { ok: false; error: PlanError };

const PRICE = /^\d+(\.\d{1,4})?$/;
const PERCENT = /^\d+(\.\d{1,2})?$/;
const dec = (s: string) => new FinanceDecimal(s);
const price4 = (d: FinanceDecimal) => d.toDecimalPlaces(4, FinanceDecimal.ROUND_HALF_UP).toFixed(4);
const money = (d: FinanceDecimal): MoneyString => Money.fromDecimal(d).toString();
const pctOf = (part: FinanceDecimal, whole: string | null) => (whole !== null && dec(whole).gt(0) ? toPercentString(part.dividedBy(whole)) : null);

function parsePrice(s: string | undefined): FinanceDecimal | PlanError {
  const v = (s ?? '').trim();
  if (!PRICE.test(v)) return 'invalid_number';
  const d = dec(v);
  return d.gt(0) ? d : 'not_positive';
}
function parsePercent(s: string | undefined, max: number): FinanceDecimal | PlanError {
  const v = (s ?? '').trim();
  if (!PERCENT.test(v)) return 'invalid_number';
  const d = dec(v);
  if (d.lte(0)) return 'not_positive';
  return d.gt(max) ? 'percent_range' : d;
}
const failed = (x: FinanceDecimal | PlanError): x is PlanError => typeof x === 'string';

export interface PositionContext {
  /** The current price (the one valuing the holding). */
  price: string;
  quantity: string;
  averageCost: string | null;
  /** The portfolio's value (priced holdings and cash); null when it cannot be valued. */
  portfolioValue: string | null;
}

export interface StopLossPlan {
  stop: string;
  percentBelow: string;
  lossPerShare: string;
  positionLoss: MoneyString;
  /** Selling at the stop against your average cost; null without a cost. */
  resultPerShareVsCost: string | null;
  resultVsCost: MoneyString | null;
  /** −positionLoss as a share of the portfolio's value. */
  portfolioImpact: string | null;
}

/** A hypothetical stop: give the stop price, or the percent below the current price. */
export function stopLossPlan(p: PositionContext, input: { stop?: string; percentBelow?: string }): PlanResult<StopLossPlan> {
  const price = dec(p.price);
  let stop: FinanceDecimal;
  if (input.stop !== undefined) {
    const s = parsePrice(input.stop);
    if (failed(s)) return { ok: false, error: s };
    stop = s;
  } else {
    const pc = parsePercent(input.percentBelow, 99.99);
    if (failed(pc)) return { ok: false, error: pc };
    stop = dec(price4(price.times(new FinanceDecimal(1).minus(pc.dividedBy(100)))));
  }
  if (stop.gte(price)) return { ok: false, error: 'stop_not_below_price' };
  const qty = dec(p.quantity);
  const perShare = price.minus(stop);
  const loss = perShare.times(qty);
  const vsCost = p.averageCost !== null ? stop.minus(p.averageCost) : null;
  return {
    ok: true,
    stop: price4(stop),
    percentBelow: toPercentString(perShare.dividedBy(price))!,
    lossPerShare: price4(perShare),
    positionLoss: money(loss),
    resultPerShareVsCost: vsCost ? price4(vsCost) : null,
    resultVsCost: vsCost ? money(vsCost.times(qty)) : null,
    portfolioImpact: pctOf(loss.negated(), p.portfolioValue),
  };
}

export interface TakeProfitPlan {
  target: string;
  gainPercent: string;
  profitPerShare: string;
  positionGain: MoneyString;
  resultPerShareVsCost: string | null;
  resultVsCost: MoneyString | null;
  /** (target − average cost) ÷ average cost. */
  returnOnCost: string | null;
  portfolioImpact: string | null;
}

/** A hypothetical target: give the target price, or the percent above the current price. */
export function takeProfitPlan(p: PositionContext, input: { target?: string; gainPercent?: string }): PlanResult<TakeProfitPlan> {
  const price = dec(p.price);
  let target: FinanceDecimal;
  if (input.target !== undefined) {
    const s = parsePrice(input.target);
    if (failed(s)) return { ok: false, error: s };
    target = s;
  } else {
    const pc = parsePercent(input.gainPercent, 10000);
    if (failed(pc)) return { ok: false, error: pc };
    target = dec(price4(price.times(new FinanceDecimal(1).plus(pc.dividedBy(100)))));
  }
  if (target.lte(price)) return { ok: false, error: 'target_not_above_price' };
  const qty = dec(p.quantity);
  const perShare = target.minus(price);
  const gain = perShare.times(qty);
  const vsCost = p.averageCost !== null ? target.minus(p.averageCost) : null;
  return {
    ok: true,
    target: price4(target),
    gainPercent: toPercentString(perShare.dividedBy(price))!,
    profitPerShare: price4(perShare),
    positionGain: money(gain),
    resultPerShareVsCost: vsCost ? price4(vsCost) : null,
    resultVsCost: vsCost ? money(vsCost.times(qty)) : null,
    returnOnCost: vsCost && dec(p.averageCost!).gt(0) ? toPercentString(vsCost.dividedBy(p.averageCost!)) : null,
    portfolioImpact: pctOf(gain, p.portfolioValue),
  };
}

export type RiskRewardGap = 'missing_stop' | 'missing_target' | 'stop_not_below_price' | 'target_not_above_price';

export type RiskReward =
  | { available: true; price: string; stop: string; target: string; lossPerShare: string; gainPerShare: string; potentialLoss: MoneyString; potentialGain: MoneyString; ratio: string }
  | { available: false; reason: RiskRewardGap };

/** Potential reward ÷ potential risk from the current price. Nothing is assumed when a level is missing. */
export function riskReward(p: { price: string; quantity: string }, stop: string | null, target: string | null): RiskReward {
  if (stop === null) return { available: false, reason: 'missing_stop' };
  if (target === null) return { available: false, reason: 'missing_target' };
  const price = dec(p.price);
  const s = dec(stop);
  const tg = dec(target);
  if (s.gte(price)) return { available: false, reason: 'stop_not_below_price' };
  if (tg.lte(price)) return { available: false, reason: 'target_not_above_price' };
  const loss = price.minus(s);
  const gain = tg.minus(price);
  const qty = dec(p.quantity);
  return {
    available: true,
    price: price4(price),
    stop: price4(s),
    target: price4(tg),
    lossPerShare: price4(loss),
    gainPerShare: price4(gain),
    potentialLoss: money(loss.times(qty)),
    potentialGain: money(gain.times(qty)),
    ratio: gain.dividedBy(loss).toDecimalPlaces(2, FinanceDecimal.ROUND_HALF_UP).toFixed(2),
  };
}

export interface PositionSize {
  maxRisk: MoneyString;
  riskPerShare: string;
  /** Whole shares whose loss at the stop stays within the maximum risk. */
  quantity: number;
  positionValue: MoneyString;
  capitalUsed: string;
  /** The risk-based quantity costs more than the capital: capped to what the capital buys. */
  limitedByCapital: boolean;
  /** The risk at the stop for the suggested quantity. */
  riskAtStop: MoneyString;
}

/**
 * Maximum risk = capital × risk %; risk per share = entry − stop;
 * quantity = ⌊maximum risk ÷ risk per share⌋ (and no more than the capital
 * buys). A long position: the entry must be above the stop. Fees are not included.
 */
export function positionSize(input: { capital: string; riskPercent: string; entry: string; stop: string }): PlanResult<PositionSize> {
  const capitalText = input.capital.trim();
  if (!/^\d+(\.\d{1,2})?$/.test(capitalText)) return { ok: false, error: 'invalid_number' };
  const capital = dec(capitalText);
  if (capital.lte(0)) return { ok: false, error: 'not_positive' };
  const r = parsePercent(input.riskPercent, 100);
  if (failed(r)) return { ok: false, error: r === 'percent_range' ? 'risk_percent_range' : r };
  const entry = parsePrice(input.entry);
  if (failed(entry)) return { ok: false, error: entry };
  const stop = parsePrice(input.stop);
  if (failed(stop)) return { ok: false, error: stop };
  if (entry.lte(stop)) return { ok: false, error: 'entry_not_above_stop' };
  const maxRisk = dec(money(capital.times(r).dividedBy(100)));
  const perShare = entry.minus(stop);
  const byRisk = maxRisk.dividedBy(perShare).floor();
  if (byRisk.lt(1)) return { ok: false, error: 'risk_below_one_share' };
  const byCapital = capital.dividedBy(entry).floor();
  const limited = byRisk.gt(byCapital);
  const quantity = limited ? byCapital : byRisk;
  const value = quantity.times(entry);
  return {
    ok: true,
    maxRisk: money(maxRisk),
    riskPerShare: price4(perShare),
    quantity: quantity.toNumber(),
    positionValue: money(value),
    capitalUsed: toPercentString(value.dividedBy(capital))!,
    limitedByCapital: limited,
    riskAtStop: money(quantity.times(perShare)),
  };
}

/** Stops 1, 2 and 3 daily standard deviations below the price (close-to-close volatility, not ATR). */
export function volatilityStops(price: string, dailyStdevPercent: string | null): { multiple: number; stop: string; percentBelow: string }[] {
  if (dailyStdevPercent === null) return [];
  const p = dec(price);
  const sd = dec(dailyStdevPercent).dividedBy(100);
  return [1, 2, 3]
    .map((k) => ({ k, stop: p.times(new FinanceDecimal(1).minus(sd.times(k))) }))
    .filter((x) => x.stop.gt(0))
    .map((x) => ({ multiple: x.k, stop: price4(x.stop), percentBelow: toPercentString(sd.times(x.k))! }));
}

// ---------------------------------------------------------------- stress scenarios (hypothetical)

export const STRESS_PRESETS = [5, 10, 15, 20] as const;

export interface StressHolding {
  assetId: number;
  name: string;
  symbol: string | null;
  marketValue: MoneyString;
  priced: boolean;
}

export interface StressResult {
  declinePercent: string;
  before: MoneyString;
  after: MoneyString;
  loss: MoneyString;
  lossPercent: string | null;
  holdings: { assetId: number; name: string; symbol: string | null; before: MoneyString; after: MoneyString; loss: MoneyString; shareOfLoss: string | null }[];
  /** Unpriced holdings are left out (no value to move). */
  excluded: number;
}

/** Every priced holding falls by the same percent; cash is unchanged. A proportional model, not a forecast. */
export function stressScenario(holdings: readonly StressHolding[], cash: MoneyString, declinePercent: string): PlanResult<StressResult> {
  const d = parsePercent(declinePercent, 100);
  if (failed(d)) return { ok: false, error: d };
  const f = d.dividedBy(100);
  const priced = holdings.filter((h) => h.priced);
  const rows = priced.map((h) => {
    const loss = dec(money(dec(h.marketValue).times(f)));
    return { assetId: h.assetId, name: h.name, symbol: h.symbol, before: h.marketValue, after: money(dec(h.marketValue).minus(loss)), loss: money(loss) };
  });
  const totalLoss = rows.reduce((a, r) => a.plus(r.loss), new FinanceDecimal(0));
  const before = priced.reduce((a, h) => a.plus(h.marketValue), dec(cash));
  return {
    ok: true,
    declinePercent: d.toFixed(2),
    before: money(before),
    after: money(before.minus(totalLoss)),
    loss: money(totalLoss),
    lossPercent: before.gt(0) ? toPercentString(totalLoss.dividedBy(before)) : null,
    holdings: rows
      .map((r) => ({ ...r, shareOfLoss: totalLoss.gt(0) ? toPercentString(dec(r.loss).dividedBy(totalLoss)) : null }))
      .sort((a, b) => dec(b.loss).comparedTo(a.loss)),
    excluded: holdings.length - priced.length,
  };
}

// ---------------------------------------------------------------- the API's report

export interface SavedLevel {
  alertId: number;
  /** Any rule with a price (a daily-move alert has none and is never a saved level). */
  condition: Exclude<InvestmentAlertCondition, 'day_move'>;
  price: string;
  enabled: boolean;
  triggered: boolean;
}

export interface RiskHolding extends IntelligenceHolding {
  observations: number;
  volatility: Volatility;
  maxDrawdown: Drawdown;
  currentDrawdown: CurrentDrawdown;
  /** Today's bearish scanner signals. */
  bearishSignals: SignalCode[];
  /** Enough prices for the technical checks. */
  technicalAssessed: boolean;
  /** Nearest support below the last close (Stock Deep Analysis' levels). */
  support: Reading<number | null>;
  /** Days to sell at 10% of the average daily traded value; unavailable without volume. */
  liquidityDays: Reading<number>;
  /** Your existing price alerts below the price (stop-loss levels) and above it (targets). */
  savedStops: SavedLevel[];
  savedTargets: SavedLevel[];
  risk: { level: RiskLevel; points: number; flags: HoldingRiskFlag[] };
  /** Beta against the benchmark index (EGX upgrade, phase 3). */
  beta?: BetaReading;
}

export interface PortfolioDrawdown {
  available: boolean;
  from: IsoDate | null;
  to: IsoDate;
  observations: number;
  maxDrawdown: Drawdown;
  peakIndex: string | null;
  peakDate: IsoDate | null;
  currentIndex: string | null;
  current: string | null;
  recoveryNeeded: string | null;
  series: { date: IsoDate; index: string; drawdown: string }[];
  /** Calendar months of the same period, time-weighted (deposits and withdrawals excluded); null without one. */
  worstMonth: { month: string; return: string } | null;
  bestMonth: { month: string; return: string } | null;
  /** Months with a recorded return in the period. */
  months: number;
}

export interface RiskReport {
  portfolioId: number;
  name: string;
  calculatedAt: string;
  asOf: IsoDate;
  value: MoneyString | null;
  cash: MoneyString;
  stocksValue: MoneyString;
  /** Cost of the holdings you still own. */
  invested: MoneyString;
  unrealized: MoneyString | null;
  openHoldings: number;
  elevatedHoldings: number;
  concentration: { largest: { assetId: number; name: string; weight: string } | null; top5Weight: string | null; settings: ConcentrationSettings; largestSector: { label: string; weight: string } | null; sectorsComplete: boolean };
  freshness: { live: number; current: number; aging: number; stale: number; unpriced: number };
  score: RiskScore;
  holdings: RiskHolding[];
  drawdown: PortfolioDrawdown;
  market: MarketDataStatus;
  /** Sharpe, beta, top-1 / top-3 weight and the EGX sector breakdown (EGX upgrade, phase 3). */
  metrics?: RiskMetrics;
}

export interface RiskMetrics {
  benchmark: string;
  sharpe: SharpeReading;
  beta: { value: string | null; coverage: string };
  top1: string | null;
  top3: string | null;
  sectors: SectorWeight[];
}
