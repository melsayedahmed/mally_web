/**
 * Credit cards — pure calculations (no database).
 *
 * Accounting model (see the API service for how records are kept)
 * - Each card has its own ledger (a dedicated wallet of type "card"). Money
 *   leaving that ledger is a charge (a purchase is an ordinary expense on it;
 *   a cash withdrawal is a transfer out). Money entering it is a credit (a
 *   repayment is a transfer in from another wallet; a refund an income).
 * - Outstanding balance = what the card ledger owes = −(ledger balance) when
 *   negative. A positive ledger balance is a credit balance (overpaid).
 * - Available credit = limit − outstanding (never counted as money owned).
 *
 * Due dates — every card uses exactly one mode, chosen by its owner (these
 * are the user's configured rules, not a bank's official policy):
 * - purchase_days: each purchase is due N days after its date. With
 *   "purchase day counts" the purchase date is day 1 (due = date + N − 1),
 *   otherwise the next day is day 1 (due = date + N). Oct 10 + 55 days →
 *   Dec 4 (next day is day 1) or Dec 3 (purchase day is day 1).
 * - statement: purchases are billed on the statement whose cycle contains
 *   their posting date. A cycle closes on the closing day of each month (a day
 *   the month lacks is its last day: 31 → Apr 30, Feb 28/29) and starts the
 *   day after the previous closing. The statement is due N days after closing,
 *   or on a fixed day of the following period (the first such day after
 *   closing). A statement bills the charges posted in its cycle; unpaid
 *   amounts of earlier statements stay owed on those statements (overdue),
 *   they are not billed again.
 *
 * Allocation — payments (all credits) are applied to obligations oldest due
 * date first (then oldest record): an obligation is paid when covered in
 * full, partially paid otherwise; anything above every obligation is a
 * credit balance.
 */
import { type IsoDate, addDays, daysBetween, daysInMonth, formatIsoDate, parseIsoDate } from '../dates';
import { FinanceDecimal, Money, type MoneyInput, type MoneyString, toPercentString } from '../money';
import { t as tl } from '../i18n';

export const CREDIT_CARD_REPAYMENT_MODES = ['purchase_days', 'statement'] as const;
export type CreditCardRepaymentMode = (typeof CREDIT_CARD_REPAYMENT_MODES)[number];
export const CREDIT_CARD_DUE_RULES = ['days_after_close', 'fixed_day'] as const;
export type CreditCardDueRule = (typeof CREDIT_CARD_DUE_RULES)[number];
export const CREDIT_CARD_MIN_PAYMENT_TYPES = ['none', 'fixed', 'percent'] as const;
export type CreditCardMinPaymentType = (typeof CREDIT_CARD_MIN_PAYMENT_TYPES)[number];
export const CREDIT_CARD_STATUSES = ['active', 'disabled', 'archived'] as const;
export type CreditCardStatus = (typeof CREDIT_CARD_STATUSES)[number];
export const CREDIT_CARD_OVER_LIMIT_POLICIES = ['block', 'warn'] as const;
export type CreditCardOverLimitPolicy = (typeof CREDIT_CARD_OVER_LIMIT_POLICIES)[number];
/** Reminder stages: days before the due date (0 = on the day), −1 = once after it becomes overdue. */
export const CREDIT_CARD_REMINDER_STAGES = [7, 3, 1, 0, -1] as const;
export const DEFAULT_CARD_REMINDERS = [3, 1, 0, -1];
export const DEFAULT_UTILIZATION_THRESHOLDS = [70, 85, 95];

export const CREDIT_CARD_REPAYMENT_MODE_LABELS: Record<CreditCardRepaymentMode, string> = {
  purchase_days: tl('كل مشتريات تُسدَّد بعد عدد أيام'),
  statement: tl('كشف حساب شهري وموعد سداد'),
};
export const CREDIT_CARD_STATUS_LABELS: Record<CreditCardStatus, string> = { active: tl('نشطة'), disabled: tl('موقوفة مؤقتاً'), archived: tl('مؤرشفة') };
export const CREDIT_CARD_REMINDER_LABELS: Record<number, string> = {
  7: tl('قبل الموعد بأسبوع'),
  3: tl('قبل الموعد بـ 3 أيام'),
  1: tl('قبل الموعد بيوم'),
  0: tl('يوم الاستحقاق'),
  [-1]: tl('بعد التأخر عن السداد'),
};

// ---------------------------------------------------------------- dates

