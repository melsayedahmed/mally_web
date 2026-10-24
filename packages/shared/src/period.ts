/**
 * Month/Year period model shared by dashboard, reports, budgets and the
 * current-month view. A dated record belongs to a period iff
 *   YEAR(date) = period.year AND MONTH(date) = period.month.
 *
 * In SQL the identical predicate is expressed as the half-open range
 * [period start, next period start) so it can use the date indexes.
 * `periodRange` is the single source of that range.
 */
import { type IsoDate, daysInMonth, formatIsoDate, nextDay, parseIsoDate, todayIn } from './dates';
import { appTimeZone } from './time';
import { t } from './i18n';

export interface Period {
  year: number;
  month: number; // 1-12
}

export const MIN_YEAR = 2000;
export const MAX_YEAR = 2100;

export const ARABIC_MONTH_NAMES = [
  t('يناير'),
  t('فبراير'),
  t('مارس'),
  t('أبريل'),
  t('مايو'),
  t('يونيو'),
  t('يوليو'),
  t('أغسطس'),
  t('سبتمبر'),
  t('أكتوبر'),
  t('نوفمبر'),
  t('ديسمبر'),
] as const;

export function isValidPeriod(p: Period): boolean {
  return (
    Number.isInteger(p.year) &&
    Number.isInteger(p.month) &&
    p.year >= MIN_YEAR &&
    p.year <= MAX_YEAR &&
    p.month >= 1 &&
    p.month <= 12
  );
}

function assertPeriod(p: Period): void {
  if (!isValidPeriod(p)) throw new RangeError(`Invalid period ${p.year}-${p.month}`);
}

/** The period a date belongs to: { YEAR(date), MONTH(date) }. */
export function periodOf(date: IsoDate): Period {
  const { year, month } = parseIsoDate(date);
  return { year, month };
}

export function isInPeriod(date: IsoDate, period: Period): boolean {
  const p = periodOf(date);
  return p.year === period.year && p.month === period.month;
}

export function isInYear(date: IsoDate, year: number): boolean {
  return periodOf(date).year === year;
}

export interface DateRange {
  /** First day, inclusive. */
  start: IsoDate;
  /** Last day, inclusive. */
  end: IsoDate;
  /** Day after the last day — use with `<` in SQL. */
  endExclusive: IsoDate;
}

export function periodRange(period: Period): DateRange {
  assertPeriod(period);
  const next = nextPeriod(period);
  return {
    start: formatIsoDate({ year: period.year, month: period.month, day: 1 }),
    end: formatIsoDate({
      year: period.year,
      month: period.month,
      day: daysInMonth(period.year, period.month),
    }),
    endExclusive: formatIsoDate({ year: next.year, month: next.month, day: 1 }),
  };
}

export function yearRange(year: number): DateRange {
  assertPeriod({ year, month: 1 });
  return {
    start: formatIsoDate({ year, month: 1, day: 1 }),
    end: formatIsoDate({ year, month: 12, day: 31 }),
    endExclusive: formatIsoDate({ year: year + 1, month: 1, day: 1 }),
  };
}

export function nextPeriod({ year, month }: Period): Period {
  return month === 12 ? { year: year + 1, month: 1 } : { year, month: month + 1 };
}

export function previousPeriod({ year, month }: Period): Period {
  return month === 1 ? { year: year - 1, month: 12 } : { year, month: month - 1 };
}

export function comparePeriods(a: Period, b: Period): -1 | 0 | 1 {
  const av = a.year * 12 + a.month;
  const bv = b.year * 12 + b.month;
  return av < bv ? -1 : av > bv ? 1 : 0;
}

/** The current YEAR/MONTH in the app timezone (or an explicit one, for tests). */
export function currentPeriod(timeZone: string = appTimeZone(), now?: Date): Period {
  return periodOf(todayIn(timeZone, now));
}

export function periodLabel({ year, month }: Period): string {
  // Translated when used: the names are prepared once, the language is the current one.
  return `${t(ARABIC_MONTH_NAMES[month - 1]!)} ${year}`;
}

export interface DateFilterInput {
  year?: number;
  month?: number;
  from?: IsoDate;
  to?: IsoDate;
}

/** Half-open date bounds; null means unbounded on that side. */
export interface DateBounds {
  start: IsoDate | null;
  endExclusive: IsoDate | null;
}

/**
 * Resolve list filters into date bounds. Precedence:
 *   1. explicit date range (from / to, either end optional)
 *   2. year + month  → that month   (YEAR(date) = y AND MONTH(date) = m)
 *   3. year only     → that year
 *   4. nothing       → no date restriction
 */
export function resolveDateFilter(f: DateFilterInput): DateBounds {
  if (f.from || f.to) {
    return { start: f.from ?? null, endExclusive: f.to ? nextDay(f.to) : null };
  }
  if (f.year !== undefined && f.month !== undefined) {
    const r = periodRange({ year: f.year, month: f.month });
    return { start: r.start, endExclusive: r.endExclusive };
  }
  if (f.year !== undefined) {
    const r = yearRange(f.year);
    return { start: r.start, endExclusive: r.endExclusive };
  }
  return { start: null, endExclusive: null };
}

/** All 12 periods of a year, January first. */
export function periodsOfYear(year: number): Period[] {
  return Array.from({ length: 12 }, (_, i) => ({ year, month: i + 1 }));
}

const isPeriodLike = (v: unknown): v is Period =>
  typeof v === 'object' && v !== null && typeof (v as Period).year === 'number' && typeof (v as Period).month === 'number';

/**
 * The month the app opens on. A month the user picked is remembered only for
 * the current browser session (`sessionValue`); every new visit opens on the
 * actual current month in the app timezone. (A permanently saved selection
 * used to make the app reopen on whatever month was picked last time.)
 */
export function initialSelectedPeriod(sessionValue: unknown, now?: Date): Period {
  return isPeriodLike(sessionValue) && isValidPeriod(sessionValue)
    ? { year: sessionValue.year, month: sessionValue.month }
    : currentPeriod(appTimeZone(), now);
}

/**
 * When the calendar month changes while the app is open: a user who was on
 * the current month moves with it; a user looking at another month stays there.
 */
export function followCurrentPeriod(selected: Period, previousCurrent: Period, nextCurrent: Period): Period {
  const same = (a: Period, b: Period) => a.year === b.year && a.month === b.month;
  return same(selected, previousCurrent) && !same(previousCurrent, nextCurrent) ? nextCurrent : selected;
}
