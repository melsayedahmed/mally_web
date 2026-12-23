/**
 * EGX stock portfolios.
 *
 * Funding is stand-alone by default: capital, purchases, sales, prices,
 * dividends, gains and losses live inside the portfolio and never create a
 * wallet movement, income or expense. A portfolio switched (explicitly) to
 * linked mode may name one of the user's wallets on a deposit (money leaves
 * the wallet: investment_funding) or a withdrawal (money returns:
 * investment_return) — nothing else reaches a wallet.
 *
 * Every write locks its portfolio, replays the whole history with the new
 * entry (shared engine) and refuses anything that would sell shares not held
 * or leave the portfolio's cash below zero. Transactions are never edited:
 * they are reversed (kept with the reason) and optionally corrected.
 * Prices never change transactions, quantities, cost basis or wallets.
 */
import {
  type AlertRule,
  type PageQuery,
  type Paged,
  pageBounds,
  type FinancialSnapshot,
  INVESTMENT_ALERT_LABELS,
  type InvestmentAlert,
  type InvestmentAlertInput,
  type InvestmentAlertUpdate,
  type InvestmentPriceHistory,
  type PriceChartPoint,
  QUOTE_DATA_TYPE_LABELS,
  PRICE_HISTORY_DAYS,
  addDays,
  alertConditionMet,
  alertTargetPrice,
  cashSettlement,
  dayMovePercent,
  adjustResolvedPrice,
  type CorporateActionRecord,
  type CorporateEvent,
  corporateEvent,
  priceAdjustment,
  concentrationReport,
  currentTime,
  dailyPoints,
  dayChange,
  portfolioAllocation,
  FinancialRuleError,
  CLOUD_TRANSFER_TX_TYPES,
  type CloudAccountPart,
  INVESTMENT_TX_LABELS,
  NO_CLOUDS,
  investmentAccount,
  replayCloud,
  sumAccounts,
  type InvestmentAsset,
  type InvestmentAssetInput,
  type InvestmentFundingMode,
  type InvestmentHolding,
  type InvestmentPortfolio,
  type InvestmentPortfolioCreate,
  type InvestmentPortfolioDetail,
  type InvestmentPortfolioSummary,
  type InvestmentPortfolioUpdate,
  type InvestmentPriceInput,
  type InvestmentPriceRecord,
  type InvestmentTransaction,
  type InvestmentTransactionInput,
  type InvestmentValuationInput,
  type InvestmentValuationMode,
  type InvestmentsOverview,
  type IsoDate,
  type MarketDataStatus,
  type MarketQuote,
  type MarketSecurity,
  Money,
  type PricePoint,
  assertNoViolations,
  holdingFigures,
  performanceSeries,
  portfolioFigures,
  replayInvestments,
  resolvePrice,
  toPercentString,
  tradeGross,
  transactionNet,
  MARKET_CLOSE_TIME,
  priceInstant,
  type InvestmentFeeCategory,
  pendingOrderNear,
} from '@pfm/shared';
import { AsyncLocalStorage } from 'node:async_hooks';
import type { Database, Queryable } from '../db/client';
import { awardWithSave } from '../gamification/engine';
import { runAsTenant } from '../db/tenant';
import { NotFoundError } from '../lib/errors';
import type { MarketData } from '../market-data/provider';
import * as actionsRepo from '../repositories/investment-actions.repo';
import * as cloudsRepo from '../repositories/investment-clouds.repo';
import * as insightsRepo from '../repositories/investment-insights.repo';
import * as subsRepo from '../repositories/investment-subscriptions.repo';
import * as repo from '../repositories/investments.repo';
import * as ordersRepo from '../repositories/pending-orders.repo';
import { assertNotAutomatic, assertTypedStockPrice } from './auto-price-guards';
import { requireWallet } from './guards';
import { assertWalletCovers } from './wallet.service';
import { requestDisplay } from '../lib/display';

// ---------------------------------------------------------------- reads

export async function marketStatus(q: Queryable, market: MarketData): Promise<MarketDataStatus> {
  return {
    state: market.state,
    provider: market.providerId,
    providerName: market.providerName,
    dataType: market.dataType,
    // Without an active provider only the securities an admin entered are offered.
    securities: await repo.countSecurities(q, market.state !== 'active'),
    lastRun: market.state === 'active' && market.providerId ? await repo.lastRun(q, market.providerId) : null,
  };
}

export interface Loaded {
  portfolio: InvestmentPortfolio;
  assets: InvestmentAsset[];
  transactions: InvestmentTransaction[];
  manual: InvestmentPriceRecord[];
  quotes: Map<number, MarketQuote[]>;
  valuations: Awaited<ReturnType<typeof repo.listValuations>>;
  /** Corporate actions of the portfolio, and the applied ones as engine events. */
  actions: CorporateActionRecord[];
  events: CorporateEvent[];
  /**
   * 'all': every recorded price (history consumers: charts, indicators, the price list).
   * 'latest': only each stock's latest recorded price — enough for valuation (its figures, holdings,
   * allocation, concentration and day change are exactly those of 'all'), not for any history.
   * { since }: every price from `since` on plus each stock's last one before it — valuation as above, and any
   * series point from `since` on exactly as with 'all' (see PriceWindow).
   * { stock }: that stock's whole history and each other stock's latest price — everything about that stock
   * exactly as with 'all', and valuation as with 'latest' (see OneStock).
   */
  priceHistory: 'all' | 'latest' | { since: IsoDate } | { stock: number };
}

/**
 * Recent prices only, for a series that needs its last dates: `dates` distinct days on or before `upTo`.
 * The window starts at the `dates`-th latest day with a price among the stocks valued by their own prices
 * (those days are all series days, so the series' own day is never earlier than this). Fewer days than that:
 * every price. A series point on any day from the window's start is computed from exactly the same prices.
 */
export interface WindowNeed {
  upTo: IsoDate;
  dates: number;
}

/**
 * Several needs at once (e.g. a decision check and the portfolio page after it): the window starts at the
 * earliest of their starts, so it holds everything each one needs (and any of them can be computed from it).
 */
export interface PriceWindow {
  window: WindowNeed | readonly WindowNeed[];
}

/**
 * One stock's whole price history, and each other stock's latest price only: for a page about one stock (its
 * chart, indicators, signals), whose figures for the other stocks are their valuation (latest price) alone.
 */
export interface OneStock {
  stock: number;
}

export type PriceHistory = 'all' | 'latest' | PriceWindow | OneStock;

const needsOf = (w: PriceWindow): readonly WindowNeed[] => (Array.isArray(w.window) ? w.window : [w.window as WindowNeed]);
const needKey = (n: WindowNeed) => `${n.upTo}:${n.dates}`;
const historyKey = (h: PriceHistory) =>
  typeof h === 'string' ? h : 'stock' in h ? `stock:${h.stock}` : `window:${[...new Set(needsOf(h).map(needKey))].sort().join(',')}`;

/** A window holding both: `w`'s needs and, when `other` is a window too, its needs (otherwise `w` alone). */
export function joinWindows(w: PriceWindow, other: PriceHistory | undefined): PriceWindow {
  return other && typeof other === 'object' && 'window' in other ? { window: [...needsOf(w), ...needsOf(other)] } : w;
}

/**
 * Whether records loaded with `have` give every figure `want` would, exactly: the whole history gives
 * everything; a window gives any window made of some of its needs (its start is no later than theirs).
 */
function covers(have: PriceHistory, want: PriceHistory): boolean {
  if (have === 'all') return true;
  if (typeof have === 'string' || typeof want === 'string' || 'stock' in have || 'stock' in want) return historyKey(have) === historyKey(want);
  const own = new Set(needsOf(have).map(needKey));
  return needsOf(want).every((n) => own.has(needKey(n)));
}

/** The applied corporate actions of a portfolio, as engine events (every replay of its history includes them). */
export async function eventsOf(q: Queryable, portfolioId: number): Promise<CorporateEvent[]> {
  return (await actionsRepo.listActions(q, { portfolioId })).map(corporateEvent).filter((e): e is CorporateEvent => e !== null);
}

