/**
 * Strategy Lab backtest engine, version 1.0.0 (data rules version 1).
 *
 * A pure, deterministic function: no clock, randomness, network or locale;
 * money in decimal arithmetic; every list processed in a fixed order. Given
 * the same bars, strategy and assumptions it returns the same results.
 *
 * Rules (documented in docs/investment-intelligence/strategy-lab.md):
 * - Signals are read on a day's close from that stock's bars up to and
 *   including that day only. Orders fill at the stock's next bar: its open
 *   when the bar has one, otherwise its close. Never the same bar.
 * - Indicators restart after a gap of more than 5 trading days (no reading
 *   spans a suspension or missing data). No order fills on a day without a
 *   bar; a buy whose next bar is after such a gap is cancelled. A held stock
 *   is valued at its last close until it trades again.
 * - Stop-loss and take-profit are checked on closes (no intraday high/low).
 * - Whole shares. Commission = max(minimum, value × percent) per order;
 *   slippage worsens each fill price. Money rounds to 2 decimals, prices to 4.
 * - A delisted stock's open position is sold at its last close on or before
 *   the delisting date. Positions still open on the last day are sold at
 *   their last close ("end of period" or "data ended").
 * - Price return only: price files carry no dividends.
 */
import { type IsoDate } from '../dates';
import { emaSeries, macdSeries, rsiSeries, smaSeries } from '../investments/intelligence';
import { FinanceDecimal } from '../money';
import { PRICE_CSV_LIMITS, type TradingCalendar } from './csv';
import { type StoredBar, tradingDaysBetween } from './series';
import { type BacktestAssumptions, type StrategyCondition, type StrategyDefinition, strategyLookback } from './strategy';

export const BACKTEST_ENGINE_VERSION = '1.0.0';
export const DATA_RULES_VERSION = 1;
/** Kept runnable: a saved experiment re-runs only on an engine version listed here. */
export const RUNNABLE_ENGINE_VERSIONS = [BACKTEST_ENGINE_VERSION] as const;

export interface BacktestInstrument {
  id: number;
  symbol: string;
  name: string;
  delistedOn: IsoDate | null;
  /** Bars ascending, already on the run's price basis, none after the period end. Earlier bars warm the indicators up. */
  bars: readonly StoredBar[];
}

export interface BacktestInput {
  strategy: StrategyDefinition;
  assumptions: BacktestAssumptions;
  instruments: readonly BacktestInstrument[];
  periodFrom: IsoDate;
  periodTo: IsoDate;
  calendar: TradingCalendar;
  /** Buy-and-hold comparison: one imported series of the same source and basis. */
  benchmark: { instrumentId: number; symbol: string; bars: readonly StoredBar[] } | null;
}

export type ExitReason = 'stop_loss' | 'take_profit' | 'exit_signal' | 'max_holding' | 'delisted' | 'data_ended' | 'end_of_period';
export type SkipReason = 'insufficient_cash' | 'max_positions' | 'gap_before_fill' | 'no_next_bar';

export interface BacktestTrade {
  instrumentId: number;
  symbol: string;
  quantity: number;
  entrySignalDate: IsoDate;
  entryDate: IsoDate;
  entryPrice: string;
  entryFill: 'open' | 'close';
  entryValue: string;
  entryFee: string;
  exitSignalDate: IsoDate | null;
  exitDate: IsoDate;
  exitPrice: string;
  exitFill: 'open' | 'close';
  exitValue: string;
  exitFee: string;
  profit: string;
  returnPercent: string;
  reason: ExitReason;
  barsHeld: number;
}

export interface EquityPoint {
  date: IsoDate;
  equity: string;
  cash: string;
  positions: number;
  /** A held stock had no bar this day (valued at its last close). */
  stale: boolean;
}

export interface InstrumentRunSummary {
  instrumentId: number;
  symbol: string;
  barsInPeriod: number;
  warmupBars: number;
  firstDate: IsoDate | null;
  lastDate: IsoDate | null;
  gaps: number;
  /** First day in the period on which every entry condition could be read. */
  firstReadableDate: IsoDate | null;
  delisted: boolean;
  dataEnded: boolean;
  trades: number;
}

