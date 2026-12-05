/**
 * Performance measurement of one portfolio (EGX upgrade, phase 2): time- and money-weighted returns, the Egyptian
 * benchmarks (EGX30 price and total return, the other indices you follow, treasury bills, certificates, inflation, the
 * dollar), each stock's contribution split into realized / unrealized / dividends, and what the costs and the
 * turnover took. Read-only: computed from your records on request, nothing stored.
 */
import {
  type AssetContribution,
  type BenchmarkComparison,
  type FeesReport,
  FinanceDecimal,
  FinancialRuleError,
  type IsoDate,
  MARKET_BENCHMARKS,
  Money,
  type PerformanceReport,
  type PricePoint,
  REFERENCE_SERIES,
  type ReferencePoint,
  type ReferenceRatesInput,
  RETURN_PERIODS,
  type ReturnPeriod,
  addDays,
  annualize,
  benchmarkDifference,
  benchmarkReturn,
  dollarReturn,
  inflationOver,
  moneyWeightedReturn,
  periodReturn,
  periodStart,
  poundChange,
  priceAdjustment,
  realReturn,
  replayInvestments,
  t,
  yieldReturn,
} from '@pfm/shared';
import type { Database, Queryable } from '../db/client';
import { NotFoundError } from '../lib/errors';
import type { MarketData } from '../market-data/provider';
import * as refRepo from '../repositories/market-reference.repo';
import { benchmarkPoints, fullSeries } from './investment-insights.service';
import { loadComputed, requirePortfolio } from './investments.service';

export const REPORT_PERIODS = [...RETURN_PERIODS, '3y'] as const;
export type ReportPeriod = (typeof REPORT_PERIODS)[number];

const startOf = (period: ReportPeriod, today: IsoDate): IsoDate | null => (period === '3y' ? addDays(today, -1095) : periodStart(period as ReturnPeriod, today));
const days = (a: IsoDate, b: IsoDate) => (Date.parse(`${b}T00:00:00Z`) - Date.parse(`${a}T00:00:00Z`)) / 86_400_000;
const money = (v: FinanceDecimal | Money) => (v instanceof Money ? v : Money.fromDecimal(v)).toString();
const priceOn = (list: readonly PricePoint[] | undefined, date: IsoDate) => {
  let found: PricePoint | null = null;
  for (const p of list ?? []) {
    if (p.date > date) break;
    found = p;
  }
  return found;
};
const onOrBefore = (points: readonly ReferencePoint[], date: IsoDate) => points.filter((p) => p.date <= date).at(-1) ?? null;

/** Indices compared by default (the others too once they have values). */
const DEFAULT_INDICES = ['EGX30', 'EGX30TR'];
const YIELD_SERIES = ['tbill_91', 'tbill_364', 'bank_certificate', 'cbe_deposit'] as const;