async function load(q: Queryable, market: MarketData, portfolio: InvestmentPortfolio, priceHistory: PriceHistory = 'all'): Promise<Loaded> {
  const raw = await repo.listAssets(q, portfolio.id);
  const securityIds = [...new Set(raw.map((a) => a.securityId).filter((id): id is number => id !== null))];
  const assetIds = raw.map((a) => a.id);
  const [securities, transactions, valuations, quoteRows, actions] = await Promise.all([
    repo.securitiesByIds(q, securityIds),
    repo.listTransactions(q, portfolio.id),
    repo.listValuations(q, portfolio.id),
    // Provider prices are shown only while the provider is active (configured and licensed).
    market.state === 'active' ? repo.quotesFor(q, securityIds) : Promise.resolve([]),
    actionsRepo.listActions(q, { portfolioId: portfolio.id }),
  ]);
  const quotes = new Map<number, MarketQuote[]>();
  for (const r of quoteRows) quotes.set(r.securityId, [...(quotes.get(r.securityId) ?? []), { ...r, stale: false }]);
  let history: Loaded['priceHistory'] = typeof priceHistory === 'string' ? priceHistory : 'all';
  let manual: InvestmentPriceRecord[];
  if (priceHistory === 'latest') manual = await repo.latestPrices(q, assetIds);
  else if (priceHistory === 'all') manual = await repo.listPrices(q, assetIds);
  else if ('stock' in priceHistory) {
    // A stock of another portfolio (or none) would leave this one's own history out: never asked for, refused.
    if (!assetIds.includes(priceHistory.stock)) throw new Error('One-stock prices of a stock outside the portfolio');
    history = { stock: priceHistory.stock };
    manual = await repo.pricesOfOneStock(q, assetIds, priceHistory.stock);
  } else {
    // Stocks whose series is their own recorded prices (as priceSeries chooses): only their days are series days.
    const own = raw.filter((a) => !(a.priceSource === 'provider' && a.securityId && (quotes.get(a.securityId)?.length ?? 0) > 0)).map((a) => a.id);
    // Each need's start; the window starts at the earliest, and a need without enough days takes every price.
    let since: IsoDate | null = null;
    for (const need of needsOf(priceHistory)) {
      const days = await repo.priceDates(q, own, need.upTo, need.dates);
      const start = days.length >= need.dates ? days[need.dates - 1]! : null;
      if (!start) {
        since = null;
        break;
      }
      if (!since || start < since) since = start;
    }
    if (since) history = { since };
    manual = since ? await repo.pricesSince(q, assetIds, since) : await repo.listPrices(q, assetIds);
  }
  const byId = new Map(securities.map((s) => [s.id, s]));
  const events = actions.map(corporateEvent).filter((e): e is CorporateEvent => e !== null);
  return { portfolio, assets: raw.map((a) => ({ ...a, security: a.securityId ? (byId.get(a.securityId) ?? null) : null })), transactions, manual, quotes, valuations, actions, events, priceHistory: history };
}

const byAssetOf = new WeakMap<Loaded, Map<number, InvestmentPriceRecord[]>>();

/**
 * Each stock's recorded prices, in their loaded (chronological) order — one pass instead of one scan per stock,
 * made once per load (the lists belong to that load's records, which nothing modifies; read them, never change them).
 */
function manualByAsset(l: Loaded): Map<number, InvestmentPriceRecord[]> {
  const known = byAssetOf.get(l);
  if (known) return known;
  const out = new Map<number, InvestmentPriceRecord[]>();
  for (const p of l.manual) {
    const list = out.get(p.assetId);
    if (list) list.push(p);
    else out.set(p.assetId, [p]);
  }
  byAssetOf.set(l, out);
  return out;
}

const NO_PRICES: readonly InvestmentPriceRecord[] = Object.freeze([]);

/** One stock's loaded prices, in loaded order: exactly `l.manual.filter((p) => p.assetId === assetId)`, without scanning every price. */
export const pricesOf = (l: Loaded, assetId: number): readonly InvestmentPriceRecord[] => manualByAsset(l).get(assetId) ?? NO_PRICES;

/**
 * A recorded price as a price point. An automatic one (0145) is the source's figure: shown and aged like a provider's
 * (a reading during the session is delayed, a close is the day's close), from the service that read it.
 */
const manualPoint = (p: InvestmentPriceRecord): PricePoint =>
  p.entryMethod === 'auto'
    ? { price: p.price, date: p.priceDate, source: 'provider', dataType: p.priceTime ? 'delayed' : 'end_of_day', provider: p.autoSource ?? null, retrievedAt: p.updatedAt, time: p.priceTime }
    : { price: p.price, date: p.priceDate, source: 'manual', dataType: 'manual', provider: null, retrievedAt: null, time: p.priceTime };
const quotePoint = (q: MarketQuote): PricePoint => ({ price: q.price, date: q.marketDate, source: 'provider', dataType: q.dataType, provider: q.provider, retrievedAt: q.retrievedAt });

/**
 * Source precedence, per holding (shown with every price):
 * - priceSource "manual": the latest manual price; provider quotes are shown for reference only.
 * - priceSource "provider": the latest provider quote; until one exists, the latest manual price.
 */
/**
 * One point per day (the day's last reading): several manual readings on a day are intraday prices,
 * so valuation uses the latest one and daily consumers (indicators, charts, changes) see daily data.
 */
function priceSeries(l: Loaded, byAsset: Map<number, InvestmentPriceRecord[]> = manualByAsset(l)): Map<number, PricePoint[]> {
  const out = new Map<number, PricePoint[]>();
  for (const a of l.assets) {
    const manual = dailyPoints((byAsset.get(a.id) ?? []).map(manualPoint));
    const quotes = a.securityId ? dailyPoints((l.quotes.get(a.securityId) ?? []).map(quotePoint)) : [];
    out.set(a.id, a.priceSource === 'provider' && quotes.length ? quotes : manual);
  }
  return out;
}

function compute(l: Loaded, today: IsoDate) {
  const { state } = replayInvestments(l.transactions, { events: l.events });
  const byAsset = manualByAsset(l);
  const series = priceSeries(l, byAsset);
  const holdings: InvestmentHolding[] = [];
  for (const a of l.assets) {
    const h = state.holdings.get(a.id);
    if (!h) continue;
    const list = series.get(a.id) ?? [];
    const last = list[list.length - 1] ?? null;
    // A price recorded before a split / bonus is expressed in today's shares for valuation (the stored price is unchanged).
    const figures = holdingFigures(h, adjustResolvedPrice(resolvePrice(last, today), last ? priceAdjustment(l.events, a.id, last.date, today) : priceAdjustment([], a.id, today, today)));
    const manual = byAsset.get(a.id) ?? [];
    const quotes = a.securityId ? (l.quotes.get(a.securityId) ?? []) : [];
    const quote = quotes[quotes.length - 1] ?? null;
    holdings.push({
      ...figures,
      asset: a,
      manualPrice: manual[manual.length - 1] ?? null,
      providerQuote: quote ? { ...quote, stale: resolvePrice(quotePoint(quote), today)!.stale } : null,
    });
  }
  const figures = portfolioFigures(
    l.portfolio.valuationMode,
    state,
    holdings,
    l.valuations.map((v) => ({ valuationDate: v.valuationDate, value: v.value })),
    l.transactions,
    today,
  );
  const open = holdings.filter((h) => h.open);
  return {
    state,
    holdings,
    figures,
    series,
    allocation: portfolioAllocation(
      open.map((h) => ({ assetId: h.asset.id, name: h.asset.name, symbol: h.asset.symbol, marketValue: h.marketValue, costBasis: h.costBasis, priced: h.priced })),
      figures.cash,
      l.portfolio.concentrationLimit,
    ),
    dayChange: dayChange(
      open.map((h) => ({ quantity: h.quantity, points: series.get(h.asset.id) ?? [] })),
      today,
    ),
    concentration: concentrationReport(
      open.map((h) => ({
        assetId: h.asset.id,
        name: h.asset.name,
        symbol: h.asset.symbol,
        sector: h.asset.sector,
        marketValue: h.marketValue,
        costBasis: h.costBasis,
        priced: h.priced,
        stale: h.price?.stale ?? false,
        priceDate: h.price?.date ?? null,
        priceSource: h.price?.source ?? null,
      })),
      figures.cash,
      concentrationSettings(l.portfolio),
    ),
  };
}

/** The portfolio's thresholds (the stock warning is the existing concentration limit). */
export const concentrationSettings = (p: InvestmentPortfolio) => ({ stockWarning: p.concentrationLimit, stockHigh: p.concentrationHighLimit, sectorWarning: p.sectorLimit });

/**
 * Each portfolio's savings clouds as part of its account: actual balances
 * (deposits − withdrawals + recorded returns; the simulated estimate apart)
 * and the money that came from / went to outside the account (portfolio-cash
 * transfers are moves inside it). Replayed from the clouds' live records.
 */
export async function cloudParts(q: Queryable, today: IsoDate, portfolioId?: number): Promise<Map<number, CloudAccountPart>> {
  const clouds = await cloudsRepo.listClouds(q, portfolioId);
  const ids = clouds.map((c) => c.id);
  const [txs, rates] = await Promise.all([cloudsRepo.listTransactions(q, ids), cloudsRepo.listRates(q, ids)]);
  const parts = new Map<number, { count: number; value: Money; estimated: Money; external: Money }>();
  for (const c of clouds) {
    const own = txs.filter((t) => t.cloudId === c.id);
    const r = replayCloud({ transactions: own, rates: rates.filter((x) => x.cloudId === c.id), mode: c.returnMode, asOf: today });
    const p = parts.get(c.portfolioId) ?? { count: 0, value: Money.zero(), estimated: Money.zero(), external: Money.zero() };
    p.count += c.status === 'active' ? 1 : 0;
    p.value = p.value.plus(Money.max(Money.of(r.balance).minus(r.simulatedAccrued), Money.zero()));
    p.estimated = p.estimated.plus(r.simulatedAccrued);
    for (const t of own) {
      if (t.reversedAt || t.fromPortfolioCash || t.date > today) continue;
      if (t.type === 'deposit') p.external = p.external.plus(t.amount);
      if (t.type === 'withdrawal') p.external = p.external.minus(t.amount);
    }
    parts.set(c.portfolioId, p);
  }
  return new Map([...parts].map(([id, p]) => [id, { count: p.count, value: p.value.toString(), estimatedReturns: p.estimated.toString(), externalNet: p.external.toString() }]));
}

