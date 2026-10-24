/**
 * Salary schedule: when salary is expected.
 *
 * Frequencies
 * - monthly       one day of the month (e.g. the 25th)
 * - semi_monthly  two days of the month, each with its own amount (1 & 16, 15 & 30…)
 * - weekly        every 7 days from the first expected date (so on its weekday)
 * - biweekly      every 14 days from the first expected date
 * - custom        one to four days of the month, each with its own amount
 *
 * Date rules
 * - Nothing is expected before the first expected date (the anchor).
 * - A day the month doesn't have becomes the month's last day: day 31 is
 *   Apr 30 and Feb 28 (29 in leap years); day 30 is Feb 28/29. When several
 *   days are set, at most one may be after the 28th, so two payments never
 *   collapse onto the same date.
 * - The scheduled date is the payment's identity (receipts and overrides are
 *   keyed by it). The expected date is the scheduled date moved off the
 *   weekend when a weekend rule is set (to the previous or next working
 *   day), or a date the user set for that one payment (e.g. a holiday).
 * - Expected is never received: salary counts as received only when an
 *   income transaction is recorded or linked for that payment.
 */
import { type IsoDate, addDays, daysBetween, daysInMonth, formatIsoDate, parseIsoDate } from '../dates';
import { weekdayOf } from '../engine/dashboard-overview';
import type { MoneyString } from '../money';
import { t } from '../i18n';

export const SALARY_FREQUENCIES = ['monthly', 'semi_monthly', 'weekly', 'biweekly', 'custom'] as const;
export type SalaryFrequency = (typeof SALARY_FREQUENCIES)[number];

/** Where each payment's expected amount comes from. */
export const SALARY_AMOUNT_SOURCES = ['per_payment', 'income_plan'] as const;
export type SalaryAmountSource = (typeof SALARY_AMOUNT_SOURCES)[number];

export const SALARY_WEEKEND_RULES = ['none', 'previous', 'next'] as const;
export type SalaryWeekendRule = (typeof SALARY_WEEKEND_RULES)[number];

/** How association installments enter the plan. */
export const SALARY_ASSOCIATION_TIMINGS = ['first_payment', 'due_date', 'none'] as const;
export type SalaryAssociationTiming = (typeof SALARY_ASSOCIATION_TIMINGS)[number];

/** Friday and Saturday — the weekend in Egypt. 0 = Sunday … 6 = Saturday. */
export const DEFAULT_WEEKEND_DAYS: readonly number[] = [5, 6];
export const SALARY_MAX_DAYS_PER_MONTH = 4;

export const SALARY_FREQUENCY_LABELS: Record<SalaryFrequency, string> = {
  monthly: t('مرة في الشهر'),
  semi_monthly: t('مرتين في الشهر'),
  weekly: t('كل أسبوع'),
  biweekly: t('كل أسبوعين'),
  custom: t('مواعيد مخصصة'),
};
export const SALARY_AMOUNT_SOURCE_LABELS: Record<SalaryAmountSource, string> = {
  per_payment: t('مبلغ محدد لكل قبض'),
  income_plan: t('من تخطيط الدخل الشهري (يُقسم على مرات القبض)'),
};
export const SALARY_WEEKEND_RULE_LABELS: Record<SalaryWeekendRule, string> = {
  none: t('في نفس اليوم دائماً'),
  previous: t('يوم العمل السابق'),
  next: t('يوم العمل التالي'),
};
export const SALARY_ASSOCIATION_TIMING_LABELS: Record<SalaryAssociationTiming, string> = {
  first_payment: t('كلها من أول قبض في الشهر'),
  due_date: t('كل قسط من القبض السابق لاستحقاقه'),
  none: t('لا تُحسب في الخطة'),
};
export const WEEKDAY_NAMES = [t('الأحد'), t('الاثنين'), t('الثلاثاء'), t('الأربعاء'), t('الخميس'), t('الجمعة'), t('السبت')] as const;

/** One payment of the month (month-day frequencies), or the single recurring payment (weekly / biweekly). */
export interface SalarySlot {
  /** Day of the month (1–31); null for weekly / biweekly. */
  day: number | null;
  /** Expected amount for this payment; null when amounts come from the income plan. */
  amount: MoneyString | null;
}

