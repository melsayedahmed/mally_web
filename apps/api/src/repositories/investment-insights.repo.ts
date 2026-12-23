/**
 * Investment insights: SQL only. User tables run in the signed-in user's Row
 * Level Security scope (another account's rows are simply not found); the
 * benchmark and news tables are shared reference data the app role can only
 * read.
 */
import type {
  DividendStatus,
  InvestmentDividendRecord,
  InvestmentJournalEntry,
  InvestmentJournalInput,
  InvestmentScenario,
  InvestmentScenarioInput,
  IsoDate,
  JournalHorizon,
  JournalKind,
  MarketIndexManualClose,
  MarketIndexObservation,
  QuoteDataType,
} from '@pfm/shared';
import type { Queryable } from '../db/client';
import { syncAutoIndexValues } from './stock-auto-prices.repo';
import { mapRow, mapRows } from '../lib/rows';

// ---------------------------------------------------------------- dividends

const DIVIDEND = `d.id, s.portfolio_id, d.asset_id, s.name AS asset_name, s.symbol, d.status, d.per_share, d.quantity, d.gross_amount AS gross, d.fees, d.taxes,
  d.net_amount AS net, d.ex_date, d.record_date, d.payment_date, d.notes, d.transaction_id, d.source, d.source_reference, d.verification,
  d.cancelled_at, d.cancel_reason, d.created_at, d.updated_at`;
const DIVIDEND_FROM = 'investment_dividends d JOIN investment_assets s ON s.id = d.asset_id';

export async function listDividends(q: Queryable, portfolioId: number): Promise<InvestmentDividendRecord[]> {
  const { rows } = await q.query(`SELECT ${DIVIDEND} FROM ${DIVIDEND_FROM} WHERE s.portfolio_id = $1 ORDER BY d.payment_date DESC, d.id DESC`, [portfolioId]);
  return mapRows(rows);
}

export async function getDividend(q: Queryable, id: number): Promise<InvestmentDividendRecord | null> {
  const { rows } = await q.query(`SELECT ${DIVIDEND} FROM ${DIVIDEND_FROM} WHERE d.id = $1`, [id]);
  return rows[0] ? mapRow(rows[0]) : null;
}

export async function findDividendByRequest(q: Queryable, requestId: string): Promise<InvestmentDividendRecord | null> {
  const { rows } = await q.query(`SELECT ${DIVIDEND} FROM ${DIVIDEND_FROM} WHERE d.request_id = $1`, [requestId]);
  return rows[0] ? mapRow(rows[0]) : null;
}

/** Another record of the same dividend (stock, payment date, amount per share). */
export async function findSameDividend(q: Queryable, v: { assetId: number; paymentDate: IsoDate; perShare: string }, exceptId?: number): Promise<number | null> {
  const { rows } = await q.query<{ id: number }>("SELECT id FROM investment_dividends WHERE asset_id = $1 AND payment_date = $2 AND per_share = $3 AND id <> $4 AND status <> 'cancelled'", [
    v.assetId,
    v.paymentDate,
    v.perShare,
    exceptId ?? 0,
  ]);
  return rows[0]?.id ?? null;
}

export async function dividendForTransaction(q: Queryable, transactionId: number): Promise<number | null> {
  const { rows } = await q.query<{ id: number }>('SELECT id FROM investment_dividends WHERE transaction_id = $1', [transactionId]);
  return rows[0]?.id ?? null;
}

/** Dividend transactions already backing a record. */
export async function linkedDividendTransactions(q: Queryable, portfolioId: number): Promise<Set<number>> {
  const { rows } = await q.query<{ transaction_id: number }>(
    'SELECT d.transaction_id FROM investment_dividends d JOIN investment_assets s ON s.id = d.asset_id WHERE s.portfolio_id = $1 AND d.transaction_id IS NOT NULL',
    [portfolioId],
  );
  return new Set(rows.map((r) => r.transaction_id));
}

export interface DividendValues {
  assetId: number;
  status: DividendStatus;
  perShare: string;
  quantity: string;
  gross: string;
  fees: string;
  taxes: string;
  net: string;
  exDate: IsoDate | null;
  recordDate: IsoDate | null;
  paymentDate: IsoDate;
  notes: string | null;
  sourceReference: string | null;
  verification: string;
  transactionId: number | null;
  requestId: string | null;
}

