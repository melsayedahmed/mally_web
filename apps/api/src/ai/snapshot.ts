/**
 * The figures the AI assistant works from — calculated here, exactly, from
 * the signed-in user's own records (the queries run in the user's Row Level
 * Security scope, so nothing of another account can appear). Money is
 * decimal arithmetic (Money), never floating point.
 *
 * Deliberately left out: email, phone, names of people, free-text notes and
 * descriptions, individual transactions. Only totals and the names of the
 * user's own categories, sources, wallets and schedules are included.
 *
 * Currencies: the totals are in the account's currency (its wallets only);
 * every wallet is listed with its own currency, and each other currency's
 * own totals are given apart (otherCurrencies), never added or converted.
 */
import {
  type FinancialSnapshot,
  type IsoDate,
  Money,
  type Period,
  daysInMonth,
  frequencyLabel,
  occurrenceDate,
  periodOf,
  periodRange,
  previousPeriod,
  toPercentString,
  upcomingDates,
  walletPosition,
} from '@pfm/shared';
import type { Queryable } from '../db/client';
import { NO_MARKET_DATA, type MarketData } from '../market-data/provider';
import { sumInRange } from '../repositories/transactions.repo';
import { getMonthlyBudget } from '../services/budget.service';
import { accountCurrency, currencyOnly } from '../services/currency.service';
import { aiSummary } from '../services/investments.service';
import { listRecurring } from '../services/recurring.service';
import { getOverview as getSettlementOverview } from '../services/settlement.service';
import { listWalletsWithBalances } from '../services/wallet.service';
import { spendingSource } from '../repositories/spending.repo';

const ym = (p: Period) => `${p.year}-${String(p.month).padStart(2, '0')}`;
const pct = (part: Money, whole: Money) => toPercentString(part.ratioTo(whole));