export async function performanceReport(
  q: Queryable,
  market: MarketData,
  portfolioId: number,
  today: IsoDate,
  opts: { period?: ReportPeriod; from?: IsoDate; to?: IsoDate },
): Promise<PerformanceReport> {
  const portfolio = await requirePortfolio(q, portfolioId);
  const { l, c } = await loadComputed(q, market, portfolio, today);
  const series = fullSeries(l, c, today);
  const to = opts.to && opts.to < today ? opts.to : today;
  const from = opts.from ?? startOf(opts.period ?? '1y', today);
  const label = opts.from || opts.to ? 'custom' : (opts.period ?? '1y');

  // Time- and money-weighted returns over the same recorded values.
  const r = periodReturn(series, from, to, { minStart: portfolio.performanceMinStart });
  const mwr = moneyWeightedReturn(series, from, to);
  const span = r.baselineDate && r.endDate ? days(r.baselineDate, r.endDate) : 0;
  const twr = {
    available: r.available,
    percent: r.twr,
    // Annualized only over a year or more (a short period annualized misleads).
    annual: r.twr && span >= 365 ? annualize(r.twr, span) : null,
    baselineDate: r.baselineDate,
    endDate: r.endDate,
    gain: r.gain,
    startValue: r.startValue,
    endValue: r.endValue,
    netFlows: r.netFlows,
    smallStart: r.smallStart ?? null,
  };
  const a = r.baselineDate;
  const b = r.endDate;

  // Benchmarks over exactly the portfolio's measured dates.
  const refs = await refRepo.referencePoints(q, REFERENCE_SERIES.map((s) => s.id));
  const benchmarks: BenchmarkComparison[] = [];
  if (a && b) {
    for (const idx of MARKET_BENCHMARKS) {
      const points = await benchmarkPoints(q, market, idx.id, addDays(a, -30));
      if (!DEFAULT_INDICES.includes(idx.id) && !points.length) continue;
      const br = benchmarkReturn(points, a, b);
      benchmarks.push({
        id: idx.id,
        label: idx.name,
        kind: 'index',
        result: br.available ? { available: true, percent: br.percent!, from: br.startDate!, to: br.endDate! } : { available: false, reason: br.reason === 'no_data' ? 'no_data' : 'starts_after' },
        difference: br.available ? benchmarkDifference(r.twr, br.percent) : null,
      });
    }
    for (const id of YIELD_SERIES) {
      const points = refs.get(id) ?? [];
      if (id !== 'tbill_91' && !points.length) continue;
      const yr = yieldReturn(points, a, b);
      benchmarks.push({
        id,
        label: REFERENCE_SERIES.find((s) => s.id === id)!.label,
        kind: 'yield',
        result: yr,
        difference: yr.available && r.twr ? benchmarkDifference(r.twr, yr.percent) : null,
      });
    }
  }
  const inflation = a && b ? inflationOver(refs.get('cpi_index') ?? [], refs.get('inflation_yoy') ?? [], a, b) : ({ available: false, reason: 'no_data' } as const);
  const real = inflation.available && r.twr ? realReturn(r.twr, inflation.percent) : null;

  // The dollar: your recorded USD rates at both ends (the latest on or before each, within a week).
  let dollar: PerformanceReport['dollar'] = { available: false, reason: 'no_data' };
  if (a && b && r.twr) {
    const rates = await refRepo.usdEgpRates(q);
    const ra = onOrBefore(rates, a);
    const rb = onOrBefore(rates, b);
    if (rates.length && (!ra || days(ra.date, a) > 7)) dollar = { available: false, reason: 'starts_after' };
    else if (ra && rb && days(rb.date, b) <= 7) {
      dollar = { available: true, percent: dollarReturn(r.twr, ra.value, rb.value), poundChange: poundChange(ra.value, rb.value), rateFrom: ra.value, rateTo: rb.value, dateFrom: ra.date, dateTo: rb.date };
    }
  }

  // Average capital (Modified Dietz): the start value plus each flow weighted by the share of the period it was in.
  let averageCapital: FinanceDecimal | null = null;
  if (a && b && span > 0) {
    const inPeriod = series.filter((p) => p.date > a && p.date <= b && p.value !== null);
    const startPoint = series.filter((p) => p.date <= a).at(-1);
    let avg = new FinanceDecimal(startPoint?.value ?? '0');
    let prevInvested = new FinanceDecimal(startPoint?.netInvested ?? '0');
    for (const p of inPeriod) {
      const flow = new FinanceDecimal(p.netInvested).minus(prevInvested);
      prevInvested = new FinanceDecimal(p.netInvested);
      if (!flow.isZero()) avg = avg.plus(flow.times(days(p.date, b) / span));
    }
    averageCapital = avg.gt(0) ? avg : null;
  }

  // Each stock's part of the gain over (a, b].
  const contributions: AssetContribution[] = [];
  const fees = { tradeFees: new FinanceDecimal(0), tradeTaxes: new FinanceDecimal(0), otherFees: new FinanceDecimal(0), platformSubscriptions: new FinanceDecimal(0), dividendTaxes: new FinanceDecimal(0), bought: new FinanceDecimal(0), sold: new FinanceDecimal(0) };
  if (a && b) {
    const startState = replayInvestments(l.transactions, { upTo: a, events: l.events }).state;
    const endState = replayInvestments(l.transactions, { upTo: b, events: l.events }).state;
    const valueAt = (state: typeof startState, assetId: number, date: IsoDate) => {
      const h = state.holdings.get(assetId);
      if (!h || !h.quantity.gt(0)) return new FinanceDecimal(0);
      const p = priceOn(c.series.get(assetId), date);
      return p ? h.quantity.times(p.price).times(priceAdjustment(l.events, assetId, p.date, date)) : h.costBasis.toDecimal();
    };
    const live = l.transactions.filter((x) => !x.reversedAt && x.tradeDate > a && x.tradeDate <= b);
    for (const x of live) {
      if (x.type === 'buy') {
        fees.tradeFees = fees.tradeFees.plus(x.fees);
        fees.tradeTaxes = fees.tradeTaxes.plus(x.taxes);
        fees.bought = fees.bought.plus(x.grossAmount);
      } else if (x.type === 'sell') {
        fees.tradeFees = fees.tradeFees.plus(x.fees);
        fees.tradeTaxes = fees.tradeTaxes.plus(x.taxes);
        fees.sold = fees.sold.plus(x.grossAmount);
      } else if (x.type === 'fee' && x.feeCategory === 'platform_subscription') fees.platformSubscriptions = fees.platformSubscriptions.plus(x.netAmount);
      else if (x.type === 'fee' || x.type === 'tax') fees.otherFees = fees.otherFees.plus(x.netAmount);
      else if (x.type === 'dividend') fees.dividendTaxes = fees.dividendTaxes.plus(x.fees).plus(x.taxes);
    }
    const ids = new Set<number>([...startState.holdings.keys(), ...endState.holdings.keys()]);
    for (const id of ids) {
      const asset = l.assets.find((x) => x.id === id);
      if (!asset) continue;
      const mine = live.filter((x) => x.assetId === id);
      const sum = (type: string, field: 'netAmount') => mine.filter((x) => x.type === type).reduce((s, x) => s.plus(x[field]), new FinanceDecimal(0));
      const startValue = valueAt(startState, id, a);
      const endValue = valueAt(endState, id, b);
      const bought = sum('buy', 'netAmount');
      const sold = sum('sell', 'netAmount');
      const dividends = sum('dividend', 'netAmount');
      if (startValue.isZero() && endValue.isZero() && bought.isZero() && sold.isZero() && dividends.isZero()) continue;
      const realized = mine.filter((x) => x.type === 'sell').reduce((s, x) => s.plus(endState.sales.get(x.id)?.realized ?? '0'), new FinanceDecimal(0));
      const gain = endValue.minus(startValue).minus(bought).plus(sold).plus(dividends);
      contributions.push({
        assetId: id,
        name: asset.name,
        symbol: asset.symbol,
        startValue: money(startValue),
        endValue: money(endValue),
        bought: money(bought),
        sold: money(sold),
        dividends: money(dividends),
        gain: money(gain),
        realized: money(realized),
        unrealized: money(gain.minus(realized).minus(dividends)),
        contribution: averageCapital ? gain.dividedBy(averageCapital).times(100).toDecimalPlaces(2, FinanceDecimal.ROUND_HALF_UP).toFixed(2) : null,
      });
    }
    contributions.sort((x, y) => new FinanceDecimal(y.gain).cmp(x.gain));
  }
  const total = fees.tradeFees.plus(fees.tradeTaxes).plus(fees.otherFees).plus(fees.platformSubscriptions).plus(fees.dividendTaxes);
  const feesReport: FeesReport = {
    tradeFees: money(fees.tradeFees),
    tradeTaxes: money(fees.tradeTaxes),
    otherFees: money(fees.otherFees),
    platformSubscriptions: money(fees.platformSubscriptions),
    dividendTaxes: money(fees.dividendTaxes),
    total: money(total),
    dragPercent: averageCapital ? total.dividedBy(averageCapital).times(100).toDecimalPlaces(2, FinanceDecimal.ROUND_HALF_UP).toFixed(2) : null,
    traded: money(fees.bought.plus(fees.sold)),
    turnoverPercent:
      averageCapital && span > 0
        ? FinanceDecimal.min(fees.bought, fees.sold).dividedBy(averageCapital).times(365 / Math.max(span, 1)).times(100).toDecimalPlaces(1, FinanceDecimal.ROUND_HALF_UP).toFixed(1)
        : null,
  };

  // The money view: the gain split into its sources (they add up to the gain; anything else is shown as "other").
  let capital: PerformanceReport['capital'] = null;
  if (a && b && r.gain !== null) {
    const live = l.transactions.filter((x) => !x.reversedAt && x.tradeDate > a && x.tradeDate <= b);
    const sum = (list: readonly { netAmount: string }[]) => list.reduce((acc, x) => acc.plus(x.netAmount), new FinanceDecimal(0));
    const realized = contributions.reduce((acc, x) => acc.plus(x.realized), new FinanceDecimal(0));
    const unrealized = contributions.reduce((acc, x) => acc.plus(x.unrealized), new FinanceDecimal(0));
    const dividends = sum(live.filter((x) => x.type === 'dividend'));
    const standalone = sum(live.filter((x) => x.type === 'fee' || x.type === 'tax'));
    const gain = new FinanceDecimal(r.gain);
    capital = {
      inception: series.find((p) => p.value !== null)?.date ?? null,
      from: a,
      to: b,
      startValue: r.startValue!,
      // Gross, as recorded (a move to savings and back is a withdrawal and a deposit); the peak capital uses net money.
      deposits: money(sum(live.filter((x) => x.type === 'deposit'))),
      withdrawals: money(sum(live.filter((x) => x.type === 'withdrawal'))),
      netFlows: r.netFlows!,
      endValue: r.endValue!,
      gain: r.gain,
      peakCapital: r.peakCapital ?? '0.00',
      capitalReturn: r.capitalReturn ?? null,
      realized: money(realized),
      unrealized: money(unrealized),
      dividends: money(dividends),
      standaloneCosts: money(standalone),
      other: money(gain.minus(realized).minus(unrealized).minus(dividends).plus(standalone)),
      tradeCosts: money(fees.tradeFees.plus(fees.tradeTaxes)),
    };
  }

  return {
    portfolioId,
    asOf: today,
    from,
    to,
    period: label,
    twr,
    capital,
    mwr,
    benchmarks,
    inflation,
    real,
    dollar,
    contributions,
    averageCapital: averageCapital ? money(averageCapital) : null,
    fees: feesReport,
  };
}

