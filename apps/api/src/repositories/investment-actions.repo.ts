/**
 * Corporate actions: SQL only, in the signed-in user's Row Level Security
 * scope (another account's rows are not found). Changes are kept in
 * audit_log by trigger.
 */
import type { CorporateActionInput, CorporateActionRecord } from '@pfm/shared';
import type { Queryable } from '../db/client';
import { mapRow, mapRows } from '../lib/rows';

const ACTION = `c.id, c.portfolio_id, p.name AS portfolio_name, c.asset_id, a.name AS asset_name, COALESCE(s.symbol, a.symbol) AS symbol, c.action_type, c.status,
  c.announcement_date, c.ex_date, c.record_date, c.effective_date, c.ratio_new::text AS ratio_new, c.ratio_base::text AS ratio_base, c.eligible_quantity,
  c.fraction_treatment, c.cash_in_lieu, c.target_asset_id, t.name AS target_asset_name, c.allocation_percent, c.subscription_price, c.subscription_start, c.subscription_end,
  c.exercise_transaction_id, c.exercised_quantity, c.source, c.source_reference, c.verification, c.notes, c.created_at, c.updated_at, c.applied_at, c.cancelled_at, c.cancel_reason`;
const FROM = `investment_corporate_actions c
  JOIN investment_portfolios p ON p.id = c.portfolio_id AND p.user_id = c.user_id
  JOIN investment_assets a ON a.id = c.asset_id AND a.user_id = c.user_id
  LEFT JOIN market_securities s ON s.id = a.security_id
  LEFT JOIN investment_assets t ON t.id = c.target_asset_id AND t.user_id = c.user_id`;

/** Exact ratios without trailing zeros (NUMERIC text keeps the scale). */
const trim = (r: CorporateActionRecord): CorporateActionRecord => ({
  ...r,
  ratioNew: r.ratioNew.includes('.') ? r.ratioNew.replace(/\.?0+$/, '') : r.ratioNew,
  ratioBase: r.ratioBase.includes('.') ? r.ratioBase.replace(/\.?0+$/, '') : r.ratioBase,
});

export async function listActions(q: Queryable, f: { portfolioId?: number } = {}): Promise<CorporateActionRecord[]> {
  const { rows } = await q.query(`SELECT ${ACTION} FROM ${FROM} ${f.portfolioId ? 'WHERE c.portfolio_id = $1' : ''} ORDER BY COALESCE(c.effective_date, c.subscription_end, c.ex_date, c.record_date) DESC NULLS LAST, c.id DESC`, f.portfolioId ? [f.portfolioId] : []);
  return mapRows<CorporateActionRecord>(rows).map(trim);
}

export async function getAction(q: Queryable, id: number, forUpdate = false): Promise<CorporateActionRecord | null> {
  const { rows } = await q.query(`SELECT ${ACTION} FROM ${FROM} WHERE c.id = $1${forUpdate ? ' FOR UPDATE OF c' : ''}`, [id]);
  return rows[0] ? trim(mapRow<CorporateActionRecord>(rows[0])) : null;
}

export async function findByRequest(q: Queryable, requestId: string): Promise<{ id: number; portfolioId: number } | null> {
  const { rows } = await q.query<{ id: number; portfolio_id: number }>('SELECT id, portfolio_id FROM investment_corporate_actions WHERE request_id = $1', [requestId]);
  return rows[0] ? { id: rows[0].id, portfolioId: rows[0].portfolio_id } : null;
}

/** A live (not cancelled) action of the same stock, type and date. */
export async function findSame(q: Queryable, v: { assetId: number; actionType: string; date: string | null }, exceptId?: number): Promise<number | null> {
  const { rows } = await q.query<{ id: number }>(
    `SELECT id FROM investment_corporate_actions
      WHERE asset_id = $1 AND action_type = $2 AND status <> 'cancelled' AND COALESCE(effective_date, subscription_end, ex_date, record_date) IS NOT DISTINCT FROM $3::date AND id <> $4`,
    [v.assetId, v.actionType, v.date, exceptId ?? 0],
  );
  return rows[0]?.id ?? null;
}

