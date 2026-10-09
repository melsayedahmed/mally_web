/**
 * Recurring transactions in the salary plan — read from the recurring
 * transactions system, never re-implemented: the dates come from the same
 * schedule arithmetic (packages/shared/src/recurring), and what already
 * happened comes from its occurrence records.
 *
 * - An occurrence already handled keeps its record: created → paid (with
 *   the amount actually recorded), pending → awaiting confirmation,
 *   skipped, failed. Dates of an earlier version of the rule stay as they
 *   were recorded.
 * - Upcoming occurrences of an active rule are computed from its position
 *   (next index); a paused or ended rule has none.
 */
import type { IsoDate } from '../dates';
import type { MoneyString } from '../money';
import {
  type OccurrenceStatus,
  type RecurringFrequency,
  type RecurringStatus,
  firstIndexOnOrAfter,
  occurrenceDate,
  withinLimits,
} from '../recurring';
import type { RecurringOccurrenceState, SalaryRecurringOccurrence } from './plan';

export interface RecurringRuleForPlan {
  id: number;
  name: string;
  kind: 'expense' | 'transfer';
  amount: MoneyString;
  status: RecurringStatus;
  startDate: IsoDate;
  frequency: RecurringFrequency;
  interval: number;
  endDate: IsoDate | null;
  maxOccurrences: number | null;
  nextIndex: number;
  autoCreate: boolean;
  included: boolean;
  categoryId: number | null;
  categoryName: string | null;
  walletName: string;
  toWalletName: string | null;
}

export interface RecurringOccurrenceRecord {
  id: number;
  date: IsoDate;
  status: OccurrenceStatus;
  transactionId: number | null;
  /** The amount of the transaction it created (null when none). */
  transactionAmount: MoneyString | null;
}

const STATE: Record<OccurrenceStatus, RecurringOccurrenceState> = {
  created: 'paid',
  pending: 'awaiting_confirmation',
  skipped: 'skipped',
  failed: 'failed',
};

/** A rule's occurrences from `start` to `end` (inclusive): recorded ones as recorded, upcoming ones computed. */
export function recurringOccurrencesBetween(rule: RecurringRuleForPlan, records: RecurringOccurrenceRecord[], start: IsoDate, end: IsoDate): SalaryRecurringOccurrence[] {
  const base = {
    recurringId: rule.id,
    name: rule.name,
    kind: rule.kind,
    included: rule.included,
    autoCreate: rule.autoCreate,
    categoryId: rule.categoryId,
    categoryName: rule.categoryName,
    walletName: rule.walletName,
    toWalletName: rule.toWalletName,
  };
  const out: SalaryRecurringOccurrence[] = [];
  const recorded = new Set<IsoDate>();
  for (const r of records) {
    if (r.date < start || r.date > end) continue;
    recorded.add(r.date);
    out.push({
      ...base,
      date: r.date,
      amount: r.transactionAmount ?? rule.amount,
      state: STATE[r.status],
      occurrenceId: r.id,
      transactionId: r.transactionId,
    });
  }
  if (rule.status === 'active') {
    const schedule = { startDate: rule.startDate, frequency: rule.frequency, interval: rule.interval, endDate: rule.endDate, maxOccurrences: rule.maxOccurrences };
    for (let i = Math.max(rule.nextIndex, firstIndexOnOrAfter(schedule, start)); withinLimits(schedule, i); i++) {
      const date = occurrenceDate(schedule, i);
      if (date > end) break;
      if (recorded.has(date)) continue;
      out.push({ ...base, date, amount: rule.amount, state: 'scheduled', occurrenceId: null, transactionId: null });
    }
  }
  return out.sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0));
}
