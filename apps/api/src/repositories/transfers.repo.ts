/** Wallet transfers with both wallets' names and currencies (and the fee expense) joined at read time. */
import { type DateBounds, type TransferListItem, type TransferUpdate, normalizeRate } from '@pfm/shared';
import type { Queryable } from '../db/client';
import { buildUpdate, likePattern, mapRow } from '../lib/rows';

type Row = Record<string, unknown>;

// to_jsonb: a database before migration 0090 has no wallet currency (the API tests build such databases).
const SELECT = `t.*, fw.name AS from_wallet_name, tw.name AS to_wallet_name,
  to_jsonb(fw) ->> 'currency' AS from_currency, to_jsonb(tw) ->> 'currency' AS to_currency,
  (SELECT e.id FROM expense_transactions e WHERE e.transfer_id = t.id) AS fee_expense_id`;

/** A rate as it was entered ("48.500000" → "48.5"); currency codes without CHAR padding. */
const trim = (v: string | null | undefined) => v?.trim() ?? null;
function toItem(row: Row): TransferListItem {
  const t = mapRow<TransferListItem>(row);
  return {
    ...t,
    fromCurrency: trim(t.fromCurrency)!,
    toCurrency: trim(t.toCurrency)!,
    toAmount: t.toAmount ?? null,
    exchangeRate: t.exchangeRate ? normalizeRate(t.exchangeRate) : null,
    rateBase: trim(t.rateBase),
    rateQuote: trim(t.rateQuote),
    rateSide: t.rateSide ?? null,
    exchangeRateId: t.exchangeRateId ?? null,
    rateWalletId: t.rateWalletId ?? null,
    // A database before migration 0131 has no instrument columns (the API tests build such databases).
    fromInstrumentId: t.fromInstrumentId ?? null,
    toInstrumentId: t.toInstrumentId ?? null,
    // Before migration 0132 there is no merge (P1·S8).
    consolidationId: t.consolidationId ?? null,
    fromInstrumentName: null,
    toInstrumentName: null,
  };
}

/**
 * Each side's instrument name (P1·S5), read only when a transfer has one: a transfer without instruments (every one
 * made before them) reads exactly as before.
 */
async function withInstrumentNames(q: Queryable, items: TransferListItem[]): Promise<TransferListItem[]> {
  const ids = [...new Set(items.flatMap((t) => [t.fromInstrumentId, t.toInstrumentId]).filter((id): id is number => id !== null))];
  if (ids.length === 0) return items;
  const { rows } = await q.query<{ id: number; name: string }>('SELECT id, name FROM payment_instruments WHERE id = ANY($1::int[])', [ids]);
  const names = new Map(rows.map((r) => [r.id, r.name]));
  return items.map((t) => ({
    ...t,
    fromInstrumentName: t.fromInstrumentId === null ? null : (names.get(t.fromInstrumentId) ?? null),
    toInstrumentName: t.toInstrumentId === null ? null : (names.get(t.toInstrumentId) ?? null),
  }));
}
const FROM = `wallet_transfers t
  JOIN wallets fw ON fw.id = t.from_wallet_id
  JOIN wallets tw ON tw.id = t.to_wallet_id`;
const SORT: Record<string, string> = { date: 't.date', amount: 't.amount', createdAt: 't.created_at' };

export interface TransferFilter {
  bounds: DateBounds;
  walletId?: number;
  /** Either side made with this payment instrument. */
  instrumentId?: number;
  currency?: string;
  search?: string;
  sortBy: string;
  sortDir: 'asc' | 'desc';
  page: number;
  pageSize: number;
}

export async function listTransfers(q: Queryable, f: TransferFilter) {
  const params: unknown[] = [];
  const conds: string[] = [];
  const add = (sql: (p: string) => string, value: unknown) => {
    params.push(value);
    conds.push(sql(`$${params.length}`));
  };
  if (f.bounds.start) add((p) => `t.date >= ${p}`, f.bounds.start);
  if (f.bounds.endExclusive) add((p) => `t.date < ${p}`, f.bounds.endExclusive);
  if (f.walletId) add((p) => `(t.from_wallet_id = ${p} OR t.to_wallet_id = ${p})`, f.walletId);
  if (f.instrumentId) add((p) => `(t.from_instrument_id = ${p} OR t.to_instrument_id = ${p})`, f.instrumentId);
  if (f.currency) add((p) => `(fw.currency = ${p} OR tw.currency = ${p})`, f.currency);
  if (f.search) add((p) => `(t.notes ILIKE ${p} OR fw.name ILIKE ${p} OR tw.name ILIKE ${p} OR t.amount::text ILIKE ${p})`, likePattern(f.search));
  const where = conds.length ? conds.join(' AND ') : 'TRUE';
  const dir = f.sortDir === 'asc' ? 'ASC' : 'DESC';

  const [{ rows }, agg] = await Promise.all([
    q.query<Row>(
      `SELECT ${SELECT} FROM ${FROM} WHERE ${where}
        ORDER BY ${SORT[f.sortBy] ?? 't.date'} ${dir}, t.id ${dir}
        LIMIT ${f.pageSize} OFFSET ${(f.page - 1) * f.pageSize}`,
      params,
    ),
    // What was sent, per source currency (amounts of different currencies are never added); the account's first.
    q.query<{ currency: string; n: number; amount: string; account: boolean }>(
      `SELECT fw.currency, count(*)::int AS n, sum(t.amount)::numeric(20,2) AS amount, fw.currency = account_currency() AS account
         FROM ${FROM} WHERE ${where} GROUP BY fw.currency ORDER BY (fw.currency = account_currency()) DESC, fw.currency`,
      params,
    ),
  ]);
  const totals = agg.rows.map((r) => ({ currency: r.currency.trim(), amount: r.amount, count: r.n }));
  return {
    items: await withInstrumentNames(q, rows.map(toItem)),
    total: totals.reduce((n, r) => n + r.count, 0),
    totalAmount: agg.rows.find((r) => r.account)?.amount ?? '0.00',
    totals,
    page: f.page,
    pageSize: f.pageSize,
  };
}

