/**
 * The financial dashboard. Pure composition of figures produced by the other
 * engines/services (cashflow, expenses, budgets, wallets, loans, debts,
 * associations, gold, certificates, stock portfolios and savings clouds) — no
 * business rule is re-implemented here.
 */
import { type IsoDate, daysInMonth, formatIsoDate } from '../dates';
import { isCardWallet, walletPosition } from './wallet-position';
import { FinanceDecimal, Money, type MoneyInput, type MoneyString, toPercentString } from '../money';
import { type Period, periodLabel, previousPeriod } from '../period';
import type { BudgetTotals, MonthlyBudgetLine } from './budget';
import { type CashflowSummary, summarizeCashflow } from './cashflow';
import type { CertificatesSummary } from './certificate';
import type { DailyTotal } from './daily';
import type { TopExpense } from './expense';
import type { GoldPortfolioSummary } from './gold';
import { type AssetsSummary, EMPTY_ASSETS_SUMMARY } from '../assets';
import type { PairRate } from '../currency/fx';
import { t } from '../i18n';

// ---------------------------------------------------------------- currencies

/**
 * The currency a report's figures are in (see CurrencyView): one currency's
 * own amounts (`rates` null), or every currency in use consolidated into
 * `currency` at `rates` (reporting values, never stored). `currencies`: every
 * currency the account's wallets use (its own first); `account`: its main one.
 */
export interface ReportViewInfo {
  currency: string;
  rates: PairRate[] | null;
  currencies: string[];
  account: string;
}

/**
 * One currency's own figures for the month (never converted): shown apart
 * for every currency in use, so amounts of two currencies are never added
 * on screen unless a consolidated view is chosen.
 */
export interface CurrencyHeadline {
  currency: string;
  /** Σ balances of its active wallets that are not credit cards (money owned). */
  walletBalance: MoneyString;
  /** Σ owed on its active credit cards (a positive amount; see walletPosition). */
  cardDebt: MoneyString;
  income: MoneyString;
  expenses: MoneyString;
  net: MoneyString;
  wallets: number;
}

// ---------------------------------------------------------------- savings

export type SavingsState = 'surplus' | 'break_even' | 'deficit';

export interface SavingsOverview {
  /** Income − expenses. */
  savings: MoneyString;
  /** Savings ÷ income × 100; null when income is 0 (shown as "-"). */
  ratePercent: string | null;
  state: SavingsState;
  /** Expenses − income when expenses exceed income; otherwise null. */
  deficit: MoneyString | null;
}

export function savingsOverview(c: CashflowSummary): SavingsOverview {
  const net = Money.of(c.net);
  return {
    savings: net.toString(),
    ratePercent: c.savingsRatePercent,
    state: net.isNegative() ? 'deficit' : net.isZero() ? 'break_even' : 'surplus',
    deficit: net.isNegative() ? net.negated().toString() : null,
  };
}

// ---------------------------------------------------------------- month comparison

export type TrendDirection = 'up' | 'down' | 'same';

export interface ComparisonItem {
  key: 'income' | 'expenses' | 'savings' | 'savingsRate';
  label: string;
  unit: 'money' | 'percent';
  current: string | null;
  previous: string | null;
  /** current − previous (money, or percentage points for the rate). */
  change: string | null;
  /** change ÷ |previous| × 100 for money values; null when previous is 0 or for the rate. */
  changePercent: string | null;
  direction: TrendDirection;
  /** Whether the change is good news (expenses going down is favourable). null when unchanged/unknown. */
  favorable: boolean | null;
}

function moneyItem(key: ComparisonItem['key'], label: string, cur: MoneyInput, prev: MoneyInput, higherIsBetter: boolean): ComparisonItem {
  const c = Money.of(cur);
  const p = Money.of(prev);
  const change = c.minus(p);
  const direction: TrendDirection = change.isZero() ? 'same' : change.isPositive() ? 'up' : 'down';
  return {
    key,
    label,
    unit: 'money',
    current: c.toString(),
    previous: p.toString(),
    change: change.toString(),
    changePercent: p.isZero() ? null : toPercentString(change.ratioTo(p.abs())),
    direction,
    favorable: direction === 'same' ? null : (direction === 'up') === higherIsBetter,
  };
}