function summaryOf(
  l: Loaded,
  figures: InvestmentPortfolioSummary['figures'],
  holdings: InvestmentHolding[],
  wallets: { portfolioId: number; id: number; name: string }[],
  clouds: CloudAccountPart = NO_CLOUDS,
): InvestmentPortfolioSummary {
  return {
    portfolio: l.portfolio,
    figures,
    account: investmentAccount(figures, clouds),
    openHoldings: holdings.filter((h) => h.open).length,
    linkedWallets: wallets.filter((w) => w.portfolioId === l.portfolio.id).map(({ id, name }) => ({ id, name })),
  };
}

export type Computed = ReturnType<typeof compute>;

/**
 * Computed portfolios kept for one unit of work (a request's read-only part), so services that each need the
 * same portfolio compute it once. Only inside `withComputedMemo`, never across requests; an entry is used only
 * for the same portfolio record (any change to it misses), day and price history. Callers enable it where
 * nothing in the scope writes a portfolio's transactions, prices, valuations, assets or corporate actions.
 */
const computedMemo = new AsyncLocalStorage<Map<string, { portfolio: string; history: PriceHistory; value: Promise<{ l: Loaded; c: Computed }> }>>();

/** Run `fn` with the computed-portfolio memo (nested calls share the outer one). */
export function withComputedMemo<T>(fn: () => Promise<T>): Promise<T> {
  return computedMemo.getStore() ? fn() : computedMemo.run(new Map(), fn);
}

/** One portfolio's records and the figures computed from them (the insights use exactly these). */
export async function loadComputed(q: Queryable, market: MarketData, portfolio: InvestmentPortfolio, today: IsoDate, priceHistory: PriceHistory = 'all'): Promise<{ l: Loaded; c: Computed }> {
  const run = async () => {
    const l = await load(q, market, portfolio, priceHistory);
    return { l, c: compute(l, today) };
  };
  const memo = computedMemo.getStore();
  if (!memo) return run();
  const scope = `${portfolio.id}|${today}|`;
  const key = scope + historyKey(priceHistory);
  const record = JSON.stringify(portfolio);
  const hit = memo.get(key);
  if (hit && hit.portfolio === record) return hit.value;
  // Records already loaded in this scope that hold everything this load needs (the whole history gives every
  // figure and point a narrower load would; a window, any window made of some of its needs).
  for (const [k, e] of memo) if (k.startsWith(scope) && e.portfolio === record && covers(e.history, priceHistory)) return e.value;
  const value = run();
  memo.set(key, { portfolio: record, history: priceHistory, value });
  // A failed computation is never reused.
  value.catch(() => memo.get(key)?.value === value && memo.delete(key));
  return value;
}

/** The overview (valuation only: each stock's latest price, never its history). */
export async function getOverview(q: Queryable, market: MarketData, today: IsoDate): Promise<InvestmentsOverview> {
  return (await overviewWith(q, market, today, 'latest')).overview;
}

/**
 * The overview and every portfolio it was computed from (the dashboard reuses both, so its totals are the same numbers).
 * `priceHistory` 'latest' for callers that use only the figures and holdings (valuation); the default keeps every price.
 */
export async function overviewWith(
  q: Queryable,
  market: MarketData,
  today: IsoDate,
  priceHistory: PriceHistory | ((p: InvestmentPortfolio) => PriceHistory) = 'all',
): Promise<{ overview: InvestmentsOverview; items: { l: Loaded; c: Computed }[] }> {
  const [portfolios, wallets, all, clouds] = await Promise.all([repo.listPortfolios(q), repo.linkedWallets(q), repo.listAllTransactions(q), cloudParts(q, today)]);
  const summaries: InvestmentPortfolioSummary[] = [];
  const items: { l: Loaded; c: Computed }[] = [];
  for (const p of portfolios) {
    const { l, c } = await loadComputed(q, market, p, today, typeof priceHistory === 'function' ? priceHistory(p) : priceHistory);
    items.push({ l, c });
    summaries.push(summaryOf(l, c.figures, c.holdings, wallets, clouds.get(p.id)));
  }
  const active = summaries.filter((s) => s.portfolio.status === 'active');
  const valued = active.filter((s) => s.figures.value !== null);
  const sum = (list: InvestmentPortfolioSummary[], pick: (s: InvestmentPortfolioSummary) => string | null) => Money.sum(list.map(pick).filter((v): v is string => v !== null));
  const totalReturn = sum(valued, (s) => s.figures.totalReturn);
  const valuedContributions = sum(valued, (s) => s.figures.contributions);
  const overview: InvestmentsOverview = {
    portfolios: summaries,
    totals: {
      portfolios: active.length,
      value: sum(valued, (s) => s.figures.value).toString(),
      contributions: sum(active, (s) => s.figures.contributions).toString(),
      netInvested: sum(active, (s) => s.figures.netInvested).toString(),
      costBasis: sum(active, (s) => s.figures.costBasis).toString(),
      holdingsValue: sum(active, (s) => s.figures.holdingsValue).toString(),
      openHoldings: active.reduce((n, s) => n + s.openHoldings, 0),
      totalReturn: totalReturn.toString(),
      returnPercent: toPercentString(totalReturn.ratioTo(valuedContributions)),
      realized: sum(active, (s) => s.figures.realized).toString(),
      unrealized: sum(active, (s) => s.figures.unrealized).toString(),
      dividends: sum(active, (s) => s.figures.dividends).toString(),
      cash: sum(active, (s) => s.figures.cash).toString(),
      subscriptionFunds: sum(active, (s) => s.figures.subscriptionFunds).toString(),
      unvalued: active.length - valued.length,
      account: sumAccounts(active.map((s) => s.account)),
    },
    recent: all.slice(0, 8),
    market: await marketStatus(q, market),
  };
  return { overview, items };
}

export async function requirePortfolio(q: Queryable, id: number, forUpdate = false): Promise<InvestmentPortfolio> {
  const p = await repo.getPortfolio(q, id, forUpdate);
  if (!p) throw new NotFoundError('المحفظة الاستثمارية غير موجودة');
  return p;
}

/** A portfolio's recorded prices page by page, newest first (only one stock's with assetId); the portfolio must be the user's. */
export async function portfolioPrices(q: Queryable, portfolioId: number, query: PageQuery & { assetId?: number }): Promise<Paged<InvestmentPriceRecord>> {
  await requirePortfolio(q, portfolioId);
  if (query.assetId !== undefined) {
    const a = await requireAsset(q, query.assetId);
    if (a.portfolioId !== portfolioId) throw new NotFoundError('السهم غير موجود في هذه المحفظة');
  }
  const { limit, offset } = pageBounds(query);
  const { items, total } = await repo.pricePage(q, portfolioId, query.assetId ?? null, limit, offset);
  return { items, total, page: query.page, pageSize: query.pageSize };
}

/** Points of the detail's performance chart (its latest dates). */
export const DETAIL_PERFORMANCE_POINTS = 240;

/**
 * Prices the detail needs: valued by holdings, the window of its performance chart's last dates (every
 * figure and point is then exactly as from the whole history); valued by statements, the latest only.
 */
export const detailPrices = (p: InvestmentPortfolio, today: IsoDate): PriceHistory =>
  p.valuationMode === 'holdings' ? { window: { upTo: today, dates: DETAIL_PERFORMANCE_POINTS } } : 'latest';

/** Each stock's latest recorded price, newest first (the full list is paged: portfolioPrices). */
function latestOfEach(manual: readonly InvestmentPriceRecord[]): InvestmentPriceRecord[] {
  const last = new Map<number, InvestmentPriceRecord>();
  for (const p of manual) last.set(p.assetId, p); // loaded in chronological order: the last one wins
  return [...last.values()].sort((a, b) => priceInstant(b).localeCompare(priceInstant(a)) || b.id - a.id);
}

/** `priceHistory` 'all': the same detail from the whole price history (the equivalence tests compare the two). */
export async function getPortfolioDetail(q: Queryable, market: MarketData, id: number, today: IsoDate, priceHistory?: 'all'): Promise<InvestmentPortfolioDetail> {
  const portfolio = await requirePortfolio(q, id);
  const { l, c } = await loadComputed(q, market, portfolio, today, priceHistory ?? detailPrices(portfolio, today));
  const [wallets, clouds] = await Promise.all([repo.linkedWallets(q, id), cloudParts(q, today, id)]);
  return {
    ...summaryOf(l, c.figures, c.holdings, wallets, clouds.get(id)),
    assets: l.assets,
    holdings: c.holdings,
    transactions: l.transactions,
    valuations: l.valuations,
    // Each stock's latest recorded price (the whole list, page by page: GET …/portfolios/:id/prices).
    prices: latestOfEach(l.manual),
    priceCount: await repo.priceCount(q, id),
    performance: performanceSeries(
      l.portfolio.valuationMode,
      l.transactions,
      c.series,
      l.valuations.map((v) => ({ valuationDate: v.valuationDate, value: v.value })),
      today,
      DETAIL_PERFORMANCE_POINTS,
      l.events,
    ),
    market: await marketStatus(q, market),
    sales: [...c.state.sales.values()],
    allocation: c.allocation,
    dayChange: c.dayChange,
    concentration: c.concentration,
    corporateEvents: l.events,
    settlement: cashSettlement(l.transactions, c.figures.cash, l.portfolio.settlementDays, today),
  };
}

const chartPoint = (p: PricePoint): PriceChartPoint => ({ date: p.date, price: p.price, source: p.source, dataType: p.dataType, provider: p.provider });

