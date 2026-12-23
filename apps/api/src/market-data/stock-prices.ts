/**
 * Automatic EGX prices (0145): during the session the internal job reads public market pages — no key, no account —
 * and keeps the prices of listed stocks and of the main indices in stock_quotes. Sources are tried in order; the
 * first one that answers wins:
 *
 *   1. TradingView's market scanner (scanner.tradingview.com/egypt/scan): every listed stock in one request and the
 *      indices in a second one, about 15 minutes behind the market.
 *   2. stockanalysis.com, one page per stock — only the stocks some portfolio holds, one after the other.
 *
 * What a fetch keeps depends on the trading day the figures belong to and on Cairo's clock (the figures are taken as
 * DATA_DELAY_MINUTES old):
 * - figures of today during the session: a reading at that moment, for the stocks portfolios hold and the indices;
 * - figures of today once the session is over, or of an earlier day (a weekend, a holiday, a stock that hasn't traded
 *   today): that day's close with its open / high / low / volume, for every listed stock. A close already kept with
 *   the same figures is not kept again; different figures are a new row (the latest counts).
 * Funds, rights and anything else the sources don't list keep their prices typed by hand.
 */
import { type IsoDate, MARKET_CLOSE_TIME, MARKET_OPEN_TIME, addDays, currentTime, isValidIsoDate, today } from '@pfm/shared';
import type { Queryable } from '../db/client';
import { recordAttempts } from './source-attempts';

/** The figures of one stock or index for a trading day, as read. */
export interface StockBar {
  /** The trading day the figures belong to. */
  date: IsoDate;
  price: string;
  open: string | null;
  high: string | null;
  low: string | null;
  volume: string | null;
}

export interface StockAnswer {
  /** By ticker. */
  stocks: Map<string, StockBar>;
  /** By the app's benchmark id. */
  indices: Map<string, StockBar>;
  /** The listed stocks themselves (a source that lists the whole market): name and classification, by ticker. */
  listing?: Map<string, Listing>;
  /** Why the indices (a request of their own) couldn't be read, when they couldn't. */
  indicesError?: string | null;
}

/** A listed stock as the source names and classifies it (English; the Arabic name is read separately). */
export interface Listing {
  nameEn: string | null;
  sector: string | null;
  industry: string | null;
}

export type Fetcher = (url: string, init?: { body?: string }) => Promise<string>;

export interface StockSource {
  name: string;
  /** The figures it has (a bulk source returns every listed stock); throws when it can't be read. */
  read(fetcher: Fetcher, held: readonly string[]): Promise<StockAnswer>;
}

/** The market moment of the figures: a fetch at 11:15 shows 11:00. */
export const DATA_DELAY_MINUTES = 15;

/**
 * TradingView's index ticker → the app's benchmark id: the indices its scanner answers for. The others (EGX30 total
 * return, EGX33 Shariah, the sector indices) stay typed by hand.
 */
export const TRADINGVIEW_INDICES: Readonly<Record<string, string>> = {
  EGX30: 'EGX30',
  EGX70EWI: 'EGX70EWI',
  EGX100EWI: 'EGX100EWI',
  EGX30CAPPED: 'EGX30CAPPED',
};
/** The benchmark ids whose values arrive automatically. */
export const AUTO_INDEX_IDS: readonly string[] = Object.values(TRADINGVIEW_INDICES);

const SYMBOL = /^[A-Z0-9.]{1,20}$/;
/** Fewer listed stocks than this in a bulk answer: a broken or partial answer, not the market. */
const MIN_LISTED = 100;
/** Older figures (a stock suspended for over a year) are not kept. */
const MAX_AGE_DAYS = 400;
/** stockanalysis.com: at most this many stocks per fetch, and a pause between two pages. */
const MAX_PAGES = 150;
const PAGE_PAUSE_MS = 300;

// ---------------------------------------------------------------- reading answers

const positive = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) && v > 0 && v < 1e9 ? v : null);
const price4 = (v: number) => v.toFixed(4);

/**
 * One day's figures, checked: a positive price; open / high / low kept only when all three fit around it
 * (low ≤ open, price ≤ high), else none; a whole, non-negative volume.
 */