export type BacktestLimitation =
  | 'close_only_signals'
  | 'price_return_only'
  | 'next_bar_execution'
  | 'fills_at_close'
  | 'stops_on_close'
  | 'whole_shares'
  | 'no_liquidity_model'
  | 'gaps_present'
  | 'delisted_present'
  | 'data_ended'
  | 'past_performance';

export interface BacktestMetrics {
  initialCapital: string;
  finalCapital: string;
  netProfit: string;
  netReturnPercent: string;
  trades: number;
  winningTrades: number;
  losingTrades: number;
  /** Null without closed trades. */
  winRatePercent: string | null;
  averageProfit: string | null;
  averageWin: string | null;
  averageLoss: string | null;
  largestWin: string | null;
  largestLoss: string | null;
  /** Gross profit ÷ gross loss; null without a losing trade. */
  profitFactor: string | null;
  totalFees: string;
  maxDrawdownPercent: string;
  maxDrawdownPeak: IsoDate | null;
  maxDrawdownTrough: IsoDate | null;
  exposurePercent: string;
  tradingDays: number;
}

export type BenchmarkResult =
  | { available: true; instrumentId: number; symbol: string; firstDate: IsoDate; lastDate: IsoDate; returnPercent: string; differencePercent: string }
  | { available: false; reason: 'not_chosen' | 'no_coverage_start' | 'no_coverage_end' };

export interface BacktestResults {
  engineVersion: string;
  dataRulesVersion: number;
  metrics: BacktestMetrics;
  equity: EquityPoint[];
  trades: BacktestTrade[];
  skipped: { date: IsoDate; instrumentId: number; symbol: string; reason: SkipReason }[];
  instruments: InstrumentRunSummary[];
  excluded: { instrumentId: number; symbol: string; reason: 'too_few_bars' | 'no_bars_in_period' }[];
  benchmark: BenchmarkResult;
  limitations: BacktestLimitation[];
  /** Deliberately not computed: no risk-free rate series and no reliable benchmark series. */
  notOffered: ['sharpe', 'beta'];
}

export type BacktestOutcome = { status: 'completed'; results: BacktestResults } | { status: 'insufficient_data'; excluded: BacktestResults['excluded']; minimumBars: number };

// ---------------------------------------------------------------- signals

const D = (v: string | number) => new FinanceDecimal(v);
const nil = (x: number | null | undefined) => x === null || x === undefined;
const money = (d: FinanceDecimal) => d.toDecimalPlaces(2, FinanceDecimal.ROUND_HALF_UP);
const priceOf = (d: FinanceDecimal) => d.toDecimalPlaces(4, FinanceDecimal.ROUND_HALF_UP);
const bySymbol = <T extends { symbol: string; id?: number; instrumentId?: number }>(a: T, b: T) =>
  a.symbol === b.symbol ? (a.id ?? a.instrumentId ?? 0) - (b.id ?? b.instrumentId ?? 0) : a.symbol < b.symbol ? -1 : 1;

/** Start index of each run of bars without a gap of more than 5 trading days. */
export function segmentStarts(bars: readonly StoredBar[], cal: TradingCalendar): number[] {
  const starts = bars.length ? [0] : [];
  for (let i = 1; i < bars.length; i++) if (tradingDaysBetween(cal, bars[i - 1]!.date, bars[i]!.date) > PRICE_CSV_LIMITS.gapTradingDays) starts.push(i);
  return starts;
}

