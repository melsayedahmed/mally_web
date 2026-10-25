/**
 * Financial dashboard for the selected YEAR/MONTH. Orchestration only: every
 * figure comes from the service that owns it (expenses, budgets, wallets,
 * loans/debts, associations, gold, certificates, stock portfolios, savings
 * clouds); the engine composes them.
 */
import {
  type DashboardOverview,
  type IsoDate,
  Money,
  type Period,
  type StockInvestmentsSummary,
  buildDashboardOverview,
  periodRange,
  previousPeriod,
  today,
} from '@pfm/shared';
import type { Queryable } from '../db/client';
import { type MarketData, NO_MARKET_DATA } from '../market-data/provider';
import { countInRange, sumInRange } from '../repositories/transactions.repo';
import { listAssociations } from './associations.service';
import { getMonthlyBudget } from './budget.service';
import * as certificates from './certificates.service';
import { getExpenseSummary } from './expense.service';
import * as gold from './gold.service';
import { getClouds } from './investment-clouds.service';
import { overviewWith } from './investments.service';
import { getOverview as settlementOverview } from './settlement.service';
import { listWalletsWithBalances } from './wallet.service';
import * as assets from './assets.service';

/** The stock market's part of the investments — exactly the stock page's figures (active portfolios) and the clouds' actual balances. */
export async function stockInvestments(q: Queryable, market: MarketData, todayDate: IsoDate): Promise<StockInvestmentsSummary> {
  const [{ overview, items }, clouds] = await Promise.all([overviewWith(q, market, todayDate), getClouds(q, todayDate)]);
  const t = overview.totals;
  const active = items.filter((i) => i.l.portfolio.status === 'active');
  const valued = active.filter((i) => i.c.figures.value !== null);
  const open = active.flatMap((i) => i.c.holdings.filter((h) => h.open));
  const sum = (pick: (f: (typeof active)[number]['c']['figures']) => string, from = active) => Money.sum(from.map((i) => pick(i.c.figures))).toString();
  const liveClouds = clouds.clouds.filter((v) => v.cloud.status === 'active');
  const actual = (v: (typeof liveClouds)[number]) => Money.max(Money.of(v.replay.balance).minus(v.replay.simulatedAccrued), Money.zero());
  return {
    portfolios: t.portfolios,
    value: t.value,
    holdingsValue: t.holdingsValue,
    pricedHoldingsValue: sum((f) => f.pricedHoldingsValue, valued),
    unpricedCost: sum((f) => f.unpricedCost, valued),
    costBasis: t.costBasis,
    cash: t.cash,
    subscriptionFunds: t.subscriptionFunds,
    realized: t.realized,
    unrealized: t.unrealized,
    dividends: t.dividends,
    unvaluedPortfolios: t.unvalued,
    unpricedHoldings: open.filter((h) => !h.price).length,
    staleHoldings: open.filter((h) => h.price?.stale).length,
    latestPriceDate: open.reduce<IsoDate | null>((d, h) => (h.price && (!d || h.price.date > d) ? h.price.date : d), null),
    clouds: {
      count: liveClouds.length,
      value: Money.sum(liveClouds.map(actual)).toString(),
      estimatedReturns: Money.sum(liveClouds.map((v) => v.replay.simulatedAccrued)).toString(),
    },
  };
}

export async function getDashboardOverview(q: Queryable, period: Period, todayDate: IsoDate = today(), market: MarketData = NO_MARKET_DATA): Promise<DashboardOverview> {
  const range = periodRange(period);
  const prevRange = periodRange(previousPeriod(period));
  const [income, incomeCount, prevIncome, prevExpenses, expenses, budget, wallets, loans, debts, associations, goldOverview, silverOverview, certs] = await Promise.all([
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
    gold.getOverview(q, 'gold'),
    gold.getOverview(q, 'silver'),
    certificates.getOverview(q, todayDate),
  ]);
  const stocks = await stockInvestments(q, market, todayDate);
  const assetsSummary = await assets.summary(q, todayDate);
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
    silver: silverOverview.summary,
    certificates: {
      ...certs.summary,
      nextReturn: next ? { certificateNumber: next.certificateNumber, dueDate: next.dueDate, expectedAmount: next.expectedAmount } : null,
      overdueReturns: certs.upcomingReturns.filter((r) => r.overdue).length,
    },
    stocks,
    assets: assetsSummary,
  });
}