export function bar(date: unknown, price: unknown, open: unknown, high: unknown, low: unknown, volume: unknown): StockBar | null {
  const p = positive(price);
  if (p === null || typeof date !== 'string' || !isValidIsoDate(date)) return null;
  const [o, h, l] = [positive(open), positive(high), positive(low)];
  const fits = o !== null && h !== null && l !== null && l <= h && l <= o && o <= h && l <= p && p <= h;
  const v = typeof volume === 'number' && Number.isFinite(volume) && volume >= 0 && volume < 1e18 ? volume.toFixed(0) : null;
  return { date: date as IsoDate, price: price4(p), open: fits ? price4(o) : null, high: fits ? price4(h) : null, low: fits ? price4(l) : null, volume: v };
}

/** The figures (the first 8, always read) and the stock's name and classification (read when present). */
const TV_COLUMNS = ['name', 'close', 'open', 'high', 'low', 'volume', 'time', 'currency', 'description', 'sector', 'industry'] as const;
const TV_FIGURES = 8;

const text = (v: unknown, max = 200): string | null => (typeof v === 'string' && v.trim() ? v.trim().slice(0, max) : null);
const ARABIC = /[\u0600-\u06FF]/;

/** The rows of a scanner answer (throws when it isn't one). */
function scannerRows(body: string): unknown[][] {
  const json = JSON.parse(body) as { data?: unknown };
  if (!json || !Array.isArray(json.data)) throw new Error('unexpected answer');
  return (json.data as { d?: unknown }[]).map((r) => r?.d).filter((d): d is unknown[] => Array.isArray(d));
}

/** A scanner answer: one row per ticker, its columns in TV_COLUMNS order; the bar's time is its trading day (00:00 UTC). */
export function readScanner(body: string, kind: 'stock' | 'index'): Map<string, StockBar> {
  const out = new Map<string, StockBar>();
  for (const d of scannerRows(body)) {
    if (d.length < TV_FIGURES) continue;
    const [name, close, open, high, low, volume, time, currency] = d as unknown[];
    if (typeof name !== 'string' || typeof time !== 'number' || !Number.isFinite(time)) continue;
    const ticker = name.trim().toUpperCase();
    if (kind === 'stock' && (!SYMBOL.test(ticker) || currency !== 'EGP')) continue;
    const id = kind === 'index' ? TRADINGVIEW_INDICES[ticker] : ticker;
    if (!id) continue;
    const b = bar(new Date(time * 1000).toISOString().slice(0, 10), close, open, high, low, kind === 'index' ? null : volume);
    if (b) out.set(id, b);
  }
  return out;
}

/** The listed EGP stocks of a scanner answer: English name, sector and industry by ticker. */
export function readListing(body: string): Map<string, Listing> {
  const out = new Map<string, Listing>();
  for (const d of scannerRows(body)) {
    const [name, , , , , , , currency, description, sector, industry] = d;
    const ticker = typeof name === 'string' ? name.trim().toUpperCase() : '';
    if (!SYMBOL.test(ticker) || currency !== 'EGP') continue;
    out.set(ticker, { nameEn: text(description), sector: text(sector, 120), industry: text(industry, 120) });
  }
  return out;
}

/** The Arabic names of a scanner answer asked in Arabic (a name the source has only in English is left out). */
export function readArabicNames(body: string): Map<string, string> {
  const out = new Map<string, string>();
  for (const d of scannerRows(body)) {
    const [name, description] = d;
    const ticker = typeof name === 'string' ? name.trim().toUpperCase() : '';
    const ar = text(description);
    if (SYMBOL.test(ticker) && ar && ARABIC.test(ar)) out.set(ticker, ar);
  }
  return out;
}

/**
 * A stockanalysis.com history page (/quote/egx/SYMBOL/history/__data.json): columns t (day), o, h, l, c, v, each a
 * list of positions in the page's flat value list; about six months of trading days, newest first. Returned oldest
 * first, one bar per day (a day listed twice is left out).
 */
