/**
 * Investment Intelligence, read-only. Everything is derived on request from the
 * module's own records and figures (loadComputed, overviewWith, the concentration
 * report) in the signed-in user's Row Level Security scope. It writes nothing:
 * no transaction, balance, price, notification, XP or stock interaction, and it
 * makes no outside request. Another account's ids are simply not found.
 */
import {
  periodStart,
  type CommandCenter,
  type ConcentrationHolding,
  type FreshnessCounts,
  type IntelligenceHolding,
  type InvestmentAsset,
  type InvestmentProposal,
  type ScannedStock,
  type SignalCode,
  type ScannerResult,
  type SignalDetail,
  liquidity,
  pastSignals,
  rankSignals,
  rateSignal,
  scanBars,
  type IsoDate,
  type PortfolioIntelligence,
  type PriceBar,
  type PricePoint,
  type PriceProvenance,
  type ProposalImpact,
  type RiskHolding,
  type RiskReport,
  type InvestmentPerformanceAnalysis,
  NOT_OFFERED_METRICS,
  type SavedLevel,
  type StockAnalysis,
  type IntelEvent,
  type IntelExposure,
  type IntelItem,
  type IntelStock,
  type MarketIntelDetail,
  type MarketIntelView,
  addDays,
  articleImpact,
  articleReliability,
  eventImpact,
  eventReliability,
  groupStories,
  headlineEventType,
  itemDate,
  relevance,
  safeLink,
  Money,
  RISK_SCALES,
  TECHNICAL_MIN_PRICES,
  alertTargetPrice,
  currentDrawdown,
  holdingRisk,
  isElevated,
  portfolioRiskScore,
  recoveryNeeded,
  seriesDrawdown,
  supportResistance,
  investmentAccount,
  portfolioFindings,
  priceAdjustment,
  priceProvenance,
  proposalImpact,
  stockEvidence,
  stockIndicators,
  type IntelArticleMeta,
  type NewsIntegrity,
  type SourceHealth,
  matchCompanies,
  relatedAcrossLanguages,
  matchesNewsQuery,
  parseNewsQuery,
  resolveTicker,
  usableArticle,
} from '@pfm/shared';
import type { Queryable } from '../db/client';
import { NotFoundError } from '../lib/errors';
import type { MarketData } from '../market-data/provider';
import * as actionsRepo from '../repositories/investment-actions.repo';
import * as sourcesRepo from '../repositories/news-sources.repo';
import * as insightsRepo from '../repositories/investment-insights.repo';
import * as repo from '../repositories/investments.repo';
import * as gold from './gold.service';
import * as insights from './investment-insights.service';
import * as refRepo from '../repositories/market-reference.repo';
import { type TechnicalChartData, annualize, beta as betaOf, chartSeries, periodReturn, portfolioBeta, sectorWeights, sharpeRatio, technicalSummary, topWeights, yieldReturn } from '@pfm/shared';
import {
  type Computed,
  type Loaded,
  type PriceHistory,
  type PriceWindow,
  cloudParts,
  concentrationSettings,
  loadComputed,
  marketStatus,
  overviewWith,
  pricesOf,
  requireAsset,
  requirePortfolio,
} from './investments.service';

/** About 13 months: enough for every indicator, the same window as the price chart. */
const HISTORY_DAYS = 400;
/** The first day of a stock's scanned bars (HISTORY_DAYS back). */
const barsSince = (today: IsoDate) => new Date(Date.parse(`${today}T00:00:00Z`) - HISTORY_DAYS * 86_400_000).toISOString().slice(0, 10);

/**
 * What a decision check reads of the price history, and nothing older: each held stock's daily bars from
 * barsSince (its signals, indicators, support, liquidity and beta) and the one-year risk window (the portfolio's
 * and each stock's volatility and drawdown, measured from their last value on or before its start). The window
 * starts at the last price day on or before the earlier of the two starts: every price from there on, and each
 * stock's last one before it — so each of those figures is exactly the whole history's. (Every stock's prices
 * in the window count, held or not: their days are days of the portfolio's own value series.)
 */
export const decisionPrices = (today: IsoDate): PriceWindow => {
  const bars = barsSince(today);
  const risk = periodStart('1y', today)!;
  return { window: { upTo: bars < risk ? bars : risk, dates: 1 } };
};

/** The price that values a stock now, with when the market stamped it and when it reached the app. */
function provenanceOf(l: Loaded, c: Computed, assetId: number, today: IsoDate, now: Date): PriceProvenance | null {
  const point = c.series.get(assetId)?.at(-1);
  if (!point) return null;
  const asset = l.assets.find((a) => a.id === assetId);
  const quote = point.source === 'provider' && asset?.securityId ? l.quotes.get(asset.securityId)?.at(-1) : undefined;
  const manual = point.source === 'manual' ? pricesOf(l, assetId).at(-1) : undefined;
  return priceProvenance(point, { marketTime: quote?.marketTime ?? null, savedAt: manual?.updatedAt ?? null }, today, now);
}

function holdingsOf(l: Loaded, c: Computed, today: IsoDate, now: Date): IntelligenceHolding[] {
  const weights = new Map(c.concentration.items.map((i) => [i.assetId, i]));
  return c.holdings
    .filter((h) => h.open)
    .map((h) => ({
      assetId: h.asset.id,
      name: h.asset.name,
      symbol: h.asset.symbol,
      sector: h.asset.sector,
      quantity: h.quantity,
      averageCost: h.averageCost,
      costBasis: h.costBasis,
      marketValue: h.marketValue,
      priced: h.priced,
      unrealized: h.unrealized,
      unrealizedPercent: h.unrealizedPercent,
      weight: weights.get(h.asset.id)?.weight ?? null,
      level: weights.get(h.asset.id)?.level ?? null,
      price: h.price?.price ?? null,
      provenance: provenanceOf(l, c, h.asset.id, today, now),
    }));
}

