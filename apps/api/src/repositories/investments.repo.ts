/**
 * Investments: SQL only. Every query runs in the signed-in user's Row Level
 * Security scope (another account's rows are simply not found); market
 * tables are shared reference data the app role can only read.
 */
import type {
  InvestmentAlertCondition,
  InvestmentAsset,
  InvestmentFeeCategory,
  InvestmentPortfolio,
  InvestmentPriceRecord,
  InvestmentTransaction,
  InvestmentTxType,
  InvestmentValuation,
  IsoDate,
  MarketQuote,
  MarketSecurity,
  QuoteDataType,
} from '@pfm/shared';
import type { Queryable } from '../db/client';
import { likePattern, mapRow, mapRows } from '../lib/rows';
import { ASSET_AUTO_PRICES_SQL, syncAutoStockPrices } from './stock-auto-prices.repo';

// ---------------------------------------------------------------- portfolios

const PORTFOLIO = 'id, name, description, currency, funding_mode, valuation_mode, status, concentration_limit, concentration_high_limit, sector_limit, settlement_days, performance_min_start, created_at, updated_at';

export async function listPortfolios(q: Queryable): Promise<InvestmentPortfolio[]> {
  const { rows } = await q.query(`SELECT ${PORTFOLIO} FROM investment_portfolios ORDER BY status, created_at, id`);
  return mapRows<InvestmentPortfolio>(rows);
}

/** forUpdate locks the portfolio: every write to it is serialized, so concurrent sales cannot both pass the share check. */
export async function getPortfolio(q: Queryable, id: number, forUpdate = false): Promise<InvestmentPortfolio | null> {
  const { rows } = await q.query(`SELECT ${PORTFOLIO} FROM investment_portfolios WHERE id = $1${forUpdate ? ' FOR UPDATE' : ''}`, [id]);
  return rows[0] ? mapRow<InvestmentPortfolio>(rows[0]) : null;
}

export async function insertPortfolio(q: Queryable, v: { name: string; description: string | null; fundingMode: string; valuationMode: string }): Promise<number> {
  const { rows } = await q.query<{ id: number }>('INSERT INTO investment_portfolios (name, description, funding_mode, valuation_mode) VALUES ($1, $2, $3, $4) RETURNING id', [
    v.name,
    v.description,
    v.fundingMode,
    v.valuationMode,
  ]);
  return rows[0]!.id;
}

export async function updatePortfolio(q: Queryable, id: number, patch: Partial<Record<'name' | 'description' | 'funding_mode' | 'valuation_mode' | 'status' | 'concentration_limit' | 'concentration_high_limit' | 'sector_limit' | 'settlement_days' | 'performance_min_start', string | null>>): Promise<void> {
  const entries = Object.entries(patch).filter(([, v]) => v !== undefined);
  if (!entries.length) return;
  await q.query(`UPDATE investment_portfolios SET ${entries.map(([k], i) => `${k} = $${i + 1}`).join(', ')} WHERE id = $${entries.length + 1}`, [...entries.map(([, v]) => v), id]);
}

export async function deletePortfolio(q: Queryable, id: number): Promise<void> {
  await q.query('DELETE FROM investment_portfolios WHERE id = $1', [id]);
}

// ---------------------------------------------------------------- assets

/** An asset, with whether its prices arrive automatically (stock-auto-prices.repo). */
const ASSET = `a.id, a.portfolio_id, a.name, a.symbol, a.security_id, a.price_source, a.sector, a.asset_type, a.created_at, ${ASSET_AUTO_PRICES_SQL} AS auto_prices`;

export async function listAssets(q: Queryable, portfolioId?: number): Promise<Omit<InvestmentAsset, 'security'>[]> {
  const { rows } = await q.query(`SELECT ${ASSET} FROM investment_assets a ${portfolioId ? 'WHERE a.portfolio_id = $1' : ''} ORDER BY a.name, a.id`, portfolioId ? [portfolioId] : []);
  return mapRows(rows);
}

export async function getAsset(q: Queryable, id: number): Promise<Omit<InvestmentAsset, 'security'> | null> {
  const { rows } = await q.query(`SELECT ${ASSET} FROM investment_assets a WHERE a.id = $1`, [id]);
  return rows[0] ? mapRow(rows[0]) : null;
}

export async function insertAsset(q: Queryable, v: { portfolioId: number; name: string; symbol: string | null; securityId: number | null; priceSource: string; sector: string | null; assetType?: string }): Promise<number> {
  const { rows } = await q.query<{ id: number }>('INSERT INTO investment_assets (portfolio_id, name, symbol, security_id, price_source, sector, asset_type) VALUES ($1, $2, $3, $4, $5, $6, $7) RETURNING id', [
    v.portfolioId,
    v.name,
    v.symbol,
    v.securityId,
    v.priceSource,
    v.sector,
    v.assetType ?? 'stock',
  ]);
  return rows[0]!.id;
}

export async function updateAsset(q: Queryable, id: number, v: { name: string; symbol: string | null; securityId: number | null; priceSource: string; sector: string | null; assetType?: string }): Promise<void> {
  await q.query('UPDATE investment_assets SET name = $1, symbol = $2, security_id = $3, price_source = $4, sector = $5, asset_type = coalesce($7, asset_type) WHERE id = $6', [
    v.name,
    v.symbol,
    v.securityId,
    v.priceSource,
    v.sector,
    id,
    v.assetType ?? null,
  ]);
}

export async function deleteAsset(q: Queryable, id: number): Promise<void> {
  await q.query('DELETE FROM investment_assets WHERE id = $1', [id]);
}

