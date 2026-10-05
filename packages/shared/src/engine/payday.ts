/**
 * Payday planner. Income arrives on two paydays a month: day 1 and day 16.
 *
 *   Day 1 allocation  = Expected Monthly Income ÷ 2
 *   Day 16 allocation = Expected Monthly Income ÷ 2
 *   Day 1 available   = Day 1 allocation − Association obligation
 *   Day 16 available  = Day 16 allocation            (no association deduction)
 *
 * The halves never lose or create a piaster: day 1 takes the half rounded
 * half-up and day 16 takes the remainder, so day 1 + day 16 = expected exactly
 * (1000.01 → 500.01 + 500.00).
 *
 * The association obligation is the whole monthly installment(s) due in the
 * payday's month — one obligation, deducted from day 1 only, never split.
 *
 * Next payday (from the actual current date):
 *   day of month < 16 → the 16th of the current month
 *   otherwise         → the 1st of the next month
 */
import { type IsoDate, daysBetween, formatIsoDate, parseIsoDate } from '../dates';
import { Money, type MoneyInput, type MoneyString } from '../money';
import { type Period, nextPeriod, periodLabel } from '../period';

export const PAYDAY_DAYS = [1, 16] as const;
export type PaydayDay = (typeof PAYDAY_DAYS)[number];

export interface NextPayday {
  date: IsoDate;
  day: PaydayDay;
  /** The month the payday belongs to (its income plan and obligations apply). */
  period: Period;
  daysUntil: number;
}

export function nextPayday(today: IsoDate): NextPayday {
  const t = parseIsoDate(today);
  const period: Period = t.day < 16 ? { year: t.year, month: t.month } : nextPeriod({ year: t.year, month: t.month });
  const day: PaydayDay = t.day < 16 ? 16 : 1;
  const date = formatIsoDate({ year: period.year, month: period.month, day });
  return { date, day, period, daysUntil: daysBetween(today, date) };
}

/** Split monthly income into two halves that add back up exactly. */
export function splitMonthlyIncome(expected: MoneyInput): { day1: MoneyString; day16: MoneyString } {
  const e = Money.of(expected);
  const day1 = e.dividedBy(2); // half-up to the piaster
  return { day1: day1.toString(), day16: e.minus(day1).toString() };
}

export interface PaydayAllocation {
  day: PaydayDay;
  date: IsoDate;
  /** Share of the expected monthly income; null when the month has no expected income. */
  paydayAmount: MoneyString | null;
  /** Association obligation deducted on this payday (day 1 only). */
  associationDeduction: MoneyString;
  /** paydayAmount − associationDeduction; null without expected income. Negative = shortfall. */
  available: MoneyString | null;
}

export interface MonthPaydays {
  period: Period;
  label: string;
  /** Expected monthly income from Income Planning; null = no plan. */
  expectedIncome: MoneyString | null;
  associationObligation: MoneyString;
  paydays: [PaydayAllocation, PaydayAllocation];
}

export function planMonthPaydays(
  period: Period,
  input: { expectedMonthlyIncome: MoneyInput | null; associationObligation: MoneyInput },
): MonthPaydays {
  const obligation = Money.of(input.associationObligation);
  const split = input.expectedMonthlyIncome === null ? null : splitMonthlyIncome(input.expectedMonthlyIncome);
  const date = (day: number) => formatIsoDate({ year: period.year, month: period.month, day });
  return {
    period,
    label: periodLabel(period),
    expectedIncome: input.expectedMonthlyIncome === null ? null : Money.of(input.expectedMonthlyIncome).toString(),
    associationObligation: obligation.toString(),
    paydays: [
      {
        day: 1,
        date: date(1),
        paydayAmount: split?.day1 ?? null,
        associationDeduction: obligation.toString(),
        available: split ? Money.of(split.day1).minus(obligation).toString() : null,
      },
      {
        day: 16,
        date: date(16),
        paydayAmount: split?.day16 ?? null,
        associationDeduction: '0.00',
        available: split?.day16 ?? null,
      },
    ],
  };
}

export interface PaydayForecast {
  today: IsoDate;
  next: NextPayday;
  /** Both paydays of the next payday's month. */
  month: MonthPaydays;
  /** The allocation for the next payday itself. */
  upcoming: PaydayAllocation;
}

/**
 * Plan for the next payday. `forMonth` supplies the expected income and the
 * association obligation for a given month (the next payday's month).
 */
export function buildPaydayForecast(
  today: IsoDate,
  forMonth: { expectedMonthlyIncome: MoneyInput | null; associationObligation: MoneyInput },
): PaydayForecast {
  const next = nextPayday(today);
  const month = planMonthPaydays(next.period, forMonth);
  return { today, next, month, upcoming: next.day === 1 ? month.paydays[0] : month.paydays[1] };
}