export function compareMonths(current: CashflowSummary, previous: CashflowSummary): ComparisonItem[] {
  const rate = (): ComparisonItem => {
    const c = current.savingsRatePercent;
    const p = previous.savingsRatePercent;
    if (c === null || p === null) {
      return { key: 'savingsRate', label: t('نسبة الادخار'), unit: 'percent', current: c, previous: p, change: null, changePercent: null, direction: 'same', favorable: null };
    }
    const change = new FinanceDecimal(c).minus(p);
    const direction: TrendDirection = change.isZero() ? 'same' : change.greaterThan(0) ? 'up' : 'down';
    return {
      key: 'savingsRate',
      label: t('نسبة الادخار'),
      unit: 'percent',
      current: c,
      previous: p,
      change: change.toFixed(2),
      changePercent: null,
      direction,
      favorable: direction === 'same' ? null : direction === 'up',
    };
  };
  return [
    moneyItem('income', t('الدخل'), current.totalIncome, previous.totalIncome, true),
    moneyItem('expenses', t('المصروفات'), current.totalExpenses, previous.totalExpenses, false),
    moneyItem('savings', t('الادخار'), current.net, previous.net, true),
    rate(),
  ];
}

// ---------------------------------------------------------------- calendar

/** Week starts on Saturday (Egypt). Index 0 = Saturday … 6 = Friday. */
export const CALENDAR_WEEKDAY_LABELS = [t('السبت'), t('الأحد'), t('الاثنين'), t('الثلاثاء'), t('الأربعاء'), t('الخميس'), t('الجمعة')] as const;

export interface CalendarDay {
  date: IsoDate;
  day: number;
  total: MoneyString;
  count: number;
}

export interface MonthCalendar {
  weekdayLabels: readonly string[];
  /** Weeks of 7 cells; null cells are outside the month (never real transaction days). */
  weeks: (CalendarDay | null)[][];
  /** Highest daily total (for intensity scaling). */
  max: MoneyString;
}

/** Day of week of a calendar date, 0 = Sunday … 6 = Saturday (pure calendar arithmetic). */
export function weekdayOf(date: IsoDate): number {
  const [y, m, d] = date.split('-').map(Number) as [number, number, number];
  return new Date(Date.UTC(y, m - 1, d)).getUTCDay();
}

/**
 * Lay the month's days on a Saturday-first grid, starting on the real weekday
 * of the 1st. Only the month's own days carry values.
 */
export function buildMonthCalendar(period: Period, daily: DailyTotal[]): MonthCalendar {
  const byDate = new Map(daily.map((d) => [d.date, d]));
  const days = daysInMonth(period.year, period.month);
  const first = formatIsoDate({ year: period.year, month: period.month, day: 1 });
  const offset = (weekdayOf(first) - 6 + 7) % 7; // Saturday = column 0
  const cells: (CalendarDay | null)[] = Array.from({ length: offset }, () => null);
  let max = Money.zero();
  for (let day = 1; day <= days; day++) {
    const date = formatIsoDate({ year: period.year, month: period.month, day });
    const d = byDate.get(date);
    const total = Money.of(d?.total ?? '0');
    if (total.gt(max)) max = total;
    cells.push({ date, day, total: total.toString(), count: d?.count ?? 0 });
  }
  while (cells.length % 7 !== 0) cells.push(null);
  const weeks: (CalendarDay | null)[][] = [];
  for (let i = 0; i < cells.length; i += 7) weeks.push(cells.slice(i, i + 7));
  return { weekdayLabels: CALENDAR_WEEKDAY_LABELS, weeks, max: max.toString() };
}

// ---------------------------------------------------------------- wallets

export interface WalletBalanceRow {
  walletId: number;
  name: string;
  /** A credit card's ledger (a credit card record is linked to it): a liability, never added to the wallets. */
  isCreditCard?: boolean;
  /** In the report's currency (converted in a consolidated view). */
  balance: MoneyInput;
  /** The wallet's own currency and balance as recorded (they differ from the above only in a consolidated view). */
  currency?: string;
  originalBalance?: MoneyInput;
}