export async function assetHasTransactions(q: Queryable, id: number): Promise<boolean> {
  const { rows } = await q.query<{ used: boolean }>('SELECT EXISTS (SELECT 1 FROM investment_transactions WHERE asset_id = $1) AS used', [id]);
  return rows[0]!.used;
}

// ---------------------------------------------------------------- transactions

const TX = `t.id, t.portfolio_id, t.asset_id, a.name AS asset_name, t.type, t.trade_date, to_char(t.trade_time, 'HH24:MI') AS trade_time,
  t.quantity, t.unit_price, t.gross_amount, t.fees, t.taxes, t.net_amount, t.notes, t.wallet_id, w.name AS wallet_name,
  t.corrects_id, t.reversed_at, t.reversal_reason, t.created_at, t.subscription_id, t.external_reference, t.cloud_transaction_id, t.fee_category`;
const TX_FROM = `investment_transactions t
  LEFT JOIN investment_assets a ON a.id = t.asset_id AND a.user_id = t.user_id
  LEFT JOIN wallets w ON w.id = t.wallet_id AND w.user_id = t.user_id`;

export async function listTransactions(q: Queryable, portfolioId: number): Promise<InvestmentTransaction[]> {
  const { rows } = await q.query(`SELECT ${TX} FROM ${TX_FROM} WHERE t.portfolio_id = $1 ORDER BY t.trade_date DESC, t.id DESC`, [portfolioId]);
  return mapRows<InvestmentTransaction>(rows);
}

export async function listAllTransactions(q: Queryable): Promise<InvestmentTransaction[]> {
  const { rows } = await q.query(`SELECT ${TX} FROM ${TX_FROM} ORDER BY t.trade_date DESC, t.id DESC`);
  return mapRows<InvestmentTransaction>(rows);
}

export async function getTransaction(q: Queryable, id: number): Promise<InvestmentTransaction | null> {
  const { rows } = await q.query(`SELECT ${TX} FROM ${TX_FROM} WHERE t.id = $1`, [id]);
  return rows[0] ? mapRow<InvestmentTransaction>(rows[0]) : null;
}

export interface TransactionValues {
  portfolioId: number;
  assetId: number | null;
  type: InvestmentTxType;
  tradeDate: string;
  tradeTime: string | null;
  quantity: string | null;
  unitPrice: string | null;
  grossAmount: string;
  fees: string;
  taxes: string;
  netAmount: string;
  notes: string | null;
  walletId: number | null;
  requestId: string | null;
  correctsId: number | null;
  /** Subscriptions: the application, and the bank / broker reference. */
  subscriptionId?: number | null;
  externalReference?: string | null;
  /** Savings clouds: the cloud transaction a cash ↔ cloud transfer belongs to. */
  cloudTransactionId?: number | null;
  /** A stand-alone fee: what it was for (null = not classified). */
  feeCategory?: InvestmentFeeCategory | null;
}

/** Insert once per request id: a retried request returns the first record (created = false). */
export async function insertTransactionOnce(q: Queryable, v: TransactionValues): Promise<{ id: number; created: boolean }> {
  const { rows } = await q.query<{ id: number }>(
    `INSERT INTO investment_transactions (portfolio_id, asset_id, type, trade_date, trade_time, quantity, unit_price, gross_amount, fees, taxes, net_amount, notes, wallet_id, request_id, corrects_id, subscription_id, external_reference, cloud_transaction_id, fee_category)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17, $18, $19)
     ON CONFLICT (user_id, request_id) WHERE request_id IS NOT NULL DO NOTHING
     RETURNING id`,
    [v.portfolioId, v.assetId, v.type, v.tradeDate, v.tradeTime, v.quantity, v.unitPrice, v.grossAmount, v.fees, v.taxes, v.netAmount, v.notes, v.walletId, v.requestId, v.correctsId, v.subscriptionId ?? null, v.externalReference ?? null, v.cloudTransactionId ?? null, v.feeCategory ?? null],
  );
  if (rows[0]) return { id: rows[0].id, created: true };
  const found = await q.query<{ id: number }>('SELECT id FROM investment_transactions WHERE request_id = $1', [v.requestId]);
  return { id: found.rows[0]!.id, created: false };
}

/** The ledger entry that moved the cash of a cloud transaction (cash ↔ cloud), if any. */
export async function transactionForCloudTransaction(q: Queryable, cloudTransactionId: number): Promise<number | null> {
  const { rows } = await q.query<{ id: number }>('SELECT id FROM investment_transactions WHERE cloud_transaction_id = $1', [cloudTransactionId]);
  return rows[0]?.id ?? null;
}

export async function findTransactionByRequestId(q: Queryable, requestId: string): Promise<{ id: number; portfolioId: number } | null> {
  const { rows } = await q.query<{ id: number; portfolio_id: number }>('SELECT id, portfolio_id FROM investment_transactions WHERE request_id = $1', [requestId]);
  return rows[0] ? { id: rows[0].id, portfolioId: rows[0].portfolio_id } : null;
}

export async function reverseTransaction(q: Queryable, id: number, reason: string): Promise<void> {
  await q.query('UPDATE investment_transactions SET reversed_at = now(), reversal_reason = $1 WHERE id = $2 AND reversed_at IS NULL', [reason, id]);
}

/** Link an unassigned dividend to its stock: only from empty, on a live dividend (a database trigger enforces the same). */
export async function assignDividendAsset(q: Queryable, id: number, assetId: number): Promise<boolean> {
  const { rows } = await q.query<{ id: number }>(
    `UPDATE investment_transactions SET asset_id = $2 WHERE id = $1 AND type = 'dividend' AND asset_id IS NULL AND reversed_at IS NULL RETURNING id`,
    [id, assetId],
  );
  return rows.length > 0;
}