export function readStockAnalysisHistory(body: string): StockBar[] {
  const json = JSON.parse(body) as { nodes?: unknown };
  for (const node of Array.isArray(json?.nodes) ? (json.nodes as { data?: unknown }[]) : []) {
    const data = node?.data;
    if (!Array.isArray(data)) continue;
    const at = (i: unknown): unknown => (typeof i === 'number' && Number.isInteger(i) && i >= 0 && i < data.length ? data[i] : undefined);
    const table = at((data[0] as Record<string, unknown> | undefined)?.data) as Record<string, unknown> | undefined;
    const cols = at(table?.cols);
    const values = at(table?.v);
    if (!Array.isArray(cols) || !Array.isArray(values)) continue;
    const names = cols.map(at);
    const column = (name: string) => {
      const i = names.indexOf(name);
      const list = i >= 0 ? at(values[i]) : undefined;
      return Array.isArray(list) ? list.map(at) : [];
    };
    const [t, o, h, l, c, v] = ['t', 'o', 'h', 'l', 'c', 'v'].map(column);
    const days = new Map<string, StockBar | null>();
    t!.forEach((day, i) => {
      const b = bar(day, c![i], o![i], h![i], l![i], v![i]);
      if (b) days.set(b.date, days.has(b.date) ? null : b);
    });
    return [...days.values()].filter((b): b is StockBar => b !== null).sort((a, b) => a.date.localeCompare(b.date));
  }
  return [];
}

/**
 * A stockanalysis.com quote (its page data, /quote/egx/SYMBOL/__data.json): a flat list where every value is the
 * position of another one. The quote carries the price (p), open (o), high (h), low (l), volume (v) and its trading
 * day (td); only an EGX listing is accepted.
 */
export function readStockAnalysis(body: string): StockBar | null {
  const json = JSON.parse(body) as { nodes?: unknown };
  for (const node of Array.isArray(json?.nodes) ? (json.nodes as { data?: unknown }[]) : []) {
    const data = node?.data;
    if (!Array.isArray(data)) continue;
    const at = (i: unknown): unknown => (typeof i === 'number' && Number.isInteger(i) && i >= 0 && i < data.length ? data[i] : undefined);
    const root = data[0] as Record<string, unknown> | undefined;
    const info = at(root?.info) as Record<string, unknown> | undefined;
    const quote = at(info?.quote) as Record<string, unknown> | undefined;
    if (!info || !quote || typeof quote !== 'object' || at(info.exchange_code) !== 'EGX') continue;
    return bar(at(quote.td), at(quote.p), at(quote.o), at(quote.h), at(quote.l), at(quote.v));
  }
  return null;
}

export const SCANNER_URL = 'https://scanner.tradingview.com/egypt/scan';
/** The scanner's Arabic names of every listed stock (a request of its own). */
export const ARABIC_NAMES_BODY = JSON.stringify({ columns: ['name', 'description'], range: [0, 1000], options: { lang: 'ar' } });
export const stockAnalysisQuoteUrl = (symbol: string) => `https://stockanalysis.com/quote/egx/${encodeURIComponent(symbol)}/__data.json`;
export const stockAnalysisHistoryUrl = (symbol: string) => `https://stockanalysis.com/quote/egx/${encodeURIComponent(symbol)}/history/__data.json`;

export const tradingViewSource: StockSource = {
  name: 'TradingView',
  async read(fetcher) {
    const body = await fetcher(SCANNER_URL, { body: JSON.stringify({ columns: TV_COLUMNS, range: [0, 1000], sort: { sortBy: 'name', sortOrder: 'asc' } }) });
    const stocks = readScanner(body, 'stock');
    if (stocks.size < MIN_LISTED) throw new Error(`only ${stocks.size} stocks listed`);
    // The indices are a second request: without them the stocks still count.
    let indicesError: string | null = null;
    const indices = await fetcher(SCANNER_URL, { body: JSON.stringify({ symbols: { tickers: Object.keys(TRADINGVIEW_INDICES).map((t) => `EGX:${t}`) }, columns: TV_COLUMNS }) })
      .then((body) => readScanner(body, 'index'))
      .catch((err: unknown) => ((indicesError = errorText(err)), new Map<string, StockBar>()));
    const wanted = Object.keys(TRADINGVIEW_INDICES).length;
    if (!indicesError && indices.size < wanted) indicesError = `only ${indices.size} of ${wanted} indices`;
    return { stocks, indices, listing: readListing(body), indicesError };
  },
};