function freshnessOf(holdings: readonly IntelligenceHolding[]): FreshnessCounts {
  const out: FreshnessCounts = { live: 0, current: 0, aging: 0, stale: 0, unpriced: 0 };
  for (const h of holdings) {
    if (h.provenance) out[h.provenance.freshness]++;
    else out.unpriced++;
  }
  return out;
}

async function alertCounts(q: Queryable, portfolioId?: number): Promise<Map<number, { pending: number; triggered: number }>> {
  const rows = await repo.listAlerts(q, portfolioId === undefined ? {} : { portfolioId });
  const out = new Map<number, { pending: number; triggered: number }>();
  for (const a of rows) {
    const entry = out.get(a.portfolioId) ?? { pending: 0, triggered: 0 };
    if (a.triggeredAt) entry.triggered++;
    else if (a.enabled) entry.pending++;
    out.set(a.portfolioId, entry);
  }
  return out;
}

export async function commandCenter(q: Queryable, market: MarketData, today: IsoDate, now: Date = new Date()): Promise<CommandCenter> {
  const [{ overview, items }, goldOverview, silverOverview, alerts] = await Promise.all([overviewWith(q, market, today, 'latest'), gold.getOverview(q, 'gold'), gold.getOverview(q, 'silver'), alertCounts(q)]);
  const metal = (s: typeof goldOverview.summary) => ({ grams: s.totalGrams, invested: s.totalInvested, value: s.estimatedCurrentValue });
  return {
    // The stock page's own totals, never recalculated here.
    totals: {
      portfolios: overview.totals.portfolios,
      value: overview.totals.value,
      cash: overview.totals.cash,
      realized: overview.totals.realized,
      unrealized: overview.totals.unrealized,
      dividends: overview.totals.dividends,
      openHoldings: overview.totals.openHoldings,
    },
    metals: { gold: metal(goldOverview.summary), silver: metal(silverOverview.summary) },
    portfolios: items
      .filter(({ l }) => l.portfolio.status === 'active')
      .map(({ l, c }) => ({
        portfolioId: l.portfolio.id,
        name: l.portfolio.name,
        value: c.figures.value,
        cash: c.figures.cash,
        openHoldings: c.holdings.filter((h) => h.open).length,
        findings: portfolioFindings(c.figures.cash, c.concentration),
        freshness: freshnessOf(holdingsOf(l, c, today, now)),
        alerts: alerts.get(l.portfolio.id) ?? { pending: 0, triggered: 0 },
        // Read from the same concentration report the stock page uses; nothing is stored or awarded here.
        limits: c.concentration.settings,
      })),
    market: overview.market,
  };
}

export async function portfolioIntelligence(q: Queryable, market: MarketData, id: number, today: IsoDate, now: Date = new Date()): Promise<PortfolioIntelligence> {
  const portfolio = await requirePortfolio(q, id);
  const { l, c } = await loadComputed(q, market, portfolio, today, 'latest');
  const holdings = holdingsOf(l, c, today, now);
  const [alerts, status, clouds, { report: risk, perf }] = await Promise.all([alertCounts(q, id), marketStatus(q, market), cloudParts(q, today, id), riskWithPerformance(q, market, id, today, now)]);
  return {
    portfolioId: id,
    name: portfolio.name,
    status: portfolio.status,
    value: c.figures.value,
    cash: c.figures.cash,
    realized: c.figures.realized,
    unrealized: c.figures.unrealized,
    dividends: c.figures.dividends,
    account: investmentAccount(c.figures, clouds.get(id)),
    holdings,
    concentration: c.concentration,
    findings: portfolioFindings(c.figures.cash, c.concentration),
    freshness: freshnessOf(holdings),
    alerts: alerts.get(id) ?? { pending: 0, triggered: 0 },
    market: status,
    // Step H1: readings passed through as the services give them (each with its own availability); nothing recalculated.
    performance: {
      periods: perf.periods,
      benchmark: perf.benchmark,
      volatility: perf.risk.volatility,
      maxDrawdown: perf.risk.maxDrawdown,
      coverage: perf.coverage,
      notOffered: NOT_OFFERED_METRICS,
    },
    risk: { score: risk.score, level: risk.score.level, openHoldings: risk.openHoldings, elevatedHoldings: risk.elevatedHoldings },
  };
}

/**
 * Recorded prices as daily bars, restated for later splits and bonus shares. Nothing is filled in between. A manual
 * end-of-day price brings the open / high / low / volume you entered with it (EGX upgrade, phase 1); a provider
 * close its quote's volume.
 */