/** The note only (amounts, dates and links never change in place; see correctTransaction). */
export async function updateTransactionNotes(q: Queryable, id: number, notes: string | null): Promise<boolean> {
  const { rows } = await q.query<{ id: number }>('UPDATE investment_transactions SET notes = $1 WHERE id = $2 AND reversed_at IS NULL RETURNING id', [notes, id]);
  return rows.length > 0;
}

/** Classify a live stand-alone fee (its category only; amounts never change). */
export async function updateFeeCategory(q: Queryable, id: number, category: InvestmentFeeCategory | null): Promise<boolean> {
  const { rows } = await q.query<{ id: number }>("UPDATE investment_transactions SET fee_category = $1 WHERE id = $2 AND type = 'fee' AND reversed_at IS NULL RETURNING id", [category, id]);
  return rows.length > 0;
}

/** Non-reversed transactions of a portfolio that moved money to / from a wallet. */
export async function linkedWallets(q: Queryable, portfolioId?: number): Promise<{ portfolioId: number; id: number; name: string }[]> {
  const { rows } = await q.query<{ portfolio_id: number; id: number; name: string }>(
    `SELECT DISTINCT t.portfolio_id, w.id, w.name FROM investment_transactions t JOIN wallets w ON w.id = t.wallet_id AND w.user_id = t.user_id
      WHERE t.reversed_at IS NULL ${portfolioId ? 'AND t.portfolio_id = $1' : ''} ORDER BY w.name`,
    portfolioId ? [portfolioId] : [],
  );
  return rows.map((r) => ({ portfolioId: r.portfolio_id, id: r.id, name: r.name }));
}

// ---------------------------------------------------------------- manual prices and valuations

/** A reading's time as text: "HH:MM", or "HH:MM:SS" when its seconds are not zero (canonicalReadingTime). */
export const timeText = (col: string) => `CASE WHEN extract(second FROM ${col}) = 0 THEN to_char(${col}, 'HH24:MI') ELSE to_char(${col}, 'HH24:MI:SS') END`;
const PRICE = `id, asset_id, price, price_date, ${timeText('price_time')} AS price_time, note, open, high, low, volume, entry_method, auto_source, created_at, updated_at`;
/**
 * Chronological: by day, then time — a day's untimed price is its official close and sorts at 14:30 Cairo
 * (MARKET_CLOSE_TIME; no reading of a day with a close is at or after it) — then entry order. Days that hold only one
 * kind sort exactly as before the close time was introduced.
 */
const CLOSE_TIME_SQL = "'14:30'::time";
const PRICE_ORDER = `price_date, coalesce(price_time, ${CLOSE_TIME_SQL}), id`;
/** PRICE_ORDER over a UNION of PRICE rows (there price_time is its "HH:MM[:SS]" text, which sorts the same way). */
const UNION_PRICE_ORDER = "asset_id, price_date, coalesce(price_time, '14:30'), id";
/** PRICE_ORDER reversed: the latest price first. */
const PRICE_ORDER_DESC = `price_date DESC, coalesce(price_time, ${CLOSE_TIME_SQL}) DESC, id DESC`;

export async function listPrices(q: Queryable, assetIds: readonly number[]): Promise<InvestmentPriceRecord[]> {
  await syncAutoStockPrices(q);
  if (!assetIds.length) return [];
  const { rows } = await q.query(`SELECT ${PRICE} FROM investment_prices WHERE asset_id = ANY($1::int[]) ORDER BY asset_id, ${PRICE_ORDER}`, [assetIds]);
  return mapRows<InvestmentPriceRecord>(rows);
}

/**
 * Each stock's latest recorded price only — exactly the record `listPrices` would list last for it (the
 * same order, reversed; one row per stock, read from idx_investment_prices_asset_date). For valuation,
 * which uses nothing but the latest price; anything that needs the history uses `listPrices`.
 */
export async function latestPrices(q: Queryable, assetIds: readonly number[]): Promise<InvestmentPriceRecord[]> {
  await syncAutoStockPrices(q);
  if (!assetIds.length) return [];
  const { rows } = await q.query(
    `SELECT p.* FROM unnest($1::int[]) AS a(id)
       CROSS JOIN LATERAL (
         SELECT ${PRICE} FROM investment_prices
          WHERE asset_id = a.id
          ORDER BY ${PRICE_ORDER_DESC}
          LIMIT 1
       ) p
      ORDER BY p.asset_id`,
    [assetIds],
  );
  return mapRows<InvestmentPriceRecord>(rows);
}

/** The days with a recorded price of any of these stocks, on or before `upTo`, newest first (at most `limit`). */
export async function priceDates(q: Queryable, assetIds: readonly number[], upTo: IsoDate, limit: number): Promise<IsoDate[]> {
  await syncAutoStockPrices(q);
  if (!assetIds.length) return [];
  const { rows } = await q.query<{ d: string }>(
    'SELECT DISTINCT price_date::text AS d FROM investment_prices WHERE asset_id = ANY($1::int[]) AND price_date <= $2 ORDER BY 1 DESC LIMIT $3',
    [assetIds, upTo, limit],
  );
  return rows.map((r) => r.d as IsoDate);
}

/**
 * A stock's recent prices: every price from `since` on, plus the last one before it (what any day from
 * `since` on is valued at when it has no price of its own) — in exactly `listPrices`' order. Everything a
 * figure or series from `since` on needs; nothing older.
 */
