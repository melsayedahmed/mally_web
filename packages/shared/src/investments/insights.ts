/**
 * Investment insights on recorded data: dividend summaries, time-weighted
 * returns and benchmark comparison, historical risk, what-if simulations,
 * rebalancing estimates and dividend-reinvestment analysis.
 *
 * Pure functions, exact decimals. Nothing here writes a record or invents a
 * value: a figure that the recorded data cannot support is returned as
 * unavailable with its reason. Simulations, rebalancing suggestions and
 * reinvestment scenarios are hypothetical by construction — they take the
 * actual figures as input and return new numbers, never transactions.
 */
import { type IsoDate, addDays, daysBetween } from '../dates';
import { FinanceDecimal, Money, type MoneyString, toPercentString } from '../money';
import type { PerformancePoint, PricePoint } from './engine';
import { t as tl } from '../i18n';

const ONE = new FinanceDecimal(1);
const pct = (d: FinanceDecimal) => toPercentString(d)!;
const price4 = (d: FinanceDecimal) => d.toDecimalPlaces(4, FinanceDecimal.ROUND_HALF_UP).toFixed(4);

// ---------------------------------------------------------------- dividends

/**
 * expected: your own estimate. announced: declared by the company.
 * confirmed: entitlement confirmed (e.g. by the broker), not paid yet.
 * received: actually paid — the only status that is income and cash
 * (it is a dividend transaction of the portfolio).
 */
export const DIVIDEND_STATUSES = ['expected', 'announced', 'confirmed', 'received'] as const;
/** Cancelled: the dividend was withdrawn or recorded by mistake — kept for the history, never counted. */
export type DividendStatus = (typeof DIVIDEND_STATUSES)[number] | 'cancelled';
export const DIVIDEND_PENDING_STATUSES = ['expected', 'announced', 'confirmed'] as const;
export type DividendPendingStatus = (typeof DIVIDEND_PENDING_STATUSES)[number];
export const DIVIDEND_STATUS_LABELS: Readonly<Record<DividendStatus, string>> = {
  expected: tl('متوقع (تقديرك)'),
  announced: tl('معلن من الشركة'),
  confirmed: tl('مستحق (مؤكد)'),
  received: tl('مدفوع — مستلم فعلياً'),
  cancelled: tl('ملغى'),
};

/** Gross dividend: per share × eligible shares, rounded half-up to piasters (the database checks the same rule). */
export function dividendGross(perShare: string, quantity: string): MoneyString {
  return Money.fromDecimal(new FinanceDecimal(perShare).times(quantity)).toString();
}

/** One row of the dividend history: a dividend record, or a dividend transaction recorded directly (always received). */
export interface DividendEntry {
  /** "r<id>" for a record, "t<id>" for a transaction recorded without a record. */
  key: string;
  recordId: number | null;
  transactionId: number | null;
  /** null: an unassigned dividend (received without its stock; link it later). */
  assetId: number | null;
  status: DividendStatus;
  perShare: string | null;
  quantity: string | null;
  gross: MoneyString;
  fees: MoneyString;
  taxes: MoneyString;
  net: MoneyString;
  exDate: IsoDate | null;
  paymentDate: IsoDate;
  notes: string | null;
}

export interface DividendTotals {
  gross: MoneyString;
  /** Fees + withholding taxes. */
  deductions: MoneyString;
  net: MoneyString;
  count: number;
}

export interface DividendSummary {
  /** Actually received (income, already in the portfolio's cash and figures). */
  received: DividendTotals;
  /** Not received yet — never income, never cash. */
  pending: Record<DividendPendingStatus, DividendTotals>;
  /** Per stock; unassigned dividends are in the totals but in no stock's line (see unassigned). */
  byStock: { assetId: number; received: DividendTotals; pendingNet: MoneyString }[];
  /** Received dividends not linked to a stock yet. */
  unassigned: DividendTotals;
  /** Received, by payment month (YYYY-MM), newest first. */
  byMonth: { month: string; net: MoneyString; count: number }[];
  /** Received, by payment year, newest first. */
  byYear: { year: string; gross: MoneyString; net: MoneyString; count: number }[];
}

const totals = (list: readonly DividendEntry[]): DividendTotals => ({
  gross: Money.sum(list.map((e) => e.gross)).toString(),
  deductions: Money.sum(list.flatMap((e) => [e.fees, e.taxes])).toString(),
  net: Money.sum(list.map((e) => e.net)).toString(),
  count: list.length,
});

/** Totals by status, stock, month and year. Received and pending amounts are never added together. */
export function dividendSummary(entries: readonly DividendEntry[]): DividendSummary {
  const received = entries.filter((e) => e.status === 'received');
  const pending = Object.fromEntries(DIVIDEND_PENDING_STATUSES.map((s) => [s, totals(entries.filter((e) => e.status === s))])) as Record<DividendPendingStatus, DividendTotals>;
  const group = <K extends string | number>(list: readonly DividendEntry[], key: (e: DividendEntry) => K) => {
    const m = new Map<K, DividendEntry[]>();
    for (const e of list) m.set(key(e), [...(m.get(key(e)) ?? []), e]);
    return m;
  };
  const assets = [...new Set(entries.map((e) => e.assetId).filter((id): id is number => id !== null))];
  return {
    received: totals(received),
    pending,
    unassigned: totals(received.filter((e) => e.assetId === null)),
    byStock: assets
      .map((assetId) => ({
        assetId,
        received: totals(received.filter((e) => e.assetId === assetId)),
        pendingNet: Money.sum(entries.filter((e) => e.assetId === assetId && e.status !== 'received' && e.status !== 'cancelled').map((e) => e.net)).toString(),
      }))
      .sort((a, b) => Money.of(b.received.net).compare(a.received.net) || a.assetId - b.assetId),
    byMonth: [...group(received, (e) => e.paymentDate.slice(0, 7))]
      .map(([month, list]) => ({ month, net: Money.sum(list.map((e) => e.net)).toString(), count: list.length }))
      .sort((a, b) => b.month.localeCompare(a.month)),
    byYear: [...group(received, (e) => e.paymentDate.slice(0, 4))]
      .map(([year, list]) => ({ year, gross: Money.sum(list.map((e) => e.gross)).toString(), net: Money.sum(list.map((e) => e.net)).toString(), count: list.length }))
      .sort((a, b) => b.year.localeCompare(a.year)),
  };
}

