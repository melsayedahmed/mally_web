/**
 * Recommendations from the account's own figures: each one says what it is
 * based on and what it would change, in money, when that can be worked out.
 * They are suggestions about budgeting, spending and liquidity only — never
 * an investment recommendation or a promise of any return.
 */
import { type MoneyString } from '../money';
import type { CashFlowForecast } from './forecast';
import type { HealthScore } from './health';
import type { RecurringCandidate } from './patterns';
import type { SpendingAnalysis } from './spending';
import { ZERO, dec, money } from './stats';

export type RecommendationKind =
  | 'shortfall'
  | 'over_budget'
  | 'reallocate_budget'
  | 'reduce_category'
  | 'budget_top_category'
  | 'emergency_fund'
  | 'savings_rate'
  | 'obligations_high'
  | 'idle_cash'
  | 'make_recurring';

export interface Recommendation {
  key: string;
  kind: RecommendationKind;
  priority: 'high' | 'medium' | 'low';
  /** The figures it is based on (named, so each client words them in its language). */
  params: Record<string, string | number | null>;
  /** What following it changes: per month and per year (null: not a money figure). */
  impact: { monthly: MoneyString; yearly: MoneyString } | null;
  /** Where it is acted on. */
  actionUrl: string | null;
}

export interface BudgetLineLike {
  categoryId: number;
  name: string;
  budget: MoneyString | null;
  actual: MoneyString;
  status: string;
}

export interface RecommendationInput {
  /** The last complete month's analysis (its categories carry the 3-month averages). */
  spending: SpendingAnalysis;
  /** This month's budget lines. */
  budget: BudgetLineLike[];
  health: HealthScore;
  forecast: CashFlowForecast;
  recurring: RecurringCandidate[];
  /** Average monthly expenses and income of the last 3 complete months. */
  monthlyExpenses: MoneyString;
  monthlyIncome: MoneyString;
  liquidity: MoneyString;
}

const yearly = (monthly: ReturnType<typeof dec>) => ({ monthly: money(monthly), yearly: money(monthly.times(12)) });
const PRIORITY = { high: 0, medium: 1, low: 2 } as const;