export async function pricesSince(q: Queryable, assetIds: readonly number[], since: IsoDate): Promise<InvestmentPriceRecord[]> {
  await syncAutoStockPrices(q);
  if (!assetIds.length) return [];
  const { rows } = await q.query(
    `SELECT * FROM (
     SELECT ${PRICE} FROM investment_prices WHERE asset_id = ANY($1::int[]) AND price_date >= $2
     UNION ALL
     SELECT p.* FROM unnest($1::int[]) AS a(id)
       CROSS JOIN LATERAL (
         SELECT ${PRICE} FROM investment_prices
          WHERE asset_id = a.id AND price_date < $2
          ORDER BY ${PRICE_ORDER_DESC}
          LIMIT 1
       ) p
     ) u ORDER BY ${UNION_PRICE_ORDER}`,
    [assetIds, since],
  );
  return mapRows<InvestmentPriceRecord>(rows);
}

/**
 * One stock's whole price history and only the latest price of each other stock — in exactly `listPrices`'
 * order. For a page about that stock: its own history, and the others' valuation (which uses nothing but
 * their latest price — see `latestPrices`).
 */
export async function pricesOfOneStock(q: Queryable, assetIds: readonly number[], assetId: number): Promise<InvestmentPriceRecord[]> {
  await syncAutoStockPrices(q);
  if (!assetIds.length) return [];
  const { rows } = await q.query(
    `SELECT * FROM (
     SELECT ${PRICE} FROM investment_prices WHERE asset_id = $2 AND asset_id = ANY($1::int[])
     UNION ALL
     SELECT p.* FROM unnest($1::int[]) AS a(id)
       CROSS JOIN LATERAL (
         SELECT ${PRICE} FROM investment_prices
          WHERE asset_id = a.id
          ORDER BY ${PRICE_ORDER_DESC}
          LIMIT 1
       ) p
      WHERE a.id <> $2
     ) u ORDER BY ${UNION_PRICE_ORDER}`,
    [assetIds, assetId],
  );
  return mapRows<InvestmentPriceRecord>(rows);
}

/** How many prices a portfolio has recorded (all its stocks). */
export async function priceCount(q: Queryable, portfolioId: number): Promise<number> {
  const { rows } = await q.query<{ n: number }>('SELECT count(*)::int AS n FROM investment_prices WHERE asset_id IN (SELECT id FROM investment_assets WHERE portfolio_id = $1)', [portfolioId]);
  return rows[0]?.n ?? 0;
}

/** One page of a portfolio's recorded prices (optionally one stock's), newest first — as the detail used to list them. */
export async function pricePage(q: Queryable, portfolioId: number, assetId: number | null, limit: number, offset: number): Promise<{ items: InvestmentPriceRecord[]; total: number }> {
  await syncAutoStockPrices(q);
  const where = 'asset_id IN (SELECT id FROM investment_assets WHERE portfolio_id = $1) AND ($2::int IS NULL OR asset_id = $2)';
  const [page, count] = await Promise.all([
    q.query(`SELECT ${PRICE} FROM investment_prices WHERE ${where} ORDER BY ${PRICE_ORDER_DESC} LIMIT $3 OFFSET $4`, [portfolioId, assetId, limit, offset]),
    q.query<{ n: number }>(`SELECT count(*)::int AS n FROM investment_prices WHERE ${where}`, [portfolioId, assetId]),
  ]);
  return { items: mapRows<InvestmentPriceRecord>(page.rows), total: count.rows[0]?.n ?? 0 };
}

export type PriceValues = {
  price: string;
  priceDate: string;
  priceTime: string | null;
  note: string | null;
  open?: string | null;
  high?: string | null;
  low?: string | null;
  volume?: string | null;
  entryMethod?: 'single' | 'bulk' | 'paste' | 'csv';
  /** The app's id for this save (a retry with the same id finds the saved price). */
  requestId?: string | null;
};
type Bar = { open: string | null; high: string | null; low: string | null; volume: string | null };
const barOf = (v: PriceValues): Bar => ({ open: v.open ?? null, high: v.high ?? null, low: v.low ?? null, volume: v.volume ?? null });
const noBar = (b: Bar) => b.open === null && b.high === null && b.low === null && b.volume === null;
/**
 * The bar to store when a day's price is replaced: the new one when given; otherwise the stored one, kept only while
 * it still contains the new close (an entry without open/high/low never wipes them, and never leaves them wrong).
 */
function mergedBar(price: string, incoming: Bar, stored: Bar | null): Bar {
  if (!noBar(incoming) || !stored) return incoming;
  const n = (x: string | null) => (x === null ? null : Number(x));
  const p = Number(price);
  const hi = n(stored.high);
  const lo = n(stored.low);
  const op = n(stored.open);
  const fits = (hi === null || (hi >= p && (op === null || hi >= op))) && (lo === null || (lo <= p && (op === null || lo <= op)));
  return fits ? stored : { open: null, high: null, low: null, volume: stored.volume };
}

/**
 * Save a price. Without a time it is the day's price (new, or replacing that day's untimed price, as before);
 * with a time it is a new reading (the service refuses an exact duplicate first).
 * `priceChanged` = a new price or a different value (a note alone is not).
 */