export function barsOf(points: readonly PricePoint[], volumes: ReadonlyMap<string, number>, l: Loaded, assetId: number, today: IsoDate): { bars: PriceBar[]; adjusted: boolean } {
  let adjusted = false;
  const manual = new Map(pricesOf(l, assetId).filter((m) => m.priceTime === null).map((m) => [m.priceDate, m]));
  const bars = points.map((p) => {
    const factor = priceAdjustment(l.events, assetId, p.date, today);
    if (!factor.eq(1)) adjusted = true;
    const f = factor.toNumber();
    const m = p.source === 'manual' ? manual.get(p.date) : undefined;
    // The bar belongs to the day's close only when that close is the recorded end-of-day price itself.
    const own = m && Number(m.price) === Number(p.price) ? m : undefined;
    const raw = p.source === 'provider' ? volumes.get(p.date) : own && own.volume !== null ? Number(own.volume) : undefined;
    const scaled = (v: string | null | undefined) => (v === null || v === undefined ? null : Number(v) * f);
    // A 2-for-1 split halves the price and doubles the shares, so volume moves the other way.
    return {
      date: p.date,
      close: factor.times(p.price).toNumber(),
      open: scaled(own?.open),
      high: scaled(own?.high),
      low: scaled(own?.low),
      volume: raw === undefined ? null : raw / f,
    };
  });
  return { bars, adjusted };
}

/** `priceHistory` 'all': the same analysis from every stock's whole history (the equivalence tests compare the two). */
export async function stockAnalysis(q: Queryable, market: MarketData, assetId: number, today: IsoDate, now: Date = new Date(), priceHistory?: 'all'): Promise<StockAnalysis> {
  const asset = await requireAsset(q, assetId);
  const portfolio = await requirePortfolio(q, asset.portfolioId);
  // This stock's whole price history; the other stocks' latest prices (their valuation: weights, holdings).
  const { l, c } = await loadComputed(q, market, portfolio, today, priceHistory ?? { stock: assetId });
  const since = new Date(Date.parse(`${today}T00:00:00Z`) - HISTORY_DAYS * 86_400_000).toISOString().slice(0, 10);
  const points = (c.series.get(assetId) ?? []).filter((p) => p.date >= since && p.date <= today);
  const volumes = market.state === 'active' && asset.securityId !== null ? await repo.quoteVolumes(q, asset.securityId, market.providerId ?? '') : new Map<string, number>();
  const { bars, adjusted } = barsOf(points, volumes, l, assetId, today);
  const indicators = stockIndicators(bars);
  const provenance = provenanceOf(l, c, assetId, today, now);
  const holding = holdingsOf(l, c, today, now).find((h) => h.assetId === assetId) ?? null;
  return {
    assetId,
    portfolioId: asset.portfolioId,
    name: asset.name,
    symbol: asset.symbol,
    holding,
    observations: bars.length,
    firstDate: bars[0]?.date ?? null,
    lastDate: bars.at(-1)?.date ?? null,
    lastClose: points.at(-1)?.price ?? null,
    adjustedForCorporateActions: adjusted,
    provenance,
    indicators,
    evidence: stockEvidence(indicators, provenance, holding),
  };
}

// ---------------------------------------------------------------- scanner

/** One stock's signals from its recorded prices (restated for corporate actions), as of today. */
async function scanAsset(q: Queryable, market: MarketData, l: Loaded, c: Computed, asset: Pick<InvestmentAsset, 'id' | 'name' | 'symbol' | 'securityId'>, today: IsoDate, now: Date): Promise<{ stock: ScannedStock; bars: PriceBar[] }> {
  const since = barsSince(today);
  const points = (c.series.get(asset.id) ?? []).filter((p) => p.date >= since && p.date <= today);
  const volumes = market.state === 'active' && asset.securityId !== null ? await repo.quoteVolumes(q, asset.securityId, market.providerId ?? '') : new Map<string, number>();
  const { bars, adjusted } = barsOf(points, volumes, l, asset.id, today);
  const provenance = provenanceOf(l, c, asset.id, today, now);
  const asOf = bars.at(-1)?.date ?? today;
  const scan = scanBars(bars);
  return {
    bars,
    stock: {
      assetId: asset.id,
      portfolioId: l.portfolio.id,
      portfolioName: l.portfolio.name,
      name: asset.name,
      symbol: asset.symbol,
      held: c.holdings.some((h) => h.asset.id === asset.id && h.open),
      observations: bars.length,
      lastDate: bars.at(-1)?.date ?? null,
      lastClose: points.at(-1)?.price ?? null,
      provenance,
      adjustedForCorporateActions: adjusted,
      signals: rankSignals(scan.signals.map((s) => rateSignal(s, { assetId: asset.id, asOf, observations: bars.length, provenance }))),
      unavailable: scan.unavailable,
      liquidity: liquidity(bars),
    },
  };
}

/**
 * The scanner: every stock of your active investment portfolios, held or only
 * watched, with the signals its recorded prices give today. Read-only and
 * computed on request (nothing is stored, nothing runs in the background).
 */
export async function scanner(q: Queryable, market: MarketData, today: IsoDate, now: Date = new Date()): Promise<ScannerResult> {
  const { overview, items } = await overviewWith(q, market, today);
  const stocks: ScannedStock[] = [];
  // Phase 4: each stock's technical summary (above its 200-session average, today's volume against the usual,
  // relative strength against EGX30) for the scanner's filters.
  const index = (await insights.benchmarkPoints(q, market, 'EGX30', '1900-01-01')).map((p) => ({ date: p.date, close: Number(p.close) }));
  for (const { l, c } of items) {
    if (l.portfolio.status !== 'active') continue;
    for (const asset of l.assets) {
      const { stock, bars } = await scanAsset(q, market, l, c, asset, today, now);
      stocks.push(asset.assetType === 'fund' ? stock : { ...stock, technical: technicalSummary(bars, index) });
    }
  }
  const ranked = [...stocks].sort((a, b) => {
    const top = (s: ScannedStock) => s.signals[0];
    const ta = top(a);
    const tb = top(b);
    if (ta && tb) return rankSignals([ta, tb])[0] === ta ? -1 : 1;
    if (ta || tb) return ta ? -1 : 1;
    return a.name.localeCompare(b.name);
  });
  return {
    calculatedAt: now.toISOString(),
    stocks: ranked,
    totals: {
      stocks: stocks.length,
      withSignals: stocks.filter((s) => s.signals.length).length,
      signals: stocks.reduce((n, s) => n + s.signals.length, 0),
      withoutPrices: stocks.filter((s) => s.observations === 0).length,
    },
    market: overview.market,
  };
}