export async function insertDividend(q: Queryable, v: DividendValues): Promise<number> {
  const { rows } = await q.query<{ id: number }>(
    `INSERT INTO investment_dividends (asset_id, status, per_share, quantity, gross_amount, fees, taxes, net_amount, ex_date, payment_date, notes, transaction_id, request_id, record_date, source_reference, verification)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16) RETURNING id`,
    [v.assetId, v.status, v.perShare, v.quantity, v.gross, v.fees, v.taxes, v.net, v.exDate, v.paymentDate, v.notes, v.transactionId, v.requestId, v.recordDate, v.sourceReference, v.verification],
  );
  return rows[0]!.id;
}

export async function updateDividend(q: Queryable, id: number, v: Omit<DividendValues, 'assetId' | 'transactionId' | 'requestId'>): Promise<void> {
  await q.query(
    `UPDATE investment_dividends SET status = $2, per_share = $3, quantity = $4, gross_amount = $5, fees = $6, taxes = $7, net_amount = $8, ex_date = $9, payment_date = $10, notes = $11,
       record_date = $12, source_reference = $13, verification = $14
      WHERE id = $1 AND transaction_id IS NULL AND status <> 'cancelled'`,
    [id, v.status, v.perShare, v.quantity, v.gross, v.fees, v.taxes, v.net, v.exDate, v.paymentDate, v.notes, v.recordDate, v.sourceReference, v.verification],
  );
}

/** A received record's terms, backed by `transactionId` (its corrected dividend transaction, or the same one when only the record changes). */
export async function updateReceivedDividend(q: Queryable, id: number, transactionId: number, v: Omit<DividendValues, 'assetId' | 'transactionId' | 'requestId' | 'status'>): Promise<boolean> {
  const { rows } = await q.query(
    `UPDATE investment_dividends SET transaction_id = $2, per_share = $3, quantity = $4, gross_amount = $5, fees = $6, taxes = $7, net_amount = $8, ex_date = $9, payment_date = $10, notes = $11,
       record_date = $12, source_reference = $13, verification = $14
      WHERE id = $1 AND status = 'received' RETURNING id`,
    [id, transactionId, v.perShare, v.quantity, v.gross, v.fees, v.taxes, v.net, v.exDate, v.paymentDate, v.notes, v.recordDate, v.sourceReference, v.verification],
  );
  return rows.length > 0;
}

export async function updateDividendNotes(q: Queryable, id: number, notes: string | null): Promise<void> {
  await q.query('UPDATE investment_dividends SET notes = $2 WHERE id = $1', [id, notes]);
}

/** Received: backed by its dividend transaction (paid on `paymentDate`). Only from a pending status. */
export async function markDividendReceived(q: Queryable, id: number, transactionId: number, paymentDate: IsoDate): Promise<boolean> {
  const { rows } = await q.query(
    `UPDATE investment_dividends SET status = 'received', transaction_id = $2, payment_date = $3,
       ex_date = CASE WHEN ex_date > $3::date THEN NULL ELSE ex_date END
      WHERE id = $1 AND transaction_id IS NULL RETURNING id`,
    [id, transactionId, paymentDate],
  );
  return rows.length > 0;
}

/** Cancelled: kept for the history, never counted (only a record that is not received). */
export async function cancelDividend(q: Queryable, id: number, reason: string): Promise<boolean> {
  const { rows } = await q.query(
    `UPDATE investment_dividends SET status = 'cancelled', cancelled_at = now(), cancel_reason = $2 WHERE id = $1 AND transaction_id IS NULL AND status <> 'cancelled' RETURNING id`,
    [id, reason],
  );
  return rows.length > 0;
}

/** The receipt was undone (its transaction reversed): back to confirmed. */
export async function unmarkDividendReceived(q: Queryable, id: number): Promise<void> {
  await q.query(`UPDATE investment_dividends SET status = 'confirmed', transaction_id = NULL WHERE id = $1`, [id]);
}

export async function deleteDividend(q: Queryable, id: number): Promise<void> {
  await q.query('DELETE FROM investment_dividends WHERE id = $1 AND transaction_id IS NULL', [id]);
}

// ---------------------------------------------------------------- journal

