/**
 * Financial dashboard for the selected YEAR/MONTH. Orchestration only: every
 * figure comes from the service that owns it (expenses, budgets, wallets,
 * loans/debts, associations, gold, certificates); the engine composes them.
 */
import { type DashboardOverview, type IsoDate, type Period, buildDashboardOverview, periodRange, previousPeriod, today } from '@pfm/shared';
import type { Queryable } from '../db/client';
import { countInRange, sumInRange } from '../repositories/transactions.repo';
import { listAssociations } from './associations.service';
import { getMonthlyBudget } from './budget.service';
import * as certificates from './certificates.service';
import { getExpenseSummary } from './expense.service';
import * as gold from './gold.service';
import { getOverview as settlementOverview } from './settlement.service';
import { listWalletsWithBalances } from './wallet.service';

export async function getDashboardOverview(q: Queryable, period: Period, todayDate: IsoDate = today()): Promise<DashboardOverview> {
  const range = periodRange(period);
  const prevRange = periodRange(previousPeriod(period));
  const [income, incomeCount, prevIncome, prevExpenses, expenses, budget, wallets, loans, debts, associations, goldOverview, certs] = await Promise.all([
    sumInRange(q, 'income_transactions', range),
    countInRange(q, 'income_transactions', range),
    sumInRange(q, 'income_transactions', prevRange),
    sumInRange(q, 'expense_transactions', prevRange),
    getExpenseSummary(q, period),
    getMonthlyBudget(q, period),
    listWalletsWithBalances(q, { status: 'active' }),
    settlementOverview(q, 'loan', period),
    settlementOverview(q, 'debt', period),
    listAssociations(q, 'active'),
    gold.getOverview(q),
    certificates.getOverview(q, todayDate),
  ]);
  const next = certs.upcomingReturns.find((r) => !r.overdue) ?? null;

  return buildDashboardOverview({
    period,
    current: { income, expenses: expenses.total },
    previous: { income: prevIncome, expenses: prevExpenses },
    activeWallets: wallets.map((w) => ({ walletId: w.id, name: w.name, balance: w.balance.balance })),
    outstandingLoans: loans.outstanding,
    outstandingDebts: debts.outstanding,
    activeAssociationsRemaining: associations.map((a) => a.remainingAmount),
    topExpenses: expenses.top,
    daily: expenses.daily,
    expensesByCategory: expenses.byCategory
      .filter((c) => c.amount !== '0.00') // only categories with spending this month
      .map((c) => ({ id: c.id, name: c.name, color: c.color, amount: c.amount, sharePercent: c.sharePercent })),
    budgetLines: budget.lines,
    budgetTotals: budget.totals,
    averageDailySpending: expenses.dailyAverage,
    incomeCount,
    expenseCount: expenses.count,
    gold: goldOverview.summary,
    certificates: {
      ...certs.summary,
      nextReturn: next ? { certificateNumber: next.certificateNumber, dueDate: next.dueDate, expectedAmount: next.expectedAmount } : null,
      overdueReturns: certs.upcomingReturns.filter((r) => r.overdue).length,
    },
  });
}