/**
 * One stock's recorded prices (about the last 13 months) for its chart, with your trades and average cost. Nothing is filled in between.
 * `history` 'all': the same chart from every stock's whole history (the equivalence tests compare the two).
 */
export async function priceHistory(q: Queryable, market: MarketData, assetId: number, today: IsoDate, history?: 'all'): Promise<InvestmentPriceHistory> {
  const a = await requireAsset(q, assetId);
  const portfolio = await requirePortfolio(q, a.portfolioId);
  // This stock's own prices only (its whole history); the chart reads nothing of the other stocks' prices.
  const l = await load(q, market, portfolio, history ?? { stock: assetId });
  const asset = l.assets.find((x) => x.id === assetId)!;
  // Five years (the chart's longest period) plus the price just before it; recorded prices only.
  const since = addDays(today, -PRICE_HISTORY_DAYS);
  // The chart is daily: a day with several readings shows its last one.
  const manual = dailyPoints(pricesOf(l, assetId).map(manualPoint));
  const quotes = asset.securityId ? dailyPoints((l.quotes.get(asset.securityId) ?? []).map(quotePoint)) : [];
  const valuedBy = asset.priceSource === 'provider' && quotes.length ? 'provider' : 'manual';
  const recent = (list: PricePoint[]) => list.filter((p) => p.date >= since && p.date <= today).map(chartPoint);
  const holding = replayInvestments(l.transactions, { events: l.events }).state.holdings.get(assetId);
  return {
    assetId,
    valuedBy,
    points: recent(valuedBy === 'provider' ? quotes : manual),
    reference: recent(valuedBy === 'provider' ? manual : quotes),
    trades: l.transactions
      .filter((t) => t.assetId === assetId && !t.reversedAt && (t.type === 'buy' || t.type === 'sell') && t.tradeDate >= since)
      .map((t) => ({ id: t.id, date: t.tradeDate, type: t.type as 'buy' | 'sell', quantity: t.quantity!, unitPrice: t.unitPrice! })),
    averageCost: holding && holding.quantity.gt(0) ? holding.costBasis.toDecimal().dividedBy(holding.quantity).toDecimalPlaces(4).toFixed(4) : null,
    market: await marketStatus(q, market),
  };
}

// ---------------------------------------------------------------- portfolios

const notFuture = (date: IsoDate, today: IsoDate, field: string) => {
  if (date > today) throw new FinancialRuleError('INVALID_INPUT', 'التاريخ لا يمكن أن يكون في المستقبل', { field });
};

export async function createPortfolio(db: Database, input: InvestmentPortfolioCreate, today: IsoDate): Promise<{ id: number; created: boolean }> {
  // The Egyptian exchange trades in EGP; an account kept in another currency would mix currencies without a rate.
  if (requestDisplay().currency !== 'EGP') {
    throw new FinancialRuleError('INVALID_INPUT', 'البورصة المصرية تتداول بالجنيه المصري، وهي متاحة للحسابات المسجلة بالجنيه المصري فقط (لا يُخلط مبلغان بعملتين دون سعر صرف).');
  }
  return db.transaction(async (tx) => {
    if (input.requestId) {
      const existing = await repo.findTransactionByRequestId(tx, input.requestId);
      if (existing) return { id: existing.portfolioId, created: false };
    }
    if (input.initialCapital) notFuture(input.initialDate, today, 'initialDate');
    const id = await repo.insertPortfolio(tx, input);
    if (input.initialCapital) {
      await insertChecked(tx, await requirePortfolio(tx, id, true), {
        type: 'deposit',
        tradeDate: input.initialDate,
        tradeTime: null,
        amount: input.initialCapital,
        walletId: input.initialWalletId,
        notes: 'رأس المال المبدئي',
        requestId: input.requestId,
      });
    }
    return { id, created: true };
  });
}

export async function updatePortfolio(db: Database, id: number, input: InvestmentPortfolioUpdate): Promise<void> {
  await db.transaction(async (tx) => {
    await requirePortfolio(tx, id, true);
    await repo.updatePortfolio(tx, id, { name: input.name, description: input.description });
  });
}

/**
 * Kept for older clients only: the funding of each deposit / withdrawal is
 * chosen on the transaction, so this setting no longer restricts anything.
 */
export async function setFundingMode(db: Database, id: number, mode: InvestmentFundingMode): Promise<void> {
  await db.transaction(async (tx) => {
    await requirePortfolio(tx, id, true);
    await repo.updatePortfolio(tx, id, { funding_mode: mode });
  });
}

export async function setValuationMode(db: Database, id: number, mode: InvestmentValuationMode): Promise<void> {
  await db.transaction(async (tx) => {
    await requirePortfolio(tx, id, true);
    await repo.updatePortfolio(tx, id, { valuation_mode: mode });
  });
}

export async function setConcentrationLimit(db: Database, id: number, limit: string): Promise<void> {
  await db.transaction(async (tx) => {
    await requirePortfolio(tx, id, true);
    await repo.updatePortfolio(tx, id, { concentration_limit: limit });
  });
}

/** T+N for the portfolio: only how its cash is split for display (available / still settling) changes. */
export async function setSettlementDays(db: Database, id: number, days: number): Promise<void> {
  await db.transaction(async (tx) => {
    await requirePortfolio(tx, id, true);
    await repo.updatePortfolio(tx, id, { settlement_days: String(days) });
  });
}

/** The performance reports' minimum starting value (only how returns are presented changes; nothing recorded does). */
export async function setPerformanceMinStart(db: Database, id: number, minStart: string): Promise<void> {
  await db.transaction(async (tx) => {
    await requirePortfolio(tx, id, true);
    await repo.updatePortfolio(tx, id, { performance_min_start: minStart });
  });
}

export async function setStatus(db: Database, id: number, status: 'active' | 'archived'): Promise<void> {
  await db.transaction(async (tx) => {
    await requirePortfolio(tx, id, true);
    await repo.updatePortfolio(tx, id, { status });
  });
}

/** Deleting removes the portfolio's whole history; refused while money moved to / from a wallet is still on record. */
export async function deletePortfolio(db: Database, id: number): Promise<void> {
  await db.transaction(async (tx) => {
    await requirePortfolio(tx, id, true);
    if ((await repo.linkedWallets(tx, id)).length || (await cloudsRepo.portfolioHasLinkedMoves(tx, id))) {
      throw new FinancialRuleError('LINKED_RECORD', 'لهذه المحفظة حركات مرتبطة بمحافظك (خصم أو إيداع). اعكس هذه الحركات أولاً أو أرشف المحفظة بدلاً من حذفها.');
    }
    await repo.deletePortfolio(tx, id);
  });
}

// ---------------------------------------------------------------- holdings (assets)

export async function checkedAsset(q: Queryable, market: MarketData, input: InvestmentAssetInput) {
  let symbol = input.symbol;
  let name = input.name ?? '';
  if (input.securityId) {
    const s = await repo.getSecurity(q, input.securityId);
    if (!s || !s.active) throw new FinancialRuleError('INVALID_REFERENCE', 'السهم غير موجود في قائمة الرموز الموثقة', { field: 'securityId' });
    // The catalogue symbol is canonical.
    symbol = s.symbol;
    name = input.name || s.nameAr || s.nameEn || s.symbol;
  }
  if (input.priceSource === 'provider' && market.state !== 'active') {
    throw new FinancialRuleError('INVALID_STATE', 'الأسعار الآلية غير مفعلة على هذا الخادم؛ استخدم السعر اليدوي', { field: 'priceSource' });
  }
  if (input.priceSource === 'provider' && input.securityId) {
    const s = await repo.getSecurity(q, input.securityId);
    // An admin-entered security has no provider quotes: it is priced manually.
    if (s && s.provider !== market.providerId) throw new FinancialRuleError('INVALID_INPUT', 'هذا السهم مُدخل من الإدارة ولا يصله سعر آلي؛ استخدم السعر اليدوي', { field: 'priceSource' });
  }
  return { name, symbol, securityId: input.securityId, priceSource: input.priceSource, sector: input.sector, assetType: input.assetType };
}

export async function addAsset(db: Database, market: MarketData, portfolioId: number, input: InvestmentAssetInput): Promise<number> {
  return db.transaction(async (tx) => {
    const p = await requirePortfolio(tx, portfolioId, true);
    if (p.status !== 'active') throw new FinancialRuleError('INVALID_STATE', 'المحفظة الاستثمارية مؤرشفة');
    return repo.insertAsset(tx, { portfolioId, ...(await checkedAsset(tx, market, input)) });
  });
}

export async function requireAsset(q: Queryable, id: number) {
  const a = await repo.getAsset(q, id);
  if (!a) throw new NotFoundError('السهم غير موجود');
  return a;
}

export async function updateAsset(db: Database, market: MarketData, assetId: number, input: InvestmentAssetInput): Promise<number> {
  return db.transaction(async (tx) => {
    const a = await requireAsset(tx, assetId);
    await requirePortfolio(tx, a.portfolioId, true);
    await repo.updateAsset(tx, assetId, await checkedAsset(tx, market, input));
    return a.portfolioId;
  });
}