/** Wallet with the highest current balance (ties → the earliest wallet). */
export function pickTopWallet(wallets: Iterable<WalletBalanceRow>): { walletId: number; name: string; balance: MoneyString } | null {
  let top: WalletBalanceRow | null = null;
  for (const w of wallets) {
    if (!top || Money.of(w.balance).gt(top.balance) || (Money.of(w.balance).eq(top.balance) && w.walletId < top.walletId)) top = w;
  }
  return top ? { walletId: top.walletId, name: top.name, balance: Money.of(top.balance).toString() } : null;
}

// ---------------------------------------------------------------- stock market (as the stock page computes it)

/**
 * The stock market part of the investments: the investments module's own
 * figures (the same numbers as the stock page), never recomputed here.
 * value = Σ portfolio values (cash + money held for subscriptions + holdings
 * at the latest recorded price, unpriced holdings at cost); portfolios valued
 * manually without a valuation yet are left out (counted in unvaluedPortfolios).
 * Unrealized profit is part of the value, never income. Savings clouds count
 * their actual balance (deposits − withdrawals + recorded returns); a simulated
 * return is an estimate and is only reported.
 */
export interface StockInvestmentsSummary {
  portfolios: number;
  value: MoneyString;
  holdingsValue: MoneyString;
  pricedHoldingsValue: MoneyString;
  unpricedCost: MoneyString;
  costBasis: MoneyString;
  cash: MoneyString;
  subscriptionFunds: MoneyString;
  realized: MoneyString;
  unrealized: MoneyString;
  dividends: MoneyString;
  unvaluedPortfolios: number;
  unpricedHoldings: number;
  staleHoldings: number;
  /** The most recent price date behind the holdings' value (null: no priced holding). */
  latestPriceDate: IsoDate | null;
  clouds: { count: number; value: MoneyString; estimatedReturns: MoneyString };
}

export const EMPTY_STOCK_INVESTMENTS: StockInvestmentsSummary = {
  portfolios: 0,
  value: '0.00',
  holdingsValue: '0.00',
  pricedHoldingsValue: '0.00',
  unpricedCost: '0.00',
  costBasis: '0.00',
  cash: '0.00',
  subscriptionFunds: '0.00',
  realized: '0.00',
  unrealized: '0.00',
  dividends: '0.00',
  unvaluedPortfolios: 0,
  unpricedHoldings: 0,
  staleHoldings: 0,
  latestPriceDate: null,
  clouds: { count: 0, value: '0.00', estimatedReturns: '0.00' },
};

// ---------------------------------------------------------------- overview

export interface DashboardOverviewInput {
  period: Period;
  current: { income: MoneyInput; expenses: MoneyInput };
  previous: { income: MoneyInput; expenses: MoneyInput };
  /** Current balances of active wallets. */
  activeWallets: WalletBalanceRow[];
  /** SUM(remaining) of loans with status لم تُرد. */
  outstandingLoans: MoneyInput;
  /** SUM(remaining) of debts with status لسه عليا. */
  outstandingDebts: MoneyInput;
  /** Remaining amounts of active associations. */
  activeAssociationsRemaining: MoneyInput[];
  topExpenses: TopExpense[];
  daily: DailyTotal[];
  expensesByCategory: {
    id: number;
    name: string;
    color: string;
    amount: MoneyString;
    sharePercent: string | null;
    /** The category's spending by subcategory (share of the category); absent from older responses. */
    subcategories?: { id: number; name: string; amount: MoneyString; sharePercent: string | null }[];
  }[];
  budgetLines: MonthlyBudgetLine[];
  budgetTotals: BudgetTotals;
  /** Monthly expenses ÷ days in the month (from the expense summary). */
  averageDailySpending: MoneyInput;
  incomeCount: number;
  expenseCount: number;
  gold: GoldPortfolioSummary;
  /** Silver held, valued apart from gold (its own prices); never part of `gold`. */
  silver: GoldPortfolioSummary;
  certificates: CertificatesSummary & { nextReturn: { certificateNumber: string; dueDate: IsoDate; expectedAmount: MoneyString } | null; overdueReturns: number };
  stocks: StockInvestmentsSummary;
  /** Assets & properties that count in net worth (none when left out). */
  assets?: AssetsSummary;
  /** The report's currency (absent: the account's own, as before). */
  view?: ReportViewInfo;
  /** Each currency's own figures for the month. */
  byCurrency?: CurrencyHeadline[];
}