const JOURNAL = `j.id, j.portfolio_id, j.entry_date, j.kind, j.title, j.asset_id, s.name AS asset_name, s.symbol, j.transaction_id,
  t.type AS tx_type, t.trade_date AS tx_date, t.quantity AS tx_quantity, t.unit_price AS tx_unit_price, t.reversed_at AS tx_reversed_at,
  j.thesis, j.price_target, j.horizon, j.review_date, j.risks, j.assumptions, j.follow_up, j.outcome, j.lessons, j.tags, j.created_at, j.updated_at`;
const JOURNAL_FROM = `investment_journal_entries j LEFT JOIN investment_assets s ON s.id = j.asset_id LEFT JOIN investment_transactions t ON t.id = j.transaction_id`;

type JournalRow = Omit<InvestmentJournalEntry, 'transaction'> & {
  txType: string | null;
  txDate: IsoDate | null;
  txQuantity: string | null;
  txUnitPrice: string | null;
  txReversedAt: string | null;
};
const toJournal = ({ txType, txDate, txQuantity, txUnitPrice, txReversedAt, ...r }: JournalRow): InvestmentJournalEntry => ({
  ...r,
  tags: r.tags ?? [],
  transaction: r.transactionId && txType ? { id: r.transactionId, type: txType, tradeDate: txDate!, quantity: txQuantity, unitPrice: txUnitPrice, reversed: txReversedAt !== null } : null,
});

export async function listJournal(q: Queryable, portfolioId: number): Promise<InvestmentJournalEntry[]> {
  const { rows } = await q.query(`SELECT ${JOURNAL} FROM ${JOURNAL_FROM} WHERE j.portfolio_id = $1 ORDER BY j.entry_date DESC, j.id DESC`, [portfolioId]);
  return mapRows<JournalRow>(rows).map(toJournal);
}

export async function getJournal(q: Queryable, id: number): Promise<InvestmentJournalEntry | null> {
  const { rows } = await q.query(`SELECT ${JOURNAL} FROM ${JOURNAL_FROM} WHERE j.id = $1`, [id]);
  return rows[0] ? toJournal(mapRow<JournalRow>(rows[0])) : null;
}

const journalParams = (v: InvestmentJournalInput) => [
  v.entryDate,
  v.kind,
  v.title,
  v.assetId,
  v.transactionId,
  v.thesis,
  v.priceTarget,
  v.horizon,
  v.reviewDate,
  v.risks,
  v.assumptions,
  v.followUp,
  v.outcome,
  v.lessons,
  v.tags,
];

export async function insertJournal(q: Queryable, portfolioId: number, v: InvestmentJournalInput): Promise<number> {
  const { rows } = await q.query<{ id: number }>(
    `INSERT INTO investment_journal_entries (entry_date, kind, title, asset_id, transaction_id, thesis, price_target, horizon, review_date, risks, assumptions, follow_up, outcome, lessons, tags, portfolio_id)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15::text[], $16) RETURNING id`,
    [...journalParams(v), portfolioId],
  );
  return rows[0]!.id;
}

export async function updateJournal(q: Queryable, id: number, v: InvestmentJournalInput): Promise<void> {
  await q.query(
    `UPDATE investment_journal_entries SET entry_date = $1, kind = $2, title = $3, asset_id = $4, transaction_id = $5, thesis = $6, price_target = $7, horizon = $8,
       review_date = $9, risks = $10, assumptions = $11, follow_up = $12, outcome = $13, lessons = $14, tags = $15::text[] WHERE id = $16`,
    [...journalParams(v), id],
  );
}

export async function deleteJournal(q: Queryable, id: number): Promise<void> {
  await q.query('DELETE FROM investment_journal_entries WHERE id = $1', [id]);
}

export async function assetHasJournal(q: Queryable, assetId: number): Promise<boolean> {
  const { rows } = await q.query('SELECT 1 FROM investment_journal_entries WHERE asset_id = $1 LIMIT 1', [assetId]);
  return rows.length > 0;
}

export type { JournalHorizon, JournalKind };

// ---------------------------------------------------------------- scenarios

const SCENARIO = 'id, portfolio_id, name, global_percent, items, created_at, updated_at';

export async function listScenarios(q: Queryable, portfolioId: number): Promise<InvestmentScenario[]> {
  const { rows } = await q.query(`SELECT ${SCENARIO} FROM investment_scenarios WHERE portfolio_id = $1 ORDER BY created_at, id`, [portfolioId]);
  return mapRows(rows);
}