export async function upsertPrice(q: Queryable, assetId: number, v: PriceValues): Promise<{ id: number; priceChanged: boolean }> {
  const method = v.entryMethod ?? 'single';
  if (v.priceTime !== null) {
    const { rows } = await q.query<{ id: number }>('INSERT INTO investment_prices (asset_id, price, price_date, price_time, note, entry_method, request_id) VALUES ($1, $2, $3, $4, $5, $6, $7) RETURNING id', [
      assetId,
      v.price,
      v.priceDate,
      v.priceTime,
      v.note,
      method,
      v.requestId ?? null,
    ]);
    return { id: rows[0]!.id, priceChanged: true };
  }
  const before = await q.query<{ price: string; open: string | null; high: string | null; low: string | null; volume: string | null }>(
    'SELECT price::text, open::text, high::text, low::text, volume::text FROM investment_prices WHERE asset_id = $1 AND price_date = $2 AND price_time IS NULL',
    [assetId, v.priceDate],
  );
  const old = before.rows[0] ?? null;
  const bar = mergedBar(v.price, barOf(v), old);
  const { rows } = await q.query<{ id: number; changed: boolean }>(
    `INSERT INTO investment_prices (asset_id, price, price_date, note, open, high, low, volume, entry_method, request_id) VALUES ($1, $2, $3, $4, $6, $7, $8, $9, $10, $11)
     ON CONFLICT (asset_id, price_date) WHERE price_time IS NULL DO UPDATE SET price = EXCLUDED.price, note = EXCLUDED.note,
       open = EXCLUDED.open, high = EXCLUDED.high, low = EXCLUDED.low, volume = EXCLUDED.volume, entry_method = EXCLUDED.entry_method,
       stock_quote_id = NULL, auto_source = NULL, request_id = coalesce(EXCLUDED.request_id, investment_prices.request_id)
     RETURNING id, $5::numeric IS NULL OR price <> $5::numeric AS changed`,
    [assetId, v.price, v.priceDate, v.note, old?.price ?? null, bar.open, bar.high, bar.low, bar.volume, method, v.requestId ?? null],
  );
  return { id: rows[0]!.id, priceChanged: rows[0]!.changed };
}

/** The price saved with this request id (the account's own; at most one). */
export async function priceByRequest(q: Queryable, requestId: string): Promise<{ id: number; assetId: number } | null> {
  const { rows } = await q.query<{ id: number; asset_id: number }>('SELECT id, asset_id FROM investment_prices WHERE request_id = $1', [requestId]);
  return rows[0] ? { id: rows[0].id, assetId: rows[0].asset_id } : null;
}

/** Change a manual price record in place (its stock stays); the old values stay in audit_log. */
/** Returns whether the price value changed (a date, time or note edit alone is not a new price). */
export async function updatePrice(q: Queryable, id: number, v: PriceValues): Promise<boolean> {
  const before = await q.query<{ price: string; open: string | null; high: string | null; low: string | null; volume: string | null }>(
    'SELECT price::text, open::text, high::text, low::text, volume::text FROM investment_prices WHERE id = $1',
    [id],
  );
  // A reading with a time carries no bar; a day's price keeps its bar unless a new one is given (or it no longer fits).
  const bar = v.priceTime !== null ? { open: null, high: null, low: null, volume: null } : mergedBar(v.price, barOf(v), before.rows[0] ?? null);
  await q.query("UPDATE investment_prices SET price = $1, price_date = $2, price_time = $3, note = $4, open = $6, high = $7, low = $8, volume = $9, entry_method = CASE WHEN entry_method = 'auto' THEN 'single' ELSE entry_method END, stock_quote_id = NULL, auto_source = NULL WHERE id = $5", [
    v.price,
    v.priceDate,
    v.priceTime,
    v.note,
    id,
    bar.open,
    bar.high,
    bar.low,
    bar.volume,
  ]);
  const after = await q.query<{ changed: boolean }>('SELECT price <> $2::numeric AS changed FROM investment_prices WHERE id = $1', [id, before.rows[0]?.price ?? null]);
  return after.rows[0]?.changed === true;
}

/** The other prices of a stock on a date: their times ("HH:MM[:SS]", or null for an untimed price). */
export async function pricesOnDate(q: Queryable, assetId: number, date: string, exceptId: number): Promise<{ id: number; time: string | null }[]> {
  const { rows } = await q.query<{ id: number; time: string | null }>(
    `SELECT id, ${timeText('price_time')} AS time FROM investment_prices WHERE asset_id = $1 AND price_date = $2 AND id <> $3`,
    [assetId, date, exceptId],
  );
  return rows;
}

export interface StoredPricePoint {
  assetId: number;
  date: string;
  /** "HH:MM[:SS]", or null for the day's close. */
  time: string | null;
  price: string;
  high: string | null;
  low: string | null;
}

/** Every price (closes and readings) of these assets from `from` to `to`, in chronological order. */
export async function pricesBetween(q: Queryable, assetIds: readonly number[], from: string, to: string): Promise<StoredPricePoint[]> {
  await syncAutoStockPrices(q);
  if (!assetIds.length) return [];
  const { rows } = await q.query<{ asset_id: number; price_date: string; time: string | null; price: string; high: string | null; low: string | null }>(
    `SELECT asset_id, price_date, ${timeText('price_time')} AS time, price::text, high::text, low::text
       FROM investment_prices WHERE asset_id = ANY($1::int[]) AND price_date BETWEEN $2 AND $3
      ORDER BY asset_id, ${PRICE_ORDER}`,
    [assetIds, from, to],
  );
  return rows.map((r) => ({ assetId: r.asset_id, date: r.price_date, time: r.time, price: r.price, high: r.high, low: r.low }));
}

/**
 * Save many intraday readings at once (one statement): a new time is inserted, a reading at an existing time of
 * that day replaced (its old value stays in audit_log). Rows must be unique per asset, day and time.
 */
