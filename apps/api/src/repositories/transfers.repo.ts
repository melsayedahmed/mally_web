/** Wallet transfers with both wallet names joined at read time. */
import type { DateBounds, TransferListItem, TransferUpdate } from '@pfm/shared';
import type { Queryable } from '../db/client';
import { buildUpdate, likePattern, mapRow, mapRows } from '../lib/rows';

type Row = Record<string, unknown>;

const SELECT = 't.*, fw.name AS from_wallet_name, tw.name AS to_wallet_name';
const FROM = `wallet_transfers t
  JOIN wallets fw ON fw.id = t.from_wallet_id
  JOIN wallets tw ON tw.id = t.to_wallet_id`;
const SORT: Record<string, string> = { date: 't.date', amount: 't.amount', createdAt: 't.created_at' };

export interface TransferFilter {
  bounds: DateBounds;
  walletId?: number;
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
    q.query<{ total: number; total_amount: string }>(
      `SELECT count(*)::int AS total, coalesce(sum(t.amount), 0)::numeric(20,2) AS total_amount FROM ${FROM} WHERE ${where}`,
      params,
    ),
  ]);
  return {
    items: mapRows<TransferListItem>(rows),
    total: agg.rows[0]!.total,
    totalAmount: agg.rows[0]!.total_amount,
    page: f.page,
    pageSize: f.pageSize,
  };
}

export async function getTransfer(q: Queryable, id: number, forUpdate = false): Promise<TransferListItem | null> {
  const { rows } = await q.query<Row>(`SELECT ${SELECT} FROM ${FROM} WHERE t.id = $1 ${forUpdate ? 'FOR UPDATE OF t' : ''}`, [id]);
  return rows[0] ? mapRow<TransferListItem>(rows[0]) : null;
}

export async function updateTransfer(q: Queryable, id: number, patch: TransferUpdate): Promise<void> {
  const stmt = buildUpdate('wallet_transfers', id, { ...patch });
  if (stmt) await q.query(stmt.sql, stmt.params);
}

/** Hard delete; the audit trigger keeps the deleted row in audit_log. */
export async function deleteTransfer(q: Queryable, id: number): Promise<void> {
  await q.query('DELETE FROM wallet_transfers WHERE id = $1', [id]);
}