export async function getScenario(q: Queryable, id: number): Promise<InvestmentScenario | null> {
  const { rows } = await q.query(`SELECT ${SCENARIO} FROM investment_scenarios WHERE id = $1`, [id]);
  return rows[0] ? mapRow(rows[0]) : null;
}

export async function scenarioNameTaken(q: Queryable, portfolioId: number, name: string, exceptId?: number): Promise<boolean> {
  const { rows } = await q.query('SELECT 1 FROM investment_scenarios WHERE portfolio_id = $1 AND lower(name) = lower($2) AND id <> $3', [portfolioId, name, exceptId ?? 0]);
  return rows.length > 0;
}

export async function countScenarios(q: Queryable, portfolioId: number): Promise<number> {
  const { rows } = await q.query<{ n: number }>('SELECT count(*)::int AS n FROM investment_scenarios WHERE portfolio_id = $1', [portfolioId]);
  return rows[0]!.n;
}

export async function insertScenario(q: Queryable, portfolioId: number, v: InvestmentScenarioInput): Promise<number> {
  const { rows } = await q.query<{ id: number }>('INSERT INTO investment_scenarios (portfolio_id, name, global_percent, items) VALUES ($1, $2, $3, $4::jsonb) RETURNING id', [
    portfolioId,
    v.name,
    v.globalPercent,
    JSON.stringify(v.items),
  ]);
  return rows[0]!.id;
}

export async function updateScenario(q: Queryable, id: number, v: InvestmentScenarioInput): Promise<void> {
  await q.query('UPDATE investment_scenarios SET name = $2, global_percent = $3, items = $4::jsonb WHERE id = $1', [id, v.name, v.globalPercent, JSON.stringify(v.items)]);
}

export async function deleteScenario(q: Queryable, id: number): Promise<void> {
  await q.query('DELETE FROM investment_scenarios WHERE id = $1', [id]);
}

// ---------------------------------------------------------------- rebalancing plans

export interface PlanRow {
  targets: { assetId: number; percent: string }[];
  cashPercent: string | null;
  remainderToCash: boolean;
  wholeShares: boolean;
  updatedAt: string;
}

export async function getPlan(q: Queryable, portfolioId: number): Promise<PlanRow | null> {
  const { rows } = await q.query('SELECT targets, cash_percent, remainder_to_cash, whole_shares, updated_at FROM investment_rebalance_plans WHERE portfolio_id = $1', [portfolioId]);
  return rows[0] ? mapRow<PlanRow>(rows[0]) : null;
}

export async function upsertPlan(q: Queryable, portfolioId: number, v: Omit<PlanRow, 'updatedAt'>): Promise<void> {
  await q.query(
    `INSERT INTO investment_rebalance_plans (portfolio_id, targets, cash_percent, remainder_to_cash, whole_shares) VALUES ($1, $2::jsonb, $3, $4, $5)
     ON CONFLICT (portfolio_id) DO UPDATE SET targets = EXCLUDED.targets, cash_percent = EXCLUDED.cash_percent,
       remainder_to_cash = EXCLUDED.remainder_to_cash, whole_shares = EXCLUDED.whole_shares`,
    [portfolioId, JSON.stringify(v.targets), v.cashPercent, v.remainderToCash, v.wholeShares],
  );
}

export async function deletePlan(q: Queryable, portfolioId: number): Promise<void> {
  await q.query('DELETE FROM investment_rebalance_plans WHERE portfolio_id = $1', [portfolioId]);
}

// ---------------------------------------------------------------- market reference data (read only)

export interface BenchmarkCloseRow {
  date: IsoDate;
  close: string;
  provider: string;
  dataType: QuoteDataType;
  retrievedAt: string;
}

export async function benchmarkCloses(q: Queryable, benchmark: string, provider: string, since: IsoDate): Promise<BenchmarkCloseRow[]> {
  const { rows } = await q.query(
    `SELECT market_date AS date, close, provider, data_type, retrieved_at FROM market_benchmark_closes
      WHERE benchmark = $1 AND provider = $2 AND market_date >= $3 ORDER BY market_date`,
    [benchmark, provider, since],
  );
  return mapRows(rows);
}

