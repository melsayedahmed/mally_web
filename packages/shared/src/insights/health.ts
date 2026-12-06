/**
 * Financial health score (0–100): six factors, each scored 0–100 by a stated
 * straight-line rule and weighted. A factor without the data it needs is
 * left out (and said so) and the others' weights are rescaled; with less than
 * half of the weight available there is no score — never a made-up number.
 *
 *   income vs expenses  (20)  income ÷ expenses, last 3 complete months:   ≤ 0.90 → 0,  ≥ 1.25 → 100
 *   savings rate        (20)  (income − expenses) ÷ income, same months:   ≤ 0%   → 0,  ≥ 20%  → 100
 *   obligations         (15)  scheduled payments next 30 days ÷ monthly income: ≥ 60% → 0, ≤ 30% → 100
 *   liquidity           (20)  liquid money ÷ average monthly expenses:     ≤ 0    → 0,  ≥ 6 months → 100
 *   debts               (15)  total liabilities ÷ total assets:            ≥ 80%  → 0,  ≤ 20%  → 100
 *   stability           (10)  income's variation (CV) over 6 months:       ≥ 0.6  → 0,  ≤ 0.1  → 100,
 *                              then −10 per month with expenses above income
 */
import { type MoneyString } from '../money';
import { type Dec, ZERO, cv, dec, linearScore, mean, money, ratio } from './stats';

export type HealthFactorKey = 'income_vs_expenses' | 'savings_rate' | 'obligations' | 'liquidity' | 'debts' | 'stability';

export const HEALTH_WEIGHTS: Record<HealthFactorKey, number> = {
  income_vs_expenses: 20,
  savings_rate: 20,
  obligations: 15,
  liquidity: 20,
  debts: 15,
  stability: 10,
};

export interface HealthInput {
  /** The last complete months, oldest first: income and expenses (account currency). Up to 6; the score uses the last 3 for the averages. */
  months: { label: string; income: MoneyString; expenses: MoneyString }[];
  /** Wallets (not credit cards) + card credit − card debt − debts: the monthly report's available liquidity. */
  liquidity: MoneyString;
  totalAssets: MoneyString;
  totalLiabilities: MoneyString;
  /** Scheduled payments due in the next 30 days (the forecast's scheduled outflow). */
  obligations30: MoneyString;
}

export interface HealthFactor {
  key: HealthFactorKey;
  weight: number;
  /** null: not enough data for this factor (it is left out). */
  score: number | null;
  /** The measured value: a ratio (4 decimals), months of expenses, or the variation. */
  value: string | null;
  /** The figures used. */
  inputs: Record<string, MoneyString | string | number | null>;
  /** Why the factor is missing, when it is. */
  missing: 'no_income' | 'no_expenses' | 'no_assets' | 'short_history' | null;
}

export interface HealthScore {
  /** null: less than half of the weight has data. */
  score: number | null;
  grade: 'excellent' | 'good' | 'fair' | 'weak' | null;
  /** Σ weights of the factors with data. */
  coveredWeight: number;
  factors: HealthFactor[];
  months: number;
}

export function healthGrade(score: number): NonNullable<HealthScore['grade']> {
  return score >= 80 ? 'excellent' : score >= 65 ? 'good' : score >= 45 ? 'fair' : 'weak';
}

