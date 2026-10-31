/**
 * Recurring transactions: schedule arithmetic, validation and API types.
 *
 * Every occurrence is computed from the rule's start date and its index
 * (never from the previous occurrence), so month-end dates never drift:
 * a rule starting on Jan 31 runs on Feb 28 (29 in leap years), Mar 31,
 * Apr 30, May 31… and a yearly rule on Feb 29 runs on Feb 28 in other years.
 */
import { z } from 'zod';
import { type IsoDate, addMonths, formatIsoDate, parseIsoDate } from '../dates';
import { entityId, isoDate, optionalText, positiveMoney, requiredText } from '../validation/primitives';
import { t as tl } from '../i18n';

export const RECURRING_KINDS = ['income', 'expense', 'transfer'] as const;
export type RecurringKind = (typeof RECURRING_KINDS)[number];

export const RECURRING_FREQUENCIES = ['daily', 'weekly', 'monthly', 'quarterly', 'yearly'] as const;
export type RecurringFrequency = (typeof RECURRING_FREQUENCIES)[number];

export const RECURRING_STATUSES = ['active', 'paused', 'ended'] as const;
export type RecurringStatus = (typeof RECURRING_STATUSES)[number];

export const RECURRING_KIND_LABELS: Record<RecurringKind, string> = { income: tl('دخل'), expense: tl('مصروف'), transfer: tl('تحويل') };
export const RECURRING_STATUS_LABELS: Record<RecurringStatus, string> = { active: tl('نشطة'), paused: tl('متوقفة مؤقتاً'), ended: tl('منتهية') };

/** Limits that keep schedules sane (and generation bounded). */
export const RECURRING_LIMITS = {
  maxInterval: 12,
  maxOccurrences: 1000,
  /** Rules per account. */
  maxRules: 100,
  /** Occurrences created for one rule in one run; a longer backlog continues on the next run. */
  maxCatchUpPerRun: 62,
  /** The first date may be at most this far ahead. */
  maxStartAheadDays: 366 * 2,
} as const;

/** "كل شهر", "كل أسبوعين", "كل 3 أشهر"… */
export function frequencyLabel(frequency: RecurringFrequency, interval: number): string {
  const units: Record<RecurringFrequency, [string, string, string, string]> = {
    daily: [tl('يوم'), tl('يومين'), tl('أيام'), tl('يوماً')],
    weekly: [tl('أسبوع'), tl('أسبوعين'), tl('أسابيع'), tl('أسبوعاً')],
    monthly: [tl('شهر'), tl('شهرين'), tl('أشهر'), tl('شهراً')],
    quarterly: [tl('ربع سنة'), tl('ربعي سنة'), tl('أرباع سنة'), tl('ربع سنة')],
    yearly: [tl('سنة'), tl('سنتين'), tl('سنوات'), tl('سنة')],
  };
  const [one, two, few, many] = units[frequency];
  if (interval === 1) return tl('كل {0}', [one]);
  if (interval === 2) return tl('كل {0}', [two]);
  return tl('كل {0} {1}', [interval, interval <= 10 ? few : many]);
}

function addDays(date: IsoDate, days: number): IsoDate {
  const { year, month, day } = parseIsoDate(date);
  const t = new Date(Date.UTC(year, month - 1, day + days));
  return formatIsoDate({ year: t.getUTCFullYear(), month: t.getUTCMonth() + 1, day: t.getUTCDate() });
}

export interface RecurrenceRule {
  startDate: IsoDate;
  frequency: RecurringFrequency;
  interval: number;
}

/** The date of occurrence number `index` (0 = the start date). */
export function occurrenceDate(rule: RecurrenceRule, index: number): IsoDate {
  if (!Number.isInteger(index) || index < 0) throw new RangeError('index must be a non-negative integer');
  const step = index * rule.interval;
  switch (rule.frequency) {
    case 'daily':
      return addDays(rule.startDate, step);
    case 'weekly':
      return addDays(rule.startDate, step * 7);
    case 'monthly':
      return addMonths(rule.startDate, step);
    case 'quarterly':
      return addMonths(rule.startDate, step * 3);
    case 'yearly':
      return addMonths(rule.startDate, step * 12);
  }
}

/** Index of the first occurrence on or after `date`. */
export function firstIndexOnOrAfter(rule: RecurrenceRule, date: IsoDate): number {
  if (date <= rule.startDate) return 0;
  // Estimate from the average step, then correct (dates are monotonic in the index).
  const days = (Date.UTC(...ymd(date)) - Date.UTC(...ymd(rule.startDate))) / 86_400_000;
  const avg = { daily: 1, weekly: 7, monthly: 30.436875, quarterly: 91.310625, yearly: 365.2425 }[rule.frequency] * rule.interval;
  let i = Math.max(0, Math.floor(days / avg) - 1);
  while (i > 0 && occurrenceDate(rule, i - 1) >= date) i--;
  while (occurrenceDate(rule, i) < date) i++;
  return i;
}

function ymd(date: IsoDate): [number, number, number] {
  const { year, month, day } = parseIsoDate(date);
  return [year, month - 1, day];
}

export interface RecurrenceLimits {
  endDate?: IsoDate | null;
  maxOccurrences?: number | null;
}

/** Whether occurrence `index` falls within the rule's end date / count. */
export function withinLimits(rule: RecurrenceRule & RecurrenceLimits, index: number): boolean {
  if (rule.maxOccurrences !== null && rule.maxOccurrences !== undefined && index >= rule.maxOccurrences) return false;
  if (rule.endDate && occurrenceDate(rule, index) > rule.endDate) return false;
  return true;
}