export async function latestBenchmarkCloses(q: Queryable, benchmark: string, provider: string): Promise<BenchmarkCloseRow[]> {
  const { rows } = await q.query(
    `SELECT market_date AS date, close, provider, data_type, retrieved_at FROM market_benchmark_closes
      WHERE benchmark = $1 AND provider = $2 ORDER BY market_date DESC LIMIT 2`,
    [benchmark, provider],
  );
  return mapRows<BenchmarkCloseRow>(rows).reverse();
}

/** Every stored close of an index from one provider, oldest first. */
export async function indexObservations(q: Queryable, benchmark: string, provider: string): Promise<MarketIndexObservation[]> {
  const { rows } = await q.query(
    `SELECT market_date AS date, close, open, high, low, data_type, retrieved_at, checked_at, verification, conflict_close
       FROM market_benchmark_closes WHERE benchmark = $1 AND provider = $2 ORDER BY market_date`,
    [benchmark, provider],
  );
  return mapRows(rows);
}

/** Your entered values of an index, oldest first, each with its recorded changes. */
/** Your latest entered value of every index (one row per index). */
export async function latestManualIndexCloses(q: Queryable): Promise<Map<string, { date: IsoDate; close: string }>> {
  await syncAutoIndexValues(q);
  const { rows } = await q.query<{ benchmark: string; date: IsoDate; close: string }>(
    `SELECT DISTINCT ON (benchmark) benchmark, market_date AS date, close FROM market_index_manual_closes ORDER BY benchmark, market_date DESC`,
  );
  return new Map(rows.map((r) => [r.benchmark, { date: r.date, close: r.close }]));
}

/** Your entered values of an index since a date, oldest first. */
export async function manualIndexPoints(q: Queryable, benchmark: string, since: IsoDate): Promise<{ date: IsoDate; close: string }[]> {
  await syncAutoIndexValues(q);
  const { rows } = await q.query<{ date: IsoDate; close: string }>(
    `SELECT market_date AS date, close FROM market_index_manual_closes WHERE benchmark = $1 AND market_date >= $2 ORDER BY market_date`,
    [benchmark, since],
  );
  return rows;
}

export async function manualIndexCloses(q: Queryable, benchmark: string): Promise<MarketIndexManualClose[]> {
  await syncAutoIndexValues(q);
  const days = await q.query(`SELECT market_date AS date, close, updated_at FROM market_index_manual_closes WHERE benchmark = $1 ORDER BY market_date`, [benchmark]);
  const updates = await q.query(
    `SELECT market_date AS date, recorded_at, action, close FROM market_index_manual_updates WHERE benchmark = $1 ORDER BY market_date, recorded_at, id`,
    [benchmark],
  );
  const byDay = new Map<string, MarketIndexManualClose['updates']>();
  for (const u of mapRows<{ date: string; recordedAt: string; action: 'set' | 'remove'; close: string | null }>(updates.rows)) {
    const list = byDay.get(u.date) ?? [];
    list.push({ recordedAt: u.recordedAt, action: u.action, close: u.close });
    byDay.set(u.date, list);
  }
  return mapRows<Omit<MarketIndexManualClose, 'updates'>>(days.rows).map((d) => ({ ...d, updates: byDay.get(d.date) ?? [] }));
}

/** Set a day's value; true when something changed (the change is then recorded). */
export async function setManualIndexClose(q: Queryable, benchmark: string, date: IsoDate, close: string): Promise<boolean> {
  const { rows } = await q.query(
    `INSERT INTO market_index_manual_closes (benchmark, market_date, close) VALUES ($1, $2, $3)
     ON CONFLICT (user_id, benchmark, market_date) DO UPDATE SET close = EXCLUDED.close, stock_quote_id = NULL, auto_source = NULL
       WHERE market_index_manual_closes.close IS DISTINCT FROM EXCLUDED.close
     RETURNING id`,
    [benchmark, date, close],
  );
  if (!rows.length) return false;
  await q.query(`INSERT INTO market_index_manual_updates (benchmark, market_date, action, close) VALUES ($1, $2, 'set', $3)`, [benchmark, date, close]);
  return true;
}

/** "HH:MM", or "HH:MM:SS" when the seconds are not zero (the form readings are sent in). */
const readingTimeText = "CASE WHEN extract(second FROM reading_time) = 0 THEN to_char(reading_time, 'HH24:MI') ELSE to_char(reading_time, 'HH24:MI:SS') END";

