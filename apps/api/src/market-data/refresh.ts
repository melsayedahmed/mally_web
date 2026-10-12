/**
 * Scheduled market-data refresh (server-side, from the daily job, with the
 * API's own database rights — the app role can only read these tables).
 *
 * - Runs only when a provider is active (configured + license confirmed).
 * - Admin settings (market_settings): the daily job skips the refresh while
 *   auto refresh is off (a manual sync from the admin section still runs),
 *   and the symbol list is re-read every symbols_refresh_days.
 * - Symbol list: securities the provider no longer lists are marked inactive
 *   (kept, so holdings that point at them keep their history). Names an
 *   admin corrected and securities an admin archived stay as the admin left
 *   them; admin-entered ("manual") securities are never touched.
 * - Quotes: only for securities some portfolio values with the provider's
 *   price, in batches. A quote is stored with its market date, provider,
 *   data type and retrieval time. A failure stores nothing — the last valid
 *   quote stays — and is recorded in market_data_runs without any key.
 * - Benchmarks: closes of the configured indices (MARKET_DATA_BENCHMARKS)
 *   from the last stored date (or about 13 months back).
 * - News (separately licensed): headlines for the verified tickers that
 *   portfolios hold, checked and de-duplicated (news.ts); older than 180
 *   days are removed.
 * - Never touches transactions, quantities, cost basis or wallets.
 */
import { addDays, today } from '@pfm/shared';
import type { Database } from '../db/client';
import { normalizeArticles } from './news';
import { MarketDataError, type MarketData } from './provider';

const QUOTE_BATCH = 100;

export interface RefreshOutcome {
  skipped?: 'not_active' | 'paused';
  symbols?: { status: 'ok' | 'failed' | 'fresh'; count?: number; error?: string };
  quotes?: { status: 'ok' | 'partial' | 'failed' | 'none'; stored: number; missing: number; error?: string };
  benchmarks?: { status: 'ok' | 'partial' | 'failed' | 'none'; stored: number; error?: string };
  news?: { status: 'ok' | 'partial' | 'failed' | 'none' | 'not_active'; stored: number; dropped?: number; error?: string };
}

const message = (err: unknown) => (err instanceof MarketDataError ? `${err.kind}: ${err.message}` : 'خطأ غير متوقع أثناء التحديث');

async function logRun(db: Database, provider: string, kind: 'symbols' | 'quotes' | 'benchmarks' | 'news', status: 'ok' | 'partial' | 'failed', startedAt: Date, detail: string | null, counts: Record<string, number>) {
  await db.query('INSERT INTO market_data_runs (provider, kind, status, detail, counts, started_at) VALUES ($1, $2, $3, $4, $5::jsonb, $6)', [
    provider,
    kind,
    status,
    detail?.slice(0, 500) ?? null,
    JSON.stringify(counts),
    startedAt.toISOString(),
  ]);
}

export async function marketSettings(db: Database): Promise<{ autoRefresh: boolean; symbolsRefreshDays: number }> {
  const { rows } = await db.query<{ auto_refresh: boolean; symbols_refresh_days: number }>('SELECT auto_refresh, symbols_refresh_days FROM market_settings');
  return { autoRefresh: rows[0]?.auto_refresh ?? true, symbolsRefreshDays: rows[0]?.symbols_refresh_days ?? 7 };
}

