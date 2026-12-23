/**
 * The admin's view of the automatic price sources (0147): every feed's sources in the order the fetches try them,
 * each with its last attempt (recorded by the fetches and by the check here), and where the prices kept now came
 * from. The check tries every source once — backups included, which the fetches only reach when the sources before
 * them fail — and keeps nothing but the attempts.
 */
import { PRICE_FEEDS, type PriceFeed, type PriceFeedStatus, type PriceSourcesOverview } from '@pfm/shared';
import type { Queryable } from '../db/client';
import { FX_SOURCES, fetchJson, type JsonFetcher, lastRates, readSource } from './fx-rates';
import { METAL_SOURCES, WORLD_SOURCES, checkQuotes, completeQuotes, fetchText as fetchPage, lastPure, readWorld, type TextFetcher } from './metal-prices';
import { type SourceAttempt, recordAttempts } from './source-attempts';
import {
  ARABIC_NAMES_BODY,
  type Fetcher,
  SCANNER_URL,
  STOCK_LIST_PROVIDER,
  fetchText as fetchStockText,
  heldSymbols,
  readArabicNames,
  readStockAnalysis,
  readStockAnalysisHistory,
  stockAnalysisHistoryUrl,
  stockAnalysisQuoteUrl,
  tradingViewSource,
} from './stock-prices';

const STOCK_ANALYSIS = { name: 'StockAnalysis', url: 'https://stockanalysis.com/quote/egx/' };
const TRADINGVIEW = { name: tradingViewSource.name, url: SCANNER_URL };

/** Every feed's sources, in the order they are tried. */
export const SOURCE_CATALOG: Record<PriceFeed, readonly { name: string; url: string }[]> = {
  gold: METAL_SOURCES.filter((s) => s.metal === 'gold').map(({ name, url }) => ({ name, url })),
  silver: METAL_SOURCES.filter((s) => s.metal === 'silver').map(({ name, url }) => ({ name, url })),
  world: WORLD_SOURCES,
  stocks: [TRADINGVIEW, STOCK_ANALYSIS],
  indices: [TRADINGVIEW],
  stock_names: [TRADINGVIEW],
  stock_history: [STOCK_ANALYSIS],
  fx: FX_SOURCES.map(({ name, url }) => ({ name, url })),
};

interface CheckRow {
  feed: PriceFeed;
  source: string;
  tried_at: string;
  ok: boolean;
  error: string | null;
  by_check: boolean;
  last_ok_at: string | null;
  last_failed_at: string | null;
  failures_in_row: number;
}

const iso = (v: unknown): string | null => (v === null || v === undefined ? null : new Date(v as string).toISOString());

/** Where the prices kept now came from, and when (null when none is kept). */
async function latest(q: Queryable): Promise<Record<string, { source: string | null; at: string | null }>> {
  const { rows } = await q.query<{ feed: string; source: string | null; at: string | null }>(
    `SELECT 'fx' AS feed, source, fetched_at AS at FROM (SELECT source, fetched_at FROM fx_rates ORDER BY fetched_at DESC LIMIT 1) x
     UNION ALL SELECT 'gold', source, fetched_at FROM (SELECT source, fetched_at FROM metal_prices WHERE metal = 'gold' ORDER BY fetched_at DESC, id DESC LIMIT 1) x
     UNION ALL SELECT 'silver', source, fetched_at FROM (SELECT source, fetched_at FROM metal_prices WHERE metal = 'silver' ORDER BY fetched_at DESC, id DESC LIMIT 1) x
     UNION ALL SELECT 'stocks', source, fetched_at FROM (SELECT source, fetched_at FROM stock_quotes WHERE kind = 'stock' AND NOT backfill ORDER BY id DESC LIMIT 1) x
     UNION ALL SELECT 'indices', source, fetched_at FROM (SELECT source, fetched_at FROM stock_quotes WHERE kind = 'index' ORDER BY id DESC LIMIT 1) x
     UNION ALL SELECT 'stock_names', NULL, max(verified_at) FROM market_securities WHERE provider = $1 AND name_ar IS NOT NULL
     UNION ALL SELECT 'stock_history', NULL, max(history_loaded_at) FROM market_securities WHERE provider = $1`,
    [STOCK_LIST_PROVIDER],
  );
  return Object.fromEntries(rows.map((r) => [r.feed, { source: r.source, at: iso(r.at) }]));
}

/** Stocks with an Arabic name / with their history read, of all listed. */
async function progress(q: Queryable): Promise<{ names: { done: number; total: number }; history: { done: number; total: number } }> {
  const { rows } = await q.query<{ total: number; names: number; history: number }>(
    `SELECT count(*)::int AS total, count(*) FILTER (WHERE name_ar IS NOT NULL)::int AS names, count(*) FILTER (WHERE history_loaded_at IS NOT NULL)::int AS history
       FROM market_securities WHERE provider = $1 AND active`,
    [STOCK_LIST_PROVIDER],
  );
  const r = rows[0] ?? { total: 0, names: 0, history: 0 };
  return { names: { done: r.names, total: r.total }, history: { done: r.history, total: r.total } };
}