/**
 * Save your readings of indices during sessions (one statement): a new time is added, a reading at a time already
 * recorded that day replaced when its value differs (the old value stays in audit_log). Returns how many changed.
 */
export async function upsertIndexReadings(
  q: Queryable,
  rows: readonly { benchmark: string; date: IsoDate; time: string; value: string }[],
  method: 'bulk' | 'paste' | 'csv',
): Promise<number> {
  if (!rows.length) return 0;
  const { rows: out } = await q.query(
    `INSERT INTO market_index_readings AS r (benchmark, market_date, reading_time, value, entry_method)
       SELECT b, d, tm, v, $5 FROM unnest($1::text[], $2::date[], $3::time[], $4::numeric[]) AS x(b, d, tm, v)
     ON CONFLICT (user_id, benchmark, market_date, reading_time) DO UPDATE SET value = EXCLUDED.value, entry_method = EXCLUDED.entry_method, stock_quote_id = NULL
       WHERE r.value <> EXCLUDED.value
     RETURNING r.id`,
    [rows.map((r) => r.benchmark), rows.map((r) => r.date), rows.map((r) => r.time), rows.map((r) => r.value), method],
  );
  return out.length;
}

/** Your readings of an index from `from` to `to`, in time order. */
export async function indexReadingsBetween(q: Queryable, benchmark: string, from: IsoDate, to: IsoDate): Promise<{ date: IsoDate; time: string; value: string }[]> {
  await syncAutoIndexValues(q);
  const { rows } = await q.query<{ date: IsoDate; time: string; value: string }>(
    `SELECT market_date AS date, ${readingTimeText} AS time, value::text AS value FROM market_index_readings
      WHERE benchmark = $1 AND market_date BETWEEN $2 AND $3 ORDER BY market_date, reading_time`,
    [benchmark, from, to],
  );
  return rows;
}

/** Remove every reading of an index on a day (its day value stays); how many were removed. */
export async function removeIndexReadings(q: Queryable, benchmark: string, date: IsoDate): Promise<number> {
  const { rows } = await q.query(`DELETE FROM market_index_readings WHERE benchmark = $1 AND market_date = $2 RETURNING id`, [benchmark, date]);
  return rows.length;
}

/** Remove a day's value; false when there was none (the removal is recorded otherwise). */
export async function removeManualIndexClose(q: Queryable, benchmark: string, date: IsoDate): Promise<boolean> {
  const { rows } = await q.query(`DELETE FROM market_index_manual_closes WHERE benchmark = $1 AND market_date = $2 RETURNING id`, [benchmark, date]);
  if (!rows.length) return false;
  await q.query(`INSERT INTO market_index_manual_updates (benchmark, market_date, action) VALUES ($1, $2, 'remove')`, [benchmark, date]);
  return true;
}

export interface NewsRow {
  id: number;
  headline: string;
  sourceName: string | null;
  url: string;
  publishedAt: string;
  symbols: string[];
  /** When the app fetched it (kept apart from the publication time). */
  retrievedAt: string;
}

export async function newsFor(q: Queryable, provider: string, symbols: readonly string[], f: { from?: IsoDate; to?: IsoDate; limit: number }): Promise<NewsRow[]> {
  if (!symbols.length) return [];
  const params: unknown[] = [provider, [...symbols]];
  const where = ['provider = $1', 'symbols && $2::text[]'];
  if (f.from) where.push(`published_at >= $${params.push(f.from)}::date`);
  if (f.to) where.push(`published_at < ($${params.push(f.to)}::date + 1)`);
  const { rows } = await q.query(`SELECT id, headline, source_name, url, published_at, symbols, retrieved_at FROM market_news WHERE ${where.join(' AND ')} ORDER BY published_at DESC, id DESC LIMIT ${f.limit}`, params);
  return mapRows(rows);
}

export async function lastRunOf(q: Queryable, provider: string, kind: 'news' | 'benchmarks') {
  const { rows } = await q.query<{ status: 'ok' | 'partial' | 'failed'; finished_at: Date; detail: string | null }>(
    'SELECT status, finished_at, detail FROM market_data_runs WHERE provider = $1 AND kind = $2 ORDER BY finished_at DESC LIMIT 1',
    [provider, kind],
  );
  const r = rows[0];
  return r ? { status: r.status, finishedAt: r.finished_at.toISOString(), detail: r.detail } : null;
}