export async function refreshSymbols(db: Database, market: MarketData, force = false): Promise<NonNullable<RefreshOutcome['symbols']>> {
  const provider = market.provider!;
  if (!force) {
    const { rows } = await db.query<{ fresh: boolean }>(
      `SELECT EXISTS (SELECT 1 FROM market_data_runs WHERE provider = $1 AND kind = 'symbols' AND status = 'ok' AND finished_at > now() - make_interval(days => $2)) AS fresh`,
      [provider.id, (await marketSettings(db)).symbolsRefreshDays],
    );
    if (rows[0]!.fresh) return { status: 'fresh' };
  }
  const started = new Date();
  try {
    const list = await provider.listSecurities();
    if (!list.length) throw new MarketDataError('bad_response', 'المزود أعاد قائمة رموز فارغة');
    await db.transaction(async (tx) => {
      for (const s of list) {
        await tx.query(
          `INSERT INTO market_securities (exchange, symbol, name_en, name_ar, isin, currency, provider, active, verified_at)
           VALUES ('EGX', $1, $2, $3, $4, $5, $6, true, now())
           ON CONFLICT (exchange, symbol) DO UPDATE SET
             name_en = CASE WHEN market_securities.admin_edited_at IS NULL THEN EXCLUDED.name_en ELSE market_securities.name_en END,
             name_ar = CASE WHEN market_securities.admin_edited_at IS NULL THEN COALESCE(EXCLUDED.name_ar, market_securities.name_ar) ELSE market_securities.name_ar END,
             isin = EXCLUDED.isin, currency = EXCLUDED.currency, provider = EXCLUDED.provider, active = NOT market_securities.admin_archived, verified_at = now()`,
          [s.symbol, s.nameEn, s.nameAr, s.isin, s.currency, provider.id],
        );
      }
      await tx.query(`UPDATE market_securities SET active = false WHERE provider = $1 AND NOT (symbol = ANY($2::text[]))`, [provider.id, list.map((s) => s.symbol)]);
    });
    await logRun(db, provider.id, 'symbols', 'ok', started, null, { securities: list.length });
    return { status: 'ok', count: list.length };
  } catch (err) {
    await logRun(db, provider.id, 'symbols', 'failed', started, message(err), {});
    return { status: 'failed', error: message(err) };
  }
}

export async function refreshQuotes(db: Database, market: MarketData): Promise<NonNullable<RefreshOutcome['quotes']>> {
  const provider = market.provider!;
  // Only symbols — no user, portfolio or quantity leaves this query.
  const { rows } = await db.query<{ id: number; symbol: string }>(
    `SELECT DISTINCT s.id, s.symbol FROM investment_assets a JOIN market_securities s ON s.id = a.security_id
      WHERE a.price_source = 'provider' AND s.active AND s.provider = $1 ORDER BY s.symbol`,
    [provider.id],
  );
  if (!rows.length) return { status: 'none', stored: 0, missing: 0 };
  const ids = new Map(rows.map((r) => [r.symbol, r.id]));
  const started = new Date();
  let stored = 0;
  let missing = 0;
  const errors: string[] = [];
  for (let i = 0; i < rows.length; i += QUOTE_BATCH) {
    const batch = rows.slice(i, i + QUOTE_BATCH).map((r) => r.symbol);
    try {
      const result = await provider.latestQuotes(batch);
      missing += result.missing.length;
      for (const q of result.quotes) {
        const securityId = ids.get(q.symbol);
        if (!securityId) continue;
        await db.query(
          `INSERT INTO market_quotes (security_id, provider, data_type, price, currency, market_date, market_time, retrieved_at, metadata)
           VALUES ($1, $2, $3, $4, $5, $6, $7, now(), $8::jsonb)
           ON CONFLICT (security_id, provider, market_date) DO UPDATE SET price = EXCLUDED.price, data_type = EXCLUDED.data_type,
             market_time = EXCLUDED.market_time, retrieved_at = now(), metadata = EXCLUDED.metadata`,
          [securityId, provider.id, provider.dataType, q.price, q.currency, q.marketDate, q.marketTime, JSON.stringify(q.metadata)],
        );
        stored++;
      }
    } catch (err) {
      errors.push(message(err));
      missing += batch.length;
    }
  }
  const status = errors.length && !stored ? 'failed' : errors.length || missing ? 'partial' : 'ok';
  const detail = errors[0] ?? (missing ? `${missing} رمز بدون سعر لدى المزود` : null);
  await logRun(db, provider.id, 'quotes', status, started, detail, { requested: rows.length, stored, missing });
  return { status, stored, missing, ...(errors[0] ? { error: errors[0] } : {}) };
}

