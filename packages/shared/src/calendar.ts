/**
 * Financial calendar («التقويم المالي»): every dated money event of the
 * account in one place, read from the records that already schedule them —
 * nothing is stored for the calendar itself:
 *
 * - recurring transactions: the rule's own schedule (packages/shared
 *   recurring) and its recorded occurrences;
 * - salary: the payday plan's expected payments;
 * - installment loans: each installment, with what was paid of it;
 * - credit cards: each payment due (statements and the plan installments
 *   billed on them are one payment, as on the card's page);
 * - associations: each installment to pay and each turn to collect;
 * - certificates: each return and the maturity (the principal comes back);
 * - debts and loans with a due date; freelance payments expected from
 *   clients; life events' planned payments and target dates (Pro; planned
 *   amounts only — never counted as income or expenses);
 * - tasks (calls, meetings, follow-ups, personal errands…: tasks.ts) — the
 *   one table the calendar has of its own, never counted as money.
 *
 * One event per record and date (the key), so a record reached through two
 * paths is listed once. Amounts are in the event's own currency (its
 * wallet's, or the account's): totals are per currency, never converted.
 * "Income" is money expected in, "expense" money expected out; moving money
 * between the user's own wallets, a certificate's principal coming back and a
 * loan being repaid to the user are neither (neutral).
 */
import { z } from 'zod';
import { type IsoDate, daysBetween } from './dates';
import { t } from './i18n';
import type { MoneyString } from './money';
import { MSG, isoDate } from './validation/primitives';

export const CALENDAR_TYPES = ['recurring', 'salary', 'installments', 'cards', 'associations', 'certificates', 'debts', 'loans', 'freelance', 'life_events', 'tasks'] as const;
export type CalendarType = (typeof CALENDAR_TYPES)[number];
export const CALENDAR_TYPE_LABELS: Record<CalendarType, () => string> = {
  recurring: () => t('المعاملات المتكررة'),
  salary: () => t('المرتب'),
  installments: () => t('أقساط القروض'),
  cards: () => t('بطاقات الائتمان'),
  associations: () => t('الجمعيات'),
  certificates: () => t('الشهادات وعوائدها'),
  debts: () => t('الديون'),
  loans: () => t('السلف'),
  freelance: () => t('الفريلانس'),
  life_events: () => t('المناسبات الكبرى'),
  tasks: () => t('المهام'),
};

export const CALENDAR_SOURCES = [
  'recurring_income',
  'recurring_expense',
  'recurring_transfer',
  'salary',
  'debt_installment',
  'card_payment',
  'association_payment',
  'association_collection',
  'certificate_return',
  'certificate_maturity',
  'debt_due',
  'loan_due',
  'freelance_payment',
  'life_event_payment',
  'life_event_target',
  'task',
] as const;
export type CalendarSource = (typeof CALENDAR_SOURCES)[number];

/** What each source is, in a few words ("Association installment"). */
export const CALENDAR_SOURCE_LABELS: Record<CalendarSource, () => string> = {
  recurring_income: () => t('دخل متكرر'),
  recurring_expense: () => t('مصروف متكرر'),
  recurring_transfer: () => t('تحويل متكرر'),
  salary: () => t('المرتب'),
  debt_installment: () => t('قسط قرض'),
  card_payment: () => t('سداد بطاقة'),
  association_payment: () => t('قسط جمعية'),
  association_collection: () => t('استلام جمعية'),
  certificate_return: () => t('عائد شهادة'),
  certificate_maturity: () => t('استحقاق شهادة'),
  debt_due: () => t('موعد سداد دين'),
  loan_due: () => t('موعد استرداد سلفة'),
  freelance_payment: () => t('دفعة فريلانس'),
  life_event_payment: () => t('دفعة مخططة لمناسبة'),
  life_event_target: () => t('موعد مناسبة'),
  task: () => t('مهمة'),
};

export const CALENDAR_SOURCE_TYPE: Record<CalendarSource, CalendarType> = {
  recurring_income: 'recurring',
  recurring_expense: 'recurring',
  recurring_transfer: 'recurring',
  salary: 'salary',
  debt_installment: 'installments',
  card_payment: 'cards',
  association_payment: 'associations',
  association_collection: 'associations',
  certificate_return: 'certificates',
  certificate_maturity: 'certificates',
  debt_due: 'debts',
  loan_due: 'loans',
  freelance_payment: 'freelance',
  life_event_payment: 'life_events',
  life_event_target: 'life_events',
  task: 'tasks',
};

export type CalendarFlow = 'income' | 'expense' | 'neutral';