/**
 * A stock's technical chart (phase 4): its split-adjusted bars with the moving averages 20 / 50 / 200, RSI, MACD,
 * relative strength against EGX30, and your purchases and sales at their adjusted price. Read-only; no XP.
 */
/** `priceHistory` 'all': the same chart from every stock's whole history (the equivalence tests compare the two). */
export async function technicalChart(q: Queryable, market: MarketData, assetId: number, today: IsoDate, priceHistory?: 'all'): Promise<TechnicalChartData> {
  const asset = await requireAsset(q, assetId);
  const portfolio = await requirePortfolio(q, asset.portfolioId);
  // This stock's whole price history; the other stocks' latest prices (their valuation: weights, holdings).
  const { l, c } = await loadComputed(q, market, portfolio, today, priceHistory ?? { stock: assetId });
  const since = new Date(Date.parse(`${today}T00:00:00Z`) - 3 * 365 * 86_400_000).toISOString().slice(0, 10);
  const points = (c.series.get(assetId) ?? []).filter((p) => p.date >= since && p.date <= today);
  const volumes = market.state === 'active' && asset.securityId !== null ? await repo.quoteVolumes(q, asset.securityId, market.providerId ?? '') : new Map<string, number>();
  const { bars, adjusted } = barsOf(points, volumes, l, assetId, today);
  const index = (await insights.benchmarkPoints(q, market, 'EGX30', since)).map((p) => ({ date: p.date, close: Number(p.close) }));
  const trades = l.transactions
    .filter((x) => !x.reversedAt && x.assetId === assetId && (x.type === 'buy' || x.type === 'sell') && x.tradeDate >= since && x.unitPrice)
    .map((x) => ({
      date: x.tradeDate,
      type: x.type as 'buy' | 'sell',
      quantity: x.quantity ?? '0',
      price: priceAdjustment(l.events, assetId, x.tradeDate, today).times(x.unitPrice!).toNumber(),
    }));
  return {
    assetId,
    name: asset.name,
    symbol: asset.symbol,
    fund: asset.assetType === 'fund',
    bars: bars.map((b) => ({ date: b.date, open: b.open ?? null, high: b.high ?? null, low: b.low ?? null, close: b.close, volume: b.volume ?? null })),
    ...chartSeries(bars, index),
    benchmark: 'EGX30',
    trades,
    averageCost: (() => {
      const h = c.holdings.find((x) => x.asset.id === assetId);
      return h?.open && h.averageCost ? Number(h.averageCost) : null;
    })(),
    summary: technicalSummary(bars, index),
    adjusted,
  };
}

/** One stock's signals in detail, and the signals the same rules gave on earlier dates with what followed. */
/** `priceHistory` 'all': the same signals from every stock's whole history (the equivalence tests compare the two). */
export async function signalDetail(q: Queryable, market: MarketData, assetId: number, today: IsoDate, now: Date = new Date(), priceHistory?: 'all'): Promise<SignalDetail> {
  const asset = await requireAsset(q, assetId);
  const portfolio = await requirePortfolio(q, asset.portfolioId);
  // This stock's whole price history; the other stocks' latest prices (their valuation: weights, holdings).
  const { l, c } = await loadComputed(q, market, portfolio, today, priceHistory ?? { stock: assetId });
  const { stock, bars } = await scanAsset(q, market, l, c, asset, today, now);
  return { calculatedAt: now.toISOString(), stock, history: pastSignals(bars) };
}

// ---------------------------------------------------------------- risk & exit

/**
 * One portfolio's risk report: the replay figures and concentration report,
 * the performance analysis' volatility and drawdown (called as a service, so
 * no stock interaction is recorded), today's scanner signals, and your
 * existing price alerts as saved stop-loss and target levels. Read-only.
 */
export async function riskReport(q: Queryable, market: MarketData, portfolioId: number, today: IsoDate, now: Date = new Date()): Promise<RiskReport> {
  return (await riskWithPerformance(q, market, portfolioId, today, now)).report;
}

/**
 * The risk report and the performance analysis it was built from (one run, so Portfolio Intelligence reuses both).
 * `priceHistory`: the whole history, or the decision check's window (decisionPrices, possibly joined with another
 * window): the report is then exactly the whole history's; of `perf`, see performanceAnalysis.
 */