export async function priceSourcesOverview(q: Queryable): Promise<PriceSourcesOverview> {
  const { rows } = await q.query<CheckRow>(`SELECT * FROM price_source_checks`);
  const kept = await latest(q);
  const counts = await progress(q);
  const feeds: PriceFeedStatus[] = PRICE_FEEDS.map((feed) => {
    const sources = SOURCE_CATALOG[feed].map((s, i) => {
      const r = rows.find((x) => x.feed === feed && x.source === s.name);
      return {
        source: s.name,
        url: s.url,
        order: i + 1,
        triedAt: iso(r?.tried_at ?? null),
        ok: r ? r.ok : null,
        error: r?.error ?? null,
        byCheck: r?.by_check ?? false,
        lastOkAt: iso(r?.last_ok_at ?? null),
        lastFailedAt: iso(r?.last_failed_at ?? null),
        failuresInRow: r?.failures_in_row ?? 0,
      };
    });
    // Without a kept source (the world price, the names, the history): the last source an automatic fetch used —
    // for the names and the history, their only source once something is kept.
    const used = sources.filter((s) => s.ok && !s.byCheck && s.lastOkAt).sort((a, b) => b.lastOkAt!.localeCompare(a.lastOkAt!))[0];
    const k = kept[feed];
    const inUse = k?.source ?? (k?.at ? (used?.source ?? sources[0]!.source) : feed === 'world' ? (used?.source ?? null) : null);
    const updatedAt = k?.at ?? (feed === 'world' ? (used?.lastOkAt ?? null) : null);
    return { feed, inUse, updatedAt, progress: feed === 'stock_names' ? counts.names : feed === 'stock_history' ? counts.history : null, sources };
  });
  return { feeds };
}

const errorText = (err: unknown) => (err instanceof Error ? err.message.slice(0, 120) : 'failed');

/** The error a check of one source ends with (null: it works). */
async function attempt(fn: () => Promise<string | null>): Promise<string | null> {
  try {
    return await fn();
  } catch (err) {
    return errorText(err);
  }
}

export interface CheckFetchers {
  json?: JsonFetcher;
  page?: TextFetcher;
  stock?: Fetcher;
}

/**
 * Try every source of every feed once (the feeds side by side, each feed's sources side by side) and record the
 * attempts as the admin's check. No price is kept. Returns what was tried.
 */
export async function checkAllSources(q: Queryable, f: CheckFetchers = {}): Promise<{ feed: PriceFeed; source: string; error: string | null }[]> {
  const json = f.json ?? fetchJson;
  const page = f.page ?? fetchPage;
  const stock = f.stock ?? fetchStockText;
  const out: Partial<Record<PriceFeed, SourceAttempt[]>> = {};
  const each = <S extends { name: string }>(sources: readonly S[], check: (s: S) => Promise<string | null>) =>
    Promise.all(sources.map(async (s) => ({ source: s.name, error: await attempt(() => check(s)) })));

  const fx = async () => {
    const last = await lastRates(q);
    out.fx = await each(FX_SOURCES, async (s) => {
      const read = readSource(s, await json(s.url), last);
      return 'error' in read ? read.error : null;
    });
  };

  const metals = async () => {
    let world: { gold: number; silver: number } | null = null;
    out.world = await each(WORLD_SOURCES, async (s) => {
      const read = readWorld(JSON.parse(await page(s.url)));
      if (!read) return 'unexpected answer';
      world ??= read;
      return null;
    });
    for (const metal of ['gold', 'silver'] as const) {
      const last = await lastPure(q, metal);
      out[metal] = await each(
        METAL_SOURCES.filter((s) => s.metal === metal),
        async (s) => {
          const raw = s.read(await page(s.url));
          const quotes = raw && completeQuotes(metal, raw);
          return quotes ? checkQuotes(metal, quotes, world ? world[metal] : null, last) : 'unexpected page';
        },
      );
    }
  };

  const stocks = async () => {
    // A stock someone holds (else the largest bank): the one page StockAnalysis is asked for.
    const sample = (await heldSymbols(q))[0] ?? 'COMI';
    const [tv, sa, names, history] = await Promise.all([
      (async () => {
        try {
          const a = await tradingViewSource.read(stock, []);
          return { stocks: null, indices: a.indicesError ?? null };
        } catch (err) {
          return { stocks: errorText(err), indices: errorText(err) };
        }
      })(),
      attempt(async () => (readStockAnalysis(await stock(stockAnalysisQuoteUrl(sample))) ? null : 'unexpected answer')),
      attempt(async () => ((readArabicNames(await stock(SCANNER_URL, { body: ARABIC_NAMES_BODY })).size ? null : 'no Arabic names'))),
      attempt(async () => (readStockAnalysisHistory(await stock(stockAnalysisHistoryUrl(sample))).length ? null : 'no history')),
    ]);
    out.stocks = [
      { source: TRADINGVIEW.name, error: tv.stocks },
      { source: STOCK_ANALYSIS.name, error: sa },
    ];
    out.indices = [{ source: TRADINGVIEW.name, error: tv.indices }];
    out.stock_names = [{ source: TRADINGVIEW.name, error: names }];
    out.stock_history = [{ source: STOCK_ANALYSIS.name, error: history }];
  };

  await Promise.all([fx(), metals(), stocks()]);
  const tried: { feed: PriceFeed; source: string; error: string | null }[] = [];
  for (const feed of PRICE_FEEDS) {
    const attempts = out[feed] ?? [];
    await recordAttempts(q, feed, attempts, true);
    tried.push(...attempts.map((a) => ({ feed, ...a })));
  }
  return tried;
}
