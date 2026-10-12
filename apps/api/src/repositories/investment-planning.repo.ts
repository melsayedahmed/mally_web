/**
 * Investment goals and concentration alerts: SQL only, in the signed-in
 * user's Row Level Security scope (another account's rows are not found).
 */
import type { ConcentrationAlertState, ConcentrationBreach, ConcentrationLevel, DividendGoalPeriod, InvestmentGoalInput, InvestmentGoalStoredStatus, InvestmentGoalType, IsoDate } from '@pfm/shared';
import type { Queryable } from '../db/client';
import { mapRow, mapRows } from '../lib/rows';

// ---------------------------------------------------------------- goals

export interface GoalRow {
  id: number;
  name: string;
  goalType: InvestmentGoalType;
  targetAmount: string;
  targetDate: IsoDate | null;
  startDate: IsoDate | null;
  dividendPeriod: DividendGoalPeriod | null;
  notes: string | null;
  status: InvestmentGoalStoredStatus;
  lockedAt: string | null;
  lockedAmount: string | null;
  portfolioIds: number[];
  createdAt: string;
  updatedAt: string;
}

const GOAL = `g.id, g.name, g.goal_type, g.target_amount, g.target_date, g.start_date, g.dividend_period, g.notes, g.status, g.locked_at, g.locked_amount, g.created_at, g.updated_at,
  COALESCE((SELECT array_agg(gp.portfolio_id ORDER BY gp.portfolio_id) FROM investment_goal_portfolios gp WHERE gp.goal_id = g.id), '{}') AS portfolio_ids`;

export async function listGoals(q: Queryable): Promise<GoalRow[]> {
  const { rows } = await q.query(`SELECT ${GOAL} FROM investment_goals g ORDER BY g.created_at, g.id`);
  return mapRows(rows);
}

export async function getGoal(q: Queryable, id: number, forUpdate = false): Promise<GoalRow | null> {
  const { rows } = await q.query(`SELECT ${GOAL} FROM investment_goals g WHERE g.id = $1${forUpdate ? ' FOR UPDATE OF g' : ''}`, [id]);
  return rows[0] ? mapRow(rows[0]) : null;
}

export async function countGoals(q: Queryable): Promise<number> {
  const { rows } = await q.query<{ n: number }>('SELECT count(*)::int AS n FROM investment_goals');
  return rows[0]!.n;
}

const goalValues = (v: InvestmentGoalInput) => [v.name, v.goalType, v.targetAmount, v.targetDate, v.startDate, v.dividendPeriod, v.notes];

export async function insertGoal(q: Queryable, v: InvestmentGoalInput): Promise<number> {
  const { rows } = await q.query<{ id: number }>(
    'INSERT INTO investment_goals (name, goal_type, target_amount, target_date, start_date, dividend_period, notes) VALUES ($1, $2, $3, $4, $5, $6, $7) RETURNING id',
    goalValues(v),
  );
  return rows[0]!.id;
}

/** Update the definition; `unlock` returns a locked goal to active (its target or measure changed). */
export async function updateGoal(q: Queryable, id: number, v: InvestmentGoalInput, unlock: boolean): Promise<void> {
  await q.query(
    `UPDATE investment_goals SET name = $1, goal_type = $2, target_amount = $3, target_date = $4, start_date = $5, dividend_period = $6, notes = $7
       ${unlock ? `, status = CASE WHEN status = 'locked' THEN 'active' ELSE status END, locked_at = NULL, locked_amount = NULL` : ''}
     WHERE id = $8`,
    [...goalValues(v), id],
  );
}

export async function setGoalPortfolios(q: Queryable, goalId: number, portfolioIds: readonly number[]): Promise<void> {
  await q.query('DELETE FROM investment_goal_portfolios WHERE goal_id = $1', [goalId]);
  for (const pid of portfolioIds) await q.query('INSERT INTO investment_goal_portfolios (goal_id, portfolio_id) VALUES ($1, $2)', [goalId, pid]);
}

export async function setGoalStatus(q: Queryable, id: number, status: InvestmentGoalStoredStatus, lock?: { amount: string } | null): Promise<void> {
  if (lock) await q.query(`UPDATE investment_goals SET status = $1, locked_at = now(), locked_amount = $2 WHERE id = $3`, [status, lock.amount, id]);
  else if (lock === null) await q.query('UPDATE investment_goals SET status = $1, locked_at = NULL, locked_amount = NULL WHERE id = $2', [status, id]);
  else await q.query('UPDATE investment_goals SET status = $1 WHERE id = $2', [status, id]);
}

export async function deleteGoal(q: Queryable, id: number): Promise<void> {
  await q.query('DELETE FROM investment_goals WHERE id = $1', [id]);
}