export async function bulkUpsertReadings(q: Queryable, rows: readonly { assetId: number; date: string; time: string; price: string }[], method: 'bulk' | 'paste' | 'csv'): Promise<number> {
  if (!rows.length) return 0;
  const { rows: out } = await q.query<{ id: number }>(
    `INSERT INTO investment_prices AS p (asset_id, price_date, price_time, price, entry_method)
       SELECT a, d, tm, pr, $5 FROM unnest($1::int[], $2::date[], $3::time[], $4::numeric[]) AS x(a, d, tm, pr)
     ON CONFLICT (asset_id, price_date, price_time) WHERE price_time IS NOT NULL DO UPDATE SET price = EXCLUDED.price, entry_method = EXCLUDED.entry_method,
       stock_quote_id = NULL, auto_source = NULL
       WHERE p.price <> EXCLUDED.price
     RETURNING p.id`,
    [rows.map((r) => r.assetId), rows.map((r) => r.date), rows.map((r) => r.time), rows.map((r) => r.price), method],
  );
  return out.length;
}

/**
 * Save many end-of-day prices at once (one statement): a new day is inserted, an existing day's price replaced (its
 * old values stay in audit_log). A row without open/high/low/volume keeps the stored ones while they still contain
 * the new close, as upsertPrice does. Rows must be unique per asset and day.
 */
export async function bulkUpsertPrices(
  q: Queryable,
  rows: readonly { assetId: number; date: string; price: string; open: string | null; high: string | null; low: string | null; volume: string | null }[],
  method: 'bulk' | 'paste' | 'csv',
): Promise<number> {
  if (!rows.length) return 0;
  const col = <K extends keyof (typeof rows)[number]>(k: K) => rows.map((r) => r[k]);
  const { rows: out } = await q.query<{ id: number }>(
    `INSERT INTO investment_prices AS p (asset_id, price_date, price, open, high, low, volume, entry_method)
       SELECT a, d, pr, o, h, l, v, $8 FROM unnest($1::int[], $2::date[], $3::numeric[], $4::numeric[], $5::numeric[], $6::numeric[], $7::numeric[]) AS x(a, d, pr, o, h, l, v)
     ON CONFLICT (asset_id, price_date) WHERE price_time IS NULL DO UPDATE SET
       price = EXCLUDED.price,
       entry_method = EXCLUDED.entry_method,
       stock_quote_id = NULL,
       auto_source = NULL,
       open = CASE WHEN num_nonnulls(EXCLUDED.open, EXCLUDED.high, EXCLUDED.low, EXCLUDED.volume) > 0 THEN EXCLUDED.open
                   WHEN (p.high IS NULL OR (p.high >= EXCLUDED.price AND (p.open IS NULL OR p.high >= p.open))) AND (p.low IS NULL OR (p.low <= EXCLUDED.price AND (p.open IS NULL OR p.low <= p.open))) THEN p.open END,
       high = CASE WHEN num_nonnulls(EXCLUDED.open, EXCLUDED.high, EXCLUDED.low, EXCLUDED.volume) > 0 THEN EXCLUDED.high
                   WHEN (p.high IS NULL OR (p.high >= EXCLUDED.price AND (p.open IS NULL OR p.high >= p.open))) AND (p.low IS NULL OR (p.low <= EXCLUDED.price AND (p.open IS NULL OR p.low <= p.open))) THEN p.high END,
       low = CASE WHEN num_nonnulls(EXCLUDED.open, EXCLUDED.high, EXCLUDED.low, EXCLUDED.volume) > 0 THEN EXCLUDED.low
                  WHEN (p.high IS NULL OR (p.high >= EXCLUDED.price AND (p.open IS NULL OR p.high >= p.open))) AND (p.low IS NULL OR (p.low <= EXCLUDED.price AND (p.open IS NULL OR p.low <= p.open))) THEN p.low END,
       volume = CASE WHEN num_nonnulls(EXCLUDED.open, EXCLUDED.high, EXCLUDED.low, EXCLUDED.volume) > 0 THEN EXCLUDED.volume ELSE p.volume END
     RETURNING p.id`,
    [col('assetId'), col('date'), col('price'), col('open'), col('high'), col('low'), col('volume'), method],
  );
  return out.length;
}

export async function getPrice(q: Queryable, id: number): Promise<InvestmentPriceRecord | null> {
  const { rows } = await q.query(`SELECT ${PRICE} FROM investment_prices WHERE id = $1`, [id]);
  return rows[0] ? mapRow<InvestmentPriceRecord>(rows[0]) : null;
}

export async function deletePrice(q: Queryable, id: number): Promise<void> {
  await q.query('DELETE FROM investment_prices WHERE id = $1', [id]);
}

const VALUATION = 'id, portfolio_id, valuation_date, value, note, created_at, updated_at';

export async function listValuations(q: Queryable, portfolioId?: number): Promise<InvestmentValuation[]> {
  const { rows } = await q.query(`SELECT ${VALUATION} FROM investment_valuations ${portfolioId ? 'WHERE portfolio_id = $1' : ''} ORDER BY valuation_date DESC`, portfolioId ? [portfolioId] : []);
  return mapRows<InvestmentValuation>(rows);
}

export async function upsertValuation(q: Queryable, portfolioId: number, v: { valuationDate: string; value: string; note: string | null }): Promise<number> {
  const { rows } = await q.query<{ id: number }>(
    `INSERT INTO investment_valuations (portfolio_id, valuation_date, value, note) VALUES ($1, $2, $3, $4)
     ON CONFLICT (portfolio_id, valuation_date) DO UPDATE SET value = EXCLUDED.value, note = EXCLUDED.note
     RETURNING id`,
    [portfolioId, v.valuationDate, v.value, v.note],
  );
  return rows[0]!.id;
}

