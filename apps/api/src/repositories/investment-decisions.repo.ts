/**
 * Investment Decision Intelligence storage (migration 0101), in the user's Row
 * Level Security scope: a portfolio's exit rules and the last decision of each
 * held stock. Nothing here touches a transaction, quantity, price or balance.
 */
import type { Decision, ExitRules } from '@pfm/shared';
import type { Queryable } from '../db/client';

export async function getExitRules(q: Queryable, portfolioId: number): Promise<ExitRules | null> {
  const { rows } = await q.query<{ t1: number; t2: number; t3: number; stop: string; trailing: string | null; activation: string }>(
    `SELECT exit_target1_percent AS t1, exit_target2_percent AS t2, exit_target3_percent AS t3, exit_stop_loss_percent::text AS stop,
            exit_trailing_percent::text AS trailing, exit_trailing_activation_percent::text AS activation
       FROM investment_portfolios WHERE id = $1`,
    [portfolioId],
  );
  const r = rows[0];
  if (!r) return null;
  return { target1Exit: Number(r.t1), target2Exit: Number(r.t2), target3Exit: Number(r.t3), stopLossPercent: r.stop, trailingStopPercent: r.trailing, trailingActivationPercent: r.activation };
}

export async function setExitRules(q: Queryable, portfolioId: number, r: ExitRules): Promise<void> {
  await q.query(
    `UPDATE investment_portfolios SET exit_target1_percent = $1, exit_target2_percent = $2, exit_target3_percent = $3,
            exit_stop_loss_percent = $4, exit_trailing_percent = $5, exit_trailing_activation_percent = $6 WHERE id = $7`,
    [r.target1Exit, r.target2Exit, r.target3Exit, r.stopLossPercent, r.trailingStopPercent, r.trailingActivationPercent, portfolioId],
  );
}

export interface DecisionState {
  assetId: number;
  decision: Decision;
  episode: number;
  changedAt: string;
}

export async function listStates(q: Queryable, portfolioId: number): Promise<Map<number, DecisionState>> {
  const { rows } = await q.query<{ asset_id: number; decision: Decision; episode: number; changed_at: Date | string }>(
    'SELECT asset_id, decision, episode, changed_at FROM investment_decision_states WHERE portfolio_id = $1',
    [portfolioId],
  );
  return new Map(rows.map((r) => [r.asset_id, { assetId: r.asset_id, decision: r.decision, episode: r.episode, changedAt: new Date(r.changed_at).toISOString() }]));
}

/** Insert or update a stock's decision; a different decision starts a new episode. Returns the stored state. */
export async function saveState(q: Queryable, v: { portfolioId: number; assetId: number; decision: Decision; price: string | null; priceDate: string | null }): Promise<DecisionState> {
  const { rows } = await q.query<{ asset_id: number; decision: Decision; episode: number; changed_at: Date | string }>(
    `INSERT INTO investment_decision_states (portfolio_id, asset_id, decision, price, price_date)
     VALUES ($1, $2, $3, $4, $5)
     ON CONFLICT (asset_id) DO UPDATE SET
       episode = investment_decision_states.episode + CASE WHEN investment_decision_states.decision <> EXCLUDED.decision THEN 1 ELSE 0 END,
       changed_at = CASE WHEN investment_decision_states.decision <> EXCLUDED.decision THEN now() ELSE investment_decision_states.changed_at END,
       decision = EXCLUDED.decision, price = EXCLUDED.price, price_date = EXCLUDED.price_date, evaluated_at = now()
     RETURNING asset_id, decision, episode, changed_at`,
    [v.portfolioId, v.assetId, v.decision, v.price, v.priceDate],
  );
  const r = rows[0]!;
  return { assetId: r.asset_id, decision: r.decision, episode: r.episode, changedAt: new Date(r.changed_at).toISOString() };
}

/** States of stocks no longer held in the portfolio are removed (a later buy starts afresh). */
export async function deleteStatesExcept(q: Queryable, portfolioId: number, keep: readonly number[]): Promise<void> {
  await q.query('DELETE FROM investment_decision_states WHERE portfolio_id = $1 AND NOT (asset_id = ANY($2::int[]))', [portfolioId, keep]);
}

export async function notifyDecision(q: Queryable, assetId: number, key: string, title: string, message: string): Promise<boolean> {
  const { rows } = await q.query<{ created: boolean }>('SELECT notify_investment_decision($1, $2, $3, $4) AS created', [assetId, key, title, message]);
  return rows[0]?.created ?? false;
}