export async function riskWithPerformance(
  q: Queryable,
  market: MarketData,
  portfolioId: number,
  today: IsoDate,
  now: Date,
  priceHistory: PriceHistory = 'all',
): Promise<{ report: RiskReport; perf: InvestmentPerformanceAnalysis; l: Loaded; c: Computed; bars: Map<number, PriceBar[]>; bullish: Map<number, SignalCode[]> }> {
  const portfolio = await requirePortfolio(q, portfolioId);
  const { l, c } = await loadComputed(q, market, portfolio, today, priceHistory);
  const holdings = holdingsOf(l, c, today, now);
  const [perf, status, alerts] = await Promise.all([insights.performanceAnalysis(q, market, portfolioId, today, {}, priceHistory), marketStatus(q, market), repo.listAlerts(q, { portfolioId })]);
  const perfOf = new Map(perf.stocks.map((s) => [s.assetId, s]));
  const levelsOf = (assetId: number, condition: (cond: SavedLevel['condition']) => boolean): SavedLevel[] =>
    alerts
      .filter((a): a is typeof a & { condition: SavedLevel['condition'] } => a.assetId === assetId && a.condition !== 'day_move' && condition(a.condition))
      .map((a) => ({ alertId: a.id, condition: a.condition, price: alertTargetPrice(a)!, enabled: a.enabled, triggered: a.triggeredAt !== null }));

  const rows: RiskHolding[] = [];
  const barsOfAsset = new Map<number, PriceBar[]>();
  const bullishOf = new Map<number, SignalCode[]>();
  for (const h of holdings) {
    const asset = l.assets.find((a) => a.id === h.assetId)!;
    const { stock, bars } = await scanAsset(q, market, l, c, asset, today, now);
    const p = perfOf.get(h.assetId);
    const volatility = p?.volatility ?? { available: false, reason: 'too_few', observations: 0, medianGapDays: null, stepStdev: null, annualized: null };
    const maxDrawdown = p?.maxDrawdown ?? { available: false, reason: 'too_few', percent: null, peakDate: null, troughDate: null, recoveryDate: null };
    const levels = supportResistance(bars);
    const liq = liquidity(bars);
    const bearish = stock.signals.filter((s) => s.direction === 'bearish').map((s) => s.code);
    barsOfAsset.set(h.assetId, bars);
    bullishOf.set(h.assetId, stock.signals.filter((s) => s.direction === 'bullish').map((s) => s.code));
    const technicalAssessed = bars.length >= TECHNICAL_MIN_PRICES && !stock.unavailable.some((u) => u.check === 'rsi');
    const liquidityDays: RiskHolding['liquidityDays'] =
      liq.available && liq.value.averageDailyValue > 0
        ? { available: true, value: Number((Number(h.marketValue) / (liq.value.averageDailyValue * RISK_SCALES.liquidityParticipation)).toFixed(1)) }
        : liq.available
          ? { available: false, reason: 'no_volume' }
          : liq;
    rows.push({
      ...h,
      observations: bars.length,
      volatility,
      maxDrawdown,
      currentDrawdown: currentDrawdown(bars),
      bearishSignals: bearish,
      technicalAssessed,
      support: levels.available ? { available: true, value: levels.value.support?.price ?? null } : levels,
      liquidityDays,
      savedStops: levelsOf(h.assetId, (cond) => cond === 'price_below' || cond === 'change_down'),
      savedTargets: levelsOf(h.assetId, (cond) => cond === 'price_above' || cond === 'change_up'),
      risk: holdingRisk({
        priced: h.priced,
        weight: h.weight,
        level: h.level,
        unrealizedPercent: h.unrealizedPercent,
        freshness: h.provenance?.freshness ?? null,
        bearishSignals: bearish.length,
        annualVolatility: volatility.available ? volatility.annualized : null,
        maxDrawdown: maxDrawdown.available ? maxDrawdown.percent : null,
      }),
    });
  }

  const report = c.concentration;
  const priced = rows.filter((r) => r.priced);
  const sum = (xs: readonly RiskHolding[]) => Money.sum(xs.map((r) => r.marketValue)).toString();
  const assessed = priced.filter((r) => r.technicalAssessed);
  const liquidityDays = priced.map((r) => (r.liquidityDays.available ? r.liquidityDays.value : null));
  const worstLiquidity = priced.reduce<{ name: string; days: number } | null>((w, r) => (r.liquidityDays.available && (!w || r.liquidityDays.value > w.days) ? { name: r.name, days: r.liquidityDays.value } : w), null);
  const risk = perf.risk;
  const dd = seriesDrawdown(risk.series);

  // Phase 3: beta of each stock against EGX30, the portfolio's beta, Sharpe against 91-day treasury bills, the
  // largest one / three holdings and the EGX sector breakdown — each from recorded data only.
  const BENCHMARK = 'EGX30';
  const indexPoints = (await insights.benchmarkPoints(q, market, BENCHMARK, '1900-01-01')).map((p) => ({ date: p.date, close: Number(p.close) }));
  for (const row of rows) row.beta = betaOf(barsOfAsset.get(row.assetId) ?? [], indexPoints, risk.from ?? undefined);
  const weightOf = (r: RiskHolding) => (r.weight === null ? 0 : Number(r.weight));
  const riskFrom = risk.from;
  const span = riskFrom ? (Date.parse(`${risk.to}T00:00:00Z`) - Date.parse(`${riskFrom}T00:00:00Z`)) / 86_400_000 : 0;
  const window = riskFrom ? periodReturn(insights.fullSeries(l, c, today), riskFrom, risk.to) : null;
  const annualReturn = window?.twr && window.baselineDate && window.endDate ? annualize(window.twr, (Date.parse(`${window.endDate}T00:00:00Z`) - Date.parse(`${window.baselineDate}T00:00:00Z`)) / 86_400_000) : null;
  const bills = (await refRepo.referencePoints(q, ['tbill_91'])).get('tbill_91') ?? [];
  const billReturn = riskFrom && window?.baselineDate && window.endDate ? yieldReturn(bills, window.baselineDate, window.endDate) : null;
  const riskFree = billReturn?.available && window?.baselineDate && window.endDate ? annualize(billReturn.percent, (Date.parse(`${window.endDate}T00:00:00Z`) - Date.parse(`${window.baselineDate}T00:00:00Z`)) / 86_400_000) : null;
  const tops = topWeights(priced.map(weightOf));
  const metrics = {
    benchmark: BENCHMARK,
    sharpe: sharpeRatio(annualReturn, riskFree, risk.volatility.available ? risk.volatility.annualized : null, span),
    beta: (({ beta: value, coverage }) => ({ value, coverage }))(portfolioBeta(priced.map((r) => ({ weight: weightOf(r), beta: r.beta! })))),
    top1: tops.top1,
    top3: tops.top3,
    sectors: sectorWeights(priced.map((r) => ({ sector: l.assets.find((a) => a.id === r.assetId)?.sector ?? null, weight: weightOf(r) }))),
  };
  const score = portfolioRiskScore({
    openHoldings: rows.length,
    pricedHoldings: priced.length,
    settings: report.settings,
    largest: report.largest ? { name: report.largest.name, weight: report.largest.weight } : null,
    sector: { complete: report.sectorsComplete, largest: report.largestSector ? { label: report.largestSector.label, weight: report.largestSector.weight } : null },
    unreliableWeight: report.unreliableWeight,
    volatility: risk.volatility,
    drawdown: { ...risk.maxDrawdown, observations: risk.volatility.observations },
    technical: { stocksValue: report.stocksValue, assessedValue: sum(assessed), bearishValue: sum(assessed.filter((r) => r.bearishSignals.length)), bearishHoldings: assessed.filter((r) => r.bearishSignals.length).length },
    liquidity: { days: liquidityDays, worst: worstLiquidity },
  });

  const out: RiskReport = {
    portfolioId,
    name: portfolio.name,
    calculatedAt: now.toISOString(),
    asOf: today,
    value: c.figures.value,
    cash: c.figures.cash,
    stocksValue: report.stocksValue,
    invested: Money.sum(rows.map((r) => r.costBasis)).toString(),
    unrealized: c.figures.unrealized,
    openHoldings: rows.length,
    elevatedHoldings: rows.filter((r) => isElevated(r.risk.level)).length,
    concentration: {
      largest: report.largest ? { assetId: report.largest.assetId, name: report.largest.name, weight: report.largest.weight } : null,
      top5Weight: report.top5Weight,
      settings: report.settings,
      largestSector: report.largestSector ? { label: report.largestSector.label, weight: report.largestSector.weight } : null,
      sectorsComplete: report.sectorsComplete,
    },
    freshness: freshnessOf(holdings),
    score,
    holdings: rows,
    drawdown: {
      available: risk.maxDrawdown.available && risk.volatility.observations >= 2,
      from: risk.from,
      to: risk.to,
      observations: risk.volatility.observations,
      maxDrawdown: risk.maxDrawdown,
      ...dd,
      recoveryNeeded: recoveryNeeded(dd.current),
      series: risk.series,
      ...monthExtremes(risk.monthly),
    },
    market: status,
    metrics,
  };
  return { report: out, perf, l, c, bars: barsOfAsset, bullish: bullishOf };
}

