/**
 * Financial dashboard for the selected YEAR/MONTH. Orchestration only: every
 * figure comes from the service that owns it (expenses, budgets, wallets,
 * loans/debts, associations, gold, certificates, stock portfolios, savings
 * clouds); the engine composes them.
 *
 * Currencies (ReportView): by default the account's currency on its own —
 * exactly the dashboard as it was for an account in one currency. A view of
 * another currency counts only that currency's wallets (the features kept in
 * the account's currency — loans, gold, certificates… — are not in it); a
 * consolidated view counts every wallet converted at the rates the user chose,
 * and converts those features' figures too. Budgets are in the account's
 * currency, so they are evaluated in its own view only. `byCurrency` gives
 * each currency's own figures, never converted.
 */
import {
  type CertificatesSummary,
  type CurrencyHeadline,
  type DashboardOverview,
  type DashboardOverviewInput,
  EMPTY_ASSETS_SUMMARY,
  EMPTY_STOCK_INVESTMENTS,
  FinanceDecimal,
  type GoldPortfolioSummary,
  type IsoDate,
  Money,
  type MoneyString,
  type Period,
  type StockInvestmentsSummary,
  type AssetsSummary,
  budgetTotals,
  buildDashboardOverview,
  periodRange,
  previousPeriod,
  summarizeCertificates,
  walletPosition,
  summarizeGoldPortfolio,
  today,
  viewFactor,
} from '@pfm/shared';
import type { Queryable } from '../db/client';
import { type MarketData, NO_MARKET_DATA } from '../market-data/provider';
import { countInRange, sumInRange } from '../repositories/transactions.repo';
import { listAssociations } from './associations.service';
import { getMonthlyBudget } from './budget.service';
import * as certificates from './certificates.service';
import { type ReportView, accountFactor, currencyOnly, isAccountView, viewInfo } from './currency.service';
import { getExpenseSummary } from './expense.service';
import * as gold from './gold.service';
import { getClouds } from './investment-clouds.service';
import { type PriceHistory, overviewWith } from './investments.service';
import { getOverview as settlementOverview } from './settlement.service';
import { listWalletsWithBalances } from './wallet.service';
import * as assets from './assets.service';

