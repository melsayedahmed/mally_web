/** Savings clouds (Row Level Security scope of the signed-in user). */
import type { CloudCreateInput, CloudRateRecord, CloudRecord, CloudTransaction, CloudTransactionInput, CloudUpdateInput, IsoDate } from '@pfm/shared';
import type { Queryable } from '../db/client';
import { readMemo } from '../lib/read-memo';
import { mapRow, mapRows } from '../lib/rows';

const CLOUD = `c.id, c.portfolio_id, p.name AS portfolio_name, p.status AS portfolio_status, p.funding_mode, c.name, c.description, c.icon, c.display_mode, c.return_mode,
  c.goal_amount, c.monthly_target, c.planned_withdrawal_date, c.start_date, c.status, c.created_at, c.updated_at`;
const FROM = 'investment_clouds c JOIN investment_portfolios p ON p.id = c.portfolio_id';

/** The savings clouds (read once per GET: the dashboard's stocks summary and its portfolios both list them). */
export async function listClouds(q: Queryable, portfolioId?: number): Promise<CloudRecord[]> {
  return readMemo(`clouds:${portfolioId ?? ''}`, async () => {
    const { rows } = await q.query(`SELECT ${CLOUD} FROM ${FROM} ${portfolioId ? 'WHERE c.portfolio_id = $1' : ''} ORDER BY c.status, c.created_at, c.id`, portfolioId ? [portfolioId] : []);
    return mapRows<CloudRecord>(rows);
  });
}

export async function getCloud(q: Queryable, id: number, forUpdate = false): Promise<CloudRecord | null> {
  const { rows } = await q.query(`SELECT ${CLOUD} FROM ${FROM} WHERE c.id = $1 ${forUpdate ? 'FOR UPDATE OF c' : ''}`, [id]);
  return rows[0] ? mapRow<CloudRecord>(rows[0]) : null;
}

export async function findByRequest(q: Queryable, requestId: string): Promise<number | null> {
  const { rows } = await q.query<{ id: number }>('SELECT id FROM investment_clouds WHERE request_id = $1', [requestId]);
  return rows[0]?.id ?? null;
}

export async function nameTaken(q: Queryable, portfolioId: number, name: string, exceptId?: number): Promise<boolean> {
  const { rows } = await q.query<{ taken: boolean }>(
    `SELECT EXISTS (SELECT 1 FROM investment_clouds WHERE portfolio_id = $1 AND lower(name) = lower($2) AND status = 'active' AND id <> $3) AS taken`,
    [portfolioId, name, exceptId ?? 0],
  );
  return rows[0]!.taken;
}

const settings = (v: CloudUpdateInput) => [v.name, v.description, v.icon, v.displayMode, v.returnMode, v.goalAmount, v.monthlyTarget, v.plannedWithdrawalDate];

export async function insertCloud(q: Queryable, v: CloudCreateInput): Promise<number> {
  const { rows } = await q.query<{ id: number }>(
    `INSERT INTO investment_clouds (name, description, icon, display_mode, return_mode, goal_amount, monthly_target, planned_withdrawal_date, portfolio_id, start_date, request_id)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11) RETURNING id`,
    [...settings(v), v.portfolioId, v.startDate, v.requestId ?? null],
  );
  return rows[0]!.id;
}

export async function updateCloud(q: Queryable, id: number, v: CloudUpdateInput): Promise<void> {
  await q.query(
    `UPDATE investment_clouds SET name = $1, description = $2, icon = $3, display_mode = $4, return_mode = $5, goal_amount = $6, monthly_target = $7, planned_withdrawal_date = $8 WHERE id = $9`,
    [...settings(v), id],
  );
}

export async function setStatus(q: Queryable, id: number, status: 'active' | 'archived'): Promise<void> {
  await q.query('UPDATE investment_clouds SET status = $1 WHERE id = $2', [status, id]);
}

export async function deleteCloud(q: Queryable, id: number): Promise<void> {
  await q.query('DELETE FROM investment_clouds WHERE id = $1', [id]);
}

// ---------------------------------------------------------------- rates

export async function listRates(q: Queryable, cloudIds: readonly number[]): Promise<(CloudRateRecord & { cloudId: number })[]> {
  if (!cloudIds.length) return [];
  const { rows } = await q.query(
    'SELECT id, cloud_id, effective_from, apy, created_at, updated_at FROM investment_cloud_rates WHERE cloud_id = ANY($1::int[]) ORDER BY cloud_id, effective_from',
    [cloudIds],
  );
  return mapRows(rows);
}

/** One rate per day: a second change the same day replaces it (the old value stays in audit_log). */
export async function upsertRate(q: Queryable, cloudId: number, effectiveFrom: IsoDate, apy: string): Promise<void> {
  await q.query(
    `INSERT INTO investment_cloud_rates (cloud_id, effective_from, apy) VALUES ($1, $2, $3)
     ON CONFLICT (cloud_id, effective_from) DO UPDATE SET apy = EXCLUDED.apy`,
    [cloudId, effectiveFrom, apy],
  );
}