export async function deleteAsset(db: Database, assetId: number): Promise<number> {
  return db.transaction(async (tx) => {
    const a = await requireAsset(tx, assetId);
    await requirePortfolio(tx, a.portfolioId, true);
    if (await repo.assetHasTransactions(tx, assetId)) throw new FinancialRuleError('IN_USE', 'لهذا السهم عمليات مسجلة؛ لا يمكن حذفه');
    if (await insightsRepo.assetHasJournal(tx, assetId)) throw new FinancialRuleError('IN_USE', 'لهذا السهم ملاحظات في سجل القرارات؛ احذفها أولاً');
    if (await actionsRepo.assetHasActions(tx, assetId)) throw new FinancialRuleError('IN_USE', 'لهذا السهم إجراءات مؤسسية مسجلة (أسهم مجانية، تجزئة، اكتتاب أو انقسام)؛ لا يمكن حذفه');
    if (await subsRepo.assetHasApplications(tx, assetId)) throw new FinancialRuleError('IN_USE', 'هذا السهم مرتبط بطلب اكتتاب؛ لا يمكن حذفه');
    if ((await insightsRepo.listDividends(tx, a.portfolioId)).some((d) => d.assetId === assetId)) throw new FinancialRuleError('IN_USE', 'لهذا السهم سجلات توزيعات؛ احذفها أولاً');
    await repo.deleteAsset(tx, assetId);
    return a.portfolioId;
  });
}

// ---------------------------------------------------------------- transactions

type TxInput =
  | InvestmentTransactionInput
  | { type: 'deposit'; tradeDate: IsoDate; tradeTime: string | null; amount: string; walletId: number | null; notes: string | null; requestId?: string | undefined };

/** Validate, replay the history with the new entry and insert it (inside the caller's transaction, portfolio locked). */
async function insertChecked(tx: Queryable, portfolio: InvestmentPortfolio, input: TxInput, correctsId: number | null = null): Promise<{ id: number; created: boolean }> {
  if (portfolio.status !== 'active') throw new FinancialRuleError('INVALID_STATE', 'المحفظة الاستثمارية مؤرشفة؛ أعد تفعيلها لتسجيل عمليات جديدة');
  const assetId = 'assetId' in input ? input.assetId : null;
  const assetNames = new Map((await repo.listAssets(tx, portfolio.id)).map((a) => [a.id, a.name]));
  if (assetId !== null && !assetNames.has(assetId)) throw new FinancialRuleError('INVALID_REFERENCE', 'السهم المحدد لا يخص هذه المحفظة', { field: 'assetId' });

  // How each deposit / withdrawal is funded is chosen on the transaction itself: a wallet named here pays / receives it, none = independent.
  const walletId = 'walletId' in input ? input.walletId : null;
  if (walletId) {
    const wallet = await requireWallet(tx, walletId, input.tradeDate);
    if (wallet.isCreditCard) throw new FinancialRuleError('INVALID_INPUT', 'لا يمكن تمويل الاستثمار من بطاقة ائتمان', { field: 'walletId' });
    if (input.type === 'deposit') await assertWalletCovers(tx, wallet, Money.of(input.amount).toString(), 'إضافة رأس مال للمحفظة الاستثمارية');
  }

  const trade = input.type === 'buy' || input.type === 'sell';
  const gross = trade ? tradeGross(input.quantity, input.unitPrice) : Money.of(input.amount).toString();
  const fees = 'fees' in input ? input.fees : '0.00';
  const taxes = 'taxes' in input ? input.taxes : '0.00';
  if (trade && Money.of(gross).isZero()) throw new FinancialRuleError('INVALID_INPUT', 'قيمة العملية أقل من قرش', { field: 'quantity' });
  if ((input.type === 'sell' || input.type === 'dividend') && Money.of(gross).minus(fees).minus(taxes).isNegative()) {
    throw new FinancialRuleError('INVALID_INPUT', 'الرسوم والضرائب أكبر من قيمة العملية', { field: 'fees' });
  }
  const values: repo.TransactionValues = {
    portfolioId: portfolio.id,
    assetId,
    type: input.type,
    tradeDate: input.tradeDate,
    tradeTime: input.tradeTime,
    quantity: trade ? input.quantity : null,
    unitPrice: trade ? input.unitPrice : null,
    grossAmount: gross,
    fees,
    taxes,
    netAmount: transactionNet(input.type, gross, fees, taxes),
    notes: input.notes,
    walletId,
    requestId: input.requestId ?? null,
    correctsId,
    feeCategory: input.type === 'fee' ? (input.feeCategory ?? null) : null,
  };

  // A purchase funded with new capital: the deposit is recorded first, on the same date (stand-alone, visible in the history).
  const funding =
    input.type === 'buy' && input.fundFromNewCapital
      ? { ...values, type: 'deposit' as const, assetId: null, quantity: null, unitPrice: null, grossAmount: values.netAmount, fees: '0.00', taxes: '0.00', walletId: null, requestId: null, correctsId: null, feeCategory: null, notes: `تمويل شراء ${assetNames.get(assetId!)}` }
      : null;

  const history = await repo.listTransactions(tx, portfolio.id);
  const candidates = [...(funding ? [{ ...funding, id: Number.MAX_SAFE_INTEGER - 1 }] : []), { ...values, id: Number.MAX_SAFE_INTEGER }];
  assertNoViolations(replayInvestments([...history, ...candidates], { events: await eventsOf(tx, portfolio.id) }).violations, (id) => assetNames.get(id) ?? `#${id}`);

  if (funding) await repo.insertTransactionOnce(tx, funding);
  return repo.insertTransactionOnce(tx, values);
}

/**
 * Entries the subscriptions and rights workflows record together (a payment
 * with the deposit that funded it, a refund with the withdrawal to a wallet,
 * a delivered purchase, a rights sale…): the whole history is replayed with
 * all of them and the first broken rule refuses them all (inside the caller's
 * transaction, portfolio locked). Returns the ids in order.
 */
export async function insertEntries(tx: Queryable, portfolio: InvestmentPortfolio, entries: readonly repo.TransactionValues[]): Promise<number[]> {
  if (portfolio.status !== 'active') throw new FinancialRuleError('INVALID_STATE', 'المحفظة الاستثمارية مؤرشفة؛ أعد تفعيلها لتسجيل عمليات جديدة');
  for (const e of entries) {
    if (!e.walletId) continue;
    const wallet = await requireWallet(tx, e.walletId, e.tradeDate);
    if (wallet.isCreditCard) throw new FinancialRuleError('INVALID_INPUT', 'لا يمكن تمويل الاستثمار من بطاقة ائتمان', { field: 'walletId' });
    if (e.type === 'deposit') await assertWalletCovers(tx, wallet, e.netAmount, 'تمويل من المحفظة');
  }
  const names = new Map((await repo.listAssets(tx, portfolio.id)).map((a) => [a.id, a.name]));
  const history = await repo.listTransactions(tx, portfolio.id);
  const candidates = entries.map((e, i) => ({ ...e, id: Number.MAX_SAFE_INTEGER - entries.length + i }));
  assertNoViolations(replayInvestments([...history, ...candidates], { events: await eventsOf(tx, portfolio.id) }).violations, (id) => names.get(id) ?? `#${id}`);
  const ids: number[] = [];
  for (const e of entries) ids.push((await repo.insertTransactionOnce(tx, e)).id);
  return ids;
}

/** A received dividend, recorded like any dividend transaction (inside the caller's transaction, portfolio locked). */
export function insertDividendTransaction(
  tx: Queryable,
  portfolio: InvestmentPortfolio,
  v: { assetId: number; date: IsoDate; amount: string; fees: string; taxes: string; notes: string | null; requestId: string | null },
  correctsId: number | null = null,
): Promise<{ id: number; created: boolean }> {
  return insertChecked(tx, portfolio, { type: 'dividend', tradeDate: v.date, tradeTime: null, assetId: v.assetId, amount: v.amount, fees: v.fees, taxes: v.taxes, notes: v.notes, requestId: v.requestId ?? undefined }, correctsId);
}

/** A rights subscription: a purchase at the subscription price, checked like any purchase (inside the caller's transaction, portfolio locked). */
export function insertRightsPurchase(
  tx: Queryable,
  portfolio: InvestmentPortfolio,
  v: { assetId: number; date: IsoDate; quantity: string; unitPrice: string; fees: string; taxes: string; notes: string; fundFromNewCapital: boolean; requestId: string | null },
): Promise<{ id: number; created: boolean }> {
  return insertChecked(tx, portfolio, {
    type: 'buy',
    tradeDate: v.date,
    tradeTime: null,
    assetId: v.assetId,
    quantity: v.quantity,
    unitPrice: v.unitPrice,
    fees: v.fees,
    taxes: v.taxes,
    notes: v.notes,
    fundFromNewCapital: v.fundFromNewCapital,
    requestId: v.requestId ?? undefined,
  });
}

export async function recordTransaction(db: Database, portfolioId: number, input: InvestmentTransactionInput, today: IsoDate): Promise<{ id: number; created: boolean }> {
  return db.transaction(async (tx) => {
    // A retried request returns the first result before anything else is checked.
    if (input.requestId) {
      const existing = await repo.findTransactionByRequestId(tx, input.requestId);
      if (existing) {
        if (existing.portfolioId !== portfolioId) throw new FinancialRuleError('DUPLICATE', 'معرّف الطلب مستخدم لعملية أخرى');
        return { id: existing.id, created: false };
      }
    }
    notFuture(input.tradeDate, today, 'tradeDate');
    return insertChecked(tx, await requirePortfolio(tx, portfolioId, true), input);
  });
}

async function requireTransaction(q: Queryable, id: number): Promise<InvestmentTransaction> {
  const t = await repo.getTransaction(q, id);
  if (!t) throw new NotFoundError('العملية غير موجودة');
  return t;
}