export function recommend(input: RecommendationInput): Recommendation[] {
  const out: Recommendation[] = [];
  const monthlyExpenses = dec(input.monthlyExpenses);
  const monthlyIncome = dec(input.monthlyIncome);
  const liquidity = dec(input.liquidity);

  // Money runs short within 30 days.
  const short = input.forecast.shortfall;
  if (short && short.date <= input.forecast.horizons.find((h) => h.days === 30)!.date) {
    out.push({ key: `shortfall:${short.date}`, kind: 'shortfall', priority: 'high', params: { date: short.date, balance: short.balance, needed: money(dec(short.balance).negated()) }, impact: null, actionUrl: '/calendar' });
  }

  // Over budget this month: what it is over by; under-used budgets that could cover it.
  const over = input.budget.filter((l) => l.budget !== null && dec(l.actual).gt(l.budget));
  const spare = input.budget.filter((l) => l.budget !== null && dec(l.budget).gt(0) && dec(l.actual).lte(dec(l.budget).times('0.6')));
  for (const l of over) {
    const by = dec(l.actual).minus(l.budget!);
    out.push({ key: `over_budget:${l.categoryId}`, kind: 'over_budget', priority: 'high', params: { category: l.name, budget: l.budget, actual: l.actual, over: money(by) }, impact: null, actionUrl: '/budget' });
    const donor = spare.find((s) => dec(s.budget!).minus(s.actual).gte(by));
    if (donor) {
      out.push({
        key: `reallocate:${donor.categoryId}:${l.categoryId}`,
        kind: 'reallocate_budget',
        priority: 'medium',
        params: { from: donor.name, to: l.name, amount: money(by), fromUnused: money(dec(donor.budget!).minus(donor.actual)) },
        impact: null,
        actionUrl: '/budget',
      });
    }
  }

  // A category well above its usual: back to its average saves the difference every month.
  for (const c of input.spending.categories) {
    if (c.average === null || c.changeVsAveragePercent === null) continue;
    const diff = dec(c.current).minus(c.average);
    if (dec(c.changeVsAveragePercent).lt(25) || diff.lt(dec('200')) || diff.lt(monthlyExpenses.times('0.03'))) continue;
    out.push({
      key: `reduce:${c.id}:${input.spending.period.year}-${input.spending.period.month}`,
      kind: 'reduce_category',
      priority: 'medium',
      params: { category: c.name, month: input.spending.label, current: c.current, average: c.average, percent: c.changeVsAveragePercent },
      impact: yearly(diff),
      actionUrl: '/budget',
    });
  }

  // The largest category has no budget.
  const budgeted = new Set(input.budget.filter((l) => l.budget !== null).map((l) => l.categoryId));
  const top = input.spending.top.find((c) => !budgeted.has(c.id) && c.average !== null);
  if (top && dec(top.sharePercent ?? '0').gte(15)) {
    out.push({ key: `budget_top:${top.id}`, kind: 'budget_top_category', priority: 'low', params: { category: top.name, share: top.sharePercent, suggested: top.average }, impact: null, actionUrl: '/budget' });
  }

  // Liquidity under 3 months of expenses: the gap, and saving it over a year.
  if (monthlyExpenses.gt(0)) {
    const target = monthlyExpenses.times(3);
    if (liquidity.lt(target)) {
      const gap = target.minus(liquidity.lt(0) ? ZERO : liquidity);
      out.push({
        key: 'emergency_fund',
        kind: 'emergency_fund',
        priority: liquidity.lt(monthlyExpenses) ? 'high' : 'medium',
        params: { liquidity: money(liquidity), months: liquidity.dividedBy(monthlyExpenses).toDecimalPlaces(1).toFixed(1), target: money(target), gap: money(gap), monthlySaving: money(gap.dividedBy(12)) },
        impact: null,
        actionUrl: '/wallets',
      });
    } else if (liquidity.gt(monthlyExpenses.times(6))) {
      // Much more than six months idle: a neutral note — goals decide, never an investment recommendation.
      out.push({ key: 'idle_cash', kind: 'idle_cash', priority: 'low', params: { liquidity: money(liquidity), months: liquidity.dividedBy(monthlyExpenses).toDecimalPlaces(1).toFixed(1) }, impact: null, actionUrl: '/investments/goals' });
    }
  }

  // Savings rate below 10%: what reaching 10% takes.
  const savings = input.health.factors.find((f) => f.key === 'savings_rate');
  if (savings?.value !== null && savings?.value !== undefined && monthlyIncome.gt(0) && dec(savings.value).lt('0.1')) {
    const needed = monthlyIncome.times('0.1').minus(monthlyIncome.minus(monthlyExpenses));
    out.push({ key: 'savings_rate', kind: 'savings_rate', priority: dec(savings.value).lt(0) ? 'high' : 'medium', params: { rate: dec(savings.value).times(100).toDecimalPlaces(1).toFixed(1), monthlyIncome: money(monthlyIncome), monthlyExpenses: money(monthlyExpenses), needed: money(needed) }, impact: yearly(needed), actionUrl: '/budget' });
  }

  // Obligations over 40% of income.
  const obligations = input.health.factors.find((f) => f.key === 'obligations');
  if (obligations?.value && dec(obligations.value).gt('0.4')) {
    out.push({ key: 'obligations_high', kind: 'obligations_high', priority: dec(obligations.value).gt('0.6') ? 'high' : 'medium', params: { share: dec(obligations.value).times(100).toDecimalPlaces(1).toFixed(1), obligations: String(obligations.inputs.obligations30 ?? '') }, impact: null, actionUrl: '/calendar' });
  }

  // Repeating transactions without a schedule.
  for (const r of input.recurring.filter((x) => x.confidence === 'high').slice(0, 3)) {
    out.push({ key: `make_recurring:${r.key}`, kind: 'make_recurring', priority: 'low', params: { name: r.name, amount: r.amount, frequency: r.frequency, occurrences: r.occurrences }, impact: null, actionUrl: '/recurring-transactions' });
  }
  return out.sort((a, b) => PRIORITY[a.priority] - PRIORITY[b.priority]);
}