// ---------------------------------------------------------------- returns (time-weighted)

export const RETURN_PERIODS = ['1m', '3m', '6m', 'ytd', '1y', 'all'] as const;
export type ReturnPeriod = (typeof RETURN_PERIODS)[number];
export const RETURN_PERIOD_LABELS: Readonly<Record<ReturnPeriod, string>> = {
  '1m': tl('شهر'),
  '3m': tl('3 أشهر'),
  '6m': tl('6 أشهر'),
  ytd: tl('منذ بداية السنة'),
  '1y': tl('سنة'),
  all: tl('منذ البداية'),
};

/** The day before the period's first day (its baseline date); null for "all". */
export function periodStart(period: ReturnPeriod, today: IsoDate): IsoDate | null {
  if (period === 'all') return null;
  if (period === 'ytd') return addDays(`${today.slice(0, 4)}-01-01`, -1);
  return addDays(today, -{ '1m': 30, '3m': 91, '6m': 182, '1y': 365 }[period]);
}

/** A portfolio value with the net capital invested up to that date (deposits − withdrawals). */
export interface ValuePoint {
  date: IsoDate;
  value: MoneyString;
  netInvested: MoneyString;
}

export interface ReturnStep {
  /** The previous recorded date and this one. */
  from: IsoDate;
  date: IsoDate;
  /** Return of the step (a ratio, e.g. 0.0125). */
  r: FinanceDecimal;
}

/**
 * Recorded values (nulls dropped), oldest first, with a zero point the day
 * before the first one — "nothing invested yet" — so the first step's
 * return is measured against the first capital put in.
 */
export function valuePoints(series: readonly PerformancePoint[]): ValuePoint[] {
  const list = series.filter((p): p is ValuePoint => p.value !== null).sort((a, b) => a.date.localeCompare(b.date));
  if (!list.length) return [];
  return [{ date: addDays(list[0]!.date, -1), value: '0.00', netInvested: '0.00' }, ...list];
}

/**
 * Returns between consecutive recorded values with the capital moved in
 * between removed: capital added counts from the start of the day it is
 * recorded, capital withdrawn until the end of it —
 * r = (value + withdrawn) ÷ (previous value + added) − 1.
 * A step with nothing invested has no return and is skipped.
 */
export function returnSteps(points: readonly ValuePoint[]): ReturnStep[] {
  const out: ReturnStep[] = [];
  for (let i = 1; i < points.length; i++) {
    const prev = points[i - 1]!;
    const cur = points[i]!;
    const flow = Money.of(cur.netInvested).minus(prev.netInvested);
    const base = Money.of(prev.value).plus(flow.isPositive() ? flow : Money.zero());
    const end = Money.of(cur.value).plus(flow.isNegative() ? flow.abs() : Money.zero());
    if (!base.isPositive()) continue;
    out.push({ from: prev.date, date: cur.date, r: end.toDecimal().dividedBy(base.toDecimal()).minus(1) });
  }
  return out;
}

const chain = (steps: readonly ReturnStep[]) => steps.reduce((acc, s) => acc.times(ONE.plus(s.r)), ONE);

export interface PeriodReturn {
  available: boolean;
  reason: 'no_data' | 'insufficient_data' | null;
  /** The requested baseline date (null = since inception) and end date. */
  from: IsoDate | null;
  to: IsoDate;
  /** The recorded date the period is measured from (the zero point when it starts at inception). */
  baselineDate: IsoDate | null;
  startsAtInception: boolean;
  /** The last recorded value on or before `to`. */
  endDate: IsoDate | null;
  /** Time-weighted return, percent. */
  twr: string | null;
  startValue: MoneyString | null;
  endValue: MoneyString | null;
  /** Net capital added (− withdrawn) in the period. */
  netFlows: MoneyString | null;
  /** endValue − startValue − netFlows. */
  gain: MoneyString | null;
  /** Recorded values inside the period. */
  observations: number;
  /** Capital added and taken out in the period (each recorded day's net move; savings round trips are netted that day). */
  deposits?: MoneyString | null;
  withdrawals?: MoneyString | null;
  /**
   * The most money that was in the portfolio during the period: the start value plus the net capital added up to each
   * recorded day, at its highest. The base of `capitalReturn`.
   */
  peakCapital?: MoneyString | null;
  /**
   * Return on invested capital, percent: gain ÷ peakCapital — what your money made, as a share of the most money you
   * had in. Not distorted by a tiny starting balance or by when you added money (unlike the time-weighted return).
   */
  capitalReturn?: string | null;
  /**
   * The period starts from a balance too small for a meaningful percentage (below `threshold`: the portfolio's minimum
   * starting value, or 10% of the peak capital if that is higher). `adjustedTwr` is the time-weighted return measured
   * from the first recorded day the value reached the threshold (null when it never did); `twr` stays the full period.
   */
  smallStart?: { threshold: MoneyString; startValue: MoneyString; adjustedBaselineDate: IsoDate | null; adjustedTwr: string | null } | null;
}