// ---------------------------------------------------------------- transactions

const TX = `t.id, t.cloud_id, t.type, t.date, t.amount, t.wallet_id, w.name AS wallet_name, t.from_portfolio_cash, t.notes, t.reversed_at, t.reversal_reason, t.created_at`;

export async function listTransactions(q: Queryable, cloudIds: readonly number[]): Promise<CloudTransaction[]> {
  if (!cloudIds.length) return [];
  const { rows } = await q.query(
    `SELECT ${TX} FROM investment_cloud_transactions t LEFT JOIN wallets w ON w.id = t.wallet_id WHERE t.cloud_id = ANY($1::int[]) ORDER BY t.date DESC, t.id DESC`,
    [cloudIds],
  );
  return mapRows<CloudTransaction>(rows);
}

export async function getTransaction(q: Queryable, id: number): Promise<CloudTransaction | null> {
  const { rows } = await q.query(`SELECT ${TX} FROM investment_cloud_transactions t LEFT JOIN wallets w ON w.id = t.wallet_id WHERE t.id = $1`, [id]);
  return rows[0] ? mapRow<CloudTransaction>(rows[0]) : null;
}

export async function findTransactionByRequest(q: Queryable, requestId: string): Promise<{ id: number; cloudId: number } | null> {
  const { rows } = await q.query<{ id: number; cloud_id: number }>('SELECT id, cloud_id FROM investment_cloud_transactions WHERE request_id = $1', [requestId]);
  return rows[0] ? { id: rows[0].id, cloudId: rows[0].cloud_id } : null;
}

export async function insertTransaction(q: Queryable, cloudId: number, v: Omit<CloudTransactionInput, 'requestId'> & { requestId: string | null }): Promise<number> {
  const { rows } = await q.query<{ id: number }>(
    'INSERT INTO investment_cloud_transactions (cloud_id, type, date, amount, wallet_id, from_portfolio_cash, notes, request_id) VALUES ($1, $2, $3, $4, $5, $6, $7, $8) RETURNING id',
    [cloudId, v.type, v.date, v.amount, v.walletId, v.fromPortfolioCash ?? false, v.notes, v.requestId],
  );
  return rows[0]!.id;
}

export async function reverseTransaction(q: Queryable, id: number, reason: string): Promise<boolean> {
  const { rows } = await q.query('UPDATE investment_cloud_transactions SET reversed_at = now(), reversal_reason = $1 WHERE id = $2 AND reversed_at IS NULL RETURNING id', [reason, id]);
  return rows.length > 0;
}

/** Transfers with the portfolio's cash on record (reversed ones too: the ledger keeps pointing at them). */
export async function hasPortfolioCashMoves(q: Queryable, cloudId: number): Promise<boolean> {
  const { rows } = await q.query<{ linked: boolean }>('SELECT EXISTS (SELECT 1 FROM investment_cloud_transactions WHERE cloud_id = $1 AND from_portfolio_cash) AS linked', [cloudId]);
  return rows[0]!.linked;
}

export async function hasLinkedWalletMoves(q: Queryable, cloudId: number): Promise<boolean> {
  const { rows } = await q.query<{ linked: boolean }>(
    'SELECT EXISTS (SELECT 1 FROM investment_cloud_transactions WHERE cloud_id = $1 AND wallet_id IS NOT NULL AND reversed_at IS NULL) AS linked',
    [cloudId],
  );
  return rows[0]!.linked;
}

/** Changes of a cloud and its rates (audit_log of this user). */
export async function history(q: Queryable, cloudId: number, rateIds: readonly number[]): Promise<{ table: string; action: string; changedAt: string; oldData: unknown; newData: unknown }[]> {
  const { rows } = await q.query(
    `SELECT table_name AS table, action, changed_at, old_data, new_data FROM audit_log
      WHERE (table_name = 'investment_clouds' AND row_id = $1) OR (table_name = 'investment_cloud_rates' AND row_id = ANY($2::int[]))
      ORDER BY changed_at DESC, id DESC LIMIT 50`,
    [cloudId, rateIds],
  );
  return mapRows(rows);
}

/** Live wallet-linked cloud moves of a portfolio (deleting the portfolio would drop them from the wallets). */
export async function portfolioHasLinkedMoves(q: Queryable, portfolioId: number): Promise<boolean> {
  const { rows } = await q.query<{ linked: boolean }>(
    `SELECT EXISTS (SELECT 1 FROM investment_cloud_transactions t JOIN investment_clouds c ON c.id = t.cloud_id
                     WHERE c.portfolio_id = $1 AND t.wallet_id IS NOT NULL AND t.reversed_at IS NULL) AS linked`,
    [portfolioId],
  );
  return rows[0]!.linked;
}
