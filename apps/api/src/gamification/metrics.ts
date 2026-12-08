/**
 * Behaviour metrics for challenges and achievements, computed from the
 * user's own records (Row Level Security scope) — never reported by the
 * client. Days are calendar days in the application timezone (the database
 * session's timezone), so "today", a week (Saturday–Friday) and a month
 * mean the same thing everywhere in the app.
 *
 * Savings
 *   Savings wallets are the wallets the user marked as such. A flow is
 *   money entering them from outside (income received there, a transfer in
 *   from a non-savings wallet) minus money leaving them (a transfer out to a
 *   non-savings wallet, an expense paid from them). Transfers between two
 *   savings wallets are neither. A "contribution day" is a day (when the
 *   records were entered) on which total savings reached a new high: taking
 *   money out and putting it back never counts twice, and back-dating a
 *   record doesn't create a past contribution day.
 *
 * Debts
 *   A repayment counts only when it was entered on a later day than its
 *   debt: creating a debt and repaying it at once earns nothing, and no
 *   challenge ever rewards borrowing.
 */
import { Money, type MoneyString, type Period, addMonths } from '@pfm/shared';
import type { Queryable } from '../db/client';
import { getMonthlyBudget } from '../services/budget.service';
import { spendingSource } from '../repositories/spending.repo';

export interface SavingsMetrics {
  wallets: number;
  /** Contribution days (YYYY-MM-DD, ascending). */
  contributionDays: string[];
  /** Net saving by financial month ("YYYY-MM"), from `fromMonth` on. */
  netByMonth: Map<string, MoneyString>;
  /** Net saving entered since the emergency fund was set. */
  emergencySaved: MoneyString;
}

export async function savingsMetrics(q: Queryable, fromMonth: string, emergencyStartedAt: string | null): Promise<SavingsMetrics> {
  const { rows } = await q.query<{ k: 'day' | 'month' | 'emergency' | 'wallets'; key: string; v: string }>(
    // Savings wallets in the account's currency: the targets and the savings they count are amounts in it
    // (a savings wallet in another currency is never added to them). Money arriving from another currency counts as received.
    `WITH sw AS (SELECT id FROM wallets WHERE is_savings AND currency = account_currency()),
     f AS (
       SELECT created_at, date, amount FROM income_transactions WHERE wallet_id IN (SELECT id FROM sw)
       UNION ALL SELECT created_at, date, coalesce(to_amount, amount) FROM wallet_transfers
         WHERE to_wallet_id IN (SELECT id FROM sw) AND from_wallet_id NOT IN (SELECT id FROM sw)
       UNION ALL SELECT created_at, date, -amount FROM wallet_transfers
         WHERE from_wallet_id IN (SELECT id FROM sw) AND to_wallet_id NOT IN (SELECT id FROM sw)
       UNION ALL SELECT created_at, date, -amount FROM ${await spendingSource(q)} WHERE wallet_id IN (SELECT id FROM sw)
     )
     SELECT 'day' AS k, created_at::date::text AS key, sum(amount)::text AS v FROM f GROUP BY 2
     UNION ALL SELECT 'month', to_char(date, 'YYYY-MM'), sum(amount)::text FROM f WHERE date >= $1::date GROUP BY 2
     UNION ALL SELECT 'emergency', '', coalesce(sum(amount), 0)::text FROM f WHERE $2::timestamptz IS NOT NULL AND created_at >= $2::timestamptz
     UNION ALL SELECT 'wallets', '', count(*)::text FROM sw`,
    [`${fromMonth}-01`, emergencyStartedAt],
  );
  const days = rows.filter((r) => r.k === 'day').sort((a, b) => (a.key < b.key ? -1 : 1));
  const contributionDays: string[] = [];
  let total = Money.zero();
  let high = Money.zero();
  for (const d of days) {
    total = total.plus(d.v);
    if (total.gt(high)) {
      high = total;
      contributionDays.push(d.key);
    }
  }
  return {
    wallets: Number(rows.find((r) => r.k === 'wallets')?.v ?? 0),
    contributionDays,
    netByMonth: new Map(rows.filter((r) => r.k === 'month').map((r) => [r.key, Money.of(r.v).toString()])),
    emergencySaved: Money.of(rows.find((r) => r.k === 'emergency')?.v ?? '0').toString(),
  };
}

export interface RecordMetrics {
  debts: number;
  open_debts: number;
  verified_repayments: number;
  debts_cleared: number;
  has_salary_schedule: boolean;
  active_days: number;
  reviews_month: number;
  /** Calendar months in which the user completed a review (reviewing several months at once counts once). */
  review_months: number;
  expenses_today: number;
}