const definition = (v: CorporateActionInput) => ({
  announcement_date: v.announcementDate,
  ex_date: v.exDate,
  record_date: v.recordDate,
  effective_date: v.effectiveDate,
  ratio_new: v.ratioNew,
  ratio_base: v.ratioBase,
  eligible_quantity: 'eligibleQuantity' in v ? v.eligibleQuantity : null,
  fraction_treatment: v.fractionTreatment,
  cash_in_lieu: 'cashInLieu' in v ? v.cashInLieu : '0.00',
  target_asset_id: v.actionType === 'spinoff' ? v.targetAssetId : null,
  allocation_percent: v.actionType === 'spinoff' ? v.allocationPercent : null,
  subscription_price: v.actionType === 'rights' ? v.subscriptionPrice : null,
  subscription_start: v.actionType === 'rights' ? v.subscriptionStart : null,
  subscription_end: v.actionType === 'rights' ? v.subscriptionEnd : null,
  source: v.source,
  source_reference: v.sourceReference,
  verification: v.verification,
  notes: v.notes,
});

export async function insertAction(q: Queryable, portfolioId: number, v: CorporateActionInput): Promise<number> {
  const cols = { portfolio_id: portfolioId, asset_id: v.assetId, action_type: v.actionType, ...definition(v), request_id: v.requestId ?? null };
  const keys = Object.keys(cols);
  const { rows } = await q.query<{ id: number }>(`INSERT INTO investment_corporate_actions (${keys.join(', ')}) VALUES (${keys.map((_, i) => `$${i + 1}`).join(', ')}) RETURNING id`, Object.values(cols));
  return rows[0]!.id;
}

/** Change the terms of an action (its type, stock and status stay; the service checks the replayed history first). */
export async function updateAction(q: Queryable, id: number, v: CorporateActionInput): Promise<void> {
  const cols = definition(v);
  const keys = Object.keys(cols);
  await q.query(`UPDATE investment_corporate_actions SET ${keys.map((k, i) => `${k} = $${i + 1}`).join(', ')} WHERE id = $${keys.length + 1}`, [...Object.values(cols), id]);
}

/** Atomic status change: false when the action was not in the expected status (a repeated or concurrent request). */
export async function setStatus(q: Queryable, id: number, from: string, to: 'announced' | 'applied' | 'cancelled', reason: string | null = null): Promise<boolean> {
  const { rows } = await q.query<{ id: number }>(
    `UPDATE investment_corporate_actions
        SET status = $3,
            applied_at = CASE WHEN $3 = 'applied' THEN now() WHEN $3 = 'announced' THEN NULL ELSE applied_at END,
            cancelled_at = CASE WHEN $3 = 'cancelled' THEN now() ELSE NULL END,
            cancel_reason = CASE WHEN $3 = 'cancelled' THEN $4 ELSE NULL END
      WHERE id = $1 AND status = $2 RETURNING id`,
    [id, from, to, reason],
  );
  return rows.length > 0;
}

export async function setAllocation(q: Queryable, id: number, percent: string): Promise<void> {
  await q.query('UPDATE investment_corporate_actions SET allocation_percent = $1 WHERE id = $2', [percent, id]);
}

export async function setExercise(q: Queryable, id: number, transactionId: number, quantity: string): Promise<boolean> {
  const { rows } = await q.query<{ id: number }>(
    'UPDATE investment_corporate_actions SET exercise_transaction_id = $1, exercised_quantity = $2 WHERE id = $3 AND exercise_transaction_id IS NULL RETURNING id',
    [transactionId, quantity, id],
  );
  return rows.length > 0;
}

export async function clearExercise(q: Queryable, id: number): Promise<void> {
  await q.query('UPDATE investment_corporate_actions SET exercise_transaction_id = NULL, exercised_quantity = NULL WHERE id = $1', [id]);
}

/** The rights action whose exercise is this transaction. */
export async function actionForExercise(q: Queryable, transactionId: number): Promise<number | null> {
  const { rows } = await q.query<{ id: number }>('SELECT id FROM investment_corporate_actions WHERE exercise_transaction_id = $1', [transactionId]);
  return rows[0]?.id ?? null;
}

export async function assetHasActions(q: Queryable, assetId: number): Promise<boolean> {
  const { rows } = await q.query('SELECT 1 FROM investment_corporate_actions WHERE asset_id = $1 OR target_asset_id = $1 LIMIT 1', [assetId]);
  return rows.length > 0;
}

export async function auditOf(q: Queryable, id: number): Promise<{ action: string; oldData: unknown; newData: unknown; changedAt: string }[]> {
  const { rows } = await q.query(`SELECT action, old_data, new_data, changed_at FROM audit_log WHERE table_name = 'investment_corporate_actions' AND row_id = $1 ORDER BY changed_at DESC, id DESC`, [id]);
  return mapRows(rows);
}