export async function buildSnapshot(q: Queryable, today: IsoDate, market: MarketData = NO_MARKET_DATA): Promise<FinancialSnapshot> {
  const current = periodOf(today);
  const previous = previousPeriod(current);
  // 12 months including the current one, oldest first.
  const periods: Period[] = [current];
  while (periods.length < 12) periods.unshift(previousPeriod(periods[0]!));
  const start = periodRange(periods[0]!).start;
  const end = periodRange(current).endExclusive;

  const monthly = async (table: 'income_transactions' | 'expense_transactions') => {
    // Spending: expenses less refunds in their month (P1·S10).
    const from = table === 'expense_transactions' ? await spendingSource(q) : table;
    const { rows } = await q.query<{ m: string; total: string }>(
      `SELECT to_char(t.date, 'YYYY-MM') AS m, sum(t.amount)::text AS total
         FROM ${from} t JOIN wallets w ON w.id = t.wallet_id
        WHERE t.date >= $1 AND t.date < $2 AND w.currency = account_currency() GROUP BY 1`,
      [start, end],
    );
    return new Map(rows.map((r) => [r.m, Money.of(r.total)]));
  };
  const [income, expenses] = [await monthly('income_transactions'), await monthly('expense_transactions')];
  const months = periods.map((p) => {
    const i = income.get(ym(p)) ?? Money.zero();
    const e = expenses.get(ym(p)) ?? Money.zero();
    return { month: ym(p), income: i.toString(), expenses: e.toString(), net: i.minus(e).toString() };
  });

  // This month so far.
  const ci = income.get(ym(current)) ?? Money.zero();
  const ce = expenses.get(ym(current)) ?? Money.zero();
  const dim = daysInMonth(current.year, current.month);
  const elapsed = Number(today.slice(8, 10));
  const daily = ce.dividedBy(elapsed);

  // Averages of the last 3 complete months that had any activity.
  const complete = months.slice(0, -1).slice(-3).filter((m) => !Money.of(m.income).isZero() || !Money.of(m.expenses).isZero());
  const averages = complete.length
    ? {
        income: Money.sum(complete.map((m) => m.income)).dividedBy(complete.length).toString(),
        expenses: Money.sum(complete.map((m) => m.expenses)).dividedBy(complete.length).toString(),
        months: complete.length,
      }
    : null;

  // Categories and sources: this month vs last month.
  const byName = async (sql: string) => {
    const { rows } = await q.query<{ name: string; m: string; total: string }>(sql, [periodRange(previous).start, end]);
    const out = new Map<string, { thisMonth: Money; lastMonth: Money }>();
    for (const r of rows) {
      const e = out.get(r.name) ?? { thisMonth: Money.zero(), lastMonth: Money.zero() };
      if (r.m === ym(current)) e.thisMonth = e.thisMonth.plus(r.total);
      else e.lastMonth = e.lastMonth.plus(r.total);
      out.set(r.name, e);
    }
    return [...out.entries()].sort((a, b) => b[1].thisMonth.compare(a[1].thisMonth) || b[1].lastMonth.compare(a[1].lastMonth));
  };
  const categories = (
    await byName(
      `SELECT c.name, to_char(e.date, 'YYYY-MM') AS m, sum(e.amount)::text AS total
         FROM ${await spendingSource(q)} e JOIN expense_categories c ON c.id = e.category_id AND c.user_id = e.user_id
         JOIN wallets w ON w.id = e.wallet_id
        WHERE e.date >= $1 AND e.date < $2 AND w.currency = account_currency() GROUP BY 1, 2`,
    )
  )
    .slice(0, 15)
    .map(([name, v]) => ({
      name,
      thisMonth: v.thisMonth.toString(),
      lastMonth: v.lastMonth.toString(),
      sharePercent: pct(v.thisMonth, ce),
      changePercent: v.lastMonth.isZero() ? null : toPercentString(v.thisMonth.minus(v.lastMonth).ratioTo(v.lastMonth)),
    }));
  const incomeSources = (
    await byName(
      `SELECT s.name, to_char(i.date, 'YYYY-MM') AS m, sum(i.amount)::text AS total
         FROM income_transactions i JOIN income_sources s ON s.id = i.income_source_id AND s.user_id = i.user_id
         JOIN wallets w ON w.id = i.wallet_id
        WHERE i.date >= $1 AND i.date < $2 AND w.currency = account_currency() GROUP BY 1, 2`,
    )
  )
    .slice(0, 10)
    .map(([name, v]) => ({ name, thisMonth: v.thisMonth.toString(), lastMonth: v.lastMonth.toString() }));

  // Budget of the current month.
  const b = await getMonthlyBudget(q, current);
  const budgeted = b.lines.filter((l) => l.budget !== null);
  const budget = budgeted.length
    ? {
        totalBudget: b.totals.totalBudget,
        totalActual: b.totals.totalActual,
        usagePercent: b.totals.overallUsagePercent,
        overBudget: budgeted.filter((l) => Money.of(l.actual).gt(l.budget!)).map((l) => ({ category: l.name, budget: l.budget!, actual: l.actual })),
        nearLimit: budgeted
          .filter((l) => !Money.of(l.actual).gt(l.budget!) && l.usagePercent !== null && Number(l.usagePercent) >= 80)
          .map((l) => ({ category: l.name, budget: l.budget!, actual: l.actual, usagePercent: l.usagePercent! })),
      }
    : null;

  // Wallet balances (archived wallets left out); the totals are the account currency's.
  const wallets = (await listWalletsWithBalances(q, { asOf: today })).filter((w) => w.status !== 'archived');
  const account = await accountCurrency(q);
  const own = wallets.filter((w) => w.currency === account);
  const ownPosition = walletPosition(own.map((w) => ({ isCreditCard: w.isCreditCard, balance: w.balance.balance })));
  const others = [...new Set(wallets.map((w) => w.currency).filter((c) => c !== account))];
  const otherCurrencies = await Promise.all(
    others.map(async (currency) => {
      const view = await currencyOnly(q, currency);
      const range = periodRange(current);
      const [monthIncome, monthExpenses] = await Promise.all([sumInRange(q, 'income_transactions', range, view), sumInRange(q, 'expense_transactions', range, view)]);
      const position = walletPosition(wallets.filter((w) => w.currency === currency).map((w) => ({ isCreditCard: w.isCreditCard, balance: w.balance.balance })));
      return { currency, totalBalance: position.walletBalance, creditCardDebt: position.cardDebt, monthIncome, monthExpenses };
    }),
  );

  // Recurring schedules and what is due in the next 30 days.
  const rules = await listRecurring(q, { status: 'active' });
  const horizon = occurrenceDate({ startDate: today, frequency: 'daily', interval: 1 }, 30);
  let nextIncome = Money.zero();
  let nextExpenses = Money.zero();
  let nextCount = 0;
  for (const r of rules) {
    const rule = { startDate: r.startDate, frequency: r.frequency, interval: r.interval, endDate: r.endDate, maxOccurrences: r.maxOccurrences };
    const index = r.nextDate ? upcomingIndex(rule, r.nextDate) : null;
    if (index === null) continue;
    // Schedules on wallets of another currency are not added to the account currency's figures.
    if (r.currency !== account) continue;
    for (const d of upcomingDates(rule, index, 62)) {
      if (d > horizon) break;
      nextCount++;
      if (r.kind === 'income') nextIncome = nextIncome.plus(r.amount);
      else if (r.kind === 'expense') nextExpenses = nextExpenses.plus(r.amount);
    }
  }

  const [loans, debts] = [await getSettlementOverview(q, 'loan', current), await getSettlementOverview(q, 'debt', current)];

  return {
    today,
    currency: account,
    currentMonth: {
      month: ym(current),
      income: ci.toString(),
      expenses: ce.toString(),
      net: ci.minus(ce).toString(),
      savingsRatePercent: pct(ci.minus(ce), ci),
      daysElapsed: elapsed,
      daysInMonth: dim,
      dailyAverageExpenses: daily.toString(),
      projectedMonthExpenses: daily.times(dim).toString(),
    },
    months,
    averages,
    categories,
    incomeSources,
    budget,
    wallets: wallets.map((w) => ({ name: w.name, type: w.type, currency: w.currency, balance: w.balance.balance })),
    totalBalance: ownPosition.walletBalance,
    creditCardDebt: ownPosition.cardDebt,
    otherCurrencies,
    recurring: {
      active: rules.slice(0, 30).map((r) => ({ name: r.name, kind: r.kind, amount: r.amount, schedule: frequencyLabel(r.frequency, r.interval), nextDate: r.nextDate })),
      next30Days: { income: nextIncome.toString(), expenses: nextExpenses.toString(), count: nextCount },
    },
    loans: { outstanding: loans.outstanding, open: loans.openCount, overdue: loans.overdueCount },
    debts: { outstanding: debts.outstanding, open: debts.openCount, overdue: debts.overdueCount },
    investments: await aiSummary(q, market, today),
  };
}

/** Index of a schedule's next date (its dates are increasing, so the first match is it). */
function upcomingIndex(rule: { startDate: IsoDate; frequency: Parameters<typeof occurrenceDate>[0]['frequency']; interval: number }, nextDate: IsoDate): number | null {
  for (let i = 0; i < 100_000; i++) {
    const d = occurrenceDate(rule, i);
    if (d === nextDate) return i;
    if (d > nextDate) return null;
  }
  return null;
}
