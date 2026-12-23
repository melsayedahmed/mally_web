/**
 * An account's copy of the automatic EGX prices (0145). The internal job keeps the market's readings in stock_quotes;
 * the first time the account needs its prices after a fetch, the new ones are copied to where its prices live:
 * - a held listed stock (in an active portfolio): readings during the session and the day's close into
 *   investment_prices (entry_method 'auto'); a close replaces the price kept for that day (audited), a reading never
 *   replaces one at the same time, and a close is not added beside a reading at or after 14:30;
 * - the indices the sources list: readings into market_index_readings, closes into market_index_manual_closes (with
 *   their history row in market_index_manual_updates).
 * - a past day's close read from a history page (backfill, 0146): added only to a stock the account has no price of
 *   its own for (typed or imported), and only on a day with no price — never beside its own history, which is as
 *   traded while a history page may be adjusted for bonus shares and splits.
 * What was copied is remembered by the reading's id (stock_quote_id), so each reading is copied once per stock.
 * Readings during the session are copied for the last INTRADAY_MAX_DAYS days only (the day replay's reach); closes
 * from the first one on.
 */
import { type AutoPriceInfo, INTRADAY_MAX_DAYS, type IsoDate, addDays, today } from '@pfm/shared';
import type { Queryable } from '../db/client';
import { readMemo } from '../lib/read-memo';
import { AUTO_INDEX_IDS } from '../market-data/stock-prices';

/** Without a new automatic price for this many days, a stock or index is priced by hand again. */
export const AUTO_COVERAGE_DAYS = 7;

/**
 * The automatic-price state of an asset, as a SQL expression over `a` (investment_assets): {source, since, lastAt} of
 * a listed stock or ETF with an automatic price in the last AUTO_COVERAGE_DAYS days, else null.
 */
export const ASSET_AUTO_PRICES_SQL = `(SELECT json_build_object('source', l.source, 'lastAt', l.fetched_at,
     'since', (SELECT f.market_date FROM stock_quotes f WHERE f.kind = 'stock' AND f.symbol = a.symbol AND NOT f.backfill ORDER BY f.id LIMIT 1))
   FROM (SELECT source, fetched_at FROM stock_quotes WHERE kind = 'stock' AND symbol = a.symbol AND NOT backfill ORDER BY id DESC LIMIT 1) l
  WHERE a.asset_type IN ('stock', 'etf') AND l.fetched_at > now() - make_interval(days => ${AUTO_COVERAGE_DAYS}))`;

/** Whether this connection can copy: the table exists (older test databases) and an account is in scope. */
async function ready(q: Queryable): Promise<boolean> {
  const { rows } = await q.query<{ ok: boolean }>(`SELECT to_regclass('stock_quotes') IS NOT NULL AND app_user_id() IS NOT NULL AS ok`);
  return rows[0]?.ok === true;
}

/** Copy the new automatic prices of the account's held stocks; returns the assets that got any (ascending). */
export function syncAutoStockPrices(q: Queryable, day: IsoDate = today()): Promise<number[]> {
  return readMemo('syncAutoStockPrices', async () => {
    if (!(await ready(q))) return [];
    const { rows } = await q.query<{ asset_id: number }>(
      `WITH mine AS (
         SELECT a.id AS asset_id, a.symbol FROM investment_assets a JOIN investment_portfolios p ON p.id = a.portfolio_id
          WHERE p.status = 'active' AND a.symbol IS NOT NULL AND a.asset_type IN ('stock', 'etf')
       ),
       fresh AS (
         SELECT m.asset_id, s.id, s.market_date, s.reading_time, s.price, s.open, s.high, s.low, s.volume, s.source, s.backfill
           FROM mine m
           CROSS JOIN LATERAL (SELECT coalesce(max(ip.stock_quote_id), 0) AS seen FROM investment_prices ip WHERE ip.asset_id = m.asset_id AND ip.stock_quote_id IS NOT NULL) c
           JOIN stock_quotes s ON s.kind = 'stock' AND s.symbol = m.symbol AND s.id > c.seen
          WHERE s.reading_time IS NULL OR s.market_date >= $1::date
       ),
       readings AS (
         INSERT INTO investment_prices (asset_id, price_date, price_time, price, entry_method, stock_quote_id, auto_source)
         SELECT asset_id, market_date, reading_time, price, 'auto', id, source FROM fresh WHERE reading_time IS NOT NULL ORDER BY asset_id, id
         ON CONFLICT (asset_id, price_date, price_time) WHERE price_time IS NOT NULL DO NOTHING
         RETURNING asset_id
       ),
       closes AS (
         INSERT INTO investment_prices (asset_id, price_date, price, open, high, low, volume, entry_method, stock_quote_id, auto_source)
         SELECT DISTINCT ON (f.asset_id, f.market_date) f.asset_id, f.market_date, f.price, f.open, f.high, f.low, f.volume, 'auto', f.id, f.source
           FROM fresh f
          WHERE f.reading_time IS NULL AND NOT f.backfill
            AND NOT EXISTS (SELECT 1 FROM investment_prices r WHERE r.asset_id = f.asset_id AND r.price_date = f.market_date AND r.price_time >= '14:30')
          ORDER BY f.asset_id, f.market_date, f.id DESC
         ON CONFLICT (asset_id, price_date) WHERE price_time IS NULL DO UPDATE SET price = EXCLUDED.price, open = EXCLUDED.open, high = EXCLUDED.high,
           low = EXCLUDED.low, volume = EXCLUDED.volume, entry_method = 'auto', stock_quote_id = EXCLUDED.stock_quote_id, auto_source = EXCLUDED.auto_source
           -- Two reads at once copy the same close: the second one changes nothing (and leaves no audit row).
           WHERE investment_prices.stock_quote_id IS DISTINCT FROM EXCLUDED.stock_quote_id
         RETURNING asset_id
       ),
       history AS (
         INSERT INTO investment_prices (asset_id, price_date, price, open, high, low, volume, entry_method, stock_quote_id, auto_source)
         SELECT DISTINCT ON (f.asset_id, f.market_date) f.asset_id, f.market_date, f.price, f.open, f.high, f.low, f.volume, 'auto', f.id, f.source
           FROM fresh f
          WHERE f.backfill
            AND NOT EXISTS (SELECT 1 FROM investment_prices own WHERE own.asset_id = f.asset_id AND own.entry_method <> 'auto')
            AND NOT EXISTS (SELECT 1 FROM fresh l WHERE l.asset_id = f.asset_id AND l.market_date = f.market_date AND l.reading_time IS NULL AND NOT l.backfill)
          ORDER BY f.asset_id, f.market_date, f.id DESC
         ON CONFLICT (asset_id, price_date) WHERE price_time IS NULL DO NOTHING
         RETURNING asset_id
       )
       SELECT DISTINCT asset_id FROM (SELECT asset_id FROM readings UNION ALL SELECT asset_id FROM closes UNION ALL SELECT asset_id FROM history) x ORDER BY asset_id`,
      [addDays(day, -INTRADAY_MAX_DAYS)],
    );
    return rows.map((r) => r.asset_id);
  });
}

