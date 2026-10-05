/**
 * Income-vs-expense summary. Transfers, loans, debts and investments are never
 * part of these totals (see WALLET_MOVEMENT_CLASS).
 */
import { Money, type MoneyInput, type MoneyString, toPercentString } from '../money';

export interface CashflowSummary {
  totalIncome: MoneyString;
  totalExpenses: MoneyString;
  /** income − expenses */
  net: MoneyString;
  /** net / income × 100, 2 dp. Null when there is no income. */
  savingsRatePercent: string | null;
}

export function summarizeCashflow(totalIncome: MoneyInput, totalExpenses: MoneyInput): CashflowSummary {
  const income = Money.of(totalIncome);
  const expenses = Money.of(totalExpenses);
  const net = income.minus(expenses);
  return {
    totalIncome: income.toString(),
    totalExpenses: expenses.toString(),
    net: net.toString(),
    savingsRatePercent: income.isPositive() ? toPercentString(net.ratioTo(income)) : null,
  };
}
