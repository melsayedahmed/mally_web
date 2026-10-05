/**
 * Income calculations. Income increases a wallet and is the only movement
 * counted as income (monthly / annual / dashboard / reports / savings).
 */
import type { MasterStatus } from '../enums';
import { Money, type MoneyInput, type MoneyString, toPercentString } from '../money';
import { type Period, periodLabel, periodRange } from '../period';
import { type CountedAmountInput, type CountedBreakdownLine, breakdownLines, sumAmounts, sumBy } from './aggregate';
import { type DailyAmountInput, type DailyTotal, dailyTotals, peakDay } from './daily';

export interface IncomeAmount {
  incomeSourceId: number;
  amount: MoneyInput;
}

export function totalIncome(items: Iterable<{ amount: MoneyInput }>): MoneyString {
  return sumAmounts(items).toString();
}

export function incomeBySource(items: Iterable<IncomeAmount>): Map<number, MoneyString> {
  const grouped = sumBy(items, (i) => i.incomeSourceId, (i) => i.amount);
  return new Map([...grouped].map(([k, v]) => [k, v.toString()]));
}

export interface PlanComparison {
  planned: MoneyString;
  actual: MoneyString;
  /** actual − planned (negative = shortfall) */
  difference: MoneyString;
  /** actual / planned × 100. Null when nothing was planned. */
  achievedPercent: string | null;
}

/** Compare planned income against actual income. */
export function compareIncomeToPlan(planned: MoneyInput, actual: MoneyInput): PlanComparison {
  const p = Money.of(planned);
  const a = Money.of(actual);
  return {
    planned: p.toString(),
    actual: a.toString(),
    difference: a.minus(p).toString(),
    achievedPercent: p.isPositive() ? toPercentString(a.ratioTo(p)) : null,
  };
}

// ---------------------------------------------------------------- income planning

export interface IncomePlanSource {
  status: MasterStatus;
  /** The source's default expected monthly amount (null = none). */
  expectedMonthlyAmount: MoneyInput | null;
  /** Explicit plan for this YEAR/MONTH from income_plans (null = none). */
  periodPlan: MoneyInput | null;
}

/**
 * Planned income of a source for one period: the explicit plan for that
 * YEAR/MONTH, otherwise the source's expected monthly amount while it is active.
 * (Mirrors how category budgets are resolved.)
 */
export function resolveIncomePlan(source: IncomePlanSource): Money | null {
  if (source.periodPlan !== null) return Money.of(source.periodPlan);
  if (source.status === 'active' && source.expectedMonthlyAmount !== null) return Money.of(source.expectedMonthlyAmount);
  return null;
}

// ---------------------------------------------------------------- monthly summary

export interface IncomeSourceTotalsInput extends CountedAmountInput, IncomePlanSource {}

export interface IncomeSourceLine extends CountedBreakdownLine {
  status: MasterStatus;
  /** Plan vs actual for this source; null when nothing is planned. */
  plan: PlanComparison | null;
}

export interface IncomeSummaryInput {
  period: Period;
  /** Every income source with its actual total/count in the period. */
  sources: IncomeSourceTotalsInput[];
  /** Income per wallet in the period. */
  wallets: CountedAmountInput[];
  /** Per-date totals in the period (unfilled). */
  daily: DailyAmountInput[];
  /** Total income for the whole selected year. */
  annualTotal: MoneyInput;
  /** Expected income for the month from Income Planning (null = no plan). */
  monthPlan?: MoneyInput | null;
}

export interface IncomeSummary {
  period: Period;
  label: string;
  range: { start: string; end: string };
  /** SUM(income WHERE YEAR(date) = year AND MONTH(date) = month) */
  total: MoneyString;
  count: number;
  /** total ÷ days in month, 2 dp. */
  dailyAverage: MoneyString;
  annualTotal: MoneyString;
  daily: DailyTotal[];
  peakDay: DailyTotal | null;
  bySource: IncomeSourceLine[];
  byWallet: CountedBreakdownLine[];
  /** The month's income plan (Income Planning) vs actual; null when the month has no plan. */
  plan: PlanComparison | null;
}

export function buildIncomeSummary(input: IncomeSummaryInput): IncomeSummary {
  const range = periodRange(input.period);
  const total = Money.sum(input.sources.map((s) => s.amount));
  const count = input.sources.reduce((n, s) => n + s.count, 0);
  const daily = dailyTotals(range, input.daily);

  const planned = new Map(input.sources.map((s) => [s.id, resolveIncomePlan(s)]));
  const bySource = breakdownLines(input.sources, (s) => (planned.get(s.id) ?? null) !== null).map((s) => {
    const p = planned.get(s.id) ?? null;
    return {
      id: s.id,
      name: s.name,
      amount: s.amount,
      count: s.count,
      sharePercent: s.sharePercent,
      status: s.status,
      plan: p === null ? null : compareIncomeToPlan(p, s.amount),
    };
  });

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
    bySource,
    byWallet: breakdownLines(input.wallets),
    plan: input.monthPlan === undefined || input.monthPlan === null ? null : compareIncomeToPlan(input.monthPlan, total),
  };
}