export interface DashboardOverview {
  period: Period;
  label: string;
  previousLabel: string;
  kpis: {
    monthlyIncome: MoneyString;
    monthlyExpenses: MoneyString;
    net: MoneyString;
    /** Σ balances of the active wallets that are not credit cards (cash, bank, e-wallets, other). */
    totalWalletBalance: MoneyString;
    /** Σ owed on the active credit cards, as a positive amount. */
    creditCardDebt: MoneyString;
    /** Σ overpaid credit-card balances (owed back by the bank; an asset). */
    creditCardCredit: MoneyString;
    outstandingLoans: MoneyString;
    outstandingDebts: MoneyString;
    associationRemaining: MoneyString;
  };
  savings: SavingsOverview;
  comparison: ComparisonItem[];
  topExpenses: TopExpense[];
  topWallet: { walletId: number; name: string; balance: MoneyString } | null;
  /** Balances in the report's currency; `currency` / `originalBalance`: each wallet's own; `isCard`: a credit card's ledger. */
  wallets: { walletId: number; name: string; balance: MoneyString; isCard?: boolean; currency?: string; originalBalance?: MoneyString }[];
  budgetAlerts: { overBudget: MonthlyBudgetLine[]; nearLimit: MonthlyBudgetLine[] };
  budgetTotals: BudgetTotals;
  statistics: { averageDailySpending: MoneyString; incomeCount: number; expenseCount: number };
  calendar: MonthCalendar;
  expensesByCategory: DashboardOverviewInput['expensesByCategory'];
  investments: { gold: GoldPortfolioSummary; silver: GoldPortfolioSummary; certificates: DashboardOverviewInput['certificates']; stocks: StockInvestmentsSummary };
  /** Assets & properties (their own line in net worth, beside the investments). */
  assets: AssetsSummary;
  view?: ReportViewInfo;
  byCurrency?: CurrencyHeadline[];
}

export function buildDashboardOverview(input: DashboardOverviewInput): DashboardOverview {
  const current = summarizeCashflow(input.current.income, input.current.expenses);
  const previous = summarizeCashflow(input.previous.income, input.previous.expenses);
  const position = walletPosition(input.activeWallets);
  return {
    period: input.period,
    label: periodLabel(input.period),
    previousLabel: periodLabel(previousPeriod(input.period)),
    kpis: {
      monthlyIncome: current.totalIncome,
      monthlyExpenses: current.totalExpenses,
      net: current.net,
      totalWalletBalance: position.walletBalance,
      creditCardDebt: position.cardDebt,
      creditCardCredit: position.cardCredit,
      outstandingLoans: Money.of(input.outstandingLoans).toString(),
      outstandingDebts: Money.of(input.outstandingDebts).toString(),
      associationRemaining: Money.sum(input.activeAssociationsRemaining).toString(),
    },
    savings: savingsOverview(current),
    comparison: compareMonths(current, previous),
    topExpenses: input.topExpenses,
    topWallet: pickTopWallet(input.activeWallets.filter((w) => !isCardWallet(w))),
    wallets: input.activeWallets.map((w) => ({
      walletId: w.walletId,
      name: w.name,
      balance: Money.of(w.balance).toString(),
      ...(isCardWallet(w) ? { isCard: true } : {}),
      ...(w.currency ? { currency: w.currency, originalBalance: Money.of(w.originalBalance ?? w.balance).toString() } : {}),
    })),
    budgetAlerts: {
      overBudget: input.budgetLines.filter((l) => l.status === 'over_budget'),
      nearLimit: input.budgetLines.filter((l) => l.status === 'near_limit'),
    },
    budgetTotals: input.budgetTotals,
    statistics: {
      averageDailySpending: Money.of(input.averageDailySpending).toString(),
      incomeCount: input.incomeCount,
      expenseCount: input.expenseCount,
    },
    calendar: buildMonthCalendar(input.period, input.daily),
    expensesByCategory: input.expensesByCategory,
    investments: { gold: input.gold, silver: input.silver, certificates: input.certificates, stocks: input.stocks },
    assets: input.assets ?? EMPTY_ASSETS_SUMMARY,
    ...(input.view ? { view: input.view } : {}),
    ...(input.byCurrency ? { byCurrency: input.byCurrency } : {}),
  };
}