/** The starting value below which a period's time-weighted percentage is flagged (EGP), unless the portfolio sets its own. */
export const DEFAULT_PERFORMANCE_MIN_START = '1000';
/** …or this share of the period's peak capital, if higher: a start that small says little about the money later added. */
const SMALL_START_SHARE = '0.10';

/**
 * Time-weighted return of a recorded value series over (from, to], with the money view beside it: the capital added
 * and withdrawn, the peak capital and the return on it, and — when the period starts from a tiny balance — the
 * time-weighted return from the first day the portfolio reached a meaningful size (`opts.minStart`, EGP).
 */
export function periodReturn(series: readonly PerformancePoint[], from: IsoDate | null, to: IsoDate, opts: { minStart?: string | null } = {}): PeriodReturn {
  const none = (reason: PeriodReturn['reason']): PeriodReturn => ({
    available: false,
    reason,
    from,
    to,
    baselineDate: null,
    startsAtInception: false,
    endDate: null,
    twr: null,
    startValue: null,
    endValue: null,
    netFlows: null,
    gain: null,
    observations: 0,
  });
  const points = valuePoints(series).filter((p) => p.date <= to);
  if (points.length < 2) return none('no_data');
  let b = 0;
  if (from !== null) for (let i = 0; i < points.length; i++) if (points[i]!.date <= from) b = i;
  const window = points.slice(b);
  if (window.length < 2) return none('insufficient_data');
  const start = window[0]!;
  const end = window[window.length - 1]!;
  const netFlows = Money.of(end.netInvested).minus(start.netInvested);
  const gain = Money.of(end.value).minus(start.value).minus(netFlows);

  // The money view: capital in and out, and the most capital at work (start value + net capital added so far).
  let deposits = Money.zero();
  let withdrawals = Money.zero();
  let capital = Money.of(start.value);
  let peak = capital;
  for (let i = 1; i < window.length; i++) {
    const flow = Money.of(window[i]!.netInvested).minus(window[i - 1]!.netInvested);
    if (flow.isPositive()) deposits = deposits.plus(flow);
    else withdrawals = withdrawals.plus(flow.abs());
    capital = capital.plus(flow);
    if (capital.compare(peak) > 0) peak = capital;
  }
  const capitalReturn = peak.isPositive() ? pct(gain.toDecimal().dividedBy(peak.toDecimal())) : null;

  // A tiny starting balance: also measure the time-weighted return from the first day the value reached the threshold.
  let smallStart: PeriodReturn['smallStart'] = null;
  const min = new FinanceDecimal(opts.minStart ?? DEFAULT_PERFORMANCE_MIN_START);
  const threshold = FinanceDecimal.max(min, peak.toDecimal().times(SMALL_START_SHARE));
  // From inception the start is the zero point: the first capital put in is the starting balance.
  const startCapital = Money.of(b === 0 && window.length > 1 ? window[1]!.value : start.value);
  if (min.gt(0) && threshold.gt(0) && startCapital.toDecimal().lt(threshold)) {
    const k = window.findIndex((p, i) => i > 0 && i < window.length - 1 && new FinanceDecimal(p.value).gte(threshold));
    smallStart = {
      threshold: Money.fromDecimal(threshold).toString(),
      startValue: startCapital.toString(),
      adjustedBaselineDate: k > 0 ? window[k]!.date : null,
      adjustedTwr: k > 0 ? pct(chain(returnSteps(window.slice(k))).minus(1)) : null,
    };
  }
  return {
    available: true,
    reason: null,
    from,
    to,
    baselineDate: start.date,
    startsAtInception: b === 0,
    endDate: end.date,
    twr: pct(chain(returnSteps(window)).minus(1)),
    startValue: Money.of(start.value).toString(),
    endValue: Money.of(end.value).toString(),
    netFlows: netFlows.toString(),
    gain: gain.toString(),
    observations: window.length - 1,
    deposits: deposits.toString(),
    withdrawals: withdrawals.toString(),
    peakCapital: peak.toString(),
    capitalReturn,
    smallStart,
  };
}

/**
 * Several portfolios as one: on every recorded date, each portfolio's
 * latest value and net invested carried forward (zero before its first
 * record). Series with a missing value (manual valuation not recorded yet)
 * cannot be combined and are left out by the caller.
 */
export function combineSeries(list: readonly (readonly PerformancePoint[])[]): PerformancePoint[] {
  const dates = [...new Set(list.flatMap((s) => s.map((p) => p.date)))].sort();
  const sorted = list.map((s) => [...s].sort((a, b) => a.date.localeCompare(b.date)));
  const at = sorted.map(() => -1);
  return dates.map((date) => {
    let value = Money.zero();
    let net = Money.zero();
    sorted.forEach((s, i) => {
      while (at[i]! + 1 < s.length && s[at[i]! + 1]!.date <= date) at[i]!++;
      const p = s[at[i]!];
      if (p) {
        value = value.plus(p.value ?? '0');
        net = net.plus(p.netInvested);
      }
    });
    return { date, value: value.toString(), netInvested: net.toString() };
  });
}

// ---------------------------------------------------------------- benchmark

