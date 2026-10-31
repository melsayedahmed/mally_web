/**
 * Income planning. Expected income is stored per YEAR/MONTH; actual income is
 * always SUM(income_transactions) for the month, read live — so adding,
 * editing or deleting income immediately changes the comparison.
 */
import { type IncomePlanYear, type MonthlyIncomePlanBulk, type MonthlyIncomePlanSet, buildIncomePlanYear, yearRange } from '@pfm/shared';
import type { Database, Queryable } from '../db/client';
import { monthlyTotalsForYear } from '../repositories/reporting.repo';
import { currencyOnly } from './currency.service';

async function plansForYear(q: Queryable, year: number): Promise<Map<number, string>> {
  const { rows } = await q.query<{ month: number; expected_amount: string }>(
    'SELECT month, expected_amount FROM monthly_income_plans WHERE year = $1',
    [year],
  );
  return new Map(rows.map((r) => [r.month, r.expected_amount]));
}

/** Expected income for one month, or null when the month has no plan. */
export async function planForMonth(q: Queryable, year: number, month: number): Promise<string | null> {
  const { rows } = await q.query<{ expected_amount: string }>(
    'SELECT expected_amount FROM monthly_income_plans WHERE year = $1 AND month = $2',
    [year, month],
  );
  return rows[0]?.expected_amount ?? null;
}

export async function getIncomePlanYear(q: Queryable, year: number): Promise<IncomePlanYear> {
  // Plans are amounts in the account's currency: compared with its own income.
  const [plans, actuals] = await Promise.all([plansForYear(q, year), monthlyTotalsForYear(q, yearRange(year), await currencyOnly(q))]);
  const actualByMonth = new Map(actuals.map((a) => [a.month, a.totalIncome]));
  return buildIncomePlanYear(
    year,
    Array.from({ length: 12 }, (_, i) => ({
      month: i + 1,
      expected: plans.get(i + 1) ?? null,
      actual: actualByMonth.get(i + 1) ?? '0',
    })),
  );
}

async function setMonth(q: Queryable, year: number, month: number, expected: string | null, notes?: string | null): Promise<void> {
  if (expected === null) {
    await q.query('DELETE FROM monthly_income_plans WHERE year = $1 AND month = $2', [year, month]);
    return;
  }
  await q.query(
    `INSERT INTO monthly_income_plans (year, month, expected_amount, notes) VALUES ($1, $2, $3, $4)
     ON CONFLICT (user_id, year, month) DO UPDATE
       SET expected_amount = EXCLUDED.expected_amount,
           notes = CASE WHEN $5 THEN EXCLUDED.notes ELSE monthly_income_plans.notes END`,
    [year, month, expected, notes ?? null, notes !== undefined],
  );
}

export function setMonthlyPlan(db: Database, year: number, month: number, input: MonthlyIncomePlanSet): Promise<IncomePlanYear> {
  return db.transaction(async (tx) => {
    await setMonth(tx, year, month, input.expectedAmount, input.notes);
    return getIncomePlanYear(tx, year);
  });
}

/** Set several months at once — all or nothing. */
export function setMonthlyPlans(db: Database, year: number, input: MonthlyIncomePlanBulk): Promise<IncomePlanYear> {
  return db.transaction(async (tx) => {
    for (const m of input.months) await setMonth(tx, year, m.month, m.expectedAmount);
    return getIncomePlanYear(tx, year);
  });
}