// ---------------------------------------------------------------- market intelligence & news

const NEWS_DAYS = 180;

/**
 * Market Intelligence & News: licensed-provider headlines matched to your
 * stocks (only while a licensed news provider is active), and the corporate
 * events you recorded, classified by fixed rules. Read-only: it calls the news
 * service, not its route, so no stock interaction or XP is recorded, and it
 * sends no notification.
 */
export async function marketIntel(q: Queryable, market: MarketData, today: IsoDate, now: Date = new Date(), opts: { search?: string; ids?: number[] } = {}): Promise<MarketIntelView> {
  // A search reaches every stored story of the window, not only the newest ones the page loads.
  const search = parseNewsQuery(opts.search);
  const scan = await scanner(q, market, today, now);
  const stocks: IntelStock[] = scan.stocks.map((s) => ({
    assetId: s.assetId,
    name: s.name,
    symbol: s.symbol,
    portfolioId: s.portfolioId,
    portfolioName: s.portfolioName,
    held: s.held,
    signals: s.signals.map((x) => ({ code: x.code, direction: x.direction })),
  }));
  const byId = new Map(stocks.map((s) => [s.assetId, s]));
  const active = [...new Set(stocks.map((s) => s.portfolioId))];
  // Your stocks by listed ticker: their own symbol when listed, else a name naming exactly one company.
  const byTicker = new Map<string, IntelStock[]>();
  for (const s of stocks) {
    const r = resolveTicker({ symbol: s.symbol, name: s.name });
    if (r.symbol) byTicker.set(r.symbol, [...(byTicker.get(r.symbol) ?? []), s]);
  }
  const sources = market.newsSources ?? [];
  const providers = sources.map((s) => s.id);
  const [news, actions, dividends, sourceRows, stats] = await Promise.all([
    insights.getNews(q, market, { from: addDays(today, -NEWS_DAYS) }, 300),
    actionsRepo.listActions(q),
    Promise.all(active.map((id) => insightsRepo.listDividends(q, id))).then((xs) => xs.flat()),
    sourcesRepo.sourceNews(q, providers, { from: addDays(today, -NEWS_DAYS), limit: SOURCE_NEWS_LIMIT, symbols: [...byTicker.keys()], search, ids: opts.ids }),
    sourcesRepo.sourceStats(q, providers, addDays(today, -NEWS_DAYS)),
  ]);

  const items: IntelItem[] = [];
  for (const r of sourceRows) items.push(sourceItem(r, sources, byTicker));
  for (const a of news.articles) {
    const related = a.related.map((r) => byId.get(r.assetId)).filter((s): s is IntelStock => !!s);
    if (!related.length) continue; // archived portfolios only
    const reliability = articleReliability(a.url);
    const type = headlineEventType(a.headline);
    items.push({
      key: `article-${a.id}`,
      kind: 'article',
      category: reliability === 'official_disclosure' || reliability === 'official_company' ? 'disclosure' : type ? 'event' : 'company_news',
      eventType: type,
      headline: a.headline,
      publisher: a.source,
      url: a.url,
      publishedAt: a.publishedAt,
      retrievedAt: a.retrievedAt,
      event: null,
      reliability,
      stocks: related,
      impact: articleImpact(a.headline, reliability),
      storyKey: '',
      similar: 0,
      relevance: 0,
    });
  }
  for (const c of actions) {
    const stock = byId.get(c.assetId);
    if (!stock) continue;
    const reliability = eventReliability(c.verification, c.sourceReference);
    const cancelled = c.status === 'cancelled';
    const event: IntelEvent = {
      source: 'action',
      id: c.id,
      kind: c.actionType,
      state: c.status,
      cancelled,
      verification: c.verification,
      provenance: c.source,
      sourceReference: c.sourceReference,
      terms: { ratioNew: c.ratioNew, ratioBase: c.ratioBase, perShare: null, subscriptionPrice: c.subscriptionPrice },
      dates: { announcement: c.announcementDate, ex: c.exDate, record: c.recordDate, effective: c.effectiveDate, payment: null, subscriptionEnd: c.subscriptionEnd },
    };
    items.push({ ...eventItem(`action-${c.id}`, stock, event, reliability), impact: eventImpact(c.actionType, cancelled, c.verification, reliability) });
  }
  for (const d of dividends) {
    const stock = byId.get(d.assetId);
    if (!stock) continue;
    const reliability = eventReliability(d.verification, d.sourceReference);
    const cancelled = d.status === 'cancelled';
    const event: IntelEvent = {
      source: 'dividend',
      id: d.id,
      kind: 'cash_dividend',
      state: d.status,
      cancelled,
      verification: d.verification,
      provenance: d.source,
      sourceReference: d.sourceReference,
      terms: { ratioNew: null, ratioBase: null, perShare: d.perShare, subscriptionPrice: null },
      // A dividend record has no announcement date: it stays empty, never inferred.
      dates: { announcement: null, ex: d.exDate, record: d.recordDate, effective: null, payment: d.paymentDate, subscriptionEnd: null },
    };
    items.push({ ...eventItem(`dividend-${d.id}`, stock, event, reliability), impact: eventImpact('cash_dividend', cancelled, d.verification, reliability) });
  }

  const stories = groupStories(items);
  const related = relatedAcrossLanguages(items);
  const out = items.map((i) => {
    const s = stories.get(i.key)!;
    return { ...i, storyKey: s.storyKey, similar: s.similar, relevance: relevance(i, today), ...(i.article ? { article: { ...i.article, related: related.get(i.key) ?? [] } } : {}) };
  });
  const feeds: SourceHealth[] = sources.map((src) => {
    const st = stats.find((x) => x.provider === src.id);
    const integrity = { verified_match: 0, likely_match: 0, mismatch: 0, unverifiable: 0 } as Record<NewsIntegrity, number>;
    for (const k of Object.keys(integrity) as NewsIntegrity[]) integrity[k] = st?.integrity[k] ?? 0;
    return { id: src.id, publisher: src.publisher, language: src.language, feeds: src.feeds.length, lastRun: st?.lastRun ?? null, stories: st?.stories ?? 0, newestPublishedAt: st?.newest ?? null, integrity };
  });
  out.sort((a, b) => (itemDate(b) ?? '').localeCompare(itemDate(a) ?? '') || a.key.localeCompare(b.key));
  // A search returns the stories it finds, never the unfiltered list. Grouping and related links were
  // read on the whole set first, so they don't change with the search. Recorded events stay: their
  // titles are written on the page, which filters every item by the same rule.
  const shown = search.terms.length ? out.filter((i) => i.kind !== 'article' || matchesNewsQuery({ text: i.headline ?? '', companies: i.article?.companies ?? [], stocks: i.stocks }, search)) : out;
  return {
    calculatedAt: now.toISOString(),
    asOf: today,
    source: { state: news.state, providerName: news.providerName, lastRun: news.lastRun, trackedSymbols: news.trackedSymbols, ai: 'unavailable', notifications: 'unavailable', feeds },
    items: shown,
    stocks,
  };
}

