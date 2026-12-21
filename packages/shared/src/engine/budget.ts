/**
 * Monthly budgets.
 *
 *   Actual    = SUM(expenses of the category in the selected YEAR/MONTH)
 *   Remaining = Budget − Actual
 *   Usage     = Actual ÷ Budget        (null when Budget = 0 — never divides by zero)
 *
 *   Status:  Usage > 100%            → over_budget
 *            80% ≤ Usage ≤ 100%      → near_limit
 *            otherwise               → normal
 *
 * Thresholds are compared on the exact decimal ratio (99.99% is near_limit,
 * 100.01% is over_budget), never on a rounded percentage. A zero budget with
 * any spending is over_budget (actual exceeds the budget) even though its
 * usage is undefined. Categories without a budget are "unbudgeted" and stay
 * out of the totals.
 */
import type { MasterStatus } from '../enums';
import { FinanceDecimal, Money, type MoneyInput, type MoneyString, toPercentString } from '../money';
import { type Period, periodLabel } from '../period';
import { t as tl } from '../i18n';

/** Usage at or above this ratio (and not over 100%) is "near limit". */
export const BUDGET_NEAR_LIMIT_RATIO = '0.8';

export type BudgetStatus = 'normal' | 'near_limit' | 'over_budget' | 'unbudgeted';

export const BUDGET_STATUS_LABELS: Record<BudgetStatus, string> = {
  normal: tl('طبيعي'),
  near_limit: tl('قريب من الحد'),
  over_budget: tl('تجاوز الميزانية'),
  unbudgeted: tl('بدون ميزانية'),
};

export interface BudgetEvaluation {
  /** null = no budget set. */
  budget: MoneyString | null;
  actual: MoneyString;
  /** budget − actual (negative when over). null when there is no budget. */
  remaining: MoneyString | null;
  /** actual ÷ budget × 100, 2 dp. null when there is no budget or the budget is 0. */
  usagePercent: string | null;
  status: BudgetStatus;
}

export function evaluateBudget(budget: MoneyInput | null, actual: MoneyInput): BudgetEvaluation {
  const a = Money.of(actual);
  if (budget === null) {
    return { budget: null, actual: a.toString(), remaining: null, usagePercent: null, status: 'unbudgeted' };
  }
  const b = Money.of(budget);
  const ratio = a.ratioTo(b); // null when b = 0
  let status: BudgetStatus;
  if (a.gt(b)) status = 'over_budget';
  else if (ratio !== null && ratio.greaterThanOrEqualTo(new FinanceDecimal(BUDGET_NEAR_LIMIT_RATIO))) status = 'near_limit';
  else status = 'normal';
  return {
    budget: b.toString(),
    actual: a.toString(),
    remaining: b.minus(a).toString(),
    usagePercent: toPercentString(ratio),
    status,
  };
}

// ---------------------------------------------------------------- thresholds (notifications)

/** Spending thresholds that notify, in percent of the budget. */
export const BUDGET_THRESHOLDS = [25, 50, 75, 100] as const;
export type BudgetThreshold = (typeof BUDGET_THRESHOLDS)[number];

/**
 * The thresholds a month's spending has reached: actual × 100 ≥ budget × t,
 * compared exactly on cents (never a rounded percentage), so 24.99% is not
 * 25% and exactly the budget is 100%. A zero budget has no percentage: any
 * spending against it is past the limit (every threshold), none is nothing.
 */
export function budgetThresholdsReached(budget: MoneyInput, actual: MoneyInput): BudgetThreshold[] {
  const b = Money.of(budget);
  const a = Money.of(actual);
  if (b.isZero()) return a.isPositive() ? [...BUDGET_THRESHOLDS] : [];
  return BUDGET_THRESHOLDS.filter((t) => a.times(100).gte(b.times(t)));
}

// ---------------------------------------------------------------- resolution