/** Due date of a purchase under the purchase_days mode. */
export function purchaseDueDate(purchaseDate: IsoDate, days: number, purchaseDayCounts: boolean): IsoDate {
  if (!Number.isInteger(days) || days < 1) throw new RangeError('days must be a positive integer');
  return addDays(purchaseDate, purchaseDayCounts ? days - 1 : days);
}

const clampDay = (year: number, month: number, day: number): IsoDate => formatIsoDate({ year, month, day: Math.min(day, daysInMonth(year, month)) });
const shiftMonth = (year: number, month: number, by: number) => {
  const z = year * 12 + (month - 1) + by;
  return { year: Math.floor(z / 12), month: (z % 12) + 1 };
};

export interface StatementCycle {
  start: IsoDate;
  /** Closing date (inclusive). */
  end: IsoDate;
}

/** The statement cycle containing `date`: it closes on the first closing date on or after it. */
export function statementCycleFor(date: IsoDate, closingDay: number): StatementCycle {
  const d = parseIsoDate(date);
  let close = { year: d.year, month: d.month };
  if (date > clampDay(close.year, close.month, closingDay)) close = shiftMonth(close.year, close.month, 1);
  const prev = shiftMonth(close.year, close.month, -1);
  return { start: addDays(clampDay(prev.year, prev.month, closingDay), 1), end: clampDay(close.year, close.month, closingDay) };
}

/** The cycle after `cycle`. */
export function nextStatementCycle(cycle: StatementCycle, closingDay: number): StatementCycle {
  return statementCycleFor(addDays(cycle.end, 1), closingDay);
}

/** Payment due date of a statement closing on `closing`. */
export function statementDueDate(closing: IsoDate, rule: CreditCardDueRule, dueDays: number | null, dueDay: number | null): IsoDate {
  if (rule === 'days_after_close') return addDays(closing, dueDays ?? 0);
  const c = parseIsoDate(closing);
  const sameMonth = clampDay(c.year, c.month, dueDay ?? 1);
  if (sameMonth > closing) return sameMonth;
  const n = shiftMonth(c.year, c.month, 1);
  return clampDay(n.year, n.month, dueDay ?? 1);
}

// ---------------------------------------------------------------- amounts

export function minimumPayment(balance: MoneyInput, type: CreditCardMinPaymentType, value: MoneyInput | null): MoneyString | null {
  if (type === 'none' || value === null) return null;
  const b = Money.of(balance);
  if (!b.isPositive()) return '0.00';
  const raw = type === 'fixed' ? Money.of(value) : b.times(new FinanceDecimal(Money.of(value).toString()).dividedBy(100));
  return Money.min(raw, b).toString();
}

/** Outstanding ÷ limit × 100 (2 decimals); null for a non-positive limit. */
export function utilizationPercent(outstanding: MoneyInput, limit: MoneyInput): string | null {
  return Money.of(limit).isPositive() ? toPercentString(Money.of(outstanding).ratioTo(limit)) : null;
}

/** Highest configured utilization threshold reached (or null). */
export function utilizationThresholdReached(utilization: string | null, thresholds: readonly number[]): number | null {
  if (utilization === null) return null;
  const u = Number(utilization);
  const reached = thresholds.filter((t) => u >= t);
  return reached.length ? Math.max(...reached) : null;
}

// ---------------------------------------------------------------- obligations and allocation

/**
 * installment: an installment-plan line that is owed now (purchase_days cards);
 * scheduled: a future installment not billed yet (part of the outstanding balance,
 * shown apart as a future obligation, never as due now).
 */
export type CardObligationKind = 'opening' | 'purchase' | 'statement' | 'unbilled' | 'installment' | 'scheduled';
export type CardObligationStatus = 'paid' | 'partial' | 'overdue' | 'due_today' | 'upcoming';

export interface CardObligationInput {
  key: string;
  kind: CardObligationKind;
  dueDate: IsoDate;
  amount: MoneyString;
  /** Tie-break for the same due date (older first). */
  order: string;
  label: string;
  statementId?: number | null;
}

export interface CardObligation extends CardObligationInput {
  paid: MoneyString;
  remaining: MoneyString;
  status: CardObligationStatus;
  daysUntil: number;
}

export function obligationStatus(dueDate: IsoDate, remaining: MoneyInput, paid: MoneyInput, today: IsoDate): CardObligationStatus {
  if (!Money.of(remaining).isPositive()) return 'paid';
  if (dueDate < today) return 'overdue';
  if (dueDate === today) return 'due_today';
  return Money.of(paid).isPositive() ? 'partial' : 'upcoming';
}