export function healthScore(input: HealthInput): HealthScore {
  const recent = input.months.slice(-3);
  const income = recent.reduce((s, m) => s.plus(m.income), ZERO);
  const expenses = recent.reduce((s, m) => s.plus(m.expenses), ZERO);
  const avgIncome = recent.length ? income.dividedBy(recent.length) : ZERO;
  const avgExpenses = recent.length ? expenses.dividedBy(recent.length) : ZERO;
  const factors: HealthFactor[] = [];
  const add = (key: HealthFactorKey, score: number | null, value: string | null, inputs: HealthFactor['inputs'], missing: HealthFactor['missing'] = null) =>
    factors.push({ key, weight: HEALTH_WEIGHTS[key], score, value, inputs, missing });

  // 1. Income vs expenses.
  if (!recent.length) add('income_vs_expenses', null, null, {}, 'short_history');
  else if (!expenses.gt(0)) add('income_vs_expenses', income.gt(0) ? 100 : null, null, { income: money(income), expenses: money(expenses), months: recent.length }, income.gt(0) ? null : 'no_expenses');
  else {
    const r = income.dividedBy(expenses);
    add('income_vs_expenses', linearScore(r, '0.9', '1.25'), ratio(r), { income: money(income), expenses: money(expenses), months: recent.length });
  }

  // 2. Savings rate.
  if (!income.gt(0)) add('savings_rate', null, null, { income: money(income), expenses: money(expenses) }, recent.length ? 'no_income' : 'short_history');
  else {
    const r = income.minus(expenses).dividedBy(income);
    add('savings_rate', linearScore(r, 0, '0.2'), ratio(r), { income: money(income), expenses: money(expenses), months: recent.length });
  }

  // 3. Obligations against a month's income.
  if (!avgIncome.gt(0)) add('obligations', null, null, { obligations30: input.obligations30 }, recent.length ? 'no_income' : 'short_history');
  else {
    const r = dec(input.obligations30).dividedBy(avgIncome);
    add('obligations', linearScore(r, '0.6', '0.3'), ratio(r), { obligations30: input.obligations30, monthlyIncome: money(avgIncome) });
  }

  // 4. Liquidity in months of expenses.
  if (!avgExpenses.gt(0)) add('liquidity', null, null, { liquidity: input.liquidity }, recent.length ? 'no_expenses' : 'short_history');
  else {
    const months = dec(input.liquidity).dividedBy(avgExpenses);
    add('liquidity', linearScore(months, 0, 6), months.toDecimalPlaces(2).toFixed(2), { liquidity: input.liquidity, monthlyExpenses: money(avgExpenses) });
  }

  // 5. Debts against assets.
  const assets = dec(input.totalAssets);
  const liabilities = dec(input.totalLiabilities);
  if (!liabilities.gt(0)) add('debts', 100, '0.0000', { totalAssets: input.totalAssets, totalLiabilities: input.totalLiabilities });
  else if (!assets.gt(0)) add('debts', 0, null, { totalAssets: input.totalAssets, totalLiabilities: input.totalLiabilities }, null);
  else {
    const r = liabilities.dividedBy(assets);
    add('debts', linearScore(r, '0.8', '0.2'), ratio(r), { totalAssets: input.totalAssets, totalLiabilities: input.totalLiabilities });
  }

  // 6. Stability of income (and months spent beyond it).
  const withIncome = input.months.filter((m) => dec(m.income).gt(0));
  if (withIncome.length < 3) add('stability', null, null, { months: input.months.length, monthsWithIncome: withIncome.length }, 'short_history');
  else {
    const variation = cv(withIncome.map((m) => dec(m.income)))!;
    const deficits = input.months.filter((m) => dec(m.expenses).gt(m.income)).length;
    const base = linearScore(variation, '0.6', '0.1');
    add('stability', Math.max(0, base - deficits * 10), ratio(variation), { months: input.months.length, deficitMonths: deficits, averageIncome: money(mean(withIncome.map((m) => dec(m.income)))!) });
  }

  const covered = factors.filter((f) => f.score !== null);
  const coveredWeight = covered.reduce((s, f) => s + f.weight, 0);
  let total: Dec | null = null;
  if (coveredWeight >= 50) total = covered.reduce((s, f) => s.plus(dec(f.score!).times(f.weight)), ZERO).dividedBy(coveredWeight);
  const scoreValue = total === null ? null : total.toDecimalPlaces(0).toNumber();
  return { score: scoreValue, grade: scoreValue === null ? null : healthGrade(scoreValue), coveredWeight, factors, months: input.months.length };
}