/** A cash ↔ cloud transfer moves with its cloud transaction: it is reversed from the cloud, never on its own. */
function refuseCloudTransfer(t: InvestmentTransaction): void {
  if (CLOUD_TRANSFER_TX_TYPES.includes(t.type)) {
    throw new FinancialRuleError('LINKED_RECORD', 'هذه العملية تحويل بين النقدية وسحابة ادخار؛ اعكسها من صفحة السحابة فتُعكس من الطرفين معاً');
  }
}

export async function reverseChecked(tx: Queryable, t: InvestmentTransaction, reason: string): Promise<void> {
  if (t.reversedAt) throw new FinancialRuleError('INVALID_STATE', 'هذه العملية معكوسة بالفعل');
  const history = (await repo.listTransactions(tx, t.portfolioId)).filter((x) => x.id !== t.id);
  const names = new Map((await repo.listAssets(tx, t.portfolioId)).map((a) => [a.id, a.name]));
  try {
    assertNoViolations(replayInvestments(history, { events: await eventsOf(tx, t.portfolioId) }).violations, (id) => names.get(id) ?? `#${id}`);
  } catch (err) {
    if (!(err instanceof FinancialRuleError)) throw err;
    throw new FinancialRuleError(err.code, `لا يمكن عكس «${INVESTMENT_TX_LABELS[t.type]}» لأن عمليات لاحقة تعتمد عليها. ${err.message}`, err.details);
  }
  await repo.reverseTransaction(tx, t.id, reason);
  // A dividend record backed by this transaction is no longer received.
  const dividend = await insightsRepo.dividendForTransaction(tx, t.id);
  if (dividend) await insightsRepo.unmarkDividendReceived(tx, dividend);
  // A rights subscription backed by this purchase is no longer exercised.
  const rights = await actionsRepo.actionForExercise(tx, t.id);
  if (rights) await actionsRepo.clearExercise(tx, rights);
  // A rights sale / exercise recorded with this transaction no longer counts (kept, voided with the reason).
  const movement = await actionsRepo.movementForTransaction(tx, t.id);
  if (movement && !movement.voided) await actionsRepo.voidMovement(tx, movement.id, reason);
  // Shares delivered for a subscription by this purchase are no longer delivered; a completed application is open again.
  const allocation = await subsRepo.allocationForTransaction(tx, t.id);
  if (allocation) await subsRepo.clearDelivery(tx, allocation.id);
  // (Only what changes the held money: a funding deposit / return withdrawal doesn't.)
  const application = allocation?.applicationId ?? (t.subscriptionId && t.type !== 'deposit' && t.type !== 'withdrawal' ? t.subscriptionId : null);
  if (application) await subsRepo.reopenApplication(tx, application);
}

/** Reverse a transaction: kept on record with the reason, ignored by every figure (a linked wallet gets its money back). */
export async function reverseTransaction(db: Database, id: number, reason: string): Promise<number> {
  return db.transaction(async (tx) => {
    const t = await requireTransaction(tx, id);
    await requirePortfolio(tx, t.portfolioId, true);
    refuseCloudTransfer(t);
    await reverseChecked(tx, await requireTransaction(tx, id), reason);
    return t.portfolioId;
  });
}

/** Correct a transaction: reverse it and record the corrected one (pointing at it), atomically. */
export async function correctTransaction(db: Database, id: number, reason: string, input: InvestmentTransactionInput, today: IsoDate): Promise<{ id: number; portfolioId: number; created: boolean }> {
  return db.transaction(async (tx) => {
    const t = await requireTransaction(tx, id);
    if (input.requestId) {
      const existing = await repo.findTransactionByRequestId(tx, input.requestId);
      if (existing) return { id: existing.id, portfolioId: existing.portfolioId, created: false };
    }
    const portfolio = await requirePortfolio(tx, t.portfolioId, true);
    notFuture(input.tradeDate, today, 'tradeDate');
    if (t.reversedAt) throw new FinancialRuleError('INVALID_STATE', 'هذه العملية معكوسة بالفعل');
    refuseCloudTransfer(t);
    if (await insightsRepo.dividendForTransaction(tx, t.id)) {
      throw new FinancialRuleError('LINKED_RECORD', 'هذا التوزيع مرتبط بسجل في قسم التوزيعات؛ ألغِ الاستلام من هناك ثم عدّل السجل');
    }
    if (await actionsRepo.actionForExercise(tx, t.id)) {
      throw new FinancialRuleError('LINKED_RECORD', 'هذا الشراء اكتتاب في حق اكتتاب مسجل؛ ألغِ الاكتتاب من «الإجراءات المؤسسية» ثم سجّله من جديد');
    }
    if (t.subscriptionId || t.type === 'rights_sale' || (await subsRepo.allocationForTransaction(tx, t.id)) || (await actionsRepo.movementForTransaction(tx, t.id))) {
      throw new FinancialRuleError('LINKED_RECORD', 'هذه العملية جزء من اكتتاب أو حقوق اكتتاب؛ ألغها وسجّلها من جديد من قسم «الاكتتابات»');
    }
    await repo.reverseTransaction(tx, t.id, reason);
    // The corrected history as a whole must hold.
    const result = await insertChecked(tx, portfolio, input, t.id);
    return { ...result, portfolioId: t.portfolioId };
  });
}

/** Change a transaction's note only: nothing financial moves, the old note stays in the audit history. */
export async function updateTransactionNotes(db: Database, id: number, notes: string | null): Promise<number> {
  return db.transaction(async (tx) => {
    const t = await requireTransaction(tx, id);
    await requirePortfolio(tx, t.portfolioId, true);
    if (!(await repo.updateTransactionNotes(tx, id, notes))) throw new FinancialRuleError('INVALID_STATE', 'العملية معكوسة؛ لا تُعدَّل');
    return t.portfolioId;
  });
}

/** Classify a stand-alone fee (e.g. as the broker's subscription): only its category changes; the old one stays in the audit history. */
export async function updateFeeCategory(db: Database, id: number, category: InvestmentFeeCategory | null): Promise<number> {
  return db.transaction(async (tx) => {
    const t = await requireTransaction(tx, id);
    await requirePortfolio(tx, t.portfolioId, true);
    if (!(await repo.updateFeeCategory(tx, id, category))) throw new FinancialRuleError('INVALID_STATE', 'نوع الرسوم يُحدَّد لعملية رسوم قائمة فقط (غير معكوسة)');
    return t.portfolioId;
  });
}

/**
 * Link an unassigned dividend to the stock it came from (once). The amount, date and cash stay as recorded; the
 * dividend moves into that stock's dividends and income. The previous row is kept in the audit log.
 */
export async function assignDividendStock(db: Database, id: number, assetId: number): Promise<number> {
  return db.transaction(async (tx) => {
    const t = await requireTransaction(tx, id);
    await requirePortfolio(tx, t.portfolioId, true);
    if (t.type !== 'dividend' || t.assetId !== null) throw new FinancialRuleError('INVALID_STATE', 'هذه ليست توزيعة غير محددة؛ السهم يُحدَّد مرة واحدة فقط');
    const asset = await requireAsset(tx, assetId);
    if (asset.portfolioId !== t.portfolioId) throw new FinancialRuleError('INVALID_REFERENCE', 'السهم المحدد لا يخص هذه المحفظة', { field: 'assetId' });
    if (!(await repo.assignDividendAsset(tx, id, assetId))) throw new FinancialRuleError('INVALID_STATE', 'العملية معكوسة أو مرتبطة بسهم بالفعل');
    return t.portfolioId;
  });
}

// ---------------------------------------------------------------- manual prices and valuations

/**
 * A price's date and time: not in the future, and no clash with the stock's other prices that day.
 * A day has at most one untimed price — its official close (14:30 Cairo), replaced when saved again —
 * and any number of intraday readings at different times before it. An exact duplicate time is refused,
 * and so is a reading at or after 14:30 on a day with a close (or a close beside one), so the close is
 * always the day's last price and the latest price of a day is never ambiguous.
 */
async function checkPriceSlot(tx: Queryable, assetId: number, input: InvestmentPriceInput, today: IsoDate, now: Date, exceptId: number, replaceUntimed: boolean) {
  notFuture(input.priceDate, today, 'priceDate');
  if (input.priceTime !== null && input.priceDate === today && input.priceTime > currentTime(now, { seconds: true })) {
    throw new FinancialRuleError('INVALID_INPUT', 'الوقت لا يمكن أن يكون في المستقبل', { field: 'priceTime' });
  }
  const others = await repo.pricesOnDate(tx, assetId, input.priceDate, exceptId);
  if (input.priceTime === null) {
    const late = others.filter((o) => o.time !== null && o.time >= MARKET_CLOSE_TIME).map((o) => o.time);
    if (late.length) {
      throw new FinancialRuleError('DUPLICATE', `لهذا السهم قراءة مسجلة الساعة ${late.sort().at(-1)} (عند الإغلاق الرسمي 14:30 أو بعده) في هذا التاريخ؛ عدّل وقتها أو احذفها قبل إضافة سعر الإغلاق`, { field: 'priceTime' });
    }
    if (!replaceUntimed && others.some((o) => o.time === null)) throw new FinancialRuleError('DUPLICATE', 'يوجد سعر إغلاق آخر لهذا السهم في نفس التاريخ؛ عدّله هو أو احذفه أولاً', { field: 'priceDate' });
    return;
  }
  if (input.priceTime >= MARKET_CLOSE_TIME && others.some((o) => o.time === null)) {
    throw new FinancialRuleError('DUPLICATE', 'لهذا السهم سعر إغلاق في هذا التاريخ (14:30)؛ القراءات بوقت تكون قبل الإغلاق — أو عدّل سعر الإغلاق نفسه', { field: 'priceTime' });
  }
  if (others.some((o) => o.time === input.priceTime)) {
    throw new FinancialRuleError('DUPLICATE', 'توجد قراءة لهذا السهم في نفس التاريخ والوقت؛ عدّلها هي أو اختر وقتًا آخر', { field: 'priceTime' });
  }
}

