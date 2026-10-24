/**
 * Budget threshold notifications (25%, 50%, 75%, 100% of a month's budget).
 *
 * Runs after every successful change the user makes (and when the budget is
 * read), for the current month only, inside the user's request scope:
 * 1. the month's budget comes from the budget engine itself (the budget
 *    screen's numbers: the same spending, budgets and rules) — every
 *    budgeted category, and all of them together ("overall") when there are
 *    two or more;
 * 2. the thresholds reached are compared exactly on cents
 *    (budgetThresholdsReached);
 * 3. the ones not yet recorded for that budget and month are recorded in
 *    budget_threshold_alerts — its key makes each one once, even under
 *    concurrent requests (ON CONFLICT DO NOTHING, and only the rows this call
 *    inserted count);
 * 4. one notice per budget for the highest threshold newly reached (a jump
 *    from 10% to 80% records 25, 50 and 75 and says 75%), in the account's
 *    language and currency, unless budget notices are switched off.
 * Spending that falls and rises again in the same month notifies nothing
 * new; the next month starts afresh. Nothing here changes money.
 */
import {
  type BudgetThreshold,
  type IsoDate,
  type MoneyDisplay,
  budgetThresholdsReached,
  formatMoney,
} from '@pfm/shared';
import type { Queryable } from '../db/client';
import { getMonthlyBudget } from './budget.service';

interface Scope {
  key: string;
  categoryId: number | null;
  name: string | null;
  budget: string;
  spent: string;
}

export interface BudgetNotice {
  scopeKey: string;
  threshold: BudgetThreshold;
  /** Every threshold newly recorded for this budget (the notice names the highest). */
  thresholds: BudgetThreshold[];
  notified: boolean;
}

const MESSAGES: Record<'ar' | 'en', Record<BudgetThreshold, string>> = {
  ar: {
    25: 'استهلكت 25% من ميزانيتك.',
    50: 'استهلكت 50% من ميزانيتك.',
    75: 'استهلكت 75% من ميزانيتك، خليك منتبه لمصاريفك.',
    100: 'وصلت للحد الأقصى لميزانيتك أو تجاوزته.',
  },
  en: {
    25: "You've used 25% of your budget.",
    50: "You've used 50% of your budget.",
    75: "You've used 75% of your budget. Keep an eye on your spending.",
    100: "You've reached or exceeded your budget limit.",
  },
};

/** The notice's title and text in a language (also used by the web app to show it in the current language). */
export function budgetNoticeText(
  lang: 'ar' | 'en',
  n: { threshold: BudgetThreshold; name: string | null; spent: string; budget: string; currency: string },
): { title: string; message: string } {
  const money = (v: string) => formatMoney(v, { currency: n.currency, lang });
  if (lang === 'en') {
    return {
      title: n.name ? `Budget “${n.name}”: ${n.threshold}%` : `Overall budget: ${n.threshold}%`,
      message: `${MESSAGES.en[n.threshold]} Spent ${money(n.spent)} of ${money(n.budget)}.`,
    };
  }
  return {
    title: n.name ? `ميزانية «${n.name}»: ${n.threshold}%` : `الميزانية الإجمالية: ${n.threshold}%`,
    message: `${MESSAGES.ar[n.threshold]} الصرف ${money(n.spent)} من ${money(n.budget)}.`,
  };
}

/** Check the current month's budgets and notify newly reached thresholds. Returns what was recorded. */
export async function checkBudgetThresholds(q: Queryable, todayDate: IsoDate, display: MoneyDisplay): Promise<BudgetNotice[]> {
  const period = { year: Number(todayDate.slice(0, 4)), month: Number(todayDate.slice(5, 7)) };
  const periodKey = todayDate.slice(0, 7);
  const budget = await getMonthlyBudget(q, period);

  const scopes: Scope[] = budget.lines
    .filter((l) => l.budget !== null)
    .map((l) => ({ key: `category:${l.categoryId}`, categoryId: l.categoryId, name: l.name, budget: l.budget!, spent: l.actual }));
  // All budgeted categories together, once there is more than one (with one it is that category's budget).
  if (budget.totals.budgetedCount >= 2) {
    scopes.push({ key: 'overall', categoryId: null, name: null, budget: budget.totals.totalBudget, spent: budget.totals.totalActual });
  }
  if (!scopes.length) return [];

  const { rows: done } = await q.query<{ scope_key: string; threshold: number }>(
    'SELECT scope_key, threshold FROM budget_threshold_alerts WHERE period = $1',
    [periodKey],
  );
  const recorded = new Set(done.map((r) => `${r.scope_key}|${r.threshold}`));

  const notices: BudgetNotice[] = [];
  for (const s of scopes) {
    const fresh = budgetThresholdsReached(s.budget, s.spent).filter((t) => !recorded.has(`${s.key}|${t}`));
    if (!fresh.length) continue;
    const { rows } = await q.query<{ threshold: BudgetThreshold }>(
      `INSERT INTO budget_threshold_alerts (period, scope_key, threshold, spent, budget)
       SELECT $1, $2, t, $4, $5 FROM unnest($3::smallint[]) AS t
       ON CONFLICT (user_id, period, scope_key, threshold) DO NOTHING
       RETURNING threshold`,
      [periodKey, s.key, fresh, s.spent, s.budget],
    );
    const inserted = rows.map((r) => Number(r.threshold) as BudgetThreshold).sort((a, b) => a - b);
    if (!inserted.length) continue; // another request recorded them first
    const top = inserted[inserted.length - 1]!;
    const meta = { period: periodKey, scope: s.key, categoryId: s.categoryId, name: s.name, threshold: top, thresholds: inserted, spent: s.spent, budget: s.budget, currency: display.currency };
    const { title, message } = budgetNoticeText(display.lang, { threshold: top, name: s.name, spent: s.spent, budget: s.budget, currency: display.currency });
    const { rows: n } = await q.query<{ ok: boolean }>('SELECT notify_budget($1, $2, $3, $4, $5::jsonb) AS ok', [
      title,
      message,
      `/budget?year=${period.year}&month=${period.month}`,
      `budget:${periodKey}:${s.key}:${top}`,
      JSON.stringify(meta),
    ]);
    notices.push({ scopeKey: s.key, threshold: top, thresholds: inserted, notified: n[0]?.ok === true });
  }
  return notices;
}