export interface BenchmarkPoint {
  date: IsoDate;
  close: string;
}

export interface BenchmarkReturn {
  available: boolean;
  reason: 'no_data' | 'start_missing' | 'end_missing' | null;
  startDate: IsoDate | null;
  startClose: string | null;
  endDate: IsoDate | null;
  endClose: string | null;
  /** Percent change of the index between the two closes. */
  percent: string | null;
}

/** Days a close may be older than the date it stands for (weekends, holidays). */
export const BENCHMARK_TOLERANCE_DAYS = 7;

/** The index's change between its last closes on or before `from` and `to` (each within the tolerance). */
export function benchmarkReturn(points: readonly BenchmarkPoint[], from: IsoDate, to: IsoDate, toleranceDays = BENCHMARK_TOLERANCE_DAYS): BenchmarkReturn {
  const sorted = [...points].sort((a, b) => a.date.localeCompare(b.date));
  const none = (reason: BenchmarkReturn['reason']): BenchmarkReturn => ({ available: false, reason, startDate: null, startClose: null, endDate: null, endClose: null, percent: null });
  if (!sorted.length) return none('no_data');
  const onOrBefore = (d: IsoDate) => sorted.filter((p) => p.date <= d).at(-1);
  const start = onOrBefore(from);
  if (!start || daysBetween(start.date, from) > toleranceDays) return none('start_missing');
  const end = onOrBefore(to);
  if (!end || daysBetween(end.date, to) > toleranceDays || end.date <= start.date) return none('end_missing');
  return {
    available: true,
    reason: null,
    startDate: start.date,
    startClose: start.close,
    endDate: end.date,
    endClose: end.close,
    percent: pct(new FinanceDecimal(end.close).dividedBy(start.close).minus(1)),
  };
}

/** Portfolio return − benchmark return, in percentage points (both over the same dates). */
export function benchmarkDifference(portfolio: string | null, benchmark: string | null): string | null {
  if (portfolio === null || benchmark === null) return null;
  return new FinanceDecimal(portfolio).minus(benchmark).toFixed(2);
}

// ---------------------------------------------------------------- risk

/** Trading days per year used to annualise daily volatility (an approximation, stated with the figure). */
export const TRADING_DAYS_PER_YEAR = 252;
/** Fewer returns than this: volatility is not stated. */
export const MIN_VOLATILITY_OBSERVATIONS = 20;
/** Records further apart than this (median, in days) are not daily data: volatility is not stated. */
export const MAX_MEDIAN_GAP_DAYS = 4;

export interface Volatility {
  available: boolean;
  reason: 'too_few' | 'irregular' | null;
  observations: number;
  medianGapDays: number | null;
  /** Standard deviation of the step returns (sample), percent. */
  stepStdev: string | null;
  /** stepStdev × √252, percent (assumes daily steps). */
  annualized: string | null;
}

export interface Drawdown {
  available: boolean;
  reason: 'too_few' | null;
  /** Largest fall from a previous peak, percent (≤ 0). */
  percent: string | null;
  peakDate: IsoDate | null;
  troughDate: IsoDate | null;
  /** First date back at the peak; null while not recovered. */
  recoveryDate: IsoDate | null;
}

export interface RiskAnalysis {
  from: IsoDate | null;
  to: IsoDate;
  volatility: Volatility;
  maxDrawdown: Drawdown;
  /** Growth of 1 (time-weighted) and the fall from the running peak at each record. */
  series: { date: IsoDate; index: string; drawdown: string }[];
  /** Calendar months (by each step's end date), newest first. */
  monthly: { month: string; return: string; since: IsoDate; steps: number }[];
}

const median = (xs: number[]) => {
  if (!xs.length) return null;
  const s = [...xs].sort((a, b) => a - b);
  const m = Math.floor(s.length / 2);
  return s.length % 2 ? s[m]! : (s[m - 1]! + s[m]!) / 2;
};

/** Volatility, drawdown and monthly returns of a series of return steps (each from the previous record). */
export function riskFromSteps(steps: readonly ReturnStep[], baselineDate: IsoDate | null, from: IsoDate | null, to: IsoDate): RiskAnalysis {
  const series: RiskAnalysis['series'] = [];
  const { volatility, maxDrawdown } = riskOfSteps(steps, baselineDate, series);
  const months = new Map<string, ReturnStep[]>();
  for (const s of steps) months.set(s.date.slice(0, 7), [...(months.get(s.date.slice(0, 7)) ?? []), s]);
  const monthly = [...months]
    .map(([month, list]) => ({ month, return: pct(chain(list).minus(1)), since: list[0]!.from, steps: list.length }))
    .sort((a, b) => b.month.localeCompare(a.month));

  return { from, to, volatility, maxDrawdown, series, monthly };
}

/**
 * The volatility and maximum drawdown of riskFromSteps alone (exactly its figures: the same computation, without
 * the index series and monthly returns), for callers that read only these two — e.g. each stock of an analysis.
 */
export function volatilityAndDrawdown(steps: readonly ReturnStep[], baselineDate: IsoDate | null): Pick<RiskAnalysis, 'volatility' | 'maxDrawdown'> {
  return riskOfSteps(steps, baselineDate, null);
}

