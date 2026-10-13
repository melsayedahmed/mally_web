/**
 * Loans given and debts received share one shape: a principal moved through
 * a wallet, settled over time by repayments through any wallet. Settled /
 * remaining amounts are always derived from the repayment rows.
 */
import type { DateBounds, DateRange, RepaymentItem, SettlementStatus } from '@pfm/shared';
import type { Queryable } from '../db/client';
import { buildUpdate, likePattern, mapRow, mapRows } from '../lib/rows';

type Row = Record<string, unknown>;

export type SettlementKind = 'loan' | 'debt';

export interface SettlementSpec {
  table: 'loans' | 'debts';
  repayments: 'loan_repayments' | 'debt_repayments';
  fk: 'loan_id' | 'debt_id';
  personColumn: 'borrower_name' | 'lender_name';
}

export const SPECS: Record<SettlementKind, SettlementSpec> = {
  loan: { table: 'loans', repayments: 'loan_repayments', fk: 'loan_id', personColumn: 'borrower_name' },
  debt: { table: 'debts', repayments: 'debt_repayments', fk: 'debt_id', personColumn: 'lender_name' },
};

/** Raw list row; settledPercent / isOverdue are added by the service via the engine. */
export interface SettlementRow {
  id: number;
  date: string;
  personName: string;
  affectsWallet: boolean;
  walletId: number | null;
  walletName: string | null;
  principal: string;
  settled: string;
  remaining: string;
  status: SettlementStatus;
  dueDate: string | null;
  repaymentsCount: number;
  lastRepaymentDate: string | null;
  notes: string | null;
  createdAt: string;
  updatedAt: string;
}

const select = (s: SettlementSpec) => `
  SELECT x.id, x.date, x.${s.personColumn} AS person_name, x.affects_wallet, x.wallet_id, w.name AS wallet_name,
         x.principal, x.due_date, x.status, x.notes, x.created_at, x.updated_at,
         coalesce(r.settled, 0)::numeric(20,2) AS settled,
         (x.principal - coalesce(r.settled, 0))::numeric(20,2) AS remaining,
         coalesce(r.cnt, 0)::int AS repayments_count,
         r.last_date AS last_repayment_date
    FROM ${s.table} x
    LEFT JOIN wallets w ON w.id = x.wallet_id
    LEFT JOIN (
      SELECT ${s.fk} AS parent_id, sum(amount) AS settled, count(*) AS cnt, max(date) AS last_date
        FROM ${s.repayments} GROUP BY ${s.fk}
    ) r ON r.parent_id = x.id`;

const SORT: Record<string, string> = {
  date: 'x.date',
  principal: 'x.principal',
  remaining: '(x.principal - coalesce(r.settled, 0))',
  person: 'person_name',
  dueDate: 'x.due_date',
};

export interface SettlementFilter {
  bounds: DateBounds;
  status?: SettlementStatus;
  walletId?: number;
  search?: string;
  sortBy: string;
  sortDir: 'asc' | 'desc';
  page: number;
  pageSize: number;
}