export async function updateValuation(q: Queryable, id: number, v: { valuationDate: string; value: string; note: string | null }): Promise<void> {
  await q.query('UPDATE investment_valuations SET valuation_date = $1, value = $2, note = $3 WHERE id = $4', [v.valuationDate, v.value, v.note, id]);
}

export async function valuationOnDate(q: Queryable, portfolioId: number, date: string, exceptId: number): Promise<number | null> {
  const { rows } = await q.query<{ id: number }>('SELECT id FROM investment_valuations WHERE portfolio_id = $1 AND valuation_date = $2 AND id <> $3', [portfolioId, date, exceptId]);
  return rows[0]?.id ?? null;
}

export async function getValuation(q: Queryable, id: number): Promise<InvestmentValuation | null> {
  const { rows } = await q.query(`SELECT ${VALUATION} FROM investment_valuations WHERE id = $1`, [id]);
  return rows[0] ? mapRow<InvestmentValuation>(rows[0]) : null;
}

export async function deleteValuation(q: Queryable, id: number): Promise<void> {
  await q.query('DELETE FROM investment_valuations WHERE id = $1', [id]);
}

/** Change history of a manual price or valuation (audit_log, this user's rows only). */
export async function auditHistory(q: Queryable, table: 'investment_prices' | 'investment_valuations' | 'investment_transactions', rowId: number): Promise<{ action: string; oldData: unknown; newData: unknown; changedAt: string }[]> {
  const { rows } = await q.query('SELECT action, old_data, new_data, changed_at FROM audit_log WHERE table_name = $1 AND row_id = $2 ORDER BY changed_at DESC, id DESC', [table, rowId]);
  return mapRows(rows);
}

// ---------------------------------------------------------------- market data (read only)

const SECURITY = 'id, exchange, symbol, name_en, name_ar, isin, currency, provider, sector, industry, verified_at';
/** Without a licensed provider: the stocks an admin entered and the automatic list of listed stocks (0146). */
const OWN_LIST = "AND provider IN ('manual', 'tradingview')";

export async function getSecurity(q: Queryable, id: number): Promise<(MarketSecurity & { active: boolean }) | null> {
  const { rows } = await q.query(`SELECT ${SECURITY}, active FROM market_securities WHERE id = $1`, [id]);
  return rows[0] ? mapRow(rows[0]) : null;
}

export async function securitiesByIds(q: Queryable, ids: readonly number[]): Promise<MarketSecurity[]> {
  if (!ids.length) return [];
  const { rows } = await q.query(`SELECT ${SECURITY} FROM market_securities WHERE id = ANY($1::int[])`, [ids]);
  return mapRows<MarketSecurity>(rows);
}

/** Active catalogue securities; `adminOnly` = only those an admin entered (no provider active). */
export async function searchSecurities(q: Queryable, text: string, adminOnly = false, limit = 20): Promise<MarketSecurity[]> {
  const pattern = likePattern(text);
  const { rows } = await q.query(
    `SELECT ${SECURITY} FROM market_securities WHERE active ${adminOnly ? OWN_LIST : ''} AND (symbol ILIKE $1 OR name_en ILIKE $1 OR name_ar ILIKE $1 OR isin ILIKE $1)
      ORDER BY (symbol = upper($2)) DESC, symbol LIMIT $3`,
    [pattern, text.trim(), limit],
  );
  return mapRows<MarketSecurity>(rows);
}

export async function countSecurities(q: Queryable, adminOnly = false): Promise<number> {
  const { rows } = await q.query<{ n: number }>(`SELECT count(*)::int AS n FROM market_securities WHERE active ${adminOnly ? OWN_LIST : ''}`);
  return rows[0]!.n;
}

/** Every stored provider quote for these securities, oldest first. */
export async function quotesFor(q: Queryable, securityIds: readonly number[]): Promise<(Omit<MarketQuote, 'stale'> & { dataType: QuoteDataType })[]> {
  if (!securityIds.length) return [];
  const { rows } = await q.query(
    `SELECT q.security_id, s.symbol, q.price, q.currency, q.market_date, q.market_time, q.retrieved_at, q.provider, q.data_type
       FROM market_quotes q JOIN market_securities s ON s.id = q.security_id
      WHERE q.security_id = ANY($1::int[]) ORDER BY q.security_id, q.market_date`,
    [securityIds],
  );
  return mapRows(rows);
}

/** A security's traded volume per market date, where the provider supplied one (kept in the quote's metadata). */
export async function quoteVolumes(q: Queryable, securityId: number, provider: string): Promise<Map<string, number>> {
  const { rows } = await q.query<{ market_date: string; volume: string }>(
    `SELECT market_date::text AS market_date, metadata->>'volume' AS volume FROM market_quotes
      WHERE security_id = $1 AND provider = $2 AND jsonb_typeof(metadata->'volume') = 'number'`,
    [securityId, provider],
  );
  return new Map(rows.map((r) => [r.market_date, Number(r.volume)]));
}

export async function lastRun(q: Queryable, provider: string): Promise<{ kind: string; status: 'ok' | 'partial' | 'failed'; finishedAt: string; detail: string | null } | null> {
  const { rows } = await q.query('SELECT kind, status, finished_at, detail FROM market_data_runs WHERE provider = $1 ORDER BY finished_at DESC, id DESC LIMIT 1', [provider]);
  return rows[0] ? mapRow(rows[0]) : null;
}

// ---------------------------------------------------------------- price alerts