const pause = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

/** stockanalysis.com page by page; a stock it doesn't list (404) is skipped, a source that answers nothing fails. */
export function stockAnalysisSource(pauseMs = PAGE_PAUSE_MS): StockSource {
  return {
    name: 'StockAnalysis',
    async read(fetcher, held) {
      const stocks = new Map<string, StockBar>();
      let failures = 0;
      for (const [i, symbol] of held.slice(0, MAX_PAGES).entries()) {
        if (i > 0 && pauseMs) await pause(pauseMs);
        try {
          const b = readStockAnalysis(await fetcher(stockAnalysisQuoteUrl(symbol)));
          if (b) stocks.set(symbol, b);
        } catch {
          failures++;
        }
      }
      if (!stocks.size && held.length) throw new Error(failures ? 'no page could be read' : 'no stock listed');
      return { stocks, indices: new Map() };
    },
  };
}

export const STOCK_SOURCES: readonly StockSource[] = [tradingViewSource, stockAnalysisSource()];

// ---------------------------------------------------------------- what a fetch keeps

const minutes = (hhmm: string) => Number(hhmm.slice(0, 2)) * 60 + Number(hhmm.slice(3, 5));
const clock = (m: number) => `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`;

/**
 * Where figures of `barDate` go when read on `day` at `now` (Cairo "HH:MM"): a reading at the moment they show
 * (today, during the session), the close of their day (an earlier day, or today after the session), or nothing (a
 * future day, or today before the session really started).
 */
export function slotOf(barDate: IsoDate, day: IsoDate, now: string): { reading: string } | 'close' | null {
  if (barDate > day || barDate < addDays(day, -MAX_AGE_DAYS)) return null;
  if (barDate < day) return 'close';
  const shown = minutes(now) - DATA_DELAY_MINUTES;
  if (shown < minutes(MARKET_OPEN_TIME)) return null;
  return shown < minutes(MARKET_CLOSE_TIME) ? { reading: clock(shown) } : 'close';
}

/** Tickers of listed stocks some active portfolio holds (no user, portfolio or quantity leaves this query). */
export async function heldSymbols(q: Queryable): Promise<string[]> {
  const { rows } = await q.query<{ symbol: string }>(
    `SELECT DISTINCT a.symbol FROM investment_assets a JOIN investment_portfolios p ON p.id = a.portfolio_id
      WHERE p.status = 'active' AND a.symbol IS NOT NULL AND a.asset_type IN ('stock', 'etf') ORDER BY a.symbol`,
  );
  return rows.map((r) => r.symbol);
}

/** A page or feed as text (POST when a body is given), or a thrown error (timeout 20 s, one plain user agent, no cookies). */
export const fetchText: Fetcher = async (url, init) => {
  const res = await fetch(url, {
    method: init?.body ? 'POST' : 'GET',
    body: init?.body,
    headers: {
      accept: 'application/json,text/html;q=0.9,*/*;q=0.8',
      ...(init?.body ? { 'content-type': 'application/json' } : {}),
      'user-agent': 'MallyFinance/1.0 (stock prices; +https://mally-finance.com)',
    },
    signal: AbortSignal.timeout(20_000),
  });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return res.text();
};

const errorText = (err: unknown) => (err instanceof Error ? err.message.slice(0, 120) : 'failed');

export interface StockRefreshResult {
  date: IsoDate;
  /** Cairo time of the fetch. */
  time: string;
  source: string | null;
  tried: { source: string; error: string | null }[];
  /** Stocks and indices in the answer. */
  read: { stocks: number; indices: number };
  /** Rows kept: readings during the session and closes. */
  kept: { readings: number; closes: number };
  /** The list of listed stocks, refreshed once a day from a source that lists the whole market. */
  list?: { stocks: number; added: number; delisted: number; arabicNames: number } | null;
}

interface Row {
  kind: 'stock' | 'index';
  symbol: string;
  bar: StockBar;
}

