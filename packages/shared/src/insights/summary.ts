/**
 * The weekly and monthly summary: income, expenses and net of a period
 * against the period before it (the same number of days), the categories
 * that moved most and why (more transactions, or larger ones), and the
 * highlights worth a look — each with the figures behind it.
 *
 *   week  = the last 7 days (today included) against the 7 days before;
 *   month = this month so far against the same days of the month before.
 */
import { type IsoDate, addDays, daysInMonth } from '../dates';
import { type MoneyString } from '../money';
import type { InsightTransaction } from './patterns';
import { type Dec, ZERO, changePercent, dec, money, percentOf } from './stats';

export type SummaryPeriod = 'week' | 'month';

export interface SummaryCategory {
  categoryId: number | null;
  name: string | null;
  current: MoneyString;
  previous: MoneyString;
  change: MoneyString;
  changePercent: string | null;
  count: number;
  previousCount: number;
  /** change = countEffect (Δ transactions × previous average size) + sizeEffect (Δ average size × transactions now). */
  countEffect: MoneyString;
  sizeEffect: MoneyString;
}

export type Highlight =
  | { code: 'expenses_up' | 'expenses_down'; tone: 'warning' | 'good'; params: { percent: string | null; amount: MoneyString; drivers: string[] } }
  | { code: 'income_up' | 'income_down'; tone: 'good' | 'warning'; params: { percent: string | null; amount: MoneyString } }
  | { code: 'net_negative'; tone: 'warning'; params: { net: MoneyString } }
  | { code: 'savings_rate'; tone: 'good' | 'neutral' | 'warning'; params: { percent: string } }
  | { code: 'largest_expense'; tone: 'neutral'; params: { amount: MoneyString; category: string | null; date: IsoDate; description: string | null } }
  | { code: 'anomalies'; tone: 'warning'; params: { count: number } }
  | { code: 'upcoming'; tone: 'neutral'; params: { count: number; amount: MoneyString; days: number } }
  | { code: 'over_budget'; tone: 'warning'; params: { count: number; names: string[] } };

export interface PeriodSummary {
  period: SummaryPeriod;
  today: IsoDate;
  from: IsoDate;
  to: IsoDate;
  previousFrom: IsoDate;
  previousTo: IsoDate;
  income: MoneyString;
  expenses: MoneyString;
  net: MoneyString;
  count: number;
  previous: { income: MoneyString; expenses: MoneyString; net: MoneyString; count: number };
  incomeChangePercent: string | null;
  expensesChangePercent: string | null;
  categories: SummaryCategory[];
  /** The categories that explain most of the change in expenses (largest absolute change first). */
  drivers: SummaryCategory[];
  highlights: Highlight[];
}

export function summaryRange(period: SummaryPeriod, today: IsoDate): { from: IsoDate; to: IsoDate; previousFrom: IsoDate; previousTo: IsoDate } {
  if (period === 'week') return { from: addDays(today, -6), to: today, previousFrom: addDays(today, -13), previousTo: addDays(today, -7) };
  const [y, m, d] = today.split('-').map(Number) as [number, number, number];
  const py = m === 1 ? y - 1 : y;
  const pm = m === 1 ? 12 : m - 1;
  const pmm = String(pm).padStart(2, '0');
  return {
    from: `${today.slice(0, 7)}-01`,
    to: today,
    previousFrom: `${py}-${pmm}-01`,
    previousTo: `${py}-${pmm}-${String(Math.min(d, daysInMonth(py, pm))).padStart(2, '0')}`,
  };
}

export interface SummaryExtras {
  anomalies: number;
  upcoming: { count: number; amount: MoneyString; days: number };
  overBudget: string[];
}