// ---------------------------------------------------------------- concentration alerts

export interface ConcentrationAlertRow {
  id: number;
  portfolioId: number;
  portfolioName: string;
  scope: 'stock' | 'sector';
  subjectKey: string;
  label: string;
  level: ConcentrationLevel;
  weight: string;
  threshold: string;
  state: ConcentrationAlertState;
  episode: number;
  priceDate: IsoDate | null;
  stale: boolean;
  complete: boolean;
  detectedAt: string;
  checkedAt: string;
  acknowledgedAt: string | null;
  acknowledgedWeight: string | null;
  acknowledgedLevel: ConcentrationLevel | null;
  resolvedAt: string | null;
}

const ALERT = `c.id, c.portfolio_id, p.name AS portfolio_name, c.scope, c.subject_key, c.label, c.level, c.weight, c.threshold, c.state, c.episode, c.price_date, c.stale, c.complete,
  c.detected_at, c.checked_at, c.acknowledged_at, c.acknowledged_weight, c.acknowledged_level, c.resolved_at`;
const ALERT_FROM = 'investment_concentration_alerts c JOIN investment_portfolios p ON p.id = c.portfolio_id AND p.user_id = c.user_id';

/** Every alert of a portfolio (all states). */
export async function listConcentrationAlerts(q: Queryable, portfolioId: number): Promise<ConcentrationAlertRow[]> {
  const { rows } = await q.query(`SELECT ${ALERT} FROM ${ALERT_FROM} WHERE c.portfolio_id = $1 ORDER BY c.id`, [portfolioId]);
  return mapRows(rows);
}

export async function getConcentrationAlert(q: Queryable, id: number): Promise<ConcentrationAlertRow | null> {
  const { rows } = await q.query(`SELECT ${ALERT} FROM ${ALERT_FROM} WHERE c.id = $1`, [id]);
  return rows[0] ? mapRow(rows[0]) : null;
}

const breachValues = (b: ConcentrationBreach, complete: boolean) => [b.label, b.level, b.weight, b.threshold, b.priceDate, b.stale, complete];

export async function insertConcentrationAlert(q: Queryable, portfolioId: number, b: ConcentrationBreach, complete: boolean): Promise<number | null> {
  const { rows } = await q.query<{ id: number }>(
    `INSERT INTO investment_concentration_alerts (portfolio_id, scope, subject_key, label, level, weight, threshold, price_date, stale, complete)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)
     ON CONFLICT (portfolio_id, scope, subject_key) DO NOTHING RETURNING id`,
    [portfolioId, b.scope, b.key, ...breachValues(b, complete)],
  );
  return rows[0]?.id ?? null;
}

/** A new episode: open again, notified once more. */
export async function reopenConcentrationAlert(q: Queryable, id: number, b: ConcentrationBreach, complete: boolean): Promise<void> {
  await q.query(
    `UPDATE investment_concentration_alerts
        SET label = $1, level = $2, weight = $3, threshold = $4, price_date = $5, stale = $6, complete = $7,
            state = 'open', episode = episode + 1, detected_at = now(), checked_at = now(),
            acknowledged_at = NULL, acknowledged_weight = NULL, acknowledged_level = NULL, resolved_at = NULL
      WHERE id = $8`,
    [...breachValues(b, complete), id],
  );
}

/** Same episode: the current figures only. */
export async function refreshConcentrationAlert(q: Queryable, id: number, b: ConcentrationBreach, complete: boolean): Promise<void> {
  await q.query(
    `UPDATE investment_concentration_alerts SET label = $1, level = $2, weight = $3, threshold = $4, price_date = $5, stale = $6, complete = $7, checked_at = now() WHERE id = $8`,
    [...breachValues(b, complete), id],
  );
}

export async function resolveConcentrationAlert(q: Queryable, id: number): Promise<void> {
  await q.query(`UPDATE investment_concentration_alerts SET state = 'resolved', resolved_at = now(), acknowledged_at = NULL, checked_at = now() WHERE id = $1`, [id]);
}

export async function acknowledgeConcentrationAlert(q: Queryable, id: number): Promise<boolean> {
  const { rows } = await q.query<{ id: number }>(
    `UPDATE investment_concentration_alerts SET state = 'acknowledged', acknowledged_at = now(), acknowledged_weight = weight, acknowledged_level = level
      WHERE id = $1 AND state = 'open' RETURNING id`,
    [id],
  );
  return rows.length > 0;
}

export async function notifyConcentrationAlert(q: Queryable, id: number, title: string, message: string): Promise<boolean> {
  const { rows } = await q.query<{ created: boolean }>('SELECT notify_concentration_alert($1, $2, $3) AS created', [id, title, message]);
  return rows[0]?.created ?? false;
}