export interface CategoryBudgetSource {
  categoryId: number;
  categoryStatus: MasterStatus;
  /** The category's default monthly budget (null = none). */
  monthlyBudget: MoneyInput | null;
  /** Explicit budget for this YEAR/MONTH from the budgets table (null = none). */
  periodOverride: MoneyInput | null;
}

export type BudgetSource = 'month' | 'default';

/**
 * Effective budget of a category for one period:
 *   1. an explicit budget recorded for that YEAR/MONTH, otherwise
 *   2. the category's default monthly budget — only while the category is active.
 * Resolved at read time, so editing a budget takes effect immediately everywhere.
 */
export function resolveCategoryBudgetWithSource(source: CategoryBudgetSource): { amount: Money; source: BudgetSource } | null {
  if (source.periodOverride !== null) return { amount: Money.of(source.periodOverride), source: 'month' };
  if (source.categoryStatus === 'active' && source.monthlyBudget !== null) {
    return { amount: Money.of(source.monthlyBudget), source: 'default' };
  }
  return null;
}

export function resolveCategoryBudget(source: CategoryBudgetSource): Money | null {
  return resolveCategoryBudgetWithSource(source)?.amount ?? null;
}

export interface BudgetLineInput {
  categoryId: number;
  amount: MoneyInput;
}

export function resolveCategoryBudgets(sources: Iterable<CategoryBudgetSource>): BudgetLineInput[] {
  const lines: BudgetLineInput[] = [];
  for (const s of sources) {
    const amount = resolveCategoryBudget(s);
    if (amount !== null) lines.push({ categoryId: s.categoryId, amount: amount.toString() });
  }
  return lines;
}

// ---------------------------------------------------------------- totals

export interface BudgetTotals {
  /** Σ budgets of budgeted categories. */
  totalBudget: MoneyString;
  /** Σ actual of budgeted categories. */
  totalActual: MoneyString;
  totalRemaining: MoneyString;
  /** totalActual ÷ totalBudget × 100; null when totalBudget = 0. */
  overallUsagePercent: string | null;
  overallStatus: BudgetStatus;
  budgetedCount: number;
  overBudgetCount: number;
  nearLimitCount: number;
  /** Spending in categories without a budget (reported separately, not in the totals). */
  unbudgetedActual: MoneyString;
}

export function budgetTotals(lines: Iterable<BudgetEvaluation>): BudgetTotals {
  let totalBudget = Money.zero();
  let totalActual = Money.zero();
  let unbudgeted = Money.zero();
  let budgetedCount = 0;
  let overBudgetCount = 0;
  let nearLimitCount = 0;
  for (const l of lines) {
    if (l.budget === null) {
      unbudgeted = unbudgeted.plus(l.actual);
      continue;
    }
    budgetedCount++;
    totalBudget = totalBudget.plus(l.budget);
    totalActual = totalActual.plus(l.actual);
    if (l.status === 'over_budget') overBudgetCount++;
    if (l.status === 'near_limit') nearLimitCount++;
  }
  const overall = budgetedCount ? evaluateBudget(totalBudget, totalActual) : null;
  return {
    totalBudget: totalBudget.toString(),
    totalActual: totalActual.toString(),
    totalRemaining: totalBudget.minus(totalActual).toString(),
    overallUsagePercent: overall?.usagePercent ?? null,
    overallStatus: overall?.status ?? 'unbudgeted',
    budgetedCount,
    overBudgetCount,
    nearLimitCount,
    unbudgetedActual: unbudgeted.toString(),
  };
}

export interface BudgetReportLine extends BudgetEvaluation {
  categoryId: number;
}

export interface BudgetReport {
  lines: BudgetReportLine[];
  totals: BudgetTotals;
}

/**
 * Combine budgets and actual spending per category. Categories with spending
 * but no budget are included as "unbudgeted".
 */
