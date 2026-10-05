/** Per-day totals for income and expenses. */
import { type IsoDate, eachDay } from '../dates';
import { Money, type MoneyInput, type MoneyString } from '../money';

export interface DailyTotal {
  date: IsoDate;
  total: MoneyString;
  count: number;
}

export interface DailyAmountInput {
  date: IsoDate;
  amount: MoneyInput;
  /** Number of transactions behind `amount` (defaults to 1). */
  count?: number;
}

/**
 * Daily total = SUM(transactions on that date). Returns one entry for every
 * day from `start` to `end` inclusive — days without transactions are 0.00 —
 * so charts and tables never have gaps. Rows outside the range are ignored.
 */
export function dailyTotals(range: { start: IsoDate; end: IsoDate }, rows: Iterable<DailyAmountInput>): DailyTotal[] {
  const byDate = new Map<IsoDate, { total: Money; count: number }>();
  for (const r of rows) {
    if (r.date < range.start || r.date > range.end) continue;
    const prev = byDate.get(r.date) ?? { total: Money.zero(), count: 0 };
    byDate.set(r.date, { total: prev.total.plus(r.amount), count: prev.count + (r.count ?? 1) });
  }
  return eachDay(range.start, range.end).map((date) => {
    const d = byDate.get(date);
    return { date, total: (d?.total ?? Money.zero()).toString(), count: d?.count ?? 0 };
  });
}

/** Highest single-day total (null when every day is zero). */
export function peakDay(days: DailyTotal[]): DailyTotal | null {
  let peak: DailyTotal | null = null;
  for (const d of days) if (Money.of(d.total).isPositive() && (!peak || Money.of(d.total).gt(peak.total))) peak = d;
  return peak;
}
