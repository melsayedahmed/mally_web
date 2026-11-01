/**
 * Savings goals («أهداف الادخار»): a car, a phone, an emergency fund…
 *
 * One rule for every screen:
 * - saved = Σ contributions − Σ withdrawals (never typed in), remaining =
 *   target − saved (never below zero), progress = saved ÷ target;
 * - every amount of a goal is in the goal's own currency: a goal is never
 *   added to a goal of another currency, and money moves to or from it only
 *   through a wallet of that currency (no conversion is ever implied);
 * - a contribution or withdrawal either only records the saving (the money
 *   is kept aside however the user likes), or moves real money between one
 *   of the user's wallets and the goal's linked wallet as a wallet transfer —
 *   never an expense or income, and never a balance change without that
 *   transfer;
 * - required pace = remaining ÷ the days (or average months) left to the
 *   target date, rounded up so saving it reaches the target; the projection
 *   follows the goal's own average saving per day so far.
 */
import { z } from 'zod';
import { type IsoDate, addDays, daysBetween } from './dates';
import { t } from './i18n';
import { FinanceDecimal, Money, type MoneyString, toPercentString } from './money';
import { currencyCode, isoDate, optionalEntityId, optionalIsoDate, optionalText, positiveMoney, requiredText } from './validation/primitives';

export const GOAL_STATUSES = ['active', 'paused', 'completed', 'cancelled'] as const;
export type GoalStatus = (typeof GOAL_STATUSES)[number];
export const GOAL_STATUS_LABELS: Record<GoalStatus, () => string> = {
  active: () => t('نشط'),
  paused: () => t('متوقف مؤقتاً'),
  completed: () => t('مكتمل'),
  cancelled: () => t('ملغي'),
};

export const GOAL_ENTRY_KINDS = ['contribution', 'withdrawal'] as const;
export type GoalEntryKind = (typeof GOAL_ENTRY_KINDS)[number];
export const GOAL_ENTRY_LABELS: Record<GoalEntryKind, () => string> = {
  contribution: () => t('إيداع'),
  withdrawal: () => t('سحب'),
};

export const GOAL_ACTIONS = ['pause', 'resume', 'complete', 'cancel', 'reopen'] as const;
export type GoalAction = (typeof GOAL_ACTIONS)[number];

/** Which actions each status allows (the server refuses the others). */
export const GOAL_ACTIONS_BY_STATUS: Record<GoalStatus, readonly GoalAction[]> = {
  active: ['pause', 'complete', 'cancel'],
  paused: ['resume', 'complete', 'cancel'],
  completed: ['reopen'],
  cancelled: ['reopen'],
};

/** A contribution needs an active goal; a withdrawal is allowed in any status (the money stays the user's). */
export const goalAcceptsContributions = (status: GoalStatus) => status === 'active';

export const GOAL_MILESTONES = [25, 50, 75, 100] as const;

/** Average month for the monthly pace (365.25 ÷ 12 days). */
const AVERAGE_MONTH_DAYS = 30.4375;
/** The projection needs at least this many days of history. */
const PROJECTION_MIN_DAYS = 7;

// ---------------------------------------------------------------- input

const goalFields = {
  name: requiredText(120),
  description: optionalText(1000),
  targetAmount: positiveMoney,
  currency: currencyCode,
  targetDate: optionalIsoDate,
  /** The wallet the goal's money is kept in (optional; same currency as the goal). */
  walletId: optionalEntityId,
};

export const goalCreateSchema = z.object(goalFields);
export type GoalCreateInput = z.input<typeof goalCreateSchema>;
export type GoalCreate = z.output<typeof goalCreateSchema>;

/** Everything can change; the currency only while the goal has no entries (the server checks it). */
export const goalUpdateSchema = z.object(goalFields);
export type GoalUpdate = z.output<typeof goalUpdateSchema>;

export const goalActionSchema = z.object({ action: z.enum(GOAL_ACTIONS) });
export type GoalActionInput = z.output<typeof goalActionSchema>;

export const goalEntrySchema = z.object({
  kind: z.enum(GOAL_ENTRY_KINDS),
  amount: positiveMoney,
  date: isoDate,
  notes: optionalText(500),
  /**
   * Move real money: for a contribution the wallet it comes from (into the
   * goal's linked wallet), for a withdrawal the wallet it goes to (out of the
   * linked wallet). Empty: only record it.
   */
  walletId: optionalEntityId,
  /** Fixed per form: a retried submission records nothing twice. */
  requestId: z.uuid({ error: t('قيمة غير صالحة') }),
});
export type GoalEntryInput = z.output<typeof goalEntrySchema>;

// ---------------------------------------------------------------- figures

export interface GoalMilestone {
  percent: (typeof GOAL_MILESTONES)[number];
  amount: MoneyString;
  reached: boolean;
  /** When the saving last climbed to it (null while not reached). */
  reachedOn: IsoDate | null;
  /** At the current pace (null: reached, or no pace yet). */
  expectedOn: IsoDate | null;
}

export interface GoalFigures {
  saved: MoneyString;
  remaining: MoneyString;
  /** saved ÷ target × 100, two decimals (may pass 100). */
  percent: string;
  reached: boolean;
  /** Days to the target date (negative: passed; null: no date). */
  daysLeft: number | null;
  /** To reach the target on its date, rounded up (null: no date, date passed, reached, or not active). */
  requiredDaily: MoneyString | null;
  requiredMonthly: MoneyString | null;
  /** Average net saving per month so far (null: under a week of history or nothing saved). */
  averageMonthly: MoneyString | null;
  /** When the target is reached at that pace (null: no pace, or reached). */
  projectedDate: IsoDate | null;
  /** The projection reaches the target by its date (null: no date or no projection). */
  onTrack: boolean | null;
  milestones: GoalMilestone[];
}