/** Volatility and drawdown of the steps; the index / drawdown series is written to `series` when one is given. */
function riskOfSteps(steps: readonly ReturnStep[], baselineDate: IsoDate | null, series: RiskAnalysis['series'] | null): Pick<RiskAnalysis, 'volatility' | 'maxDrawdown'> {
  const n = steps.length;
  const gap = median(steps.map((s) => daysBetween(s.from, s.date)));
  let volatility: Volatility = { available: false, reason: 'too_few', observations: n, medianGapDays: gap, stepStdev: null, annualized: null };
  if (n >= MIN_VOLATILITY_OBSERVATIONS && gap !== null && gap > MAX_MEDIAN_GAP_DAYS) volatility = { ...volatility, reason: 'irregular' };
  else if (n >= MIN_VOLATILITY_OBSERVATIONS) {
    const mean = steps.reduce((a, s) => a.plus(s.r), new FinanceDecimal(0)).dividedBy(n);
    const variance = steps.reduce((a, s) => a.plus(s.r.minus(mean).pow(2)), new FinanceDecimal(0)).dividedBy(n - 1);
    const sd = variance.sqrt();
    volatility = { ...volatility, available: true, reason: null, stepStdev: pct(sd), annualized: pct(sd.times(new FinanceDecimal(TRADING_DAYS_PER_YEAR).sqrt())) };
  }

  let index = ONE;
  let peak = ONE;
  let peakDate = baselineDate;
  let worst = new FinanceDecimal(0);
  let dd: Drawdown = { available: false, reason: 'too_few', percent: null, peakDate: null, troughDate: null, recoveryDate: null };
  if (baselineDate) series?.push({ date: baselineDate, index: '1.0000', drawdown: '0.00' });
  for (const s of steps) {
    index = index.times(ONE.plus(s.r));
    if (index.gte(peak)) {
      if (dd.troughDate && !dd.recoveryDate && dd.peakDate === peakDate) dd = { ...dd, recoveryDate: s.date };
      peak = index;
      peakDate = s.date;
    }
    const down = index.dividedBy(peak).minus(1);
    if (down.lt(worst)) {
      worst = down;
      dd = { available: true, reason: null, percent: pct(down), peakDate, troughDate: s.date, recoveryDate: null };
    }
    series?.push({ date: s.date, index: index.toDecimalPlaces(4, FinanceDecimal.ROUND_HALF_UP).toFixed(4), drawdown: pct(down) });
  }
  if (!dd.available && n >= 1) dd = { available: true, reason: null, percent: '0.00', peakDate: null, troughDate: null, recoveryDate: null };
  return { volatility, maxDrawdown: dd };
}

/** The steps of a value series inside (from, to] and the baseline date they start from. */
export function stepsInPeriod(series: readonly PerformancePoint[], from: IsoDate | null, to: IsoDate): { steps: ReturnStep[]; baselineDate: IsoDate | null } {
  const points = valuePoints(series).filter((p) => p.date <= to);
  if (points.length < 2) return { steps: [], baselineDate: null };
  let b = 0;
  if (from !== null) for (let i = 0; i < points.length; i++) if (points[i]!.date <= from) b = i;
  return { steps: returnSteps(points.slice(b)), baselineDate: points[b]!.date };
}

/** Price-only steps of one stock (no capital flows), inside (from, to]. */
export function priceSteps(points: readonly { date: IsoDate; price: string }[], from: IsoDate | null, to: IsoDate): { steps: ReturnStep[]; baselineDate: IsoDate | null } {
  const sorted = [...points].filter((p) => p.date <= to).sort((a, b) => a.date.localeCompare(b.date));
  let b = 0;
  if (from !== null) for (let i = 0; i < sorted.length; i++) if (sorted[i]!.date <= from) b = i;
  const w = sorted.slice(b);
  const steps: ReturnStep[] = [];
  for (let i = 1; i < w.length; i++) steps.push({ from: w[i - 1]!.date, date: w[i]!.date, r: new FinanceDecimal(w[i]!.price).dividedBy(w[i - 1]!.price).minus(1) });
  return { steps, baselineDate: w[0]?.date ?? null };
}

// ---------------------------------------------------------------- what-if simulation

export interface SimulationHolding {
  assetId: number;
  name: string;
  symbol: string | null;
  quantity: string;
  /** Current price (null: no price — the holding is left out and disclosed). */
  price: string | null;
  costBasis: MoneyString;
}

export interface ScenarioChange {
  assetId: number;
  kind: 'percent' | 'price';
  /** percent: −100 … 1000; price: a positive share price. */
  value: string;
}

export interface ScenarioInput {
  /** Applied to every holding without its own change (null: unchanged). */
  globalPercent: string | null;
  items: readonly ScenarioChange[];
}

export interface SimulationRow {
  assetId: number;
  name: string;
  symbol: string | null;
  quantity: string;
  currentPrice: string;
  simulatedPrice: string;
  applied: 'percent' | 'price' | 'all' | 'none';
  currentValue: MoneyString;
  simulatedValue: MoneyString;
  change: MoneyString;
  changePercent: string | null;
  costBasis: MoneyString;
  currentUnrealized: MoneyString;
  simulatedUnrealized: MoneyString;
  currentWeight: string | null;
  simulatedWeight: string | null;
}

export interface SimulationResult {
  current: { total: MoneyString; stocks: MoneyString; cash: MoneyString; unrealized: MoneyString };
  simulated: { total: MoneyString; stocks: MoneyString; cash: MoneyString; unrealized: MoneyString };
  change: MoneyString;
  changePercent: string | null;
  rows: SimulationRow[];
  /** Holdings without a price: not simulated, not in any total. */
  excluded: { assetId: number; name: string; symbol: string | null }[];
}

