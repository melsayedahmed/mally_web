/**
 * Monthly budget screen. Actual spending is SUM(expenses) per category in the
 * selected YEAR/MONTH; budgets resolve at read time (month budget, else the
 * category default), so editing / deleting an expense or changing a budget is
 * reflected immediately.
 */
import { type BudgetSet, FinancialRuleError, type MonthlyBudget, type Period, buildMonthlyBudget, periodRange } from '@pfm/shared';
import type { Database, Queryable } from '../db/client';
import { NotFoundError } from '../lib/errors';
import { getCategory, updateCategory } from '../repositories/reference.repo';
import { categoryTotalsForPeriod } from '../repositories/transactions.repo';

export async function getMonthlyBudget(q: Queryable, period: Period): Promise<MonthlyBudget> {
  const rows = await categoryTotalsForPeriod(q, periodRange(period), period);
  return buildMonthlyBudget(
    period,
    rows.map((r) => ({ ...r, actual: r.amount })),
  );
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