export interface SalarySchedule {
  frequency: SalaryFrequency;
  /** First expected salary date: nothing is expected before it; weekly / biweekly repeat from it. */
  anchorDate: IsoDate;
  slots: SalarySlot[];
  amountSource: SalaryAmountSource;
  weekendRule: SalaryWeekendRule;
  /** Days that are not working days (0 = Sunday … 6 = Saturday). */
  weekendDays: number[];
  associationTiming: SalaryAssociationTiming;
}

/**
 * The plan used until the user sets a schedule — the planner's original
 * behaviour: twice a month on the 1st and the 16th, the month's expected
 * income (Income Planning) split between them, association installments
 * taken from the first payment of the month.
 */
export const DEFAULT_SALARY_SCHEDULE: SalarySchedule = {
  frequency: 'semi_monthly',
  anchorDate: '2000-01-01',
  slots: [
    { day: 1, amount: null },
    { day: 16, amount: null },
  ],
  amountSource: 'income_plan',
  weekendRule: 'none',
  weekendDays: [...DEFAULT_WEEKEND_DAYS],
  associationTiming: 'first_payment',
};

export const isMonthDayFrequency = (f: SalaryFrequency): boolean => f === 'monthly' || f === 'semi_monthly' || f === 'custom';

/** Day `day` of a month; a day the month doesn't have is its last day. */
export function dayOfMonthDate(year: number, month: number, day: number): IsoDate {
  return formatIsoDate({ year, month, day: Math.min(day, daysInMonth(year, month)) });
}

/** Move a date off the weekend: to the previous or next working day. */
export function adjustForWeekend(date: IsoDate, rule: SalaryWeekendRule, weekendDays: readonly number[]): IsoDate {
  if (rule === 'none' || weekendDays.length === 0 || weekendDays.length >= 7) return date;
  let d = date;
  for (let i = 0; i < 7 && weekendDays.includes(weekdayOf(d)); i++) d = addDays(d, rule === 'previous' ? -1 : 1);
  return d;
}

export interface ScheduledPayment {
  scheduledDate: IsoDate;
  /** Index of the slot (the payment of the month) it comes from; 0 for weekly / biweekly. */
  slot: number;
}

/** Scheduled payment dates from `from` to `to` (both inclusive), never before the first expected date. */
export function scheduledPayments(s: Pick<SalarySchedule, 'frequency' | 'anchorDate' | 'slots'>, from: IsoDate, to: IsoDate): ScheduledPayment[] {
  const start = from < s.anchorDate ? s.anchorDate : from;
  if (start > to) return [];
  const out: ScheduledPayment[] = [];
  if (isMonthDayFrequency(s.frequency)) {
    let { year, month } = parseIsoDate(start);
    const end = parseIsoDate(to);
    while (year < end.year || (year === end.year && month <= end.month)) {
      s.slots.forEach((slot, i) => {
        if (slot.day === null) return;
        const d = dayOfMonthDate(year, month, slot.day);
        if (d >= start && d <= to) out.push({ scheduledDate: d, slot: i });
      });
      month++;
      if (month > 12) {
        month = 1;
        year++;
      }
    }
    return out.sort((a, b) => (a.scheduledDate < b.scheduledDate ? -1 : a.scheduledDate > b.scheduledDate ? 1 : 0));
  }
  const step = s.frequency === 'weekly' ? 7 : 14;
  const k = Math.max(0, Math.ceil(daysBetween(s.anchorDate, start) / step));
  for (let d = addDays(s.anchorDate, k * step); d <= to; d = addDays(d, step)) out.push({ scheduledDate: d, slot: 0 });
  return out;
}

/** "يوم 1 و 16 من كل شهر", "كل خميس", "كل أسبوعين (الخميس)"… */
export function salaryScheduleLabel(s: Pick<SalarySchedule, 'frequency' | 'anchorDate' | 'slots'>): string {
  if (s.frequency === 'weekly') return t('كل {0}', [WEEKDAY_NAMES[weekdayOf(s.anchorDate)]]);
  if (s.frequency === 'biweekly') return t('كل أسبوعين ({0})', [WEEKDAY_NAMES[weekdayOf(s.anchorDate)]]);
  const days = s.slots.map((x) => x.day).filter((d): d is number => d !== null);
  return days.length === 1 ? t('يوم {0} من كل شهر', [days[0]]) : t('أيام {0} من كل شهر', [days.join(t(' و '))]);
}