export async function listSettlements(q: Queryable, kind: SettlementKind, f: SettlementFilter) {
  const s = SPECS[kind];
  const params: unknown[] = [];
  const conds: string[] = [];
  const add = (sql: (p: string) => string, value: unknown) => {
    params.push(value);
    conds.push(sql(`$${params.length}`));
  };
  if (f.bounds.start) add((p) => `x.date >= ${p}`, f.bounds.start);
  if (f.bounds.endExclusive) add((p) => `x.date < ${p}`, f.bounds.endExclusive);
  if (f.status) add((p) => `x.status = ${p}`, f.status);
  if (f.walletId) add((p) => `x.wallet_id = ${p}`, f.walletId);
  if (f.search) add((p) => `(x.${s.personColumn} ILIKE ${p} OR x.notes ILIKE ${p} OR x.principal::text ILIKE ${p})`, likePattern(f.search));
  const where = conds.length ? conds.join(' AND ') : 'TRUE';
  const dir = f.sortDir === 'asc' ? 'ASC' : 'DESC';

  const [{ rows }, agg] = await Promise.all([
    q.query<Row>(
      `${select(s)} WHERE ${where}
        ORDER BY ${SORT[f.sortBy] ?? 'x.date'} ${dir} NULLS LAST, x.id ${dir}
        LIMIT ${f.pageSize} OFFSET ${(f.page - 1) * f.pageSize}`,
      params,
    ),
    q.query<{ total: number; total_principal: string; total_remaining: string }>(
      `SELECT count(*)::int AS total,
              coalesce(sum(principal), 0)::numeric(20,2) AS total_principal,
              coalesce(sum(remaining), 0)::numeric(20,2) AS total_remaining
         FROM (${select(s)} WHERE ${where}) t`,
      params,
    ),
  ]);
  return {
    rows: mapRows<SettlementRow>(rows),
    total: agg.rows[0]!.total,
    totalPrincipal: agg.rows[0]!.total_principal,
    totalRemaining: agg.rows[0]!.total_remaining,
  };
}

export async function getSettlement(q: Queryable, kind: SettlementKind, id: number): Promise<SettlementRow | null> {
  const { rows } = await q.query<Row>(`${select(SPECS[kind])} WHERE x.id = $1`, [id]);
  return rows[0] ? mapRow<SettlementRow>(rows[0]) : null;
}

/** Row-lock the parent record for the rest of the transaction. */
export async function lockSettlement(
  q: Queryable,
  kind: SettlementKind,
  id: number,
): Promise<{ id: number; date: string; affectsWallet: boolean; walletId: number | null; principal: string; dueDate: string | null } | null> {
  const { rows } = await q.query<Row>(
    `SELECT id, date, affects_wallet, wallet_id, principal, due_date FROM ${SPECS[kind].table} WHERE id = $1 FOR UPDATE`,
    [id],
  );
  return rows[0] ? mapRow(rows[0]) : null;
}

export async function insertSettlement(q: Queryable, kind: SettlementKind, values: Record<string, unknown>): Promise<number> {
  const entries = Object.entries(values).filter(([, v]) => v !== undefined);
  const cols = entries.map(([k]) => k);
  const { rows } = await q.query<{ id: number }>(
    `INSERT INTO ${SPECS[kind].table} (${cols.join(', ')}) VALUES (${cols.map((_, i) => `$${i + 1}`).join(', ')}) RETURNING id`,
    entries.map(([, v]) => v),
  );
  return rows[0]!.id;
}

export async function updateSettlement(q: Queryable, kind: SettlementKind, id: number, values: Record<string, unknown>): Promise<void> {
  const stmt = buildUpdate(SPECS[kind].table, id, values);
  if (stmt) await q.query(stmt.sql, stmt.params);
}

export async function deleteSettlement(q: Queryable, kind: SettlementKind, id: number): Promise<void> {
  const s = SPECS[kind];
  await q.query(`DELETE FROM ${s.repayments} WHERE ${s.fk} = $1`, [id]);
  await q.query(`DELETE FROM ${s.table} WHERE id = $1`, [id]);
}

// ---------------------------------------------------------------- repayments

export async function repaymentIds(q: Queryable, kind: SettlementKind, id: number): Promise<number[]> {
  const s = SPECS[kind];
  const { rows } = await q.query<{ id: number }>(`SELECT id FROM ${s.repayments} WHERE ${s.fk} = $1`, [id]);
  return rows.map((r) => r.id);
}

export async function listRepayments(q: Queryable, kind: SettlementKind, parentId: number): Promise<RepaymentItem[]> {
  const s = SPECS[kind];
  const { rows } = await q.query<Row>(
    `SELECT r.id, r.date, r.amount, r.wallet_id, w.name AS wallet_name, r.notes, r.created_at, r.updated_at
       FROM ${s.repayments} r JOIN wallets w ON w.id = r.wallet_id
      WHERE r.${s.fk} = $1 ORDER BY r.date, r.id`,
    [parentId],
  );
  return mapRows<RepaymentItem>(rows);
}