/** Each condition's reading on each bar: true / false, or null where it can't be read (warm-up, or right after a gap). */
export function conditionSeries(c: StrategyCondition, bars: readonly StoredBar[], cal: TradingCalendar): (boolean | null)[] {
  const out: (boolean | null)[] = new Array(bars.length).fill(null);
  const starts = segmentStarts(bars, cal);
  starts.forEach((s, k) => {
    const e = starts[k + 1] ?? bars.length;
    const closes = bars.slice(s, e).map((b) => Number(b.close));
    const set = (j: number, v: boolean | null) => (out[s + j] = v);
    const cross = (a: (number | null)[], b: (number | null)[], up: boolean) =>
      closes.forEach((_, j) => {
        if (j === 0 || nil(a[j]) || nil(b[j]) || nil(a[j - 1]) || nil(b[j - 1])) return;
        set(j, up ? a[j - 1]! <= b[j - 1]! && a[j]! > b[j]! : a[j - 1]! >= b[j - 1]! && a[j]! < b[j]!);
      });
    switch (c.kind) {
      case 'rsi_below':
      case 'rsi_above': {
        const r = rsiSeries(closes, c.period);
        r.forEach((v, j) => v !== null && set(j, c.kind === 'rsi_below' ? v < c.value : v > c.value));
        break;
      }
      case 'macd_cross_above':
      case 'macd_cross_below':
      case 'macd_above_signal':
      case 'macd_below_signal': {
        const m = macdSeries(closes, c.fast, c.slow, c.signal);
        const line = m.map((v) => v?.macd ?? null);
        const sig = m.map((v) => v?.signal ?? null);
        if (c.kind === 'macd_cross_above' || c.kind === 'macd_cross_below') cross(line, sig, c.kind === 'macd_cross_above');
        else m.forEach((v, j) => v && set(j, c.kind === 'macd_above_signal' ? v.macd > v.signal : v.macd < v.signal));
        break;
      }
      case 'price_above_sma':
      case 'price_below_sma':
      case 'price_above_ema':
      case 'price_below_ema': {
        const avg = c.kind.endsWith('ema') ? emaSeries(closes, c.period) : smaSeries(closes, c.period);
        avg.forEach((v, j) => v !== null && set(j, c.kind.includes('above') ? closes[j]! > v : closes[j]! < v));
        break;
      }
      case 'price_cross_above_sma':
      case 'price_cross_below_sma':
        cross(closes, smaSeries(closes, c.period), c.kind === 'price_cross_above_sma');
        break;
      case 'sma_cross_above':
      case 'sma_cross_below':
        cross(smaSeries(closes, c.fast), smaSeries(closes, c.slow), c.kind === 'sma_cross_above');
        break;
      case 'close_breakout_high':
      case 'close_breakdown_low':
        closes.forEach((v, j) => {
          if (j < c.lookback) return;
          const window = closes.slice(j - c.lookback, j);
          set(j, c.kind === 'close_breakout_high' ? v > Math.max(...window) : v < Math.min(...window));
        });
        break;
    }
  });
  return out;
}

// ---------------------------------------------------------------- the run

interface Position {
  quantity: number;
  entrySignalDate: IsoDate;
  entryDate: IsoDate;
  entryPrice: FinanceDecimal;
  entryFill: 'open' | 'close';
  entryValue: FinanceDecimal;
  entryFee: FinanceDecimal;
  barsHeld: number;
}
interface Order {
  signalDate: IsoDate;
  fillIndex: number;
  /** Equity at the signal's close (sizing basis). */
  equity: FinanceDecimal;
  reason?: ExitReason;
}