/** Copy the new automatic index values (readings and closes) to the account. */
export function syncAutoIndexValues(q: Queryable, day: IsoDate = today()): Promise<void> {
  return readMemo('syncAutoIndexValues', async () => {
    if (!(await ready(q))) return;
    await q.query(
      `WITH seen AS (
         SELECT i.benchmark, greatest(
           coalesce((SELECT max(c.stock_quote_id) FROM market_index_manual_closes c WHERE c.benchmark = i.benchmark), 0),
           coalesce((SELECT max(r.stock_quote_id) FROM market_index_readings r WHERE r.benchmark = i.benchmark), 0)) AS id
           FROM unnest($1::text[]) AS i(benchmark)
       ),
       fresh AS (
         SELECT s.id, s.symbol, s.market_date, s.reading_time, s.price, s.source
           FROM seen JOIN stock_quotes s ON s.kind = 'index' AND s.symbol = seen.benchmark AND s.id > seen.id
          WHERE s.reading_time IS NULL OR s.market_date >= $2::date
       ),
       readings AS (
         INSERT INTO market_index_readings (benchmark, market_date, reading_time, value, entry_method, stock_quote_id)
         SELECT symbol, market_date, reading_time, price, 'auto', id FROM fresh WHERE reading_time IS NOT NULL ORDER BY id
         ON CONFLICT (user_id, benchmark, market_date, reading_time) DO NOTHING
         RETURNING id
       ),
       closes AS (
         INSERT INTO market_index_manual_closes (benchmark, market_date, close, stock_quote_id, auto_source)
         SELECT DISTINCT ON (symbol, market_date) symbol, market_date, price, id, source FROM fresh WHERE reading_time IS NULL ORDER BY symbol, market_date, id DESC
         ON CONFLICT (user_id, benchmark, market_date) DO UPDATE SET close = EXCLUDED.close, stock_quote_id = EXCLUDED.stock_quote_id, auto_source = EXCLUDED.auto_source
           WHERE market_index_manual_closes.stock_quote_id IS DISTINCT FROM EXCLUDED.stock_quote_id
         RETURNING benchmark, market_date, close, auto_source
       )
       INSERT INTO market_index_manual_updates (benchmark, market_date, action, close, auto_source)
       SELECT benchmark, market_date, 'set', close, auto_source FROM closes`,
      [AUTO_INDEX_IDS, addDays(day, -INTRADAY_MAX_DAYS)],
    );
  });
}

/** The indices whose values arrive automatically now (a value in the last AUTO_COVERAGE_DAYS days), by benchmark id. */
export async function autoIndices(q: Queryable): Promise<Map<string, AutoPriceInfo>> {
  const { rows: has } = await q.query<{ ok: boolean }>(`SELECT to_regclass('stock_quotes') IS NOT NULL AS ok`);
  if (!has[0]?.ok) return new Map();
  const { rows } = await q.query<{ benchmark: string; source: string; last_at: Date; since: string }>(
    `SELECT i.benchmark, l.source, l.fetched_at AS last_at,
            (SELECT f.market_date::text FROM stock_quotes f WHERE f.kind = 'index' AND f.symbol = i.benchmark ORDER BY f.id LIMIT 1) AS since
       FROM unnest($1::text[]) AS i(benchmark)
       CROSS JOIN LATERAL (SELECT source, fetched_at FROM stock_quotes WHERE kind = 'index' AND symbol = i.benchmark ORDER BY id DESC LIMIT 1) l
      WHERE l.fetched_at > now() - make_interval(days => $2)`,
    [AUTO_INDEX_IDS, AUTO_COVERAGE_DAYS],
  );
  return new Map(rows.map((r) => [r.benchmark, { source: r.source, since: r.since as IsoDate, lastAt: new Date(r.last_at).toISOString() }]));
}