/**
 * A hypothetical repricing of the current holdings. Quantities, cost basis
 * and cash stay as they are; only prices change. The result is a scenario,
 * not a forecast, and nothing is recorded.
 */
export function simulatePortfolio(holdings: readonly SimulationHolding[], cash: MoneyString, scenario: ScenarioInput): SimulationResult {
  const cashMoney = Money.of(cash).isNegative() ? Money.zero() : Money.of(cash);
  const priced = holdings.filter((h) => h.price !== null && new FinanceDecimal(h.quantity).gt(0));
  const byAsset = new Map(scenario.items.map((c) => [c.assetId, c]));
  const base = priced.map((h) => {
    const p = new FinanceDecimal(h.price!);
    const own = byAsset.get(h.assetId);
    const percent = own?.kind === 'percent' ? own.value : !own && scenario.globalPercent !== null ? scenario.globalPercent : null;
    const next = own?.kind === 'price' ? new FinanceDecimal(own.value) : percent !== null ? FinanceDecimal.max(0, p.times(ONE.plus(new FinanceDecimal(percent).dividedBy(100)))) : p;
    const applied: SimulationRow['applied'] = own ? own.kind : percent !== null ? 'all' : 'none';
    const currentValue = Money.fromDecimal(p.times(h.quantity));
    const simulatedValue = Money.fromDecimal(new FinanceDecimal(price4(next)).times(h.quantity));
    return { h, p, next, applied, currentValue, simulatedValue };
  });
  const curStocks = Money.sum(base.map((b) => b.currentValue));
  const simStocks = Money.sum(base.map((b) => b.simulatedValue));
  const curTotal = curStocks.plus(cashMoney);
  const simTotal = simStocks.plus(cashMoney);
  const rows: SimulationRow[] = base.map(({ h, p, next, applied, currentValue, simulatedValue }) => ({
    assetId: h.assetId,
    name: h.name,
    symbol: h.symbol,
    quantity: h.quantity,
    currentPrice: price4(p),
    simulatedPrice: price4(next),
    applied,
    currentValue: currentValue.toString(),
    simulatedValue: simulatedValue.toString(),
    change: simulatedValue.minus(currentValue).toString(),
    changePercent: toPercentString(simulatedValue.minus(currentValue).ratioTo(currentValue)),
    costBasis: Money.of(h.costBasis).toString(),
    currentUnrealized: currentValue.minus(h.costBasis).toString(),
    simulatedUnrealized: simulatedValue.minus(h.costBasis).toString(),
    currentWeight: toPercentString(currentValue.ratioTo(curTotal)),
    simulatedWeight: toPercentString(simulatedValue.ratioTo(simTotal)),
  }));
  const unreal = (key: 'currentUnrealized' | 'simulatedUnrealized') => Money.sum(rows.map((r) => r[key])).toString();
  return {
    current: { total: curTotal.toString(), stocks: curStocks.toString(), cash: cashMoney.toString(), unrealized: unreal('currentUnrealized') },
    simulated: { total: simTotal.toString(), stocks: simStocks.toString(), cash: cashMoney.toString(), unrealized: unreal('simulatedUnrealized') },
    change: simTotal.minus(curTotal).toString(),
    changePercent: toPercentString(simTotal.minus(curTotal).ratioTo(curTotal)),
    rows,
    excluded: holdings.filter((h) => h.price === null && new FinanceDecimal(h.quantity).gt(0)).map(({ assetId, name, symbol }) => ({ assetId, name, symbol })),
  };
}

// ---------------------------------------------------------------- rebalancing

/** Within this many percentage points of its target a position counts as on target. */
export const REBALANCE_TOLERANCE = '1.00';

export interface RebalancePlan {
  targets: readonly { assetId: number; percent: string }[];
  /** Explicit cash target (percent), or null. */
  cashPercent: string | null;
  /** Without an explicit cash target, whatever the stock targets leave is cash. */
  remainderToCash: boolean;
  /** EGX trades whole shares: suggested quantities are rounded down to whole shares. */
  wholeShares: boolean;
}

export interface RebalanceHolding {
  assetId: number;
  name: string;
  symbol: string | null;
  quantity: string;
  price: string | null;
}

export interface RebalanceRow {
  kind: 'stock' | 'cash';
  assetId: number | null;
  name: string;
  symbol: string | null;
  price: string | null;
  quantity: string | null;
  currentValue: MoneyString;
  currentWeight: string;
  /** Null: no target set (counts as 0% when suggestions are computed). */
  targetWeight: string | null;
  targetValue: MoneyString;
  /** target − current (positive: under-allocated). */
  diffValue: MoneyString;
  diffWeight: string;
  status: 'over' | 'under' | 'on_target' | 'no_price';
  action: 'buy' | 'sell' | 'none';
  shares: string | null;
  tradeValue: MoneyString | null;
}

export interface RebalanceResult {
  /** Suggestions exist only when the targets add up to 100%. */
  available: boolean;
  reason: 'no_holdings' | 'over_100' | 'not_100' | null;
  /** Priced stocks + cash (unpriced holdings are left out, as in the allocation). */
  total: MoneyString;
  targetsTotal: string;
  cashTarget: string | null;
  rows: RebalanceRow[];
  buys: MoneyString;
  sells: MoneyString;
  /** Cash after the suggested trades (no fees: no fee rules are recorded). */
  cashAfter: MoneyString;
  /** Set when the suggested purchases need more cash than the sales and cash provide. */
  shortfall: MoneyString | null;
  untargeted: number;
  excluded: { assetId: number; name: string; symbol: string | null }[];
  tolerance: string;
}

