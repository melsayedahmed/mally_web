/** Payment instruments (P1·S4): reads and writes of payment_instruments, always under the account's row-level security. */
import type { InstrumentCreate, InstrumentListQuery, InstrumentUpdate, PaymentInstrument } from '@pfm/shared';
import type { Queryable } from '../db/client';
import { buildInsert, buildUpdate, mapRow, mapRows } from '../lib/rows';

type Row = Record<string, unknown>;

/** Records made with an instrument (income, expenses, both ends of transfers). */
const USAGE = `(
  (SELECT count(*) FROM expense_transactions e WHERE e.instrument_id = i.id) +
  (SELECT count(*) FROM income_transactions n WHERE n.instrument_id = i.id) +
  (SELECT count(*) FROM wallet_transfers t WHERE t.from_instrument_id = i.id OR t.to_instrument_id = i.id)
)::int`;

const SELECT = `SELECT i.*, w.name AS wallet_name, w.currency AS wallet_currency, ${USAGE} AS usage_count
                  FROM payment_instruments i JOIN wallets w ON w.id = i.wallet_id`;

export async function listInstruments(q: Queryable, query: InstrumentListQuery): Promise<PaymentInstrument[]> {
  const { rows } = await q.query<Row>(
    `${SELECT}
      WHERE ($1::int IS NULL OR i.wallet_id = $1)
        AND ($2::text = 'all' OR i.status = $2)
      ORDER BY i.wallet_id, CASE i.status WHEN 'active' THEN 0 WHEN 'inactive' THEN 1 ELSE 2 END, i.name, i.id`,
    [query.walletId ?? null, query.status],
  );
  return mapRows<PaymentInstrument>(rows);
}

export async function getInstrument(q: Queryable, id: number): Promise<PaymentInstrument | null> {
  const { rows } = await q.query<Row>(`${SELECT} WHERE i.id = $1`, [id]);
  return rows[0] ? mapRow<PaymentInstrument>(rows[0]) : null;
}

export async function insertInstrument(q: Queryable, input: InstrumentCreate): Promise<number> {
  const { sql, params } = buildInsert('payment_instruments', { ...input });
  const { rows } = await q.query<{ id: number }>(sql, params);
  return rows[0]!.id;
}

export async function updateInstrument(q: Queryable, id: number, patch: Partial<InstrumentUpdate>): Promise<void> {
  const stmt = buildUpdate('payment_instruments', id, { ...patch });
  if (stmt) await q.query(stmt.sql, stmt.params);
}

export async function deleteInstrument(q: Queryable, id: number): Promise<void> {
  await q.query('DELETE FROM payment_instruments WHERE id = $1', [id]);
}

/** Another instrument of the same wallet, not archived, with the same name (normalized like every name). */
export async function nameTakenInWallet(q: Queryable, walletId: number, name: string, excludeId: number | null): Promise<boolean> {
  const { rows } = await q.query(
    `SELECT 1 FROM payment_instruments
      WHERE wallet_id = $1 AND status <> 'archived' AND normalize_name(name) = normalize_name($2) AND ($3::int IS NULL OR id <> $3)`,
    [walletId, name, excludeId],
  );
  return rows.length > 0;
}

/** How many instruments a wallet has: all of them, and those still active. */
export async function walletInstrumentCounts(q: Queryable, walletId: number): Promise<{ all: number; active: number }> {
  const { rows } = await q.query<{ all_count: number; active_count: number }>(
    `SELECT count(*)::int AS all_count, count(*) FILTER (WHERE status = 'active')::int AS active_count FROM payment_instruments WHERE wallet_id = $1`,
    [walletId],
  );
  return { all: rows[0]?.all_count ?? 0, active: rows[0]?.active_count ?? 0 };
}