/** The stock market's part of the investments — exactly the stock page's figures (active portfolios) and the clouds' actual balances. */
export async function stockInvestments(q: Queryable, market: MarketData, todayDate: IsoDate, priceHistory: PriceHistory = 'latest'): Promise<StockInvestmentsSummary> {
  // Valuation only (figures and holdings): each stock's latest price, never its history ('all' gives the same figures).
  const [{ overview, items }, clouds] = await Promise.all([overviewWith(q, market, todayDate, priceHistory), getClouds(q, todayDate)]);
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

// ---------------------------------------------------------------- the account-currency features in a view

/** The features kept in the account's currency (loans, debts, associations, gold, silver, certificates, stocks, assets). */
interface AccountFigures {
  outstandingLoans: MoneyString;
  outstandingDebts: MoneyString;
  activeAssociationsRemaining: MoneyString[];
  gold: GoldPortfolioSummary;
  silver: GoldPortfolioSummary;
  certificates: DashboardOverviewInput['certificates'];
  stocks: StockInvestmentsSummary;
  assets: AssetsSummary;
}

async function accountFigures(q: Queryable, period: Period, todayDate: IsoDate, market: MarketData): Promise<AccountFigures> {
  const [loans, debts, associations, goldOverview, silverOverview, certs] = await Promise.all([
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
  return {
    outstandingLoans: loans.outstanding,
    outstandingDebts: debts.outstanding,
    activeAssociationsRemaining: associations.map((a) => a.remainingAmount),
    gold: goldOverview.summary,
    silver: silverOverview.summary,
    certificates: {
      ...certs.summary,
      nextReturn: next ? { certificateNumber: next.certificateNumber, dueDate: next.dueDate, expectedAmount: next.expectedAmount } : null,
      overdueReturns: certs.upcomingReturns.filter((r) => r.overdue).length,
    },
    stocks,
    assets: assetsSummary,
  };
}

/** None of them: a view of another currency. */
function noAccountFigures(): AccountFigures {
  const certs: CertificatesSummary = summarizeCertificates([]);
  return {
    outstandingLoans: '0.00',
    outstandingDebts: '0.00',
    activeAssociationsRemaining: [],
    gold: summarizeGoldPortfolio([], null),
    silver: summarizeGoldPortfolio([], null),
    certificates: { ...certs, nextReturn: null, overdueReturns: 0 },
    stocks: EMPTY_STOCK_INVESTMENTS,
    assets: EMPTY_ASSETS_SUMMARY,
  };
}

/**
 * The figures in a consolidated view of another currency: every amount
 * converted at the chosen rate (rounded per figure); counts, grams and
 * percentages stay as they are.
 */
function convertAccountFigures(a: AccountFigures, f: FinanceDecimal): AccountFigures {
  const m = (v: MoneyString) => Money.of(v).times(f).toString();
  const mn = (v: MoneyString | null) => (v === null ? null : m(v));
  const metal = (g: GoldPortfolioSummary): GoldPortfolioSummary => ({
    ...g,
    totalInvested: m(g.totalInvested),
    averagePricePerGram: mn(g.averagePricePerGram),
    estimatedCurrentValue: m(g.estimatedCurrentValue),
    pricedValue: m(g.pricedValue),
    unpricedCost: m(g.unpricedCost),
    totalProfit: m(g.totalProfit),
    currentGoldPrice: mn(g.currentGoldPrice),
  });
  const c = a.certificates;
  return {
    outstandingLoans: m(a.outstandingLoans),
    outstandingDebts: m(a.outstandingDebts),
    activeAssociationsRemaining: a.activeAssociationsRemaining.map(m),
    gold: metal(a.gold),
    silver: metal(a.silver),
    certificates: {
      ...c,
      totalPrincipal: m(c.totalPrincipal),
      totalExpectedReturns: m(c.totalExpectedReturns),
      totalMaturityValue: m(c.totalMaturityValue),
      heldPrincipal: m(c.heldPrincipal),
      remainingReturns: m(c.remainingReturns),
      remainingValue: m(c.remainingValue),
      totalAnnualReturn: new FinanceDecimal(c.totalAnnualReturn).times(f).toDecimalPlaces(4, FinanceDecimal.ROUND_HALF_UP).toFixed(),
      totalReceivedReturns: m(c.totalReceivedReturns),
      nextReturn: c.nextReturn ? { ...c.nextReturn, expectedAmount: m(c.nextReturn.expectedAmount) } : null,
    },
    stocks: {
      ...a.stocks,
      value: m(a.stocks.value),
      holdingsValue: m(a.stocks.holdingsValue),
      pricedHoldingsValue: m(a.stocks.pricedHoldingsValue),
      unpricedCost: m(a.stocks.unpricedCost),
      costBasis: m(a.stocks.costBasis),
      cash: m(a.stocks.cash),
      subscriptionFunds: m(a.stocks.subscriptionFunds),
      realized: m(a.stocks.realized),
      unrealized: m(a.stocks.unrealized),
      dividends: m(a.stocks.dividends),
      clouds: { ...a.stocks.clouds, value: m(a.stocks.clouds.value), estimatedReturns: m(a.stocks.clouds.estimatedReturns) },
    },
    assets: {
      ...a.assets,
      attributableValue: m(a.assets.attributableValue),
      totalMarketValue: m(a.assets.totalMarketValue),
      installmentsRemaining: m(a.assets.installmentsRemaining),
      byCategory: a.assets.byCategory.map((x) => ({ ...x, attributableValue: m(x.attributableValue) })),
      history: a.assets.history.map((h) => ({ ...h, value: mn(h.value) })),
    },
  };
}

/** The account-currency features as the view counts them. */
async function figuresInView(q: Queryable, view: ReportView, period: Period, todayDate: IsoDate, market: MarketData): Promise<AccountFigures> {
  const f = accountFactor(view);
  if (!f) return noAccountFigures();
  const figures = await accountFigures(q, period, todayDate, market);
  return f.eq(1) ? figures : convertAccountFigures(figures, f);
}

// ---------------------------------------------------------------- overview

export async function getDashboardOverview(q: Queryable, period: Period, todayDate: IsoDate = today(), market: MarketData = NO_MARKET_DATA, view?: ReportView): Promise<DashboardOverview> {
  const v = view ?? (await currencyOnly(q));
  const range = periodRange(period);
  const prevRange = periodRange(previousPeriod(period));
  const [income, incomeCount, prevIncome, prevExpenses, expenses, budget, wallets, figures] = await Promise.all([
    sumInRange(q, 'income_transactions', range, v),
    countInRange(q, 'income_transactions', range, v),
    sumInRange(q, 'income_transactions', prevRange, v),
    sumInRange(q, 'expense_transactions', prevRange, v),
    getExpenseSummary(q, period, v),
    // Budgets are amounts in the account's currency: evaluated in its own view only.
    isAccountView(v) ? getMonthlyBudget(q, period) : null,
    listWalletsWithBalances(q, { status: 'active' }),
    figuresInView(q, v, period, todayDate, market),
  ]);

  // Each wallet in the view's currency (left out when the view doesn't count its currency).
  const activeWallets = wallets.flatMap((w) => {
    const f = viewFactor(v, w.currency);
    return f ? [{ walletId: w.id, name: w.name, isCreditCard: w.isCreditCard, balance: Money.of(w.balance.balance).times(f).toString(), currency: w.currency, originalBalance: w.balance.balance }] : [];
  });

  return buildDashboardOverview({
    period,
    current: { income, expenses: expenses.total },
    previous: { income: prevIncome, expenses: prevExpenses },
    activeWallets,
    outstandingLoans: figures.outstandingLoans,
    outstandingDebts: figures.outstandingDebts,
    activeAssociationsRemaining: figures.activeAssociationsRemaining,
    topExpenses: expenses.top,
    daily: expenses.daily,
    expensesByCategory: expenses.byCategory
      .filter((c) => c.amount !== '0.00') // only categories with spending this month
      .map((c) => ({
        id: c.id,
        name: c.name,
        color: c.color,
        amount: c.amount,
        sharePercent: c.sharePercent,
        subcategories: (c.subcategories ?? []).map((x) => ({ id: x.id, name: x.name, amount: x.amount, sharePercent: x.sharePercent })),
      })),
    budgetLines: budget?.lines ?? [],
    budgetTotals: budget?.totals ?? budgetTotals([]),
    averageDailySpending: expenses.dailyAverage,
    incomeCount,
    expenseCount: expenses.count,
    gold: figures.gold,
    silver: figures.silver,
    certificates: figures.certificates,
    stocks: figures.stocks,
    assets: figures.assets,
    view: viewInfo(v),
    byCurrency: await headlines(q, v, range, wallets),
  });
}

/** Each currency in use, on its own (never converted): its wallets' balance and the month's income and expenses. */
async function headlines(q: Queryable, view: ReportView, range: ReturnType<typeof periodRange>, wallets: Awaited<ReturnType<typeof listWalletsWithBalances>>): Promise<CurrencyHeadline[]> {
  return Promise.all(
    view.currencies.map(async (currency) => {
      const own: ReportView = { ...view, currency, rates: null };
      const [income, expenses] = await Promise.all([sumInRange(q, 'income_transactions', range, own), sumInRange(q, 'expense_transactions', range, own)]);
      const inCurrency = wallets.filter((w) => w.currency === currency);
      const position = walletPosition(inCurrency.map((w) => ({ isCreditCard: w.isCreditCard, balance: w.balance.balance })));
      return {
        currency,
        walletBalance: position.walletBalance,
        cardDebt: position.cardDebt,
        income,
        expenses,
        net: Money.of(income).minus(expenses).toString(),
        wallets: position.wallets,
      };
    }),
  );
}