/** Ask the sources in order and keep the first answer: readings and closes, as slotOf places them. */
export async function refreshStockPrices(q: Queryable, opts: { fetcher?: Fetcher; sources?: readonly StockSource[]; now?: Date } = {}): Promise<StockRefreshResult> {
  const fetcher = opts.fetcher ?? fetchText;
  const now = opts.now ?? new Date();
  const day = today(now);
  const time = currentTime(now);
  const held = await heldSymbols(q);
  const tried: StockRefreshResult['tried'] = [];
  let answer: StockAnswer | null = null;
  let source: string | null = null;
  for (const s of opts.sources ?? STOCK_SOURCES) {
    try {
      const a = await s.read(fetcher, held);
      if (!a.stocks.size && !a.indices.size) {
        tried.push({ source: s.name, error: 'no prices' });
        continue;
      }
      tried.push({ source: s.name, error: null });
      answer = a;
      source = s.name;
      break;
    } catch (err) {
      tried.push({ source: s.name, error: errorText(err) });
    }
  }
  await recordAttempts(q, 'stocks', tried);
  // The indices come only with TradingView: its own answer for them, or why TradingView failed.
  const tv = tried.find((t) => t.source === tradingViewSource.name);
  if (tv) await recordAttempts(q, 'indices', [{ source: tv.source, error: tv.error ?? (source === tv.source ? (answer?.indicesError ?? null) : 'no prices') }]);
  const result: StockRefreshResult = { date: day, time, source, tried, read: { stocks: answer?.stocks.size ?? 0, indices: answer?.indices.size ?? 0 }, kept: { readings: 0, closes: 0 } };
  if (!answer || !source) return result;

  const all: Row[] = [
    ...[...answer.stocks].map(([symbol, b]) => ({ kind: 'stock' as const, symbol, bar: b })),
    ...[...answer.indices].map(([symbol, b]) => ({ kind: 'index' as const, symbol, bar: b })),
  ];
  const readings: (Row & { time: string })[] = [];
  const closes: Row[] = [];
  for (const r of all) {
    const slot = slotOf(r.bar.date, day, time);
    if (slot === 'close') closes.push(r);
    // Every stock's reading: the market page shows the whole market now, and a stock added later has its day replay.
    else if (slot) readings.push({ ...r, time: slot.reading });
  }
  const fetchedAt = now.toISOString();
  if (readings.length) {
    const { rows } = await q.query(
      `INSERT INTO stock_quotes (kind, symbol, market_date, reading_time, price, source, fetched_at)
       SELECT k, s, d, t, p, $6, $7 FROM unnest($1::text[], $2::text[], $3::date[], $4::time[], $5::numeric[]) AS x(k, s, d, t, p)
       ON CONFLICT (kind, symbol, market_date, reading_time) WHERE reading_time IS NOT NULL DO NOTHING
       RETURNING id`,
      [readings.map((r) => r.kind), readings.map((r) => r.symbol), readings.map((r) => r.bar.date), readings.map((r) => r.time), readings.map((r) => r.bar.price), source, fetchedAt],
    );
    result.kept.readings = rows.length;
  }
  if (closes.length) {
    const col = <K extends keyof StockBar>(k: K) => closes.map((r) => r.bar[k]);
    const { rows } = await q.query(
      `INSERT INTO stock_quotes (kind, symbol, market_date, price, open, high, low, volume, source, fetched_at)
       SELECT k, s, d, p, o, h, l, v, $9, $10 FROM unnest($1::text[], $2::text[], $3::date[], $4::numeric[], $5::numeric[], $6::numeric[], $7::numeric[], $8::numeric[]) AS x(k, s, d, p, o, h, l, v)
        WHERE NOT EXISTS (
          SELECT 1 FROM (SELECT c.price, c.open, c.high, c.low, c.volume FROM stock_quotes c
                          WHERE c.kind = x.k AND c.symbol = x.s AND c.market_date = x.d AND c.reading_time IS NULL ORDER BY c.id DESC LIMIT 1) last
           WHERE (last.price, last.open, last.high, last.low, last.volume) IS NOT DISTINCT FROM (x.p, x.o, x.h, x.l, x.v))
       RETURNING id`,
      [closes.map((r) => r.kind), closes.map((r) => r.symbol), col('date'), col('price'), col('open'), col('high'), col('low'), col('volume'), source, fetchedAt],
    );
    result.kept.closes = rows.length;
  }
  if (answer.listing && answer.listing.size >= MIN_LISTED) result.list = await refreshStockList(q, answer.listing, fetcher, day);
  return result;
}