export async function recordMetrics(q: Queryable, day: string): Promise<RecordMetrics> {
  const { rows } = await q.query<RecordMetrics>(
    `SELECT (SELECT count(*) FROM debts)::int AS debts,
            (SELECT count(*) FROM debts WHERE status <> 'settled')::int AS open_debts,
            (SELECT count(*) FROM debt_repayments r JOIN debts d ON d.id = r.debt_id WHERE r.created_at::date > d.created_at::date)::int AS verified_repayments,
            (SELECT count(*) FROM debts d WHERE d.status = 'settled'
                AND EXISTS (SELECT 1 FROM debt_repayments r WHERE r.debt_id = d.id AND r.created_at::date > d.created_at::date))::int AS debts_cleared,
            EXISTS (SELECT 1 FROM salary_schedules) AS has_salary_schedule,
            (SELECT count(DISTINCT day) FROM gamification_activity)::int AS active_days,
            (SELECT count(*) FROM financial_reviews
              WHERE reviewed_at >= date_trunc('month', $1::date) AND reviewed_at < date_trunc('month', $1::date) + interval '1 month')::int AS reviews_month,
            (SELECT count(DISTINCT to_char(reviewed_at, 'YYYY-MM')) FROM financial_reviews)::int AS review_months,
            (SELECT count(*) FROM expense_transactions WHERE created_at >= $1::date AND created_at < $1::date + 1)::int AS expenses_today`,
    [day],
  );
  return rows[0]!;
}

/** Days with each activity feature today, this week and this month. */
export async function featureDays(q: Queryable, day: string, week: string, monthStart: string): Promise<Map<string, { today: number; week: number; month: number }>> {
  const { rows } = await q.query<{ feature: string; today: number; week: number; month: number }>(
    `SELECT feature,
            count(*) FILTER (WHERE day = $1::date)::int AS today,
            count(*) FILTER (WHERE day >= $2::date AND day < $2::date + 7)::int AS week,
            count(*) FILTER (WHERE day >= $3::date AND day < ($3::date + interval '1 month'))::int AS month
       FROM gamification_activity WHERE day >= least($2::date, $3::date) GROUP BY feature`,
    [day, week, monthStart],
  );
  return new Map(rows.map((r) => [r.feature, r]));
}

/**
 * Whether a month counts for budget challenges, and whether every budget
 * held (actual ≤ budget). It counts only when the month had spending and a
 * budget had been set before the month ended — a budget set afterwards (to
 * fit what was already spent) can't win a past month.
 */
export async function budgetMonth(q: Queryable, period: Period): Promise<{ budgeted: boolean; withinAll: boolean }> {
  const start = `${period.year}-${String(period.month).padStart(2, '0')}-01`;
  const [{ totals }, { rows }] = await Promise.all([
    getMonthlyBudget(q, period),
    q.query<{ spent: boolean; planned: boolean }>(
      `SELECT EXISTS (SELECT 1 FROM expense_transactions WHERE date >= $1::date AND date < ($1::date + interval '1 month')) AS spent,
              (EXISTS (SELECT 1 FROM budgets WHERE created_at < ($1::date + interval '1 month'))
               OR EXISTS (SELECT 1 FROM xp_transactions WHERE action = 'budget_set' AND day < ($1::date + interval '1 month'))) AS planned`,
      [start],
    ),
  ]);
  const budgeted = totals.budgetedCount > 0 && rows[0]!.spent && rows[0]!.planned;
  return { budgeted, withinAll: budgeted && totals.overBudgetCount === 0 };
}

/** Consecutive completed months, back from last month, in which every budget held (up to `max`). */
export async function budgetMonthsRun(q: Queryable, monthStart: string, max: number): Promise<number> {
  let run = 0;
  for (let i = 1; i <= max; i++) {
    const m = addMonths(monthStart, -i);
    const r = await budgetMonth(q, { year: Number(m.slice(0, 4)), month: Number(m.slice(5, 7)) });
    if (!r.withinAll) break;
    run++;
  }
  return run;
}

// ---------------------------------------------------------------- the user's savings targets

export interface SavingsTargets {
  /** Monthly target rows: the amount in force from each period on (null = none). */
  monthly: { period: string; amount: MoneyString | null }[];
  emergencyTarget: MoneyString | null;
  emergencyStartedAt: string | null;
}

export async function savingsTargets(q: Queryable): Promise<SavingsTargets> {
  const [monthly, goal] = await Promise.all([
    q.query<{ period: string; amount: string | null }>('SELECT period, amount FROM savings_monthly_targets ORDER BY period'),
    q.query<{ emergency_fund_target: string | null; emergency_started_at: Date | null }>('SELECT emergency_fund_target, emergency_started_at FROM savings_goals'),
  ]);
  const g = goal.rows[0];
  return {
    monthly: monthly.rows.map((r) => ({ period: r.period, amount: r.amount === null ? null : Money.of(r.amount).toString() })),
    emergencyTarget: g?.emergency_fund_target ? Money.of(g.emergency_fund_target).toString() : null,
    emergencyStartedAt: g?.emergency_started_at ? new Date(g.emergency_started_at).toISOString() : null,
  };
}

/** The monthly target in force in `month` ("YYYY-MM"). */
export function monthlyTargetFor(t: SavingsTargets, month: string): MoneyString | null {
  let amount: MoneyString | null = null;
  for (const r of t.monthly) if (r.period <= month) amount = r.amount;
  return amount;
}

/** Whole percent of `part` over `whole` (floor), capped at 100; null without a positive whole. */
export function percentOf(part: MoneyString, whole: MoneyString | null): number | null {
  if (whole === null || !Money.of(whole).isPositive()) return null;
  if (!Money.of(part).isPositive()) return 0;
  const cents = (v: MoneyString) => BigInt(Money.of(v).toString().replace('.', ''));
  return Math.min(100, Number((cents(part) * 100n) / cents(whole)));
}
