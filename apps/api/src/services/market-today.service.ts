/**
 * The market today (0146): every listed stock of the automatic list (market_securities, provider 'tradingview') with
 * its latest price — the last reading during the session, or the day's close — the close of the trading day before
 * it and the change; and the indices whose values arrive automatically. Platform prices only, read the same for every
 * account; `held` marks the stocks in the account's own active portfolios.
 */
import { FinanceDecimal, type IsoDate, MARKET_BENCHMARKS, type MarketToday, type MarketTodayIndex, type MarketTodayStock } from '@pfm/shared';
import type { Queryable } from '../db/client';
import { AUTO_INDEX_IDS, DATA_DELAY_MINUTES, STOCK_LIST_PROVIDER } from '../market-data/stock-prices';
import { timeText } from '../repositories/investments.repo';

interface LatestRow {
  key: string;
  market_date: IsoDate;
  time: string | null;
  price: string;
  open: string | null;
  high: string | null;
  low: string | null;
  volume: string | null;
  source: string;
  fetched_at: Date;
  previous_close: string | null;
}

/**
 * Per symbol of `kind`: its latest price (a day's close outranks that day's readings) and the latest close of an
 * earlier day. Each a backward index scan of one symbol.
 */
const latestSql = (kind: 'stock' | 'index', symbols: string) => `
  SELECT x.symbol AS key, l.market_date::text AS market_date, ${timeText('l.reading_time')} AS time, l.price::text AS price, l.open::text AS open,
         l.high::text AS high, l.low::text AS low, l.volume::text AS volume, l.source, l.fetched_at, p.price::text AS previous_close
    FROM ${symbols}
    CROSS JOIN LATERAL (
      SELECT * FROM (
        (SELECT c.market_date, c.reading_time, c.price, c.open, c.high, c.low, c.volume, c.source, c.fetched_at FROM stock_quotes c
          WHERE c.kind = '${kind}' AND c.symbol = x.symbol AND c.reading_time IS NULL ORDER BY c.market_date DESC, c.id DESC LIMIT 1)
        UNION ALL
        (SELECT r.market_date, r.reading_time, r.price, NULL, NULL, NULL, NULL, r.source, r.fetched_at FROM stock_quotes r
          WHERE r.kind = '${kind}' AND r.symbol = x.symbol AND r.reading_time IS NOT NULL ORDER BY r.market_date DESC, r.reading_time DESC LIMIT 1)
      ) u ORDER BY u.market_date DESC, coalesce(u.reading_time, '14:30'::time) DESC LIMIT 1
    ) l
    LEFT JOIN LATERAL (
      SELECT c.price FROM stock_quotes c WHERE c.kind = '${kind}' AND c.symbol = x.symbol AND c.reading_time IS NULL AND c.market_date < l.market_date
       ORDER BY c.market_date DESC, c.id DESC LIMIT 1
    ) p ON true`;

/** The change from the previous close: amount (4 decimals) and percent (2 decimals). */
function change(price: string, previous: string | null): { change: string | null; changePercent: string | null } {
  if (previous === null) return { change: null, changePercent: null };
  const p = new FinanceDecimal(previous);
  const diff = new FinanceDecimal(price).minus(p);
  return { change: diff.toFixed(4), changePercent: p.gt(0) ? diff.dividedBy(p).times(100).toDecimalPlaces(2, FinanceDecimal.ROUND_HALF_UP).toFixed(2) : null };
}

export async function marketToday(q: Queryable): Promise<MarketToday> {
  const { rows: has } = await q.query<{ ok: boolean }>(`SELECT to_regclass('stock_quotes') IS NOT NULL AND EXISTS (SELECT 1 FROM information_schema.columns WHERE table_name = 'market_securities' AND column_name = 'industry') AS ok`);
  if (!has[0]?.ok) return { source: null, fetchedAt: null, delayMinutes: DATA_DELAY_MINUTES, stocks: [], indices: [] };
  const [stocks, names, indices, held] = await Promise.all([
    q.query<LatestRow>(latestSql('stock', `(SELECT symbol FROM market_securities WHERE provider = $1 AND active) x`), [STOCK_LIST_PROVIDER]),
    q.query<{ symbol: string; name_ar: string | null; name_en: string | null; sector: string | null; industry: string | null }>(
      'SELECT symbol, name_ar, name_en, sector, industry FROM market_securities WHERE provider = $1 AND active',
      [STOCK_LIST_PROVIDER],
    ),
    q.query<LatestRow>(latestSql('index', `unnest($1::text[]) AS x(symbol)`), [AUTO_INDEX_IDS]),
    // The account's own stocks (row-level security: only its portfolios).
    q.query<{ symbol: string }>(
      `SELECT DISTINCT a.symbol FROM investment_assets a JOIN investment_portfolios p ON p.id = a.portfolio_id WHERE p.status = 'active' AND a.symbol IS NOT NULL`,
    ),
  ]);
  const meta = new Map(names.rows.map((n) => [n.symbol, n]));
  const mine = new Set(held.rows.map((r) => r.symbol));
  const latest = [...stocks.rows, ...indices.rows].sort((a, b) => new Date(b.fetched_at).getTime() - new Date(a.fetched_at).getTime())[0];
  return {
    source: latest?.source ?? null,
    fetchedAt: latest ? new Date(latest.fetched_at).toISOString() : null,
    delayMinutes: DATA_DELAY_MINUTES,
    stocks: stocks.rows
      .map((r): MarketTodayStock => {
        const m = meta.get(r.key);
        return {
          symbol: r.key,
          nameAr: m?.name_ar ?? null,
          nameEn: m?.name_en ?? null,
          sector: m?.sector ?? null,
          industry: m?.industry ?? null,
          price: r.price,
          previousClose: r.previous_close,
          ...change(r.price, r.previous_close),
          open: r.open,
          high: r.high,
          low: r.low,
          volume: r.volume,
          date: r.market_date,
          time: r.time,
          held: mine.has(r.key),
        };
      })
      .sort((a, b) => a.symbol.localeCompare(b.symbol)),
    indices: indices.rows.map(
      (r): MarketTodayIndex => ({
        id: r.key,
        name: MARKET_BENCHMARKS.find((b) => b.id === r.key)?.name ?? r.key,
        price: r.price,
        previousClose: r.previous_close,
        ...change(r.price, r.previous_close),
        date: r.market_date,
        time: r.time,
      }),
    ),
  };
}
