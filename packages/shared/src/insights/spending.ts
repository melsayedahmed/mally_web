/**
 * Spending analysis: one month's expenses against the month before (the same
 * days of it, when the month is still running), the same month last year and
 * the average of the complete months before it — in total and per category —
 * with each category's trend over the months, the highest-spending ones and
 * the reasons a total moved (which categories, more transactions or larger ones).
 *
 * Every figure is the expenses page's own (the service reads each month with
 * getExpenseSummary): nothing here is estimated except the month's pace, which
 * is labelled as such.
 */
import type { IsoDate } from '../dates';
import { daysInMonth } from '../dates';
import { Money, type MoneyString } from '../money';
import { type Period, periodLabel } from '../period';
import type { DailyTotal } from '../engine/daily';
import { type Dec, ZERO, changePercent, dec, mean, money, percentOf, slope } from './stats';

export interface MonthSpending {
  period: Period;
  total: MoneyString;
  count: number;
  categories: { id: number; name: string; color: string; amount: MoneyString; count: number; subcategories?: { id: number; name: string; amount: MoneyString; sharePercent: string | null }[] }[];
  daily: DailyTotal[];
}

export type SpendingTrend = 'rising' | 'falling' | 'stable';

export interface CategorySpending {
  id: number;
  name: string;
  color: string;
  current: MoneyString;
  count: number;
  /** The month before, in full (or its same days when this month is still running: `previousSameDays`). */
  previous: MoneyString;
  previousSameDays: MoneyString;
  /** Average of the complete months before this one that are in the window (null: none). */
  average: MoneyString | null;
  lastYear: MoneyString | null;
  changeVsPrevious: MoneyString;
  changeVsPreviousPercent: string | null;
  changeVsAverage: MoneyString | null;
  changeVsAveragePercent: string | null;
  sharePercent: string | null;
  /** Monthly amounts over the window, oldest first (the current month last, as recorded so far). */
  months: MoneyString[];
  /** Over the complete months (needs 3): the least-squares change per month, and its direction (±5% of the average). */
  trend: SpendingTrend | null;
  trendPerMonth: MoneyString | null;
  /** Why it moved against the month before: more / fewer transactions, or larger / smaller ones (each part in money). */
  drivers: { countEffect: MoneyString; sizeEffect: MoneyString } | null;
  /** This month's spending by subcategory (share of the category); absent from older responses. */
  subcategories?: { id: number; name: string; amount: MoneyString; sharePercent: string | null }[];
}

export interface SpendingAnalysis {
  period: Period;
  label: string;
  today: IsoDate;
  /** The month is the current one (figures so far): comparisons use the same days of the month before. */
  partial: boolean;
  daysElapsed: number;
  daysInMonth: number;
  total: MoneyString;
  count: number;
  /** The month's total at its pace so far (partial months only; an estimate, labelled as such). */
  pace: MoneyString | null;
  previous: { label: string; total: MoneyString; sameDays: MoneyString };
  lastYear: { label: string; total: MoneyString } | null;
  /** Average of the complete months before (null: none in the window). */
  average: { months: number; total: MoneyString } | null;
  changeVsPrevious: { amount: MoneyString; percent: string | null; basis: 'same_days' | 'full_month' };
  changeVsAverage: { amount: MoneyString; percent: string | null } | null;
  changeVsLastYear: { amount: MoneyString; percent: string | null } | null;
  categories: CategorySpending[];
  /** The five largest this month. */
  top: CategorySpending[];
  /** Up most / down most against the month before, with their share of the total change. */
  increases: CategorySpending[];
  decreases: CategorySpending[];
  /** The monthly totals over the window, oldest first. */
  history: { period: Period; label: string; total: MoneyString; count: number }[];
  trend: { direction: SpendingTrend | null; perMonth: MoneyString | null };
}

/** The sum of a month's daily totals up to a day of the month (inclusive). */
export function upToDay(daily: readonly DailyTotal[], day: number): Dec {
  return daily.reduce((s, d) => (Number(d.date.slice(8, 10)) <= day ? s.plus(d.total) : s), ZERO);
}

const direction = (perMonth: Dec | null, average: Dec | null): SpendingTrend | null => {
  if (perMonth === null || average === null || !average.gt(0)) return null;
  const relative = perMonth.dividedBy(average);
  return relative.gt('0.05') ? 'rising' : relative.lt('-0.05') ? 'falling' : 'stable';
};

/**
 * `months`: oldest first, the analysed month last (at least one). `lastYear`: the same month a year before (optional).
 * `today` decides whether the analysed month is still running.
 */