export function buildBudgetReport(budgets: Iterable<BudgetLineInput>, spending: Iterable<BudgetLineInput>): BudgetReport {
  const budgetMap = new Map<number, Money>();
  for (const b of budgets) budgetMap.set(b.categoryId, (budgetMap.get(b.categoryId) ?? Money.zero()).plus(b.amount));
  const spentMap = new Map<number, Money>();
  for (const s of spending) spentMap.set(s.categoryId, (spentMap.get(s.categoryId) ?? Money.zero()).plus(s.amount));

  const categoryIds = [...new Set([...budgetMap.keys(), ...spentMap.keys()])].sort((a, b) => a - b);
  const lines = categoryIds.map((categoryId) => ({
    categoryId,
    ...evaluateBudget(budgetMap.get(categoryId) ?? null, spentMap.get(categoryId) ?? Money.zero()),
  }));
  return { lines, totals: budgetTotals(lines) };
}

// ---------------------------------------------------------------- budget page

export interface BudgetCategoryInput {
  id: number;
  name: string;
  color: string;
  status: MasterStatus;
  monthlyBudget: MoneyInput | null;
  periodBudget: MoneyInput | null;
  /** SUM(expenses of the category in the period). */
  actual: MoneyInput;
  count: number;
  /** Its subcategories with their own budgets and spending (part of the category's, never added again). */
  subcategories?: BudgetSubcategoryInput[];
}

export interface BudgetSubcategoryInput {
  id: number;
  name: string;
  monthlyBudget: MoneyInput | null;
  actual: MoneyInput;
  count: number;
}

/** A subcategory inside a category's budget line: its own budget (if any) against its spending. */
export interface MonthlySubBudgetLine extends BudgetEvaluation {
  subcategoryId: number;
  name: string;
  count: number;
}

export interface MonthlyBudgetLine extends BudgetEvaluation {
  categoryId: number;
  name: string;
  color: string;
  categoryStatus: MasterStatus;
  /** Where the budget comes from: a month-specific budget or the category default. */
  budgetSource: BudgetSource | null;
  defaultBudget: MoneyString | null;
  count: number;
  /** Subcategories with a budget or spending this month (absent from older responses). */
  subcategories?: MonthlySubBudgetLine[];
}

export interface MonthlyBudget {
  period: Period;
  label: string;
  lines: MonthlyBudgetLine[];
  totals: BudgetTotals;
  /** The currency budgets and spending are in: the account's (absent from older responses). */
  currency?: string;
  /**
   * Spending of the month in other currencies (wallets and cards kept in
   * them): not counted against the budgets, which are amounts in `currency`
   * — shown apart, never added or converted.
   */
  otherCurrencies?: { currency: string; amount: MoneyString; count: number }[];
}

/**
 * The budget screen for one month: every active category, plus inactive /
 * archived ones that still have spending or a month budget, in the given order.
 */
export function buildMonthlyBudget(period: Period, categories: Iterable<BudgetCategoryInput>): MonthlyBudget {
  const lines: MonthlyBudgetLine[] = [];
  for (const c of categories) {
    const resolved = resolveCategoryBudgetWithSource({
      categoryId: c.id,
      categoryStatus: c.status,
      monthlyBudget: c.monthlyBudget,
      periodOverride: c.periodBudget,
    });
    const visible = c.status === 'active' || !Money.of(c.actual).isZero() || resolved !== null;
    if (!visible) continue;
    lines.push({
      categoryId: c.id,
      name: c.name,
      color: c.color,
      categoryStatus: c.status,
      budgetSource: resolved?.source ?? null,
      defaultBudget: c.monthlyBudget === null ? null : Money.of(c.monthlyBudget).toString(),
      count: c.count,
      ...evaluateBudget(resolved ? resolved.amount : null, c.actual),
      subcategories: (c.subcategories ?? [])
        .filter((s) => s.monthlyBudget !== null || !Money.of(s.actual).isZero() || s.count > 0)
        .map((s) => ({ subcategoryId: s.id, name: s.name, count: s.count, ...evaluateBudget(s.monthlyBudget === null ? null : Money.of(s.monthlyBudget), s.actual) })),
    });
  }
  return { period, label: periodLabel(period), lines, totals: budgetTotals(lines) };
}