/** At most this many recent source stories (plus every story naming one of your stocks). */
const SOURCE_NEWS_LIMIT = 400;

/**
 * A connected source's story. Its headline, link, publisher and times are as
 * stored. Companies, stock links and the impact reading come only from a story
 * whose link check passed; a mismatched or unverifiable one is listed with its
 * status and no company, so it can't feed matching, sentiment or analysis.
 */
function sourceItem(r: sourcesRepo.SourceNewsRow, sources: NonNullable<MarketData['newsSources']>, byTicker: Map<string, IntelStock[]>): IntelItem {
  const src = sources.find((s) => s.id === r.provider);
  const integrity: NewsIntegrity = r.integrity ?? 'unverifiable';
  const article: IntelArticleMeta = {
    sourceId: r.provider,
    language: r.language ?? src?.language ?? 'ar',
    timeKind: r.timeKind,
    integrity,
    finalUrl: r.finalUrl,
    checkedAt: r.checkedAt,
    companies: [],
    related: [],
  };
  const usable = usableArticle({ article });
  if (usable) article.companies = matchCompanies(r.headline);
  const linked = [...new Map(article.companies.flatMap((c) => byTicker.get(c.symbol) ?? []).map((s) => [s.assetId, s])).values()];
  const reliability = articleReliability(r.url);
  const type = usable ? headlineEventType(r.headline) : null;
  return {
    key: `article-${r.id}`,
    kind: 'article',
    category: type ? 'event' : article.companies.length ? 'company_news' : 'market',
    eventType: type,
    headline: r.headline,
    publisher: r.sourceName ?? src?.publisher ?? null,
    url: r.url,
    publishedAt: r.publishedAt,
    retrievedAt: r.retrievedAt,
    event: null,
    reliability,
    stocks: linked,
    impact: usable ? articleImpact(r.headline, reliability) : { direction: 'neutral', confidence: 'insufficient', reason: 'no_terms', evidence: [], directness: 'direct', confirmed: false },
    storyKey: '',
    similar: 0,
    relevance: 0,
    article,
  };
}