/**
 * Current versus target allocation and the trades that would move toward
 * it at current prices. Estimates only — nothing is executed, no fees are
 * assumed (none are recorded as rules), sells never exceed the shares held.
 */
export function rebalance(holdings: readonly RebalanceHolding[], cash: MoneyString, plan: RebalancePlan): RebalanceResult {
  const cashMoney = Money.of(cash).isNegative() ? Money.zero() : Money.of(cash);
  const targets = new Map(plan.targets.map((t) => [t.assetId, new FinanceDecimal(t.percent)]));
  const held = holdings.filter((h) => new FinanceDecimal(h.quantity).gt(0));
  const excluded = held.filter((h) => h.price === null).map(({ assetId, name, symbol }) => ({ assetId, name, symbol }));
  // Priced positions held, plus targeted stocks not held yet.
  const rows0 = holdings.filter((h) => (h.price !== null && new FinanceDecimal(h.quantity).gt(0)) || targets.has(h.assetId));
  const value = (h: RebalanceHolding) => (h.price !== null ? Money.fromDecimal(new FinanceDecimal(h.price).times(h.quantity)) : Money.zero());
  const total = Money.sum(rows0.map(value)).plus(cashMoney);
  const stockTargets = [...targets.values()].reduce((a, b) => a.plus(b), new FinanceDecimal(0));
  const cashTarget = plan.cashPercent !== null ? new FinanceDecimal(plan.cashPercent) : plan.remainderToCash ? FinanceDecimal.max(0, new FinanceDecimal(100).minus(stockTargets)) : null;
  const targetsTotal = stockTargets.plus(cashTarget ?? 0);
  const reason: RebalanceResult['reason'] = !total.isPositive() ? 'no_holdings' : targetsTotal.gt(100) ? 'over_100' : !targetsTotal.eq(100) ? 'not_100' : null;
  const tol = new FinanceDecimal(REBALANCE_TOLERANCE);
  const weight = (m: Money) => (total.isPositive() ? m.toDecimal().dividedBy(total.toDecimal()).times(100) : new FinanceDecimal(0));

  const row = (kind: 'stock' | 'cash', h: RebalanceHolding | null, current: Money, target: FinanceDecimal | null): RebalanceRow => {
    const t = target ?? new FinanceDecimal(0);
    const targetValue = Money.fromDecimal(total.toDecimal().times(t).dividedBy(100));
    const diff = targetValue.minus(current);
    const diffWeight = t.minus(weight(current));
    const noPrice = kind === 'stock' && h!.price === null;
    const status: RebalanceRow['status'] = noPrice ? 'no_price' : diffWeight.abs().lte(tol) ? 'on_target' : diffWeight.isPositive() ? 'under' : 'over';
    let shares: FinanceDecimal | null = null;
    if (kind === 'stock' && !reason && (status === 'over' || status === 'under')) {
      const raw = diff.toDecimal().abs().dividedBy(h!.price!);
      shares = plan.wholeShares ? raw.toDecimalPlaces(0, FinanceDecimal.ROUND_DOWN) : raw.toDecimalPlaces(4, FinanceDecimal.ROUND_DOWN);
      if (status === 'over') shares = FinanceDecimal.min(shares, h!.quantity);
      if (shares.isZero()) shares = null;
    }
    return {
      kind,
      assetId: h?.assetId ?? null,
      name: h?.name ?? tl('النقدية'),
      symbol: h?.symbol ?? null,
      price: h?.price ?? null,
      quantity: h?.quantity ?? null,
      currentValue: current.toString(),
      currentWeight: weight(current).toFixed(2),
      targetWeight: target?.toFixed(2) ?? null,
      targetValue: targetValue.toString(),
      diffValue: diff.toString(),
      diffWeight: diffWeight.toFixed(2),
      status,
      action: shares ? (status === 'under' ? 'buy' : 'sell') : 'none',
      shares: shares ? (plan.wholeShares ? shares.toFixed(0) : shares.toFixed(4)) : null,
      tradeValue: shares ? Money.fromDecimal(shares.times(h!.price!)).toString() : null,
    };
  };

  const rows = [
    ...rows0.map((h) => row('stock', h, value(h), targets.get(h.assetId) ?? null)).sort((a, b) => Money.of(b.currentValue).compare(a.currentValue) || a.name.localeCompare(b.name, 'ar')),
    row('cash', null, cashMoney, cashTarget),
  ];
  const buys = Money.sum(rows.filter((r) => r.action === 'buy').map((r) => r.tradeValue!));
  const sells = Money.sum(rows.filter((r) => r.action === 'sell').map((r) => r.tradeValue!));
  const cashAfter = cashMoney.plus(sells).minus(buys);
  return {
    available: reason === null,
    reason,
    total: total.toString(),
    targetsTotal: targetsTotal.toFixed(2),
    cashTarget: cashTarget?.toFixed(2) ?? null,
    rows,
    buys: buys.toString(),
    sells: sells.toString(),
    cashAfter: cashAfter.toString(),
    shortfall: cashAfter.isNegative() ? cashAfter.abs().toString() : null,
    untargeted: rows.filter((r) => r.kind === 'stock' && r.targetWeight === null).length,
    excluded,
    tolerance: REBALANCE_TOLERANCE,
  };
}

// ---------------------------------------------------------------- dividend reinvestment (hypothetical)

/** A recorded price older than this (days before the payment date) is not used to reinvest a dividend. */
export const REINVEST_PRICE_MAX_AGE_DAYS = 7;