export async function sumRepayments(q: Queryable, kind: SettlementKind, parentId: number, excludeId?: number): Promise<string> {
  const s = SPECS[kind];
  const { rows } = await q.query<{ total: string }>(
    `SELECT coalesce(sum(amount), 0)::numeric(20,2) AS total FROM ${s.repayments}
      WHERE ${s.fk} = $1 AND ($2::int IS NULL OR id <> $2)`,
    [parentId, excludeId ?? null],
  );
  return rows[0]!.total;
}

export async function earliestRepaymentDate(q: Queryable, kind: SettlementKind, parentId: number): Promise<string | null> {
  const s = SPECS[kind];
  const { rows } = await q.query<{ d: string | null }>(`SELECT min(date) AS d FROM ${s.repayments} WHERE ${s.fk} = $1`, [parentId]);
  return rows[0]?.d ?? null;
}

export async function getRepayment(
  q: Queryable,
  kind: SettlementKind,
  parentId: number,
  id: number,
): Promise<{ id: number; date: string; amount: string; walletId: number } | null> {
  const s = SPECS[kind];
  const { rows } = await q.query<Row>(
    `SELECT id, date, amount, wallet_id FROM ${s.repayments} WHERE id = $1 AND ${s.fk} = $2 FOR UPDATE`,
    [id, parentId],
  );
  return rows[0] ? mapRow(rows[0]) : null;
}

export async function insertRepayment(
  q: Queryable,
  kind: SettlementKind,
  parentId: number,
  values: { date: string; amount: string; walletId: number; notes: string | null },
): Promise<void> {
  const s = SPECS[kind];
  await q.query(`INSERT INTO ${s.repayments} (${s.fk}, date, amount, wallet_id, notes) VALUES ($1, $2, $3, $4, $5)`, [
    parentId,
    values.date,
    values.amount,
    values.walletId,
    values.notes,
  ]);
}

export async function updateRepayment(q: Queryable, kind: SettlementKind, id: number, values: Record<string, unknown>): Promise<void> {
  const stmt = buildUpdate(SPECS[kind].repayments, id, values);
  if (stmt) await q.query(stmt.sql, stmt.params);
}

export async function deleteRepayment(q: Queryable, kind: SettlementKind, id: number): Promise<void> {
  await q.query(`DELETE FROM ${SPECS[kind].repayments} WHERE id = $1`, [id]);
}

export async function setStatus(q: Queryable, kind: SettlementKind, id: number, status: SettlementStatus): Promise<void> {
  await q.query(`UPDATE ${SPECS[kind].table} SET status = $1 WHERE id = $2 AND status <> $1`, [status, id]);
}

// ---------------------------------------------------------------- overview

/** Every record's principal / settled / status / due date — input for outstanding totals. */
export async function allPositions(q: Queryable, kind: SettlementKind) {
  const { rows } = await q.query<Row>(`SELECT status, principal, due_date, settled FROM (${select(SPECS[kind])}) t`);
  return mapRows<{ status: SettlementStatus; principal: string; dueDate: string | null; settled: string }>(rows);
}

export async function periodFlows(q: Queryable, kind: SettlementKind, range: DateRange) {
  const s = SPECS[kind];
  const { rows } = await q.query<{ principal: string; principal_count: number; repaid: string; repaid_count: number }>(
    `SELECT
       (SELECT coalesce(sum(principal), 0)::numeric(20,2) FROM ${s.table} WHERE date >= $1 AND date < $2) AS principal,
       (SELECT count(*)::int FROM ${s.table} WHERE date >= $1 AND date < $2) AS principal_count,
       (SELECT coalesce(sum(amount), 0)::numeric(20,2) FROM ${s.repayments} WHERE date >= $1 AND date < $2) AS repaid,
       (SELECT count(*)::int FROM ${s.repayments} WHERE date >= $1 AND date < $2) AS repaid_count`,
    [range.start, range.endExclusive],
  );
  return rows[0]!;
}