/** The next `count` occurrence dates from `fromIndex` (for previews). */
export function upcomingDates(rule: RecurrenceRule & RecurrenceLimits, fromIndex: number, count: number): IsoDate[] {
  const out: IsoDate[] = [];
  for (let i = fromIndex; out.length < count && withinLimits(rule, i); i++) out.push(occurrenceDate(rule, i));
  return out;
}

// ---------------------------------------------------------------- validation

const name = requiredText(100);

const schedule = {
  frequency: z.enum(RECURRING_FREQUENCIES, { error: tl('اختر التكرار') }),
  interval: z.coerce
    .number({ error: tl('أدخل رقماً صحيحاً') })
    .int(tl('أدخل رقماً صحيحاً'))
    .min(1, tl('أقل قيمة 1'))
    .max(RECURRING_LIMITS.maxInterval, tl('أكبر قيمة {0}', [RECURRING_LIMITS.maxInterval]))
    .default(1),
  startDate: isoDate,
  endDate: isoDate.nullish().transform((v) => v ?? null),
  maxOccurrences: z.coerce
    .number()
    .int(tl('أدخل رقماً صحيحاً'))
    .min(1, tl('أقل قيمة 1'))
    .max(RECURRING_LIMITS.maxOccurrences, tl('أكبر قيمة {0}', [RECURRING_LIMITS.maxOccurrences]))
    .nullish()
    .transform((v) => v ?? null),
  /** true: recorded automatically on its date; false: a reminder to confirm it. */
  autoCreate: z.boolean().default(true),
};

const base = { name, amount: positiveMoney, notes: optionalText(), ...schedule };

const endAfterStart = (v: { startDate: string; endDate: string | null }) => !v.endDate || v.endDate >= v.startDate;
const endMessage = { error: tl('تاريخ الانتهاء يجب أن يكون بعد تاريخ البداية'), path: ['endDate'] };

export const recurringCreateSchema = z
  .discriminatedUnion('kind', [
    z.object({ kind: z.literal('income'), ...base, walletId: entityId, incomeSourceId: entityId }),
    z.object({ kind: z.literal('expense'), ...base, walletId: entityId, categoryId: entityId }),
    z.object({ kind: z.literal('transfer'), ...base, walletId: entityId, toWalletId: entityId }),
  ])
  .refine(endAfterStart, endMessage)
  .refine((v) => v.kind !== 'transfer' || v.walletId !== v.toWalletId, { error: tl('لا يمكن التحويل إلى نفس المحفظة'), path: ['toWalletId'] });
export type RecurringCreate = z.infer<typeof recurringCreateSchema>;

/** Edits: the kind can't change; omitted fields stay as they are. */
export const recurringUpdateSchema = z
  .object({
    name: name.optional(),
    amount: positiveMoney.optional(),
    notes: optionalText().optional(),
    walletId: entityId.optional(),
    toWalletId: entityId.optional(),
    categoryId: entityId.optional(),
    incomeSourceId: entityId.optional(),
    frequency: schedule.frequency.optional(),
    interval: z.coerce.number().int().min(1).max(RECURRING_LIMITS.maxInterval).optional(),
    startDate: isoDate.optional(),
    endDate: schedule.endDate.optional(),
    maxOccurrences: schedule.maxOccurrences.optional(),
    autoCreate: z.boolean().optional(),
  })
  .strict();
export type RecurringUpdate = z.infer<typeof recurringUpdateSchema>;

export const recurringListQuerySchema = z.object({
  status: z.enum(RECURRING_STATUSES).optional(),
  kind: z.enum(RECURRING_KINDS).optional(),
});

// ---------------------------------------------------------------- API types

export interface RecurringItem {
  id: number;
  kind: RecurringKind;
  name: string;
  amount: string;
  notes: string | null;
  walletId: number;
  walletName: string;
  /** The wallet's currency: `amount` is in it (a transfer's two wallets share it). */
  currency: string;
  toWalletId: number | null;
  toWalletName: string | null;
  categoryId: number | null;
  categoryName: string | null;
  incomeSourceId: number | null;
  incomeSourceName: string | null;
  frequency: RecurringFrequency;
  interval: number;
  startDate: IsoDate;
  endDate: IsoDate | null;
  maxOccurrences: number | null;
  autoCreate: boolean;
  status: RecurringStatus;
  /** The next date it will run (null when ended). */
  nextDate: IsoDate | null;
  /** Occurrences already handled (created, confirmed or skipped). */
  occurrencesDone: number;
  /** Occurrences waiting for confirmation (autoCreate = false). */
  pendingCount: number;
  lastError: string | null;
  createdAt: string;
  updatedAt: string;
}

export type OccurrenceStatus = 'created' | 'pending' | 'skipped' | 'failed';

export interface RecurringOccurrence {
  id: number;
  recurringId: number;
  date: IsoDate;
  status: OccurrenceStatus;
  /** The income / expense / transfer created for it. */
  transactionId: number | null;
  error: string | null;
  createdAt: string;
}

export interface RecurringDetail extends RecurringItem {
  upcoming: IsoDate[];
  occurrences: RecurringOccurrence[];
}

export interface RecurringRunResult {
  created: number;
  pending: number;
  failed: number;
  rules: number;
}