export function periodSummary(period: SummaryPeriod, today: IsoDate, transactions: readonly InsightTransaction[], extras: SummaryExtras): PeriodSummary {
  const r = summaryRange(period, today);
  const inRange = (t: InsightTransaction, a: IsoDate, b: IsoDate) => t.date >= a && t.date <= b;
  const cur = transactions.filter((t) => inRange(t, r.from, r.to));
  const prev = transactions.filter((t) => inRange(t, r.previousFrom, r.previousTo));
  const sum = (list: readonly InsightTransaction[], kind: 'income' | 'expense') => list.filter((t) => t.kind === kind).reduce((s, t) => s.plus(t.amount), ZERO);
  const income = sum(cur, 'income');
  const expenses = sum(cur, 'expense');
  const pIncome = sum(prev, 'income');
  const pExpenses = sum(prev, 'expense');

  const byCat = new Map<number | null, { name: string | null; cur: Dec; prev: Dec; n: number; pn: number }>();
  for (const [list, which] of [[cur, 'cur'], [prev, 'prev']] as const) {
    for (const t of list) {
      if (t.kind !== 'expense') continue;
      const c = byCat.get(t.categoryId) ?? { name: t.categoryName, cur: ZERO, prev: ZERO, n: 0, pn: 0 };
      if (which === 'cur') {
        c.cur = c.cur.plus(t.amount);
        c.n++;
      } else {
        c.prev = c.prev.plus(t.amount);
        c.pn++;
      }
      byCat.set(t.categoryId, c);
    }
  }
  const categories: SummaryCategory[] = [...byCat.entries()].map(([categoryId, c]) => {
    const prevAvg = c.pn ? c.prev.dividedBy(c.pn) : ZERO;
    const countEffect = dec(money(prevAvg.times(c.n - c.pn)));
    return {
      categoryId,
      name: c.name,
      current: money(c.cur),
      previous: money(c.prev),
      change: money(c.cur.minus(c.prev)),
      changePercent: changePercent(c.cur, c.prev),
      count: c.n,
      previousCount: c.pn,
      countEffect: money(countEffect),
      sizeEffect: money(c.cur.minus(c.prev).minus(countEffect)),
    };
  });
  categories.sort((a, b) => dec(b.current).comparedTo(dec(a.current)) || (a.categoryId ?? 0) - (b.categoryId ?? 0));
  const expenseChange = expenses.minus(pExpenses);
  const drivers = [...categories]
    .filter((c) => !dec(c.change).isZero() && dec(c.change).gt(0) === expenseChange.gt(0))
    .sort((a, b) => dec(b.change).abs().comparedTo(dec(a.change).abs()))
    .slice(0, 3);

  const highlights: Highlight[] = [];
  const ePct = changePercent(expenses, pExpenses);
  if (!expenseChange.isZero() && (pExpenses.isZero() || expenseChange.abs().dividedBy(pExpenses).gte('0.1'))) {
    highlights.push({
      code: expenseChange.gt(0) ? 'expenses_up' : 'expenses_down',
      tone: expenseChange.gt(0) ? 'warning' : 'good',
      params: { percent: ePct, amount: money(expenseChange.abs()), drivers: drivers.map((d) => d.name ?? '') },
    } as Highlight);
  }
  const incomeChange = income.minus(pIncome);
  if (!incomeChange.isZero() && pIncome.gt(0) && incomeChange.abs().dividedBy(pIncome).gte('0.1')) {
    highlights.push({ code: incomeChange.gt(0) ? 'income_up' : 'income_down', tone: incomeChange.gt(0) ? 'good' : 'warning', params: { percent: changePercent(income, pIncome), amount: money(incomeChange.abs()) } } as Highlight);
  }
  if (income.minus(expenses).lt(0)) highlights.push({ code: 'net_negative', tone: 'warning', params: { net: money(income.minus(expenses)) } });
  if (period === 'month' && income.gt(0)) {
    const rate = percentOf(income.minus(expenses), income)!;
    highlights.push({ code: 'savings_rate', tone: dec(rate).gte(20) ? 'good' : dec(rate).lt(0) ? 'warning' : 'neutral', params: { percent: rate } });
  }
  const largest = cur.filter((t) => t.kind === 'expense' && !t.scheduled).sort((a, b) => dec(b.amount).comparedTo(dec(a.amount)) || a.id - b.id)[0];
  if (largest) highlights.push({ code: 'largest_expense', tone: 'neutral', params: { amount: largest.amount, category: largest.categoryName, date: largest.date, description: largest.description?.trim() || null } });
  if (extras.overBudget.length) highlights.push({ code: 'over_budget', tone: 'warning', params: { count: extras.overBudget.length, names: extras.overBudget.slice(0, 3) } });
  if (extras.anomalies) highlights.push({ code: 'anomalies', tone: 'warning', params: { count: extras.anomalies } });
  if (extras.upcoming.count) highlights.push({ code: 'upcoming', tone: 'neutral', params: extras.upcoming });

  return {
    period,
    today,
    ...r,
    income: money(income),
    expenses: money(expenses),
    net: money(income.minus(expenses)),
    count: cur.length,
    previous: { income: money(pIncome), expenses: money(pExpenses), net: money(pIncome.minus(pExpenses)), count: prev.length },
    incomeChangePercent: changePercent(income, pIncome),
    expensesChangePercent: ePct,
    categories,
    drivers,
    highlights,
  };
}