export async function setPrice(db: Database, market: MarketData, assetId: number, input: InvestmentPriceInput, today: IsoDate, now: Date = new Date()): Promise<number> {
  return db.transaction(async (tx) => {
    const a = await requireAsset(tx, assetId);
    await requirePortfolio(tx, a.portfolioId, true);
    // A listed stock priced automatically takes no typed price from its first automatic day on.
    assertTypedStockPrice(a.autoPrices, input.priceDate);
    // The same save sent again (its answer was lost): the price is already saved — nothing is written or
    // awarded again. Under the portfolio's lock, so two copies of one request never both write.
    if (input.requestId) {
      const saved = await repo.priceByRequest(tx, input.requestId);
      if (saved && saved.assetId !== assetId) throw new FinancialRuleError('DUPLICATE', 'هذا الطلب سُجّل لسهم آخر');
      if (saved) return a.portfolioId;
    }
    await checkPriceSlot(tx, assetId, input, today, now, 0, true);
    // Price records only: transactions, quantities, cost basis and wallets are untouched.
    const { priceChanged } = await repo.upsertPrice(tx, assetId, input);
    // A stock price that changed earns the day's XP (once a day however many stocks or readings).
    if (priceChanged) await awardWithSave(tx, 'daily_stock_prices');
    // A new current price may meet a price alert of this stock.
    await evaluateAlerts(tx, market, today, [assetId]);
    return a.portfolioId;
  });
}

/** Edit a manual price (value, date, time or note) in place; its stock stays and the previous values stay in the audit history. */
export async function updatePrice(db: Database, market: MarketData, priceId: number, input: InvestmentPriceInput, today: IsoDate, now: Date = new Date()): Promise<number> {
  return db.transaction(async (tx) => {
    const p = await repo.getPrice(tx, priceId);
    if (!p) throw new NotFoundError('السعر غير موجود');
    const a = await requireAsset(tx, p.assetId);
    await requirePortfolio(tx, a.portfolioId, true);
    assertNotAutomatic(p.entryMethod);
    assertTypedStockPrice(a.autoPrices, input.priceDate);
    await checkPriceSlot(tx, p.assetId, input, today, now, priceId, false);
    // Price records only: transactions, quantities, cost basis and wallets are untouched.
    if (await repo.updatePrice(tx, priceId, input)) await awardWithSave(tx, 'daily_stock_prices');
    await evaluateAlerts(tx, market, today, [p.assetId]);
    return a.portfolioId;
  });
}

export async function deletePrice(db: Database, priceId: number): Promise<number> {
  return db.transaction(async (tx) => {
    const p = await repo.getPrice(tx, priceId);
    if (!p) throw new NotFoundError('السعر غير موجود');
    const a = await requireAsset(tx, p.assetId);
    await requirePortfolio(tx, a.portfolioId, true);
    assertNotAutomatic(p.entryMethod);
    await repo.deletePrice(tx, priceId);
    return a.portfolioId;
  });
}

export async function setValuation(db: Database, portfolioId: number, input: InvestmentValuationInput, today: IsoDate): Promise<void> {
  notFuture(input.valuationDate, today, 'valuationDate');
  await db.transaction(async (tx) => {
    const p = await requirePortfolio(tx, portfolioId, true);
    if (p.valuationMode !== 'manual') {
      throw new FinancialRuleError('INVALID_STATE', 'التقييم اليدوي متاح في وضع «تقييم يدوي للمحفظة». قيمة هذه المحفظة تُحسب من الأسهم وأسعارها.');
    }
    await repo.upsertValuation(tx, portfolioId, input);
  });
}

export async function updateValuation(db: Database, id: number, input: InvestmentValuationInput, today: IsoDate): Promise<number> {
  notFuture(input.valuationDate, today, 'valuationDate');
  return db.transaction(async (tx) => {
    const v = await repo.getValuation(tx, id);
    if (!v) throw new NotFoundError('التقييم غير موجود');
    await requirePortfolio(tx, v.portfolioId, true);
    if (await repo.valuationOnDate(tx, v.portfolioId, input.valuationDate, id)) {
      throw new FinancialRuleError('DUPLICATE', 'يوجد تقييم آخر في نفس التاريخ؛ عدّله هو أو احذفه أولاً', { field: 'valuationDate' });
    }
    await repo.updateValuation(tx, id, input);
    return v.portfolioId;
  });
}

export async function deleteValuation(db: Database, id: number): Promise<number> {
  return db.transaction(async (tx) => {
    const v = await repo.getValuation(tx, id);
    if (!v) throw new NotFoundError('التقييم غير موجود');
    await requirePortfolio(tx, v.portfolioId, true);
    await repo.deleteValuation(tx, id);
    return v.portfolioId;
  });
}

export async function history(q: Queryable, table: 'investment_prices' | 'investment_valuations' | 'investment_transactions', id: number) {
  return repo.auditHistory(q, table, id);
}

// ---------------------------------------------------------------- AI assistant (read only)

/** Active portfolios for the assistant's snapshot: the same figures the app shows, with each price's date and source. */
export async function aiSummary(q: Queryable, market: MarketData, today: IsoDate): Promise<FinancialSnapshot['investments']> {
  const out: FinancialSnapshot['investments'] = [];
  for (const p of (await repo.listPortfolios(q)).filter((x) => x.status === 'active').slice(0, 10)) {
    const c = compute(await load(q, market, p), today);
    out.push({
      portfolio: p.name,
      valuationMethod: p.valuationMode,
      value: c.figures.value,
      valuationDate: c.figures.valuationDate,
      netInvested: c.figures.netInvested,
      totalReturn: c.figures.totalReturn,
      returnPercent: c.figures.returnPercent,
      realized: c.figures.realized,
      unrealized: c.figures.unrealized,
      dividends: c.figures.dividends,
      holdings: c.holdings
        .filter((h) => h.open)
        .slice(0, 30)
        .map((h) => ({
          name: h.asset.name,
          symbol: h.asset.symbol,
          quantity: h.quantity,
          averageCost: h.averageCost,
          price: h.price?.price ?? null,
          priceDate: h.price?.date ?? null,
          priceSource: h.price?.source ?? null,
          priceType: h.price?.dataType ?? null,
          stale: h.price?.stale ?? false,
          marketValue: h.marketValue,
          unrealized: h.unrealized,
        })),
    });
  }
  return out;
}

// ---------------------------------------------------------------- symbol search

export async function searchSecurities(q: Queryable, market: MarketData, text: string): Promise<{ results: MarketSecurity[]; market: MarketDataStatus }> {
  const status = await marketStatus(q, market);
  if (text.trim().length < 1) return { results: [], market: status };
  return { results: await repo.searchSecurities(q, text, market.state !== 'active'), market: status };
}

// ---------------------------------------------------------------- price alerts

/** previousClose: the stock's last recorded close on an earlier day than the current price (for daily-move alerts). */
export type CurrentPrice = { point: PricePoint; observedAt: string; stale: boolean; previousClose: string | null };

/** The price that values each stock now (same precedence as the figures), with when it was recorded. */
export async function currentPrices(q: Queryable, market: MarketData, assets: readonly Omit<InvestmentAsset, 'security'>[], today: IsoDate): Promise<Map<number, CurrentPrice | null>> {
  const manual = await repo.listPrices(
    q,
    assets.map((a) => a.id),
  );
  const securityIds = [...new Set(assets.map((a) => a.securityId).filter((id): id is number => id !== null))];
  const quotes = market.state === 'active' ? await repo.quotesFor(q, securityIds) : [];
  const out = new Map<number, CurrentPrice | null>();
  for (const a of assets) {
    const quote = a.priceSource === 'provider' && a.securityId ? quotes.filter((x) => x.securityId === a.securityId).at(-1) : undefined;
    const price = manual.filter((p) => p.assetId === a.id).at(-1);
    const current = quote ? { point: quotePoint({ ...quote, stale: false }), observedAt: quote.retrievedAt } : price ? { point: manualPoint(price), observedAt: price.updatedAt } : null;
    if (!current) {
      out.set(a.id, null);
      continue;
    }
    // The close before the current price's day, from your prices and the provider's (the later one of that day).
    const earlier = [
      ...manual.filter((p) => p.assetId === a.id && p.priceDate < current.point.date).map((p) => ({ date: p.priceDate, price: p.price })),
      ...(a.priceSource === 'provider' && a.securityId ? quotes.filter((x) => x.securityId === a.securityId && x.marketDate < current.point.date).map((x) => ({ date: x.marketDate, price: x.price })) : []),
    ].sort((x, y) => (x.date < y.date ? -1 : x.date > y.date ? 1 : 0));
    out.set(a.id, { ...current, stale: resolvePrice(current.point, today)!.stale, previousClose: earlier.at(-1)?.price ?? null });
  }
  return out;
}

