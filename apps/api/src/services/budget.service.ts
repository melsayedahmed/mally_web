/**
 * Monthly budget screen. Actual spending is SUM(expenses) per category in the
 * selected YEAR/MONTH; budgets resolve at read time (month budget, else the
 * category default), so editing / deleting an expense or changing a budget is
 * reflected immediately.
 *
 * Budgets are amounts in the account's currency: they count its wallets'
 * expenses only. Spending in other currencies is listed apart
 * (otherCurrencies) — never added to a budget or converted.
 */
import { type BudgetSet, FinancialRuleError, type MonthlyBudget, type Period, buildMonthlyBudget, periodRange } from '@pfm/shared';
import type { Database, Queryable } from '../db/client';
import { NotFoundError } from '../lib/errors';
import { readMemo } from '../lib/read-memo';
import { type ReportView, currencyOnly } from './currency.service';
import { getCategory, updateCategory } from '../repositories/reference.repo';
import { categoryTotalsForPeriod, subcategoryTotalsForPeriod } from '../repositories/transactions.repo';
import { spendingSource } from '../repositories/spending.repo';

export async function getMonthlyBudget(q: Queryable, period: Period): Promise<MonthlyBudget> {
  return readMemo(`monthlyBudget:${period.year}-${period.month}`, () => readMonthlyBudget(q, period));
}

async function readMonthlyBudget(q: Queryable, period: Period): Promise<MonthlyBudget> {
  const view = await currencyOnly(q);
  const range = periodRange(period);
  const [rows, subs, others] = await Promise.all([categoryTotalsForPeriod(q, range, period, view), subcategoryTotalsForPeriod(q, range, view), otherCurrencySpending(q, range, view)]);
  return {
    ...buildMonthlyBudget(
      period,
      rows.map((r) => ({
        ...r,
        actual: r.amount,
        subcategories: subs.filter((s) => s.categoryId === r.id).map((s) => ({ id: s.id, name: s.name, monthlyBudget: s.monthlyBudget, actual: s.amount, count: s.count })),
      })),
    ),
    currency: view.currency,
    otherCurrencies: others,
  };
}

/** The month's expenses of wallets in other currencies than the budgets', per currency. */
async function otherCurrencySpending(q: Queryable, range: ReturnType<typeof periodRange>, view: ReportView) {
  const spending = await spendingSource(q);
  const { rows } = await q.query<{ currency: string; amount: string; count: number }>(
    `SELECT btrim(w.currency) AS currency, sum(t.amount)::numeric(20,2)::text AS amount, count(*) FILTER (WHERE t.amount > 0)::int AS count
       FROM ${spending} t JOIN wallets w ON w.id = t.wallet_id
      WHERE t.date >= $1 AND t.date < $2 AND w.currency <> $3
      GROUP BY w.currency ORDER BY w.currency`,
    [range.start, range.endExclusive, view.currency],
  );
  return rows;
}

export function setCategoryBudget(db: Database, categoryId: number, input: BudgetSet): Promise<MonthlyBudget> {
  return db.transaction(async (tx) => {
    const category = await getCategory(tx, categoryId);
    if (!category) throw new NotFoundError('التصنيف غير موجود');
    if (input.scope === 'default') {
      if (category.status === 'archived') {
        throw new FinancialRuleError('ARCHIVED_REFERENCE', `التصنيف "${category.name}" مؤرشف`);
      }
      await updateCategory(tx, categoryId, { monthlyBudget: input.amount });
    } else if (input.amount === null) {
      await tx.query('DELETE FROM budgets WHERE year = $1 AND month = $2 AND category_id = $3', [input.year, input.month, categoryId]);
    } else {
      await tx.query(
        `INSERT INTO budgets (year, month, category_id, amount) VALUES ($1, $2, $3, $4)
         ON CONFLICT (year, month, category_id) DO UPDATE SET amount = EXCLUDED.amount`,
        [input.year, input.month, categoryId, input.amount],
      );
    }
    return getMonthlyBudget(tx, { year: input.year, month: input.month });
  });
}
