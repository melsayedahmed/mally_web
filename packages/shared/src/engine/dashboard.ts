/**
 * Monthly dashboard / report aggregation. Pure: the API gathers period totals
 * from the database (exact NUMERIC sums) and this module combines them.
 */
import { Money, type MoneyInput, type MoneyString, toPercentString } from '../money';
import { type Period, periodLabel, periodRange } from '../period';
import { type BudgetReport, buildBudgetReport } from './budget';
import { type MonthlyObligations, monthlyObligations } from './association';
import { type CashflowSummary, summarizeCashflow } from './cashflow';

export interface NamedAmount {
  id: number;
  name: string;
  amount: MoneyInput;
}

export interface WalletBalanceInput {
  walletId: number;
  name: string;
  balance: MoneyInput;
}

export interface MonthlySummaryInput {
  period: Period;
  incomeBySource: NamedAmount[];
  expensesByCategory: NamedAmount[];
  budgets: { categoryId: number; amount: MoneyInput }[];
  /** Wallet balances as of the last day of the period. */
  walletBalances: WalletBalanceInput[];
  /** Outstanding receivables (loans given) as of the end of the period. */
  outstandingLoans: MoneyInput;
  /** Outstanding liabilities (debts received) as of the end of the period. */
  outstandingDebts: MoneyInput;
  /** Association installments due in the month (planned monthly obligations). */
  obligations?: MonthlyObligations;
}

export interface BreakdownLine {
  id: number;
  name: string;
  amount: MoneyString;
  /** Share of the total, 2 dp. Null when the total is zero. */
  sharePercent: string | null;
}

export interface MonthlySummary {
  period: Period;
  label: string;
  range: { start: string; end: string };
  cashflow: CashflowSummary;
  incomeBySource: BreakdownLine[];
  expensesByCategory: BreakdownLine[];
  budget: BudgetReport;
  /** Association installments due this month — each one a single monthly obligation. */
  obligations: MonthlyObligations;
  wallets: { walletId: number; name: string; balance: MoneyString }[];
  position: {
    cash: MoneyString;
    receivables: MoneyString;
    liabilities: MoneyString;
    /** cash + receivables − liabilities (investments are added by later modules). */
    netPosition: MoneyString;
  };
}

function breakdown(items: NamedAmount[]): BreakdownLine[] {
  const total = Money.sum(items.map((i) => i.amount));
  return items
    .map((i) => ({ id: i.id, name: i.name, amount: Money.of(i.amount) }))
    .sort((a, b) => b.amount.compare(a.amount) || a.id - b.id)
    .map((i) => ({
      id: i.id,
      name: i.name,
      amount: i.amount.toString(),
      sharePercent: toPercentString(i.amount.ratioTo(total)),
    }));
}

export function buildMonthlySummary(input: MonthlySummaryInput): MonthlySummary {
  const range = periodRange(input.period);
  const totalIncome = Money.sum(input.incomeBySource.map((i) => i.amount));
  const totalExpenses = Money.sum(input.expensesByCategory.map((e) => e.amount));
  const cash = Money.sum(input.walletBalances.map((w) => w.balance));
  const receivables = Money.of(input.outstandingLoans);
  const liabilities = Money.of(input.outstandingDebts);

  return {
    period: input.period,
    label: periodLabel(input.period),
    range: { start: range.start, end: range.end },
    cashflow: summarizeCashflow(totalIncome, totalExpenses),
    incomeBySource: breakdown(input.incomeBySource),
    expensesByCategory: breakdown(input.expensesByCategory),
    budget: buildBudgetReport(
      input.budgets,
      input.expensesByCategory.map((e) => ({ categoryId: e.id, amount: e.amount })),
    ),
    obligations: input.obligations ?? monthlyObligations([], input.period),
    wallets: input.walletBalances.map((w) => ({
      walletId: w.walletId,
      name: w.name,
      balance: Money.of(w.balance).toString(),
    })),
    position: {
      cash: cash.toString(),
      receivables: receivables.toString(),
      liabilities: liabilities.toString(),
      netPosition: cash.plus(receivables).minus(liabilities).toString(),
    },
  };
}