export interface GoalFacts {
  targetAmount: MoneyString;
  targetDate: IsoDate | null;
  status: GoalStatus;
  /** The goal's start: when it was created (as a date). */
  startDate: IsoDate;
}

export interface GoalEntryFacts {
  kind: GoalEntryKind;
  amount: MoneyString;
  date: IsoDate;
}

const roundUp = (m: Money, divisor: number) => Money.fromDecimal(m.toDecimal().dividedBy(divisor).toDecimalPlaces(2, FinanceDecimal.ROUND_UP));

/** Entries in order (date, then as recorded). */
export function goalFigures(goal: GoalFacts, entries: readonly GoalEntryFacts[], today: IsoDate): GoalFigures {
  const target = Money.of(goal.targetAmount);
  const signed = (e: GoalEntryFacts) => (e.kind === 'contribution' ? Money.of(e.amount) : Money.of(e.amount).negated());
  const saved = Money.sum(entries.map(signed));
  const left = target.minus(saved);
  const remaining = left.isPositive() ? left : Money.zero();
  const reached = !remaining.isPositive();
  const daysLeft = goal.targetDate ? daysBetween(today, goal.targetDate) : null;

  // The pace needed: only for an active goal with a date still ahead (or today: all of it now).
  let requiredDaily: MoneyString | null = null;
  let requiredMonthly: MoneyString | null = null;
  if (goal.status === 'active' && !reached && daysLeft !== null && daysLeft >= 0) {
    const days = Math.max(daysLeft, 1);
    requiredDaily = roundUp(remaining, days).toString();
    requiredMonthly = roundUp(remaining, Math.max(Math.ceil(days / AVERAGE_MONTH_DAYS), 1)).toString();
  }

  // The pace so far: net saving per day since the goal began (or its first entry, if earlier).
  const first = entries.reduce<IsoDate>((d, e) => (e.date < d ? e.date : d), goal.startDate);
  const elapsed = daysBetween(first, today) + 1;
  const perDay = saved.isPositive() && elapsed >= PROJECTION_MIN_DAYS ? saved.toDecimal().dividedBy(elapsed) : null;
  const daysTo = (amount: Money): number | null => (perDay && perDay.isPositive() ? Math.ceil(amount.toDecimal().dividedBy(perDay).toNumber()) : null);
  const projectedIn = reached || goal.status !== 'active' ? null : daysTo(remaining);
  const projectedDate = projectedIn === null ? null : addDays(today, projectedIn);

  // Milestones: when the running total last climbed to each one.
  const reachedOn = new Map<number, IsoDate | null>();
  let running = Money.zero();
  for (const e of entries) {
    const before = running;
    running = running.plus(signed(e));
    for (const p of GOAL_MILESTONES) {
      const at = target.times(p).dividedBy(100);
      if (before.lt(at) && running.gte(at)) reachedOn.set(p, e.date);
      else if (running.lt(at)) reachedOn.set(p, null);
    }
  }
  const milestones = GOAL_MILESTONES.map((percent): GoalMilestone => {
    const amount = target.times(percent).dividedBy(100);
    const hit = saved.gte(amount);
    const wait = hit || goal.status !== 'active' ? null : daysTo(amount.minus(saved));
    return { percent, amount: amount.toString(), reached: hit, reachedOn: hit ? (reachedOn.get(percent) ?? null) : null, expectedOn: wait === null ? null : addDays(today, wait) };
  });

  return {
    saved: saved.toString(),
    remaining: remaining.toString(),
    percent: toPercentString(saved.ratioTo(target)) ?? '0.00',
    reached,
    daysLeft,
    requiredDaily,
    requiredMonthly,
    averageMonthly: perDay ? Money.fromDecimal(perDay.times(AVERAGE_MONTH_DAYS)).toString() : null,
    projectedDate,
    onTrack: projectedDate && goal.targetDate ? projectedDate <= goal.targetDate : null,
    milestones,
  };
}

// ---------------------------------------------------------------- API types

export interface GoalItem {
  id: number;
  name: string;
  description: string | null;
  targetAmount: MoneyString;
  currency: string;
  targetDate: IsoDate | null;
  walletId: number | null;
  walletName: string | null;
  status: GoalStatus;
  completedOn: IsoDate | null;
  cancelledOn: IsoDate | null;
  /** How many contributions and withdrawals it has. */
  entries: number;
  createdAt: string;
  figures: GoalFigures;
}

export interface GoalEntry {
  id: number;
  kind: GoalEntryKind;
  amount: MoneyString;
  date: IsoDate;
  notes: string | null;
  /** The wallet transfer it recorded (null: recorded only). */
  transferId: number | null;
  /** The other wallet of that transfer (where it came from / went to). */
  walletName: string | null;
  /** The saved amount right after it. */
  savedAfter: MoneyString;
  createdAt: string;
}

export interface GoalDetail extends GoalItem {
  /** Newest first. */
  history: GoalEntry[];
}

export interface GoalCurrencyTotals {
  currency: string;
  target: MoneyString;
  saved: MoneyString;
  remaining: MoneyString;
  /** Goals counted (active and paused). */
  goals: number;
}

export interface GoalsOverview {
  today: IsoDate;
  goals: GoalItem[];
  /** Per currency: goals of different currencies are never added together. */
  totals: GoalCurrencyTotals[];
}