export function analyzeSpending(months: readonly MonthSpending[], today: IsoDate, lastYear: MonthSpending | null = null): SpendingAnalysis {
  const current = months.at(-1)!;
  const before = months.slice(0, -1);
  const previous = before.at(-1) ?? null;
  const { year, month } = current.period;
  const dim = daysInMonth(year, month);
  const running = today.slice(0, 7) === `${year}-${String(month).padStart(2, '0')}`;
  const elapsed = running ? Number(today.slice(8, 10)) : dim;
  const total = dec(current.total);
  // The same days of the month before (a short month counts all of its days).
  const prevFull = previous ? dec(previous.total) : ZERO;
  const prevSame = previous ? (running ? upToDay(previous.daily, elapsed) : prevFull) : ZERO;
  const prevBasis = running ? prevSame : prevFull;
  const averageTotal = mean(before.map((m) => dec(m.total)));

  const ids = new Map<number, { name: string; color: string }>();
  for (const m of [...months, ...(lastYear ? [lastYear] : [])]) for (const c of m.categories) if (!ids.has(c.id)) ids.set(c.id, { name: c.name, color: c.color });
  const amountIn = (m: MonthSpending | null, id: number) => dec(m?.categories.find((c) => c.id === id)?.amount ?? '0');
  const countIn = (m: MonthSpending | null, id: number) => m?.categories.find((c) => c.id === id)?.count ?? 0;

  const categories: CategorySpending[] = [];
  for (const [id, meta] of ids) {
    const cur = amountIn(current, id);
    const series = months.map((m) => amountIn(m, id));
    const complete = series.slice(0, -1);
    const avg = complete.length ? mean(complete) : null;
    if (cur.isZero() && series.every((v) => v.isZero())) continue;
    // A running month's category on the same days of the month before is unknown per category (daily totals are not split);
    // its share of last month's same-days total stands in, labelled `previousSameDays`.
    const prevCat = amountIn(previous, id);
    const prevCatSame = running && previous && prevFull.gt(0) ? prevCat.times(prevSame).dividedBy(prevFull) : prevCat;
    const per = complete.length >= 3 ? slope(complete) : null;
    const prevCount = countIn(previous, id);
    const curCount = countIn(current, id);
    // Change = (Δ count × previous average size) + (Δ average size × this month's count): exact split of the difference.
    const drivers =
      previous && !running && (prevCount > 0 || curCount > 0)
        ? (() => {
            const prevAvg = prevCount ? prevCat.dividedBy(prevCount) : ZERO;
            const countEffect = Money.fromDecimal(prevAvg.times(curCount - prevCount));
            return { countEffect: countEffect.toString(), sizeEffect: Money.fromDecimal(cur.minus(prevCat)).minus(countEffect).toString() };
          })()
        : null;
    categories.push({
      id,
      name: meta.name,
      color: meta.color,
      current: money(cur),
      count: curCount,
      previous: money(prevCat),
      previousSameDays: money(prevCatSame),
      average: avg === null ? null : money(avg),
      lastYear: lastYear ? money(amountIn(lastYear, id)) : null,
      changeVsPrevious: money(cur.minus(running ? prevCatSame : prevCat)),
      changeVsPreviousPercent: changePercent(cur, running ? prevCatSame : prevCat),
      changeVsAverage: avg === null || running ? null : money(cur.minus(avg)),
      changeVsAveragePercent: avg === null || running ? null : changePercent(cur, avg),
      sharePercent: percentOf(cur, total),
      months: series.map(money),
      trend: direction(per, avg),
      trendPerMonth: per === null ? null : money(per),
      drivers,
      subcategories: current.categories.find((c) => c.id === id)?.subcategories ?? [],
    });
  }
  categories.sort((a, b) => dec(b.current).comparedTo(dec(a.current)) || a.id - b.id);
  const byChange = [...categories].sort((a, b) => dec(b.changeVsPrevious).comparedTo(dec(a.changeVsPrevious)) || a.id - b.id);
  const totals = months.map((m) => dec(m.total));
  const completeTotals = totals.slice(0, -1);
  const per = completeTotals.length >= 3 ? slope(completeTotals) : null;
  const pace = running && elapsed > 0 ? total.dividedBy(elapsed).times(dim) : null;

  return {
    period: current.period,
    label: periodLabel(current.period),
    today,
    partial: running,
    daysElapsed: elapsed,
    daysInMonth: dim,
    total: money(total),
    count: current.count,
    pace: pace === null ? null : money(pace),
    previous: { label: previous ? periodLabel(previous.period) : '', total: money(prevFull), sameDays: money(prevSame) },
    lastYear: lastYear ? { label: periodLabel(lastYear.period), total: lastYear.total } : null,
    average: averageTotal === null ? null : { months: before.length, total: money(averageTotal) },
    changeVsPrevious: { amount: money(total.minus(prevBasis)), percent: changePercent(total, prevBasis), basis: running ? 'same_days' : 'full_month' },
    changeVsAverage: averageTotal === null || running ? null : { amount: money(total.minus(averageTotal)), percent: changePercent(total, averageTotal) },
    changeVsLastYear: lastYear && !running ? { amount: money(total.minus(lastYear.total)), percent: changePercent(total, lastYear.total) } : null,
    categories,
    top: categories.filter((c) => dec(c.current).gt(0)).slice(0, 5),
    increases: byChange.filter((c) => dec(c.changeVsPrevious).gt(0)).slice(0, 3),
    decreases: [...byChange].reverse().filter((c) => dec(c.changeVsPrevious).lt(0)).slice(0, 3),
    history: months.map((m) => ({ period: m.period, label: periodLabel(m.period), total: m.total, count: m.count })),
    trend: { direction: direction(per, mean(completeTotals)), perMonth: per === null ? null : money(per) },
  };
}