function eventItem(key: string, stock: IntelStock, event: IntelEvent, reliability: IntelItem['reliability']): Omit<IntelItem, 'impact'> {
  return {
    key,
    kind: 'event',
    category: 'event',
    eventType: event.kind === 'cash_dividend' ? 'dividend' : event.kind,
    headline: null,
    publisher: null,
    url: safeLink(event.sourceReference),
    publishedAt: null,
    retrievedAt: null,
    event,
    reliability,
    stocks: [stock],
    storyKey: key,
    similar: 0,
    relevance: 0,
  };
}

/** One item, the other reports of the same story, and your own position in its stocks. 404 when it isn't yours. */
export async function marketIntelDetail(q: Queryable, market: MarketData, key: string, today: IsoDate, now: Date = new Date()): Promise<MarketIntelDetail> {
  // A story opened from a search may be older than the newest ones the list loads: ask for it by id.
  const id = /^article-(\d+)$/.exec(key)?.[1];
  const view = await marketIntel(q, market, today, now, id ? { ids: [Number(id)] } : {});
  const item = view.items.find((i) => i.key === key);
  if (!item) throw new NotFoundError('الخبر غير موجود');
  const exposure: IntelExposure[] = [];
  for (const portfolioId of [...new Set(item.stocks.filter((s) => s.held).map((s) => s.portfolioId))]) {
    const portfolio = await requirePortfolio(q, portfolioId);
    const { l, c } = await loadComputed(q, market, portfolio, today, 'latest');
    for (const h of holdingsOf(l, c, today, now)) {
      if (!item.stocks.some((s) => s.assetId === h.assetId)) continue;
      exposure.push({ assetId: h.assetId, name: h.name, symbol: h.symbol, portfolioId, portfolioName: portfolio.name, quantity: h.quantity, marketValue: h.marketValue, priced: h.priced, weight: h.weight });
    }
  }
  return {
    calculatedAt: view.calculatedAt,
    item,
    sameStory: view.items.filter((i) => i.storyKey === item.storyKey && i.key !== item.key).map((i) => ({ key: i.key, headline: i.headline, publisher: i.publisher, url: i.url, publishedAt: i.publishedAt, reliability: i.reliability })),
    related: view.items.filter((i) => item.article?.related.includes(i.key)).map((i) => ({ key: i.key, headline: i.headline, publisher: i.publisher, url: i.url, publishedAt: i.publishedAt, reliability: i.reliability })),
    exposure,
  };
}

/** The effect of a hypothetical buy. Nothing is recorded, whatever the answer. */
export async function proposal(q: Queryable, market: MarketData, portfolioId: number, input: InvestmentProposal, today: IsoDate): Promise<ProposalImpact> {
  const portfolio = await requirePortfolio(q, portfolioId);
  if (input.assetId !== null) {
    const asset = await requireAsset(q, input.assetId);
    if (asset.portfolioId !== portfolioId) throw new NotFoundError('السهم غير موجود');
  }
  const { c } = await loadComputed(q, market, portfolio, today, 'latest');
  const holdings: (ConcentrationHolding & { quantity: string })[] = c.holdings
    .filter((h) => h.open)
    .map((h) => ({
      assetId: h.asset.id,
      name: h.asset.name,
      symbol: h.asset.symbol,
      sector: h.asset.sector,
      quantity: h.quantity,
      marketValue: h.marketValue,
      costBasis: h.costBasis,
      priced: h.priced,
      stale: h.price?.stale ?? false,
      priceDate: h.price?.date ?? null,
      priceSource: h.price?.source ?? null,
    }));
  return proposalImpact(holdings, c.figures.cash, concentrationSettings(portfolio), input);
}

/** The worst and best calendar month of a period's time-weighted monthly returns. */
function monthExtremes(monthly: readonly { month: string; return: string }[]): { worstMonth: { month: string; return: string } | null; bestMonth: { month: string; return: string } | null; months: number } {
  if (!monthly.length) return { worstMonth: null, bestMonth: null, months: 0 };
  const sorted = [...monthly].sort((a, b) => Number(a.return) - Number(b.return) || a.month.localeCompare(b.month));
  const pick = (m: { month: string; return: string }) => ({ month: m.month, return: m.return });
  return { worstMonth: pick(sorted[0]!), bestMonth: pick(sorted.at(-1)!), months: monthly.length };
}
