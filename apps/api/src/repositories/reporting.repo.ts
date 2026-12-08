/**
 * Read-only aggregates for dashboards and reports. All sums are exact NUMERIC
 * sums done by PostgreSQL; combining them is left to the financial engine.
 * Amounts are read through a report view (currency.service): one currency's
 * own rows, or every currency converted into one.
 */
import type { CategoryBudgetSource, DateRange, MasterStatus, Period } from '@pfm/shared';
import type { Queryable } from '../db/client';
import { type ReportView, viewJoin } from '../services/currency.service';
import { spendingSource } from './spending.repo';

export interface NamedTotal {
  id: number;
  name: string;
  amount: string;
}

export async function incomeBySourceInRange(q: Queryable, range: DateRange, view: ReportView): Promise<NamedTotal[]> {
  const { rows } = await q.query<NamedTotal>(
    `SELECT s.id, s.name, sum(round(t.amount * fx.factor, 2))::numeric(20,2) AS amount
       FROM income_transactions t JOIN income_sources s ON s.id = t.income_source_id
       JOIN wallets w ON w.id = t.wallet_id ${viewJoin(view, 'w')}
      WHERE t.date >= $1 AND t.date < $2
      GROUP BY s.id, s.name`,
    [range.start, range.endExclusive],
  );
  return rows;
}

export async function expensesByCategoryInRange(q: Queryable, range: DateRange, view: ReportView): Promise<NamedTotal[]> {
  // Spending: expenses less refunds in the month the money came back (P1·S10).
  const spending = await spendingSource(q);
  const { rows } = await q.query<NamedTotal>(
    `SELECT c.id, c.name, sum(round(t.amount * fx.factor, 2))::numeric(20,2) AS amount
       FROM ${spending} t JOIN expense_categories c ON c.id = t.category_id
       JOIN wallets w ON w.id = t.wallet_id ${viewJoin(view, 'w')}
      WHERE t.date >= $1 AND t.date < $2
      GROUP BY c.id, c.name`,
    [range.start, range.endExclusive],
  );
  return rows;
}

/**
 * Raw budget inputs for a period: every category's status and default monthly
 * budget, plus the explicit budget for that YEAR/MONTH if one exists. The
 * precedence rule lives in the engine (resolveCategoryBudgets).
 */
export async function categoryBudgetSources(q: Queryable, period: Period): Promise<CategoryBudgetSource[]> {
  const { rows } = await q.query<{ id: number; status: MasterStatus; monthly_budget: string | null; override: string | null }>(
    `SELECT c.id, c.status, c.monthly_budget, b.amount AS override
       FROM expense_categories c
       LEFT JOIN budgets b ON b.category_id = c.id AND b.year = $1 AND b.month = $2`,
    [period.year, period.month],
  );
  return rows.map((r) => ({
    categoryId: r.id,
    categoryStatus: r.status,
    monthlyBudget: r.monthly_budget,
    periodOverride: r.override,
  }));
}

/** Per-month income and expense totals for a year, grouped by MONTH(date). */
export async function monthlyTotalsForYear(
  q: Queryable,
  range: DateRange,
  view: ReportView,
): Promise<{ month: number; totalIncome: string; totalExpenses: string }[]> {
  const spending = await spendingSource(q);
  const { rows } = await q.query<{ month: number; income: string; expenses: string }>(
    `SELECT month, sum(income)::numeric(20,2) AS income, sum(expenses)::numeric(20,2) AS expenses FROM (
       SELECT EXTRACT(MONTH FROM t.date)::int AS month, round(t.amount * fx.factor, 2) AS income, 0::numeric AS expenses
         FROM income_transactions t JOIN wallets w ON w.id = t.wallet_id ${viewJoin(view, 'w')}
        WHERE t.date >= $1 AND t.date < $2
       UNION ALL
       SELECT EXTRACT(MONTH FROM t.date)::int, 0, round(t.amount * fx.factor, 2)
         FROM ${spending} t JOIN wallets w ON w.id = t.wallet_id ${viewJoin(view, 'w')}
        WHERE t.date >= $1 AND t.date < $2
     ) t GROUP BY month ORDER BY month`,
    [range.start, range.endExclusive],
  );
  return rows.map((r) => ({ month: r.month, totalIncome: r.income, totalExpenses: r.expenses }));
}