export async function refreshBenchmarks(db: Database, market: MarketData, asOf = today()): Promise<NonNullable<RefreshOutcome['benchmarks']>> {
  const provider = market.provider!;
  const list = market.benchmarks ?? [];
  if (!list.length || !provider.indexHistory) return { status: 'none', stored: 0 };
  const started = new Date();
  let stored = 0;
  const errors: string[] = [];
  for (const b of list) {
    try {
      const { rows } = await db.query<{ last: string | null }>('SELECT max(market_date)::text AS last FROM market_benchmark_closes WHERE benchmark = $1 AND provider = $2', [b.id, provider.id]);
      const from = rows[0]?.last ? addDays(rows[0].last, -7) : addDays(asOf, -400);
      for (const c of await provider.indexHistory(b.symbol, from, asOf)) {
        if (c.date > asOf) continue;
        await db.query(
          `INSERT INTO market_benchmark_closes (benchmark, provider, data_type, close, market_date, retrieved_at) VALUES ($1, $2, $3, $4, $5, now())
           ON CONFLICT (benchmark, provider, market_date) DO UPDATE SET close = EXCLUDED.close, data_type = EXCLUDED.data_type, retrieved_at = now()`,
          [b.id, provider.id, provider.dataType, c.close, c.date],
        );
        stored++;
      }
    } catch (err) {
      errors.push(message(err));
    }
  }
  const status = errors.length === list.length ? 'failed' : errors.length ? 'partial' : 'ok';
  await logRun(db, provider.id, 'benchmarks', status, started, errors[0] ?? null, { benchmarks: list.length, stored });
  return { status, stored, ...(errors[0] ? { error: errors[0] } : {}) };
}

const NEWS_DAYS = 14;
const NEWS_KEEP_DAYS = 180;

export async function refreshNews(db: Database, market: MarketData, asOf = today()): Promise<NonNullable<RefreshOutcome['news']>> {
  const news = market.news;
  if (!news || news.state !== 'active' || !news.provider) return { status: 'not_active', stored: 0 };
  // Only tickers — no user, portfolio or quantity leaves this query.
  const { rows } = await db.query<{ symbol: string }>(
    'SELECT DISTINCT s.symbol FROM investment_assets a JOIN market_securities s ON s.id = a.security_id WHERE s.active ORDER BY s.symbol',
  );
  if (!rows.length) return { status: 'none', stored: 0 };
  const symbols = rows.map((r) => r.symbol);
  const started = new Date();
  try {
    const { articles, dropped } = normalizeArticles(await news.provider.latest(symbols, addDays(asOf, -NEWS_DAYS)), symbols);
    for (const a of articles) {
      await db.query(
        `INSERT INTO market_news (provider, url, headline, source_name, published_at, symbols, retrieved_at) VALUES ($1, $2, $3, $4, $5, $6::text[], now())
         ON CONFLICT (provider, url) DO UPDATE SET headline = EXCLUDED.headline, source_name = EXCLUDED.source_name, retrieved_at = now(),
           symbols = ARRAY(SELECT DISTINCT x FROM unnest(market_news.symbols || EXCLUDED.symbols) AS x ORDER BY x)`,
        [news.provider.id, a.url, a.headline, a.source, a.publishedAt, a.symbols],
      );
    }
    await db.query(`DELETE FROM market_news WHERE provider = $1 AND published_at < now() - make_interval(days => $2)`, [news.provider.id, NEWS_KEEP_DAYS]);
    const skipped = dropped.missingFields + dropped.unrelated + dropped.duplicates;
    await logRun(db, news.provider.id, 'news', 'ok', started, skipped ? `${dropped.missingFields} بدون بيانات كاملة، ${dropped.duplicates} مكرر` : null, {
      stored: articles.length,
      ...dropped,
    });
    return { status: 'ok', stored: articles.length, dropped: skipped };
  } catch (err) {
    await logRun(db, news.provider.id, 'news', 'failed', started, message(err), {});
    return { status: 'failed', stored: 0, error: message(err) };
  }
}

/**
 * The daily step: symbol list (when old), quotes, benchmark closes, then
 * headlines. Never throws. `manual` = an admin's sync: runs even while auto
 * refresh is paused and re-reads the symbol list.
 */
export async function refreshMarketData(db: Database, market: MarketData, manual = false): Promise<RefreshOutcome> {
  if (market.state !== 'active' || !market.provider) return { skipped: 'not_active' };
  if (!manual && !(await marketSettings(db)).autoRefresh) return { skipped: 'paused' };
  const symbols = await refreshSymbols(db, market, manual);
  const quotes = await refreshQuotes(db, market);
  const benchmarks = await refreshBenchmarks(db, market);
  const news = await refreshNews(db, market);
  return { symbols, quotes, benchmarks, news };
}