export const CALENDAR_SOURCE_FLOW: Record<CalendarSource, CalendarFlow> = {
  recurring_income: 'income',
  recurring_expense: 'expense',
  recurring_transfer: 'neutral',
  salary: 'income',
  debt_installment: 'expense',
  card_payment: 'expense',
  association_payment: 'expense',
  association_collection: 'income',
  certificate_return: 'income',
  certificate_maturity: 'neutral',
  debt_due: 'expense',
  loan_due: 'neutral',
  freelance_payment: 'income',
  // Planned, not yet money: never added to the expected income or expenses.
  life_event_payment: 'neutral',
  life_event_target: 'neutral',
  // A task is something to do, not money: never counted in the expected income or expenses.
  task: 'neutral',
};

/**
 * done: paid, received or recorded; skipped: a recurring occurrence the user
 * skipped; overdue: its date passed and it isn't done; today; soon: within
 * the next CALENDAR_SOON_DAYS days; scheduled: later.
 */
export const CALENDAR_STATUSES = ['done', 'skipped', 'overdue', 'today', 'soon', 'scheduled'] as const;
export type CalendarStatus = (typeof CALENDAR_STATUSES)[number];
export const CALENDAR_STATUS_LABELS: Record<CalendarStatus, () => string> = {
  done: () => t('تم'),
  skipped: () => t('تم تخطيه'),
  overdue: () => t('متأخر'),
  today: () => t('اليوم'),
  soon: () => t('قريباً'),
  scheduled: () => t('مجدول'),
};
export const CALENDAR_SOON_DAYS = 7;

/** The status of an event not done (or skipped) on `date`, seen from `today`. */
export function calendarStatusOf(date: IsoDate, today: IsoDate): Exclude<CalendarStatus, 'done' | 'skipped'> {
  const d = daysBetween(today, date);
  return d < 0 ? 'overdue' : d === 0 ? 'today' : d <= CALENDAR_SOON_DAYS ? 'soon' : 'scheduled';
}

/** Status filter: everything, what is still ahead (today and later, not done), what is overdue, what is done. */
export const CALENDAR_STATUS_FILTERS = ['all', 'upcoming', 'overdue', 'done'] as const;
export type CalendarStatusFilter = (typeof CALENDAR_STATUS_FILTERS)[number];

/** The longest range one request may cover (a month view with its leading and trailing weeks fits easily). */
export const CALENDAR_MAX_DAYS = 100;
/** Overdue events listed before the range, at most this far back. */
export const CALENDAR_OVERDUE_LOOKBACK_DAYS = 90;

export const calendarQuerySchema = z
  .object({
    from: isoDate,
    to: isoDate,
    /** Comma-separated types (none: all). */
    types: z
      .string()
      .optional()
      .transform((v) => (v ? v.split(',').filter(Boolean) : []))
      .pipe(z.array(z.enum(CALENDAR_TYPES))),
    walletId: z.coerce.number().int().positive({ error: MSG.id }).optional(),
    status: z.enum(CALENDAR_STATUS_FILTERS).default('all'),
  })
  .refine((q) => q.from <= q.to, { error: t('تاريخ النهاية يجب ألا يسبق تاريخ البداية'), path: ['to'] })
  .refine((q) => q.from > q.to || daysBetween(q.from, q.to) < CALENDAR_MAX_DAYS, { error: t('الفترة طويلة جداً'), path: ['to'] });
export type CalendarQuery = z.output<typeof calendarQuerySchema>;

export interface CalendarEvent {
  /** One per record and date: `${source}:${record}:${date}`. */
  key: string;
  type: CalendarType;
  source: CalendarSource;
  flow: CalendarFlow;
  date: IsoDate;
  /** The record's own name as the user wrote it (association, card, lender, certificate number…). */
  name: string;
  /** Its place in a series: installment 3 of 12 (null when it has none). */
  number: number | null;
  count: number | null;
  /** What is expected (what is left of it when partly paid; null: no amount known). */
  amount: MoneyString | null;
  /** The full amount when only part of it is left (null otherwise). */
  total: MoneyString | null;
  currency: string;
  walletId: number | null;
  walletName: string | null;
  status: CalendarStatus;
  /** Where the original record opens. */
  url: string;
}

export interface CalendarCurrencySummary {
  currency: string;
  /** Expected in / out over the range (every event, done or not). */
  income: MoneyString;
  expense: MoneyString;
  /** What is still ahead or overdue of them (not done). */
  incomeLeft: MoneyString;
  expenseLeft: MoneyString;
  overdue: number;
}

export interface CalendarResponse {
  today: IsoDate;
  from: IsoDate;
  to: IsoDate;
  events: CalendarEvent[];
  summary: CalendarCurrencySummary[];
  /** Overdue before the range (same filters), oldest first — so nothing late is hidden by the view. */
  overdueBefore: CalendarEvent[];
}