export function runBacktest(input: BacktestInput): BacktestOutcome {
  const { strategy: st, assumptions: a, calendar: cal, periodFrom, periodTo } = input;
  const lookback = strategyLookback(st);
  const fee = D(a.feePercent).dividedBy(100);
  const minFee = D(a.minFee);
  const slip = D(a.slippagePercent).dividedBy(100);
  const feeOf = (value: FinanceDecimal) => (value.isZero() ? D(0) : money(FinanceDecimal.max(minFee, value.times(fee))));

  // Per-stock preparation (fixed order).
  const prepared = [...input.instruments].sort(bySymbol).map((ins) => {
    const bars = ins.bars.filter((b) => b.date <= periodTo);
    const entry = st.entry.map((c) => conditionSeries(c, bars, cal));
    const exit = st.exit.map((c) => conditionSeries(c, bars, cal));
    const index = new Map(bars.map((b, i) => [b.date, i]));
    const inPeriod = bars.filter((b) => b.date >= periodFrom);
    const readable = bars.findIndex((b, i) => b.date >= periodFrom && entry.every((s) => s[i] !== null));
    const lastIdx = bars.length - 1;
    let delistIdx = -1;
    if (ins.delistedOn) for (let k = 0; k < bars.length && bars[k]!.date <= ins.delistedOn; k++) delistIdx = k;
    return { ins, bars, entry, exit, index, inPeriod, readable, lastIdx, delistIdx, gaps: segmentStarts(bars, cal).length - 1 };
  });
  const excluded: BacktestResults['excluded'] = [];
  const usable = prepared.filter((p) => {
    if (p.inPeriod.length === 0) excluded.push({ instrumentId: p.ins.id, symbol: p.ins.symbol, reason: 'no_bars_in_period' });
    else if (p.inPeriod.length < 2 || p.readable < 0) excluded.push({ instrumentId: p.ins.id, symbol: p.ins.symbol, reason: 'too_few_bars' });
    else return true;
    return false;
  });
  if (!usable.length) return { status: 'insufficient_data', excluded, minimumBars: lookback };

  const dates = [...new Set(usable.flatMap((p) => p.inPeriod.map((b) => b.date)))].sort();
  let cash = money(D(a.initialCapital));
  const positions = new Map<number, Position>();
  const pendingEntry = new Map<number, Order>();
  const pendingExit = new Map<number, Order>();
  const trades: BacktestTrade[] = [];
  const skipped: BacktestResults['skipped'] = [];
  const equity: EquityPoint[] = [];
  const lastClose = (p: (typeof usable)[number], d: IsoDate): FinanceDecimal | null => {
    let i = p.index.get(d);
    if (i === undefined) {
      i = -1;
      for (let k = p.bars.length - 1; k >= 0; k--) if (p.bars[k]!.date <= d) {
        i = k;
        break;
      }
    }
    return i >= 0 ? D(p.bars[i]!.close) : null;
  };
  const equityAt = (d: IsoDate) => {
    let e = cash;
    for (const p of usable) {
      const pos = positions.get(p.ins.id);
      if (pos) e = e.plus(money(lastClose(p, d)!.times(pos.quantity)));
    }
    return e;
  };
  let fillsAtClose = false;
  const fillPrice = (bar: StoredBar, side: 'buy' | 'sell') => {
    const raw = D(bar.open ?? bar.close);
    if (bar.open === null) fillsAtClose = true;
    return { price: priceOf(side === 'buy' ? raw.times(D(1).plus(slip)) : raw.times(D(1).minus(slip))), fill: bar.open === null ? ('close' as const) : ('open' as const) };
  };
  const sell = (p: (typeof usable)[number], date: IsoDate, price: FinanceDecimal, fill: 'open' | 'close', reason: ExitReason, signalDate: IsoDate | null) => {
    const pos = positions.get(p.ins.id)!;
    const value = money(price.times(pos.quantity));
    const exitFee = feeOf(value);
    cash = cash.plus(value).minus(exitFee);
    const cost = pos.entryValue.plus(pos.entryFee);
    const profit = value.minus(exitFee).minus(cost);
    trades.push({
      instrumentId: p.ins.id,
      symbol: p.ins.symbol,
      quantity: pos.quantity,
      entrySignalDate: pos.entrySignalDate,
      entryDate: pos.entryDate,
      entryPrice: pos.entryPrice.toFixed(4),
      entryFill: pos.entryFill,
      entryValue: pos.entryValue.toFixed(2),
      entryFee: pos.entryFee.toFixed(2),
      exitSignalDate: signalDate,
      exitDate: date,
      exitPrice: price.toFixed(4),
      exitFill: fill,
      exitValue: value.toFixed(2),
      exitFee: exitFee.toFixed(2),
      profit: profit.toFixed(2),
      returnPercent: profit.dividedBy(cost).times(100).toFixed(2),
      reason,
      barsHeld: pos.barsHeld,
    });
    positions.delete(p.ins.id);
  };

  let exposedDays = 0;
  dates.forEach((d) => {
    const today = usable.filter((p) => p.index.has(d));
    // 1. Fills due today: sells first, then buys, each in symbol order.
    for (const p of today) {
      const o = pendingExit.get(p.ins.id);
      if (o && o.fillIndex === p.index.get(d)) {
        const { price, fill } = fillPrice(p.bars[o.fillIndex]!, 'sell');
        sell(p, d, price, fill, o.reason!, o.signalDate);
        pendingExit.delete(p.ins.id);
      }
    }
    for (const p of today) {
      const o = pendingEntry.get(p.ins.id);
      if (!o || o.fillIndex !== p.index.get(d)) continue;
      pendingEntry.delete(p.ins.id);
      const { price, fill } = fillPrice(p.bars[o.fillIndex]!, 'buy');
      const target = a.sizing.kind === 'equal_slots' ? o.equity.dividedBy(a.maxOpenPositions) : a.sizing.kind === 'fixed_amount' ? D(a.sizing.amount) : o.equity.times(a.sizing.percent).dividedBy(100);
      const budget = FinanceDecimal.min(target, cash);
      let qty = budget.dividedBy(price.times(D(1).plus(fee))).floor().toNumber();
      const total = (q: number) => money(price.times(q)).plus(feeOf(money(price.times(q))));
      while (qty > 0 && total(qty).greaterThan(budget)) qty--;
      if (qty < 1) {
        skipped.push({ date: d, instrumentId: p.ins.id, symbol: p.ins.symbol, reason: 'insufficient_cash' });
        continue;
      }
      const value = money(price.times(qty));
      const entryFee = feeOf(value);
      cash = cash.minus(value).minus(entryFee);
      positions.set(p.ins.id, { quantity: qty, entrySignalDate: o.signalDate, entryDate: d, entryPrice: price, entryFill: fill, entryValue: value, entryFee, barsHeld: 0 });
    }

    // 2. Held stocks: a delisting sells at today's (last) close; otherwise read the exit rules on today's close.
    for (const p of today) {
      const pos = positions.get(p.ins.id);
      if (!pos) continue;
      const i = p.index.get(d)!;
      if (i > p.index.get(pos.entryDate)!) pos.barsHeld++;
      if (i === p.delistIdx) {
        pendingExit.delete(p.ins.id);
        sell(p, d, priceOf(D(p.bars[i]!.close)), 'close', 'delisted', null);
        continue;
      }
      if (pendingExit.has(p.ins.id) || i >= p.lastIdx) continue;
      const close = D(p.bars[i]!.close);
      const reason: ExitReason | null =
        st.stopLossPercent !== null && close.lessThanOrEqualTo(pos.entryPrice.times(D(1).minus(D(st.stopLossPercent).dividedBy(100))))
          ? 'stop_loss'
          : st.takeProfitPercent !== null && close.greaterThanOrEqualTo(pos.entryPrice.times(D(1).plus(D(st.takeProfitPercent).dividedBy(100))))
            ? 'take_profit'
            : p.exit.some((s) => s[i] === true)
              ? 'exit_signal'
              : st.maxHoldingDays !== null && pos.barsHeld >= st.maxHoldingDays
                ? 'max_holding'
                : null;
      if (reason) pendingExit.set(p.ins.id, { signalDate: d, fillIndex: i + 1, equity: D(0), reason });
    }

    // 3. Entry signals on today's close, for stocks neither held nor ordered; slots in symbol order.
    const eq = equityAt(d);
    let slots = a.maxOpenPositions - positions.size - pendingEntry.size;
    for (const p of today) {
      const i = p.index.get(d)!;
      if (positions.has(p.ins.id) || pendingEntry.has(p.ins.id) || i >= p.lastIdx || i === p.delistIdx) continue;
      if (!p.entry.every((s) => s[i] === true)) continue;
      const next = p.bars[i + 1]!;
      if (tradingDaysBetween(cal, p.bars[i]!.date, next.date) > PRICE_CSV_LIMITS.gapTradingDays) {
        skipped.push({ date: d, instrumentId: p.ins.id, symbol: p.ins.symbol, reason: 'gap_before_fill' });
        continue;
      }
      if (slots <= 0) {
        skipped.push({ date: d, instrumentId: p.ins.id, symbol: p.ins.symbol, reason: 'max_positions' });
        continue;
      }
      slots--;
      pendingEntry.set(p.ins.id, { signalDate: d, fillIndex: i + 1, equity: eq });
    }

    // 4. The day's value: positions at their last close.
    if (positions.size) exposedDays++;
    const stale = [...positions.keys()].some((id) => !usable.find((p) => p.ins.id === id)!.index.has(d));
    equity.push({ date: d, equity: eq.toFixed(2), cash: cash.toFixed(2), positions: positions.size, stale });
  });

  // Orders that could not fill before the end are dropped; open positions are sold at their last close.
  for (const [id, o] of pendingEntry) {
    const p = usable.find((x) => x.ins.id === id)!;
    skipped.push({ date: o.signalDate, instrumentId: id, symbol: p.ins.symbol, reason: 'no_next_bar' });
  }
  const lastDate = dates.at(-1)!;
  for (const p of usable) {
    if (!positions.has(p.ins.id)) continue;
    const bar = p.bars[p.lastIdx]!;
    sell(p, bar.date, priceOf(D(bar.close)), 'close', bar.date < lastDate ? 'data_ended' : 'end_of_period', pendingExit.get(p.ins.id)?.signalDate ?? null);
  }
  const last = equity.at(-1)!;
  equity[equity.length - 1] = { ...last, equity: cash.toFixed(2), cash: cash.toFixed(2), positions: 0 };

  // ---------------------------------------------------------------- metrics
  const initial = money(D(a.initialCapital));
  const profits = trades.map((t) => D(t.profit));
  const wins = profits.filter((x) => x.isPositive() && !x.isZero());
  const losses = profits.filter((x) => x.isNegative() && !x.isZero());
  const sum = (xs: FinanceDecimal[]) => xs.reduce((s, x) => s.plus(x), D(0));
  const avg = (xs: FinanceDecimal[]) => (xs.length ? money(sum(xs).dividedBy(xs.length)).toFixed(2) : null);
  let peak = D(equity[0]!.equity);
  let peakDate = equity[0]!.date;
  let worst = D(0);
  let dd: { peak: IsoDate | null; trough: IsoDate | null } = { peak: null, trough: null };
  for (const pt of equity) {
    const v = D(pt.equity);
    if (v.greaterThan(peak)) {
      peak = v;
      peakDate = pt.date;
    }
    const draw = peak.isZero() ? D(0) : v.dividedBy(peak).minus(1).times(100);
    if (draw.lessThan(worst)) {
      worst = draw;
      dd = { peak: peakDate, trough: pt.date };
    }
  }
  const metrics: BacktestMetrics = {
    initialCapital: initial.toFixed(2),
    finalCapital: cash.toFixed(2),
    netProfit: cash.minus(initial).toFixed(2),
    netReturnPercent: cash.dividedBy(initial).minus(1).times(100).toFixed(2),
    trades: trades.length,
    winningTrades: wins.length,
    losingTrades: losses.length,
    winRatePercent: trades.length ? D(wins.length).dividedBy(trades.length).times(100).toFixed(2) : null,
    averageProfit: avg(profits),
    averageWin: avg(wins),
    averageLoss: avg(losses),
    largestWin: wins.length ? FinanceDecimal.max(...wins).toFixed(2) : null,
    largestLoss: losses.length ? FinanceDecimal.min(...losses).toFixed(2) : null,
    profitFactor: losses.length ? sum(wins).dividedBy(sum(losses).abs()).toFixed(2) : null,
    totalFees: sum(trades.flatMap((t) => [D(t.entryFee), D(t.exitFee)])).toFixed(2),
    maxDrawdownPercent: worst.toFixed(2),
    maxDrawdownPeak: dd.peak,
    maxDrawdownTrough: dd.trough,
    exposurePercent: D(exposedDays).dividedBy(dates.length).times(100).toFixed(2),
    tradingDays: dates.length,
  };

  // ---------------------------------------------------------------- benchmark
  let benchmark: BenchmarkResult = { available: false, reason: 'not_chosen' };
  if (input.benchmark) {
    const bb = input.benchmark.bars.filter((b) => b.date >= periodFrom && b.date <= periodTo);
    const first = bb[0];
    const end = bb.at(-1);
    const firstRun = dates[0]!;
    if (!first || (first.date > firstRun && tradingDaysBetween(cal, firstRun, first.date) >= PRICE_CSV_LIMITS.gapTradingDays)) benchmark = { available: false, reason: 'no_coverage_start' };
    else if (!end || (end.date < lastDate && tradingDaysBetween(cal, end.date, lastDate) >= PRICE_CSV_LIMITS.gapTradingDays)) benchmark = { available: false, reason: 'no_coverage_end' };
    else {
      const r = D(end.close).dividedBy(first.close).minus(1).times(100);
      benchmark = { available: true, instrumentId: input.benchmark.instrumentId, symbol: input.benchmark.symbol, firstDate: first.date, lastDate: end.date, returnPercent: r.toFixed(2), differencePercent: D(metrics.netReturnPercent).minus(r).toFixed(2) };
    }
  }

  const summaries: InstrumentRunSummary[] = usable.map((p) => ({
    instrumentId: p.ins.id,
    symbol: p.ins.symbol,
    barsInPeriod: p.inPeriod.length,
    warmupBars: p.bars.length - p.inPeriod.length,
    firstDate: p.inPeriod[0]?.date ?? null,
    lastDate: p.inPeriod.at(-1)?.date ?? null,
    gaps: p.gaps,
    firstReadableDate: p.readable >= 0 ? p.bars[p.readable]!.date : null,
    delisted: p.delistIdx >= 0 && p.delistIdx === p.lastIdx,
    dataEnded: p.delistIdx < 0 && p.bars[p.lastIdx]!.date < lastDate,
    trades: trades.filter((t) => t.instrumentId === p.ins.id).length,
  }));
  const limitations: BacktestLimitation[] = ['close_only_signals', 'price_return_only', 'next_bar_execution', 'stops_on_close', 'whole_shares', 'no_liquidity_model', 'past_performance'];
  if (fillsAtClose) limitations.push('fills_at_close');
  if (summaries.some((s) => s.gaps > 0)) limitations.push('gaps_present');
  if (summaries.some((s) => s.delisted)) limitations.push('delisted_present');
  if (summaries.some((s) => s.dataEnded)) limitations.push('data_ended');

  trades.sort((x, y) => (x.entryDate === y.entryDate ? bySymbol(x, y) : x.entryDate < y.entryDate ? -1 : 1));
  return {
    status: 'completed',
    results: { engineVersion: BACKTEST_ENGINE_VERSION, dataRulesVersion: DATA_RULES_VERSION, metrics, equity, trades, skipped, instruments: summaries, excluded, benchmark, limitations, notOffered: ['sharpe', 'beta'] },
  };
}

/** Canonical JSON (object keys sorted, no spaces): the text the integrity hashes are taken of. */
export function canonicalJson(value: unknown): string {
  if (value === null || typeof value !== 'object') return JSON.stringify(value ?? null);
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(',')}]`;
  const obj = value as Record<string, unknown>;
  return `{${Object.keys(obj)
    .filter((k) => obj[k] !== undefined)
    .sort()
    .map((k) => `${JSON.stringify(k)}:${canonicalJson(obj[k])}`)
    .join(',')}}`;
}

/** Fixed text of the resolved bars (instrument, then date order): the data fingerprint's input. */
export function barsFingerprintText(series: readonly { instrumentId: number; bars: readonly StoredBar[] }[]): string {
  return [...series]
    .sort((a, b) => a.instrumentId - b.instrumentId)
    .map((s) => s.bars.map((b) => [s.instrumentId, b.date, b.open ?? '', b.high ?? '', b.low ?? '', b.close, b.volume ?? ''].join('|')).join('\n'))
    .join('\n');
}