// ---------------------------------------------------------------- the list of listed stocks

/** The provider of the automatic list's rows in market_securities (admin-entered rows are 'manual'). */
export const STOCK_LIST_PROVIDER = 'tradingview';
/** Readings during the session are kept this many days (the day replay's three months, and a margin). */
const READINGS_KEEP_DAYS = 100;

/**
 * Once a day (the first fetch of the day that lists the whole market): every listed stock in market_securities with
 * its English and Arabic names, sector and industry — a new listing is added, one no longer listed is marked inactive
 * (kept, so what points at it keeps its history), a name an admin corrected and a stock an admin archived stay as the
 * admin left them. Old readings are pruned the same time. Returns null when today's list is already kept.
 */
export async function refreshStockList(q: Queryable, listing: Map<string, Listing>, fetcher: Fetcher, day: IsoDate): Promise<StockRefreshResult['list']> {
  const { rows: last } = await q.query<{ fresh: boolean }>(
    `SELECT coalesce(max(verified_at) >= ($1::date::timestamp AT TIME ZONE 'Africa/Cairo'), false) AS fresh FROM market_securities WHERE provider = $2`,
    [day, STOCK_LIST_PROVIDER],
  );
  if (last[0]?.fresh) return null;
  // The Arabic names are a request of their own: without them the English ones still count.
  let arabicError: string | null = null;
  const arabic = await fetcher(SCANNER_URL, { body: ARABIC_NAMES_BODY })
    .then(readArabicNames)
    .catch((err: unknown) => ((arabicError = errorText(err)), new Map<string, string>()));
  await recordAttempts(q, 'stock_names', [{ source: tradingViewSource.name, error: arabicError ?? (arabic.size ? null : 'no Arabic names') }]);
  const symbols = [...listing.keys()];
  const { rows: before } = await q.query<{ n: number }>(`SELECT count(*)::int AS n FROM market_securities WHERE exchange = 'EGX' AND symbol = ANY($1::text[])`, [symbols]);
  await q.query(
    `INSERT INTO market_securities (exchange, symbol, name_en, name_ar, sector, industry, currency, provider, active, verified_at)
     SELECT 'EGX', s, en, ar, sec, ind, 'EGP', $6, true, now() FROM unnest($1::text[], $2::text[], $3::text[], $4::text[], $5::text[]) AS x(s, en, ar, sec, ind)
     ON CONFLICT (exchange, symbol) DO UPDATE SET
       name_en = CASE WHEN market_securities.admin_edited_at IS NULL THEN coalesce(EXCLUDED.name_en, market_securities.name_en) ELSE market_securities.name_en END,
       name_ar = CASE WHEN market_securities.admin_edited_at IS NULL THEN coalesce(EXCLUDED.name_ar, market_securities.name_ar) ELSE market_securities.name_ar END,
       sector = EXCLUDED.sector, industry = EXCLUDED.industry,
       provider = CASE WHEN market_securities.provider = 'manual' THEN 'manual' ELSE EXCLUDED.provider END,
       active = NOT market_securities.admin_archived, verified_at = now()`,
    [
      symbols,
      symbols.map((x) => listing.get(x)!.nameEn),
      symbols.map((x) => arabic.get(x) ?? null),
      symbols.map((x) => listing.get(x)!.sector),
      symbols.map((x) => listing.get(x)!.industry),
      STOCK_LIST_PROVIDER,
    ],
  );
  const { rows: gone } = await q.query(`UPDATE market_securities SET active = false WHERE provider = $1 AND active AND NOT (symbol = ANY($2::text[])) RETURNING id`, [STOCK_LIST_PROVIDER, symbols]);
  await q.query(`DELETE FROM stock_quotes WHERE reading_time IS NOT NULL AND market_date < $1::date`, [addDays(day, -READINGS_KEEP_DAYS)]);
  return { stocks: symbols.length, added: symbols.length - before[0]!.n, delisted: gone.length, arabicNames: arabic.size };
}

