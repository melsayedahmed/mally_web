/** Annual report: 12 monthly income/expense rows plus year totals. */
import { Money, type MoneyInput, type MoneyString } from '../money';
import { ARABIC_MONTH_NAMES } from '../period';
import { type CashflowSummary, summarizeCashflow } from './cashflow';
import { t as tl } from '../i18n';

export interface MonthlyTotalsInput {
  month: number; // 1-12
  totalIncome: MoneyInput;
  totalExpenses: MoneyInput;
}

export interface AnnualReportMonth extends CashflowSummary {
  month: number;
  label: string;
}

export interface AnnualReport {
  year: number;
  months: AnnualReportMonth[];
  totals: CashflowSummary;
  /** Months with any income or expense. */
  activeMonths: number;
  /** Totals ÷ active months (2 dp). Null when there was no activity. */
  averageMonthlyIncome: MoneyString | null;
  averageMonthlyExpenses: MoneyString | null;
}

export function buildAnnualReport(year: number, monthly: Iterable<MonthlyTotalsInput>): AnnualReport {
  const byMonth = new Map<number, { income: Money; expenses: Money }>();
  for (const m of monthly) {
    if (!Number.isInteger(m.month) || m.month < 1 || m.month > 12) throw new RangeError(`Invalid month ${m.month}`);
    const prev = byMonth.get(m.month) ?? { income: Money.zero(), expenses: Money.zero() };
    byMonth.set(m.month, { income: prev.income.plus(m.totalIncome), expenses: prev.expenses.plus(m.totalExpenses) });
  }

  const months = Array.from({ length: 12 }, (_, i): AnnualReportMonth => {
    const t = byMonth.get(i + 1) ?? { income: Money.zero(), expenses: Money.zero() };
    return { month: i + 1, label: tl(ARABIC_MONTH_NAMES[i]!), ...summarizeCashflow(t.income, t.expenses) };
  });

  const income = Money.sum(months.map((m) => m.totalIncome));
  const expenses = Money.sum(months.map((m) => m.totalExpenses));
  const activeMonths = months.filter((m) => !Money.of(m.totalIncome).isZero() || !Money.of(m.totalExpenses).isZero()).length;

  return {
    year,
    months,
    totals: summarizeCashflow(income, expenses),
    activeMonths,
    averageMonthlyIncome: activeMonths ? income.dividedBy(activeMonths).toString() : null,
    averageMonthlyExpenses: activeMonths ? expenses.dividedBy(activeMonths).toString() : null,
  };
}
