/**
 * Expense calculations. An expense decreases a wallet and is the only
 * movement counted as spending (monthly / annual / category / budget /
 * daily / dashboard / reports).
 */
import type { IsoDate } from '../dates';
import type { MasterStatus } from '../enums';
import { Money, type MoneyInput, type MoneyString, toPercentString } from '../money';
import { type Period, periodLabel, periodRange } from '../period';
import { type CountedAmountInput, type CountedBreakdownLine, breakdownLines, sumAmounts, sumBy } from './aggregate';
import {
  type BudgetEvaluation,
  type BudgetTotals,
  type CategoryBudgetSource,
  budgetTotals,
  evaluateBudget,
  resolveCategoryBudget,
} from './budget';
import { type DailyAmountInput, type DailyTotal, dailyTotals, peakDay } from './daily';

export interface ExpenseAmount {
  categoryId: number;
  amount: MoneyInput;
}

export function totalExpenses(items: Iterable<{ amount: MoneyInput }>): MoneyString {
  return sumAmounts(items).toString();
}

export function expensesByCategory(items: Iterable<ExpenseAmount>): Map<number, MoneyString> {
  const grouped = sumBy(items, (i) => i.categoryId, (i) => i.amount);
  return new Map([...grouped].map(([k, v]) => [k, v.toString()]));
}

// ---------------------------------------------------------------- top N

export interface RankableExpense {
  id: number;
  date: IsoDate;
  amount: MoneyInput;
}

/**
 * The `n` largest individual expenses, ranked 1..n. Ordered by amount
 * (descending); ties go to the more recent date, then the later record, so
 * the ranking is deterministic.
 */
export function topExpenses<T extends RankableExpense>(
  items: Iterable<T>,
  n = 5,
): (Omit<T, 'amount'> & { rank: number; amount: MoneyString })[] {
  return [...items]
    .map((item) => ({ item, money: Money.of(item.amount) }))
    .sort(
      (a, b) =>
        b.money.compare(a.money) ||
        (a.item.date < b.item.date ? 1 : a.item.date > b.item.date ? -1 : b.item.id - a.item.id),
    )
    .slice(0, n)
    .map(({ item, money }, i) => ({ ...item, rank: i + 1, amount: money.toString() }));
}

// ---------------------------------------------------------------- monthly summary

export interface ExpenseCategoryTotalsInput extends CountedAmountInput {
  color: string;
  status: MasterStatus;
  monthlyBudget: MoneyInput | null;
  /** Explicit budget for this YEAR/MONTH (null = none). */
  periodBudget: MoneyInput | null;
  /** Its subcategories' totals (part of the category's amount). */
  subcategories?: CountedAmountInput[];
}

export interface ExpenseCategoryLine extends CountedBreakdownLine {
  color: string;
  status: MasterStatus;
  /** Budget usage for the category; null when it has no budget this month. */
  budget: BudgetEvaluation | null;
  /**
   * The category's spending by subcategory (share of the category), largest first; what is left of the category's
   * amount is «بدون تصنيف فرعي». Empty when none was used (absent from older responses).
   */
  subcategories?: CountedBreakdownLine[];
}

export interface TopExpenseInput extends RankableExpense {
  /** The expense as recorded, in its wallet's currency (`amount` is in the report's: they differ only in a consolidated view). */
  currency?: string;
  originalAmount?: MoneyString;
  categoryId: number;
  categoryName: string;
  categoryColor: string;
  walletName: string;
  notes: string | null;
  description: string | null;
}

export type TopExpense = Omit<TopExpenseInput, 'amount'> & { rank: number; amount: MoneyString };

export interface ExpenseSummaryInput {
  period: Period;
  /** Every category with its actual total/count in the period. */
  categories: ExpenseCategoryTotalsInput[];
  wallets: CountedAmountInput[];
  daily: DailyAmountInput[];
  annualTotal: MoneyInput;
  /** Individual expenses of the period, for the top-5 ranking. */
  expenses: TopExpenseInput[];
}

export interface ExpenseSummary {
  period: Period;
  label: string;
  range: { start: string; end: string };
  /** SUM(expenses WHERE YEAR(date) = year AND MONTH(date) = month) */
  total: MoneyString;
  count: number;
  dailyAverage: MoneyString;
  annualTotal: MoneyString;
  daily: DailyTotal[];
  peakDay: DailyTotal | null;
  byCategory: ExpenseCategoryLine[];
  byWallet: CountedBreakdownLine[];
  top: TopExpense[];
  /** Budget totals across budgeted categories; null when nothing is budgeted. */
  budget: BudgetTotals | null;
}

/** «x» as a percent of the category's amount, as the other shares are written (null when the category has none). */
const shareOf = (part: MoneyInput, whole: MoneyInput) => toPercentString(Money.of(part).ratioTo(Money.of(whole)));

export function buildExpenseSummary(input: ExpenseSummaryInput): ExpenseSummary {
  const range = periodRange(input.period);
  const total = Money.sum(input.categories.map((c) => c.amount));
  const count = input.categories.reduce((n, c) => n + c.count, 0);
  const daily = dailyTotals(range, input.daily);

  const budgets = new Map(
    input.categories.map((c) => {
      const source: CategoryBudgetSource = {
        categoryId: c.id,
        categoryStatus: c.status,
        monthlyBudget: c.monthlyBudget,
        periodOverride: c.periodBudget,
      };
      return [c.id, resolveCategoryBudget(source)];
    }),
  );

  const byCategory = breakdownLines(input.categories, (c) => (budgets.get(c.id) ?? null) !== null).map((c) => {
    const b = budgets.get(c.id) ?? null;
    return {
      id: c.id,
      name: c.name,
      amount: c.amount,
      count: c.count,
      sharePercent: c.sharePercent,
      color: c.color,
      status: c.status,
      budget: b === null ? null : evaluateBudget(b, c.amount),
      subcategories: breakdownLines(c.subcategories ?? []).map((x) => ({ id: x.id, name: x.name, amount: x.amount, count: x.count, sharePercent: shareOf(x.amount, c.amount) })),
    };
  });

  // Unbudgeted spending is passed too, so the totals report it separately (unbudgetedActual).
  const evaluations = byCategory.map((c) => c.budget ?? evaluateBudget(null, c.amount));
  const hasBudgets = byCategory.some((c) => c.budget !== null);
  return {
    period: input.period,
    label: periodLabel(input.period),
    range: { start: range.start, end: range.end },
    total: total.toString(),
    count,
    dailyAverage: total.dividedBy(daily.length).toString(),
    annualTotal: Money.of(input.annualTotal).toString(),
    daily,
    peakDay: peakDay(daily),
    byCategory,
    byWallet: breakdownLines(input.wallets),
    top: topExpenses(input.expenses, 5),
    budget: hasBudgets ? budgetTotals(evaluations) : null,
  };
}