// ---------------------------------------------------------------- six months of history

/** Stocks whose history is read per fetch (the fetch at start reads them all), and the pause between two pages. */
export const HISTORY_PER_FETCH = 40;

export interface HistoryResult {
  stocks: number;
  days: number;
  failed: number;
  remaining: number;
}

/**
 * Each listed stock's last six months of daily closes (stockanalysis.com's history page), read once per stock — the
 * stocks portfolios hold first. Only days with no close kept are added, marked as history (backfill): they never
 * replace a close read during its day. A stock the page doesn't list is marked read (nothing to add); one whose page
 * couldn't be fetched is tried again next time.
 */
export async function backfillStockHistory(q: Queryable, opts: { fetcher?: Fetcher; limit?: number; pauseMs?: number; budgetMs?: number } = {}): Promise<HistoryResult> {
  const fetcher = opts.fetcher ?? fetchText;
  // A time budget too (the scheduler waits for the answer): what is left is read by the next fetches.
  const until = Date.now() + (opts.budgetMs ?? 4 * 60_000);
  const { rows } = await q.query<{ id: number; symbol: string }>(
    `SELECT s.id, s.symbol FROM market_securities s
      WHERE s.provider = $1 AND s.active AND s.history_loaded_at IS NULL
      ORDER BY EXISTS (SELECT 1 FROM investment_assets a WHERE a.symbol = s.symbol) DESC, s.symbol
      LIMIT $2`,
    [STOCK_LIST_PROVIDER, opts.limit ?? HISTORY_PER_FETCH],
  );
  const out: HistoryResult = { stocks: 0, days: 0, failed: 0, remaining: 0 };
  let lastError: string | null = null;
  for (const [i, r] of rows.entries()) {
    if (Date.now() > until) break;
    if (i > 0 && (opts.pauseMs ?? PAGE_PAUSE_MS)) await pause(opts.pauseMs ?? PAGE_PAUSE_MS);
    let bars: StockBar[];
    try {
      bars = readStockAnalysisHistory(await fetcher(stockAnalysisHistoryUrl(r.symbol)));
    } catch (err) {
      // Not listed there: nothing to add, never asked again. Down or changed: asked again next time.
      if (errorText(err) === 'HTTP 404') bars = [];
      else {
        out.failed++;
        lastError = errorText(err);
        continue;
      }
    }
    if (bars.length) {
      const col = <K extends keyof StockBar>(k: K) => bars.map((b) => b[k]);
      const { rows: added } = await q.query(
        `INSERT INTO stock_quotes (kind, symbol, market_date, price, open, high, low, volume, source, backfill)
         SELECT 'stock', $1, d, p, o, h, l, v, 'StockAnalysis', true FROM unnest($2::date[], $3::numeric[], $4::numeric[], $5::numeric[], $6::numeric[], $7::numeric[]) AS x(d, p, o, h, l, v)
          WHERE NOT EXISTS (SELECT 1 FROM stock_quotes c WHERE c.kind = 'stock' AND c.symbol = $1 AND c.market_date = x.d AND c.reading_time IS NULL)
         RETURNING id`,
        [r.symbol, col('date'), col('price'), col('open'), col('high'), col('low'), col('volume')],
      );
      out.days += added.length;
    }
    await q.query('UPDATE market_securities SET history_loaded_at = now() WHERE id = $1', [r.id]);
    out.stocks++;
  }
  const { rows: left } = await q.query<{ n: number }>(`SELECT count(*)::int AS n FROM market_securities WHERE provider = $1 AND active AND history_loaded_at IS NULL`, [STOCK_LIST_PROVIDER]);
  out.remaining = left[0]!.n;
  // The source works when some page was read; it failed when every page asked failed.
  if (out.stocks || out.failed) await recordAttempts(q, 'stock_history', [{ source: 'StockAnalysis', error: out.stocks ? null : lastError }]);
  return out;
}