export interface AlertRow {
  id: number;
  assetId: number;
  portfolioId: number;
  portfolioName: string;
  assetName: string;
  symbol: string | null;
  condition: InvestmentAlertCondition;
  targetPrice: string | null;
  referencePrice: string | null;
  changePercent: string | null;
  note: string | null;
  enabled: boolean;
  armedAt: string;
  triggeredAt: string | null;
  triggeredPrice: string | null;
  triggeredPriceDate: string | null;
  triggeredSource: 'manual' | 'provider' | null;
  lastCheckedAt: string | null;
  createdAt: string;
  updatedAt: string;
}

const ALERT = `al.id, al.asset_id, s.portfolio_id, p.name AS portfolio_name, s.name AS asset_name, s.symbol, al.condition, al.target_price, al.reference_price,
  al.change_percent, al.note, al.enabled, al.armed_at, al.triggered_at, al.triggered_price, al.triggered_price_date, al.triggered_source, al.last_checked_at,
  al.created_at, al.updated_at`;
const ALERT_FROM = `investment_alerts al JOIN investment_assets s ON s.id = al.asset_id JOIN investment_portfolios p ON p.id = s.portfolio_id`;

export async function listAlerts(q: Queryable, f: { portfolioId?: number; assetIds?: readonly number[]; pendingOnly?: boolean } = {}): Promise<AlertRow[]> {
  const where: string[] = [];
  const params: unknown[] = [];
  if (f.portfolioId !== undefined) where.push(`s.portfolio_id = $${params.push(f.portfolioId)}`);
  if (f.assetIds) where.push(`al.asset_id = ANY($${params.push([...f.assetIds])}::int[])`);
  if (f.pendingOnly) where.push('al.enabled AND al.triggered_at IS NULL');
  const { rows } = await q.query(
    `SELECT ${ALERT} FROM ${ALERT_FROM} ${where.length ? `WHERE ${where.join(' AND ')}` : ''}
      ORDER BY (al.triggered_at IS NULL) DESC, al.triggered_at DESC NULLS LAST, al.created_at DESC, al.id DESC`,
    params,
  );
  return mapRows<AlertRow>(rows);
}

export async function getAlert(q: Queryable, id: number): Promise<AlertRow | null> {
  const { rows } = await q.query(`SELECT ${ALERT} FROM ${ALERT_FROM} WHERE al.id = $1`, [id]);
  return rows[0] ? mapRow<AlertRow>(rows[0]) : null;
}

export async function countAlerts(q: Queryable, assetId: number): Promise<number> {
  const { rows } = await q.query<{ n: number }>('SELECT count(*)::int AS n FROM investment_alerts WHERE asset_id = $1', [assetId]);
  return rows[0]!.n;
}

type AlertRule = { condition: string; targetPrice: string | null; referencePrice: string | null; changePercent: string | null; note: string | null };

export async function insertAlert(q: Queryable, assetId: number, v: AlertRule): Promise<number> {
  const { rows } = await q.query<{ id: number }>(
    `INSERT INTO investment_alerts (asset_id, condition, target_price, reference_price, change_percent, note) VALUES ($1, $2, $3, $4, $5, $6) RETURNING id`,
    [assetId, v.condition, v.targetPrice, v.referencePrice, v.changePercent, v.note],
  );
  return rows[0]!.id;
}

const REARM = 'armed_at = clock_timestamp(), triggered_at = NULL, triggered_price = NULL, triggered_price_date = NULL, triggered_source = NULL';

/** A new rule is a new alert: it is armed again (only later prices can trigger it). */
export async function updateAlertRule(q: Queryable, id: number, v: AlertRule): Promise<void> {
  await q.query(
    `UPDATE investment_alerts SET condition = $2, target_price = $3, reference_price = $4, change_percent = $5, note = $6, enabled = true, ${REARM} WHERE id = $1`,
    [id, v.condition, v.targetPrice, v.referencePrice, v.changePercent, v.note],
  );
}

/** Enabling (re)arms the alert; disabling keeps its history. */
export async function setAlertEnabled(q: Queryable, id: number, enabled: boolean): Promise<void> {
  await q.query(`UPDATE investment_alerts SET enabled = $2${enabled ? `, ${REARM}` : ''} WHERE id = $1`, [id, enabled]);
}

export async function deleteAlert(q: Queryable, id: number): Promise<void> {
  await q.query('DELETE FROM investment_alerts WHERE id = $1', [id]);
}

/** Set the trigger once: false when the alert was already triggered, disabled or re-armed meanwhile. */
export async function markAlertTriggered(q: Queryable, id: number, armedAt: string, v: { price: string; date: string; source: 'manual' | 'provider' }): Promise<boolean> {
  const { rows } = await q.query(
    `UPDATE investment_alerts SET triggered_at = clock_timestamp(), triggered_price = $3, triggered_price_date = $4, triggered_source = $5, last_checked_at = clock_timestamp()
      WHERE id = $1 AND date_trunc('milliseconds', armed_at) = $2::timestamptz AND enabled AND triggered_at IS NULL RETURNING id`,
    [id, armedAt, v.price, v.date, v.source],
  );
  return rows.length > 0;
}

export async function touchAlertsChecked(q: Queryable, ids: readonly number[]): Promise<void> {
  if (ids.length) await q.query('UPDATE investment_alerts SET last_checked_at = clock_timestamp() WHERE id = ANY($1::int[])', [[...ids]]);
}

export async function notifyAlert(q: Queryable, id: number, title: string, message: string): Promise<boolean> {
  const { rows } = await q.query<{ created: boolean }>('SELECT notify_investment_alert($1, $2, $3) AS created', [id, title, message]);
  return rows[0]?.created ?? false;
}