export async function getTransfer(q: Queryable, id: number, forUpdate = false): Promise<TransferListItem | null> {
  const { rows } = await q.query<Row>(`SELECT ${SELECT} FROM ${FROM} WHERE t.id = $1 ${forUpdate ? 'FOR UPDATE OF t' : ''}`, [id]);
  return rows[0] ? (await withInstrumentNames(q, [toItem(rows[0])]))[0]! : null;
}

/** The columns a transfer's conversion is recorded in (all null for a transfer within one currency). */
export interface ConversionColumns {
  toAmount: string | null;
  exchangeRate: string | null;
  rateBase: string | null;
  rateQuote: string | null;
  rateSide: string | null;
  exchangeRateId: number | null;
  rateWalletId: number | null;
}

export async function updateTransfer(
  q: Queryable,
  id: number,
  patch: Omit<TransferUpdate, 'conversionFee' | 'expectedFee' | keyof ConversionColumns> & Partial<ConversionColumns> & { feeAmount?: string; feePayer?: string | null; feeRule?: string | null; applyFee?: boolean },
): Promise<void> {
  const stmt = buildUpdate('wallet_transfers', id, { ...patch });
  if (stmt) await q.query(stmt.sql, stmt.params);
}

export interface TransferValues extends ConversionColumns {
  date: string;
  amount: string;
  fromWalletId: number;
  toWalletId: number;
  notes: string | null;
  feeAmount: string;
  feePayer: string | null;
  feeRule: unknown;
  applyFee: boolean;
  requestId: string | null;
  /** Each side's payment instrument (the transfers screen only; every other caller records none). */
  fromInstrumentId?: number | null;
  toInstrumentId?: number | null;
}

/**
 * Insert a transfer once per request id: a retry (even a concurrent one)
 * finds the transfer the first request created. Returns its id and whether
 * this call created it.
 */
export async function insertTransferOnce(q: Queryable, v: TransferValues): Promise<{ id: number; created: boolean }> {
  // The conversion columns only for a conversion, the instrument columns only with an instrument (a transfer
  // without them is written exactly as before).
  const optional: [string, unknown][] = [];
  if (v.toAmount !== null) {
    optional.push(['to_amount', v.toAmount], ['exchange_rate', v.exchangeRate], ['rate_base', v.rateBase], ['rate_quote', v.rateQuote]);
    optional.push(['rate_side', v.rateSide], ['exchange_rate_id', v.exchangeRateId], ['rate_wallet_id', v.rateWalletId]);
  }
  if (v.fromInstrumentId || v.toInstrumentId) optional.push(['from_instrument_id', v.fromInstrumentId ?? null], ['to_instrument_id', v.toInstrumentId ?? null]);
  const columns = optional.map(([column]) => `, ${column}`).join('');
  const values = optional.map((_, i) => `, $${11 + i}`).join('');
  const { rows } = await q.query<{ id: number }>(
    `INSERT INTO wallet_transfers (date, amount, from_wallet_id, to_wallet_id, notes, fee_amount, fee_payer, fee_rule, apply_fee, request_id${columns})
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10${values})
     ON CONFLICT (user_id, request_id) WHERE request_id IS NOT NULL DO NOTHING
     RETURNING id`,
    [v.date, v.amount, v.fromWalletId, v.toWalletId, v.notes, v.feeAmount, v.feePayer, v.feeRule === null ? null : JSON.stringify(v.feeRule), v.applyFee, v.requestId, ...optional.map(([, value]) => value)],
  );
  if (rows[0]) return { id: rows[0].id, created: true };
  const existing = await findByRequestId(q, v.requestId!);
  return { id: existing!, created: false };
}

export async function findByRequestId(q: Queryable, requestId: string): Promise<number | null> {
  const { rows } = await q.query<{ id: number }>('SELECT id FROM wallet_transfers WHERE request_id = $1', [requestId]);
  return rows[0]?.id ?? null;
}

/** The fee expense of a transfer, kept equal to its recorded fee (removed when there is none). */
export async function syncFeeExpense(
  q: Queryable,
  transferId: number,
  fee: { amount: string; walletId: number; date: string; categoryId: number | null; description: string } | null,
): Promise<void> {
  if (!fee) {
    await q.query('DELETE FROM expense_transactions WHERE transfer_id = $1', [transferId]);
    return;
  }
  const { rows } = await q.query<{ id: number }>(
    'UPDATE expense_transactions SET amount = $2, wallet_id = $3, date = $4, description = $5 WHERE transfer_id = $1 RETURNING id',
    [transferId, fee.amount, fee.walletId, fee.date, fee.description],
  );
  if (rows[0]) return;
  await q.query(
    'INSERT INTO expense_transactions (date, amount, wallet_id, category_id, description, transfer_id) VALUES ($1, $2, $3, $4, $5, $6)',
    [fee.date, fee.amount, fee.walletId, fee.categoryId, fee.description, transferId],
  );
}

/** Hard delete (its fee expense goes with it); the audit trigger keeps the deleted rows in audit_log. */
export async function deleteTransfer(q: Queryable, id: number): Promise<void> {
  await q.query('DELETE FROM wallet_transfers WHERE id = $1', [id]);
}