// ---------------------------------------------------------------- reference series

export async function referenceSeries(q: Queryable) {
  const points = await refRepo.referencePoints(q, REFERENCE_SERIES.map((s) => s.id));
  return {
    series: REFERENCE_SERIES.map((s) => ({ id: s.id, kind: s.kind, points: points.get(s.id) ?? [] })),
    usdEgp: await refRepo.usdEgpRates(q),
  };
}

/** Save reference values (all or nothing): a date in the future or the same series and day twice is refused. */
export async function saveReferenceRates(db: Database, input: ReferenceRatesInput, today: IsoDate): Promise<{ saved: number; changed: number }> {
  const seen = new Set<string>();
  input.rows.forEach((row, i) => {
    if (row.date > today) throw new FinancialRuleError('INVALID_INPUT', t('التاريخ لا يمكن أن يكون في المستقبل'), { field: `rows.${i}.date` });
    const k = `${row.series}|${row.date}`;
    if (seen.has(k)) throw new FinancialRuleError('INVALID_INPUT', t('السلسلة نفسها في نفس اليوم مكررة (الصف {0})', [String(i + 1)]), { field: `rows.${i}` });
    seen.add(k);
  });
  return db.transaction(async (tx) => ({ saved: input.rows.length, changed: await refRepo.upsertReferencePoints(tx, input.rows) }));
}

export async function removeReferenceRate(db: Database, series: string, date: IsoDate): Promise<void> {
  if (!(await refRepo.deleteReferencePoint(db, series, date))) throw new NotFoundError(t('لا توجد قيمة مسجلة لهذا اليوم'));
}