function toAlert(r: repo.AlertRow, current: CurrentPrice | null | undefined): InvestmentAlert {
  const rule: AlertRule = r;
  return {
    id: r.id,
    assetId: r.assetId,
    portfolioId: r.portfolioId,
    portfolioName: r.portfolioName,
    assetName: r.assetName,
    symbol: r.symbol,
    condition: r.condition,
    targetPrice: alertTargetPrice(rule),
    referencePrice: r.referencePrice,
    changePercent: r.changePercent,
    note: r.note,
    enabled: r.enabled,
    status: r.triggeredAt ? 'triggered' : r.enabled ? 'active' : 'disabled',
    createdAt: r.createdAt,
    updatedAt: r.updatedAt,
    armedAt: r.armedAt,
    triggeredAt: r.triggeredAt,
    triggeredPrice: r.triggeredPrice,
    triggeredPriceDate: r.triggeredPriceDate,
    triggeredSource: r.triggeredSource,
    lastCheckedAt: r.lastCheckedAt,
    currentPrice: current ? { price: current.point.price, date: current.point.date, source: current.point.source, stale: current.stale, observedAt: current.observedAt } : null,
    meetsNow: current ? alertConditionMet(rule, current.point.price, current.previousClose) : false,
  };
}

export async function listAlerts(q: Queryable, market: MarketData, today: IsoDate, f: { portfolioId?: number } = {}): Promise<InvestmentAlert[]> {
  const rows = await repo.listAlerts(q, f);
  if (!rows.length) return [];
  const ids = new Set(rows.map((r) => r.assetId));
  const current = await currentPrices(
    q,
    market,
    (await repo.listAssets(q)).filter((a) => ids.has(a.id)),
    today,
  );
  return rows.map((r) => toAlert(r, current.get(r.assetId)));
}

async function requireAlert(q: Queryable, id: number): Promise<repo.AlertRow> {
  const a = await repo.getAlert(q, id);
  if (!a) throw new NotFoundError('التنبيه غير موجود');
  return a;
}

const MAX_ALERTS_PER_STOCK = 20;

export async function createAlert(db: Database, input: InvestmentAlertInput): Promise<number> {
  return db.transaction(async (tx) => {
    const a = await requireAsset(tx, input.assetId);
    const p = await requirePortfolio(tx, a.portfolioId, true);
    if (p.status !== 'active') throw new FinancialRuleError('INVALID_STATE', 'المحفظة الاستثمارية مؤرشفة');
    if ((await repo.countAlerts(tx, a.id)) >= MAX_ALERTS_PER_STOCK) throw new FinancialRuleError('INVALID_STATE', `الحد الأقصى ${MAX_ALERTS_PER_STOCK} تنبيهاً لكل سهم`);
    return repo.insertAlert(tx, a.id, input);
  });
}

/** A changed rule is armed again: only prices recorded from now on can trigger it. */
export async function updateAlert(db: Database, id: number, input: InvestmentAlertUpdate): Promise<void> {
  await db.transaction(async (tx) => {
    await requireAlert(tx, id);
    await repo.updateAlertRule(tx, id, input);
  });
}

export async function setAlertEnabled(db: Database, id: number, enabled: boolean): Promise<void> {
  await db.transaction(async (tx) => {
    await requireAlert(tx, id);
    await repo.setAlertEnabled(tx, id, enabled);
  });
}

export async function deleteAlert(db: Database, id: number): Promise<void> {
  await db.transaction(async (tx) => {
    await requireAlert(tx, id);
    await repo.deleteAlert(tx, id);
  });
}

/** An exact share price (up to 4 decimals, trailing zeros dropped) in EGP. */
const priceText = (p: string) => `${p.includes('.') ? p.replace(/0+$/, '').replace(/\.$/, '') : p} ج.م`;
const sourceText = (p: PricePoint) => (p.source === 'manual' ? 'سعر يدوي أدخلته' : `${QUOTE_DATA_TYPE_LABELS[p.dataType]}${p.provider ? ` من ${p.provider.toUpperCase()}` : ''}`);

/**
 * Check the user's pending alerts (optionally of some stocks) against each
 * stock's current price. An alert fires only on a price that is not stale and
 * was recorded after the alert was armed; it fires once (atomic update), and
 * its notification is created once per arming (dedupe key).
 */
export async function evaluateAlerts(q: Queryable, market: MarketData, today: IsoDate, assetIds?: readonly number[]): Promise<{ checked: number; triggered: number }> {
  const pending = await repo.listAlerts(q, { pendingOnly: true, ...(assetIds ? { assetIds } : {}) });
  // Pending orders past their expiry are expired first: an expired order never alerts.
  await ordersRepo.expireDue(q, today);
  const orders = await ordersRepo.listArmed(q, assetIds);
  if (!pending.length && !orders.length) return { checked: 0, triggered: 0 };
  const ids = new Set([...pending.map((r) => r.assetId), ...orders.map((o) => o.assetId)]);
  const current = await currentPrices(
    q,
    market,
    (await repo.listAssets(q)).filter((a) => ids.has(a.id)),
    today,
  );
  let triggered = 0;
  const quiet: number[] = [];
  for (const al of pending) {
    const c = current.get(al.assetId);
    const fires = c && !c.stale && Date.parse(c.observedAt) > Date.parse(al.armedAt) && alertConditionMet(al, c.point.price, c.previousClose);
    if (!c || !fires || !(await repo.markAlertTriggered(q, al.id, al.armedAt, { price: c.point.price, date: c.point.date, source: c.point.source }))) {
      quiet.push(al.id);
      continue;
    }
    triggered++;
    const target = alertTargetPrice(al);
    const rule =
      al.condition === 'day_move'
        ? `${INVESTMENT_ALERT_LABELS[al.condition]} ${al.changePercent}% (من ${priceText(c.previousClose!)} إلى ${priceText(c.point.price)}: ${dayMovePercent(c.point.price, c.previousClose)}%)`
        : al.condition === 'near_price'
          ? `${INVESTMENT_ALERT_LABELS[al.condition]} ${priceText(target!)} في حدود ${al.changePercent}%`
          : `${INVESTMENT_ALERT_LABELS[al.condition]} ${priceText(target!)}${al.changePercent ? ` (${al.changePercent}% من ${priceText(al.referencePrice!)})` : ''}`;
    await repo.notifyAlert(
      q,
      al.id,
      `تنبيه سعر: ${al.assetName}${al.symbol ? ` (${al.symbol})` : ''}`,
      `سعر «${al.assetName}» ${priceText(c.point.price)} بتاريخ ${c.point.date} (${sourceText(c.point)}). الشرط: ${rule}${al.note ? ` — ${al.note}` : ''}. التنبيهات ليست لحظية؛ تُفحص عند تسجيل سعر جديد.`,
    );
  }
  await repo.touchAlertsChecked(q, quiet);

  // Pending orders: "the price is near your target", once per arming, only on a price recorded after it was armed.
  for (const o of orders) {
    const c = current.get(o.assetId);
    if (!c || c.stale || Date.parse(c.observedAt) <= Date.parse(o.alertArmedAt)) continue;
    if (!pendingOrderNear(o.side, o.targetPrice, c.point.price, o.alertPercent)) continue;
    if (!(await ordersRepo.markAlerted(q, o.id, o.alertArmedAt, c.point.price, c.point.date))) continue;
    triggered++;
    const sideText = o.side === 'buy' ? 'شراء' : 'بيع';
    await ordersRepo.notify(
      q,
      o.id,
      `أمر ${sideText} معلق: ${o.assetName}${o.symbol ? ` (${o.symbol})` : ''} قريب من سعرك`,
      `سعر «${o.assetName}» ${priceText(c.point.price)} بتاريخ ${c.point.date} (${sourceText(c.point)}) — في حدود ${o.alertPercent}% من سعر أمر ${sideText} ${priceText(o.targetPrice)} (${o.quantity} سهم). التطبيق لا ينفذ الأوامر ولا يتصل بالوسيط؛ نفّذ أو عدّل من تطبيق الوسيط ثم حدّث حالة الأمر هنا.`,
    );
  }
  return { checked: pending.length + orders.length, triggered };
}

/**
 * Daily job (after the market-data refresh): check every account's pending
 * alerts against the refreshed provider quotes, each in its own user scope.
 * Without an active provider there is nothing new to check — manual prices
 * are checked the moment they are entered.
 */
export async function evaluateAllAlerts(db: Database, market: MarketData, today: IsoDate, onError?: (userId: number, err: unknown) => void): Promise<{ users: number; checked: number; triggered: number }> {
  const out = { users: 0, checked: 0, triggered: 0 };
  if (market.state !== 'active') return out;
  const { rows } = await db.query<{ user_id: number }>('SELECT DISTINCT user_id FROM investment_alerts WHERE enabled AND triggered_at IS NULL ORDER BY user_id');
  const users = [...new Set([...rows.map((r) => r.user_id), ...(await ordersRepo.usersWithArmedOrders(db))])].sort((a, b) => a - b);
  for (const user_id of users) {
    try {
      const r = await runAsTenant(db, user_id, (t) => evaluateAlerts(t, market, today));
      out.users++;
      out.checked += r.checked;
      out.triggered += r.triggered;
    } catch (err) {
      onError?.(user_id, err);
    }
  }
  return out;
}