/** Apply `credits` to the obligations, oldest due date first. */
export function allocatePayments(obligations: CardObligationInput[], credits: MoneyInput, today: IsoDate): { items: CardObligation[]; creditBalance: MoneyString } {
  let left = Money.max(credits, '0');
  const sorted = [...obligations].sort((a, b) => (a.dueDate === b.dueDate ? (a.order < b.order ? -1 : a.order > b.order ? 1 : 0) : a.dueDate < b.dueDate ? -1 : 1));
  const items = sorted.map((o) => {
    const amount = Money.of(o.amount);
    const paid = Money.min(left, amount);
    left = left.minus(paid);
    const remaining = amount.minus(paid);
    return { ...o, amount: amount.toString(), paid: paid.toString(), remaining: remaining.toString(), status: obligationStatus(o.dueDate, remaining, paid, today), daysUntil: daysBetween(today, o.dueDate) };
  });
  return { items, creditBalance: left.toString() };
}

export interface CardFigures {
  limit: MoneyString;
  outstanding: MoneyString;
  /** Positive when the card was overpaid. */
  creditBalance: MoneyString;
  available: MoneyString;
  /** Amount above the limit (0 when within). */
  overLimit: MoneyString;
  utilizationPercent: string | null;
  overdue: MoneyString;
  dueToday: MoneyString;
  /** Due within the next 7 days (excluding today and overdue). */
  dueSoon: MoneyString;
  /** Billed or purchase amounts with a due date that are not paid yet (= outstanding minus unbilled and scheduled installments). */
  dueTotal: MoneyString;
  /** Statement mode: charges not yet on a closed statement. */
  unbilled: MoneyString;
  /** Future installments not billed yet (included in outstanding, never in due amounts). */
  scheduledInstallments: MoneyString;
  /** What counts against the limit: outstanding, minus future installments of plans that only use the limit as billed. */
  limitUsed: MoneyString;
  nextDue: { date: IsoDate; amount: MoneyString } | null;
  status: 'clear' | 'upcoming' | 'due_soon' | 'due_today' | 'overdue';
}

/**
 * A card's figures from its ledger balance, limit and allocated obligations.
 * `limitRelease`: future installments that don't use the limit yet (plans whose
 * issuer only counts billed installments); available credit follows limitUsed.
 */
export function cardFigures(ledgerBalance: MoneyInput, limit: MoneyInput, items: CardObligation[], today: IsoDate, limitRelease: MoneyInput = '0'): CardFigures {
  const balance = Money.of(ledgerBalance);
  const outstanding = balance.isNegative() ? balance.negated() : Money.zero();
  const lim = Money.of(limit);
  const sum = (list: CardObligation[]) => Money.sum(list.map((o) => o.remaining));
  const open = items.filter((o) => Money.of(o.remaining).isPositive());
  const billed = open.filter((o) => o.kind !== 'unbilled' && o.kind !== 'scheduled');
  const overdue = sum(billed.filter((o) => o.dueDate < today));
  const dueToday = sum(billed.filter((o) => o.dueDate === today));
  const soonLimit = addDays(today, 7);
  const dueSoon = sum(billed.filter((o) => o.dueDate > today && o.dueDate <= soonLimit));
  const upcoming = open.filter((o) => o.dueDate >= today).sort((a, b) => (a.dueDate < b.dueDate ? -1 : 1));
  const first = upcoming[0];
  const used = Money.max(outstanding.minus(Money.min(limitRelease, outstanding)), '0');
  return {
    limit: lim.toString(),
    outstanding: outstanding.toString(),
    creditBalance: balance.isPositive() ? balance.toString() : '0.00',
    available: Money.max(lim.minus(used), '0').toString(),
    overLimit: Money.max(used.minus(lim), '0').toString(),
    utilizationPercent: utilizationPercent(used, lim),
    overdue: overdue.toString(),
    dueToday: dueToday.toString(),
    dueSoon: dueSoon.toString(),
    dueTotal: sum(billed).toString(),
    unbilled: sum(open.filter((o) => o.kind === 'unbilled')).toString(),
    scheduledInstallments: sum(open.filter((o) => o.kind === 'scheduled')).toString(),
    limitUsed: used.toString(),
    nextDue: first ? { date: first.dueDate, amount: sum(upcoming.filter((o) => o.dueDate === first.dueDate)).toString() } : null,
    status: overdue.isPositive() ? 'overdue' : dueToday.isPositive() ? 'due_today' : dueSoon.isPositive() ? 'due_soon' : open.length ? 'upcoming' : 'clear',
  };
}