export interface ReinvestmentDividend {
  transactionId: number;
  date: IsoDate;
  /** Net dividend actually received (after fees and withheld taxes). */
  net: MoneyString;
  /** Shares the dividend was paid on (from its record, else the shares held the day before payment); null when unknown. */
  eligibleQuantity: string | null;
}

export interface ReinvestmentEvent {
  date: IsoDate;
  net: MoneyString;
  /** What the extra shares bought earlier would have received (same net per share). */
  extraDividend: MoneyString;
  price: string | null;
  priceDate: IsoDate | null;
  sharesBought: string;
  cashLeft: MoneyString;
  skipped: 'no_price' | null;
  perShareKnown: boolean;
}

export interface ReinvestmentResult {
  available: boolean;
  reason: 'no_dividends' | 'no_end_price' | null;
  events: ReinvestmentEvent[];
  endPrice: { price: string; date: IsoDate } | null;
  /** Dividends kept as cash (what actually happened to the dividend money). */
  retained: { shares: string; dividends: MoneyString; value: MoneyString };
  /** Hypothetical: every dividend used to buy more shares at the recorded price of its payment date. */
  reinvested: { shares: string; extraShares: string; dividends: MoneyString; cash: MoneyString; value: MoneyString };
  /** reinvested.value − retained.value. */
  difference: MoneyString | null;
}

/**
 * One stock: the dividends actually received, kept as cash, versus the same
 * dividends (and the dividends the extra shares would have earned) used to
 * buy shares. The shares held today are in both scenarios, so the
 * difference is the dividends' effect only. No purchase fees are assumed.
 */
export function dividendReinvestment(input: {
  dividends: readonly ReinvestmentDividend[];
  prices: readonly PricePoint[];
  quantityAtEnd: string;
  endPrice: { price: string; date: IsoDate } | null;
  wholeShares: boolean;
}): ReinvestmentResult {
  const prices = [...input.prices].sort((a, b) => a.date.localeCompare(b.date));
  const divs = [...input.dividends].sort((a, b) => a.date.localeCompare(b.date) || a.transactionId - b.transactionId);
  const q = new FinanceDecimal(input.quantityAtEnd);
  const empty = (reason: ReinvestmentResult['reason']): ReinvestmentResult => ({
    available: false,
    reason,
    events: [],
    endPrice: input.endPrice,
    retained: { shares: q.toFixed(), dividends: '0.00', value: '0.00' },
    reinvested: { shares: q.toFixed(), extraShares: '0', dividends: '0.00', cash: '0.00', value: '0.00' },
    difference: null,
  });
  if (!divs.length) return empty('no_dividends');
  let extra = new FinanceDecimal(0);
  let cash = Money.zero();
  let allDividends = Money.zero();
  const events: ReinvestmentEvent[] = [];
  for (const d of divs) {
    const perShareKnown = d.eligibleQuantity !== null && new FinanceDecimal(d.eligibleQuantity).gt(0);
    const extraDividend = perShareKnown ? Money.fromDecimal(Money.of(d.net).toDecimal().dividedBy(d.eligibleQuantity!).times(extra)) : Money.zero();
    allDividends = allDividends.plus(d.net).plus(extraDividend);
    const pool = cash.plus(d.net).plus(extraDividend);
    const p = prices.filter((x) => x.date <= d.date).at(-1);
    if (!p || daysBetween(p.date, d.date) > REINVEST_PRICE_MAX_AGE_DAYS) {
      cash = pool;
      events.push({ date: d.date, net: Money.of(d.net).toString(), extraDividend: extraDividend.toString(), price: null, priceDate: null, sharesBought: '0', cashLeft: cash.toString(), skipped: 'no_price', perShareKnown });
      continue;
    }
    const raw = pool.toDecimal().dividedBy(p.price);
    const bought = input.wholeShares ? raw.toDecimalPlaces(0, FinanceDecimal.ROUND_DOWN) : raw.toDecimalPlaces(4, FinanceDecimal.ROUND_DOWN);
    // Rounded up so the purchase never costs less than its shares × price.
    const cost = Money.fromDecimal(bought.times(p.price).toDecimalPlaces(2, FinanceDecimal.ROUND_UP));
    extra = extra.plus(bought);
    cash = pool.minus(cost).isNegative() ? Money.zero() : pool.minus(cost);
    events.push({
      date: d.date,
      net: Money.of(d.net).toString(),
      extraDividend: extraDividend.toString(),
      price: p.price,
      priceDate: p.date,
      sharesBought: input.wholeShares ? bought.toFixed(0) : bought.toFixed(4),
      cashLeft: cash.toString(),
      skipped: null,
      perShareKnown,
    });
  }
  if (!input.endPrice) return { ...empty('no_end_price'), events };
  const received = Money.sum(divs.map((d) => d.net));
  const retainedValue = Money.fromDecimal(q.times(input.endPrice.price)).plus(received);
  const reinvestedValue = Money.fromDecimal(q.plus(extra).times(input.endPrice.price)).plus(cash);
  return {
    available: true,
    reason: null,
    events,
    endPrice: input.endPrice,
    retained: { shares: q.toFixed(), dividends: received.toString(), value: retainedValue.toString() },
    reinvested: { shares: q.plus(extra).toFixed(), extraShares: extra.toFixed(), dividends: allDividends.toString(), cash: cash.toString(), value: reinvestedValue.toString() },
    difference: reinvestedValue.minus(retainedValue).toString(),
  };
}
