/**
 * Associations (جمعيات): a fixed installment paid once per period for N periods.
 * A period is a month, two weeks or a week (the association's frequency);
 * nothing below assumes months except the monthly schedule itself.
 *
 *   Installment      = Shares × Contribution per share per period
 *   Total Amount     = Installment × Number of periods   (= what the member collects)
 *   Paid Amount      = Current Installment Number × Installment
 *   Remaining Amount = Total Amount − Paid Amount
 *
 * Period k (1-based) starts on periodStartDate(k) — the one canonical schedule:
 *   monthly  → EDATE(Start Date, k − 1)   (month-end dates clamp like Excel's EDATE)
 *   biweekly → Start Date + 14 × (k − 1) days
 *   weekly   → Start Date + 7 × (k − 1) days
 * Installment k falls due on the first day of period k, and the member's turn
 * (myTurnNumber) is the period in which they collect. End Date = the start of
 * the last period (the last installment's due date). All arithmetic is on
 * calendar dates, so month lengths, leap years, year boundaries and
 * daylight-saving changes need no special cases; "today" comes from the
 * application timezone (time.ts).
 *
 * An association is "منتهية" (completed) once every installment is paid,
 * "نشطة" (active) before. Each installment is a single obligation of the
 * month it falls in — never split between payday dates.
 */
import { FinancialRuleError } from '../errors';
import { type IsoDate, addDays, addMonths, daysBetween, wholeMonthsBetween } from '../dates';
import { ASSOCIATION_PERIOD_NOUNS, type AssociationFrequency, type AssociationStatus } from '../enums';
import { FinanceDecimal, formatMoney, Money, type MoneyInput, type MoneyString, toPercentString } from '../money';
import { type Period, periodLabel } from '../period';

export interface AssociationTerms {
  installmentAmount: MoneyInput;
  installmentsCount: number;
  startDate: IsoDate;
  /** Absent = monthly (associations created before frequencies existed). */
  frequency?: AssociationFrequency;
}

type Schedule = Pick<AssociationTerms, 'startDate' | 'frequency'>;

const frequencyOf = (t: Schedule): AssociationFrequency => t.frequency ?? 'monthly';
const DAYS_PER_PERIOD: Record<Exclude<AssociationFrequency, 'monthly'>, number> = { biweekly: 14, weekly: 7 };

function assertTerms(t: AssociationTerms): void {
  if (!Number.isInteger(t.installmentsCount) || t.installmentsCount < 1) throw new RangeError('installmentsCount must be a positive integer');
  if (!Money.of(t.installmentAmount).isPositive()) throw new RangeError('installmentAmount must be positive');
}

function assertCurrent(t: AssociationTerms, current: number): void {
  if (!Number.isInteger(current) || current < 0 || current > t.installmentsCount) {
    throw new RangeError(`current installment must be within 0..${t.installmentsCount}`);
  }
}

// ---------------------------------------------------------------- the schedule (one canonical calculation)

/** First day of period k (k may run past the last period, e.g. to find where the last one ends). */
export function periodStartDate(t: Schedule, k: number): IsoDate {
  if (!Number.isInteger(k) || k < 1) throw new RangeError('period number must be a positive integer');
  const f = frequencyOf(t);
  return f === 'monthly' ? addMonths(t.startDate, k - 1) : addDays(t.startDate, DAYS_PER_PERIOD[f] * (k - 1));
}

/** Last day of period k (the day before period k + 1 starts). */
export function periodEndDate(t: Schedule, k: number): IsoDate {
  return addDays(periodStartDate(t, k + 1), -1);
}

/** The period `date` falls in, counted from the start even past the last period (0 = before the start). */
function periodIndexAt(t: Schedule, date: IsoDate): number {
  if (date < t.startDate) return 0;
  const f = frequencyOf(t);
  return f === 'monthly' ? wholeMonthsBetween(t.startDate, date) + 1 : Math.floor(daysBetween(t.startDate, date) / DAYS_PER_PERIOD[f]) + 1;
}

export interface AssociationCurrentPeriod {
  /** upcoming: before the start · active: within a period · ended: after the last period. */
  state: 'upcoming' | 'active' | 'ended';
  /** The active period's number (null when upcoming or ended). */
  number: number | null;
}

/** Which period `today` (in the application timezone) falls in — by date, for every frequency. */
export function associationCurrentPeriod(t: Pick<AssociationTerms, 'startDate' | 'frequency' | 'installmentsCount'>, today: IsoDate): AssociationCurrentPeriod {
  const k = periodIndexAt(t, today);
  if (k === 0) return { state: 'upcoming', number: null };
  if (k > t.installmentsCount) return { state: 'ended', number: null };
  return { state: 'active', number: k };
}

/** «الشهر 3» / «الفترة 3» / «الأسبوع 3». */
export function associationPeriodName(frequency: AssociationFrequency | undefined, k: number): string {
  return `${ASSOCIATION_PERIOD_NOUNS[frequency ?? 'monthly']} ${k}`;
}

// ---------------------------------------------------------------- amounts

/**
 * Installment per period = shares × contribution per share per period
 * («فرد ونصف» = 1.5 shares). Must come out in whole piasters; it is never rounded.
 */
export function installmentFromShares(shareAmount: MoneyInput, shares: string | number): MoneyString {
  const s = new FinanceDecimal(shares);
  if (!s.isFinite() || s.lte(0)) throw new RangeError('shares must be positive');
  const exact = Money.of(shareAmount).toDecimal().times(s);
  if (exact.decimalPlaces() > 2) {
    throw new FinancialRuleError('INVALID_INPUT', 'القسط الناتج (عدد الأفراد × قيمة الفرد) لا يقبل كسور القرش؛ عدّل قيمة الفرد', { field: 'shareAmount' });
  }
  return Money.fromDecimal(exact).toString();
}

export interface AssociationAmounts {
  /** «عدد الأفراد»: 0.5, 1, 1.5, 2 … */
  shares: string;
  /** Contribution per share per period («قيمة الفرد»). */
  shareAmount: MoneyString;
  /** What the member pays each period = shares × shareAmount. */
  installmentAmount: MoneyString;
}

/**
 * One consistent set of shares / contribution per share / installment.
 * The contribution per share is the input; an installment alone (older
 * clients, one share) is still accepted when it divides into whole piasters.
 */
export function resolveAssociationAmounts(input: { shares?: string | null; shareAmount?: MoneyInput | null; installmentAmount?: MoneyInput | null }): AssociationAmounts {
  const shares = new FinanceDecimal(input.shares ?? '1').toString();
  if (input.shareAmount !== undefined && input.shareAmount !== null) {
    const installmentAmount = installmentFromShares(input.shareAmount, shares);
    if (input.installmentAmount !== undefined && input.installmentAmount !== null && !Money.of(input.installmentAmount).eq(installmentAmount)) {
      throw new FinancialRuleError('INVALID_INPUT', `القسط يجب أن يساوي عدد الأفراد × قيمة الفرد (${formatMoney(installmentAmount)})`, { field: 'installmentAmount' });
    }
    return { shares, shareAmount: Money.of(input.shareAmount).toString(), installmentAmount };
  }
  if (input.installmentAmount !== undefined && input.installmentAmount !== null) {
    const exact = Money.of(input.installmentAmount).toDecimal().dividedBy(shares);
    if (exact.decimalPlaces() > 2) {
      throw new FinancialRuleError('INVALID_INPUT', 'أدخل قيمة الفرد لكل فترة (القسط لا ينقسم على عدد الأفراد بالقرش)', { field: 'shareAmount' });
    }
    return { shares, shareAmount: Money.fromDecimal(exact).toString(), installmentAmount: Money.of(input.installmentAmount).toString() };
  }
  throw new FinancialRuleError('INVALID_INPUT', 'قيمة الفرد لكل فترة مطلوبة', { field: 'shareAmount' });
}

/** Installment × Number of periods */
export function associationTotal(t: AssociationTerms): MoneyString {
  assertTerms(t);
  return Money.of(t.installmentAmount).times(t.installmentsCount).toString();
}

/** Current Installment Number × Installment */
export function associationPaid(t: AssociationTerms, currentInstallment: number): MoneyString {
  assertTerms(t);
  assertCurrent(t, currentInstallment);
  return Money.of(t.installmentAmount).times(currentInstallment).toString();
}

/** Due date of the last installment: the start of the last period. */
export function associationEndDate(startDate: IsoDate, installmentsCount: number, frequency?: AssociationFrequency): IsoDate {
  return periodStartDate({ startDate, frequency }, installmentsCount);
}

/** Due date of installment k (1-based): the first day of period k. */
export function installmentDueDate(t: AssociationTerms, installmentNumber: number): IsoDate {
  assertTerms(t);
  if (!Number.isInteger(installmentNumber) || installmentNumber < 1 || installmentNumber > t.installmentsCount) {
    throw new RangeError(`installmentNumber must be within 1..${t.installmentsCount}`);
  }
  return periodStartDate(t, installmentNumber);
}

export function associationStatus(t: AssociationTerms, currentInstallment: number): AssociationStatus {
  return currentInstallment >= t.installmentsCount ? 'completed' : 'active';
}

/** Every installment number falling due in a YEAR/MONTH (several for weekly and biweekly associations). */
export function installmentNumbersInMonth(t: AssociationTerms, period: Period): number[] {
  assertTerms(t);
  const first = `${period.year}-${String(period.month).padStart(2, '0')}-01` as IsoDate;
  const last = addDays(addMonths(first, 1), -1);
  const numbers: number[] = [];
  for (let k = Math.max(1, periodIndexAt(t, first)); k <= t.installmentsCount; k++) {
    const due = periodStartDate(t, k);
    if (due > last) break;
    if (due >= first) numbers.push(k);
  }
  return numbers;
}

/** The (first) installment number falling due in a YEAR/MONTH, or null outside the association's months. */
export function installmentNumberInPeriod(t: AssociationTerms, period: Period): number | null {
  return installmentNumbersInMonth(t, period)[0] ?? null;
}

/** Installments due on or before `today` that are not yet paid. */
export function installmentsBehind(t: AssociationTerms, currentInstallment: number, today: IsoDate): number {
  assertTerms(t);
  const due = Math.min(periodIndexAt(t, today), t.installmentsCount);
  return Math.max(0, due - currentInstallment);
}

export interface AssociationSummary {
  totalAmount: MoneyString;
  paidAmount: MoneyString;
  remainingAmount: MoneyString;
  currentInstallment: number;
  remainingInstallments: number;
  progressPercent: string;
  endDate: IsoDate;
  status: AssociationStatus;
  nextInstallment: { number: number; dueDate: IsoDate } | null;
}

export function summarizeAssociation(t: AssociationTerms, currentInstallment: number): AssociationSummary {
  assertTerms(t);
  assertCurrent(t, currentInstallment);
  const total = Money.of(associationTotal(t));
  const paid = Money.of(associationPaid(t, currentInstallment));
  const next = currentInstallment < t.installmentsCount ? currentInstallment + 1 : null;
  return {
    totalAmount: total.toString(),
    paidAmount: paid.toString(),
    remainingAmount: total.minus(paid).toString(),
    currentInstallment,
    remainingInstallments: t.installmentsCount - currentInstallment,
    progressPercent: toPercentString(paid.ratioTo(total)) ?? '0.00',
    endDate: associationEndDate(t.startDate, t.installmentsCount, t.frequency),
    status: associationStatus(t, currentInstallment),
    nextInstallment: next === null ? null : { number: next, dueDate: installmentDueDate(t, next) },
  };
}

// ---------------------------------------------------------------- timeline

export interface AssociationTimelineItem {
  number: number;
  /** «الشهر 3» / «الفترة 3» / «الأسبوع 3» */
  label: string;
  start: IsoDate;
  end: IsoDate;
  /** The installment for this period is paid. */
  paid: boolean;
  /** The member collects in this period (their turn). */
  isTurn: boolean;
  /** Today falls in this period. */
  isCurrent: boolean;
}

/** Every period with its dates: start → end, which are paid, the member's turn and today's period. */
export function associationTimeline(
  t: AssociationTerms,
  { currentInstallment, myTurnNumber, today }: { currentInstallment: number; myTurnNumber: number | null; today: IsoDate },
): AssociationTimelineItem[] {
  assertTerms(t);
  const now = associationCurrentPeriod(t, today).number;
  return Array.from({ length: t.installmentsCount }, (_, i) => {
    const k = i + 1;
    return {
      number: k,
      label: associationPeriodName(t.frequency, k),
      start: periodStartDate(t, k),
      end: periodEndDate(t, k),
      paid: k <= currentInstallment,
      isTurn: k === myTurnNumber,
      isCurrent: k === now,
    };
  });
}

/** Recording installment payments: never more than the installments, always the agreed amount. */
export function assertAssociationPaymentAllowed(t: AssociationTerms, currentInstallment: number, amount: MoneyInput): void {
  assertTerms(t);
  if (currentInstallment >= t.installmentsCount) {
    throw new FinancialRuleError('INVALID_STATE', 'تم دفع كل أقساط هذه الجمعية بالفعل');
  }
  if (!Money.of(amount).eq(t.installmentAmount)) {
    throw new FinancialRuleError(
      'INVALID_INPUT',
      `مبلغ القسط يجب أن يساوي قيمة القسط المتفق عليها (${formatMoney(t.installmentAmount)})`,
      { field: 'amount' },
    );
  }
}

// ---------------------------------------------------------------- payouts (استلام الجمعية)

/**
 * A member collects at most what they contribute over the whole cycle
 * (installment × periods = shares × contribution per share × periods).
 * Received = Σ payouts; still to receive = total − received.
 */
export function associationPayoutSummary(t: AssociationTerms, payouts: Iterable<MoneyInput>): { receivedAmount: MoneyString; remainingToReceive: MoneyString } {
  const total = Money.of(associationTotal(t));
  let received = Money.zero();
  for (const p of payouts) received = received.plus(p);
  return { receivedAmount: received.toString(), remainingToReceive: total.minus(received).toString() };
}

export function assertAssociationPayoutAllowed(t: AssociationTerms, alreadyReceived: MoneyInput, amount: MoneyInput): void {
  assertTerms(t);
  if (!Money.of(amount).isPositive()) throw new FinancialRuleError('INVALID_INPUT', 'المبلغ المستلم يجب أن يكون أكبر من صفر', { field: 'amount' });
  const total = Money.of(associationTotal(t));
  const left = total.minus(alreadyReceived);
  if (Money.of(amount).gt(left)) {
    throw new FinancialRuleError(
      'INVALID_INPUT',
      `المبلغ المستلم أكبر من المتبقي للاستلام من الجمعية (${formatMoney(left.isNegative() ? '0' : left)}) — إجمالي الجمعية ${formatMoney(total)}`,
      { field: 'amount' },
    );
  }
}

// ---------------------------------------------------------------- what to do now

export interface AssociationAction {
  /** collect: today is the member's turn and something is left to collect · pay: the next installment · none: nothing to do. */
  kind: 'collect' | 'pay' | 'none';
  amount: MoneyString | null;
  /** The installment to pay (pay) or the turn being collected (collect). */
  number: number | null;
}

/**
 * The main button: «استلام الجمعية» during the member's own turn (while
 * something is left to collect), otherwise «دفع القسط» for the next unpaid
 * installment. The same rule for every frequency.
 */
export function associationAction(
  t: AssociationTerms,
  { currentInstallment, myTurnNumber, receivedAmount, today }: { currentInstallment: number; myTurnNumber: number | null; receivedAmount: MoneyInput; today: IsoDate },
): AssociationAction {
  const now = associationCurrentPeriod(t, today);
  const { remainingToReceive } = associationPayoutSummary(t, [receivedAmount]);
  if (myTurnNumber !== null && now.number === myTurnNumber && Money.of(remainingToReceive).isPositive()) {
    return { kind: 'collect', amount: remainingToReceive, number: myTurnNumber };
  }
  if (currentInstallment < t.installmentsCount) return { kind: 'pay', amount: Money.of(t.installmentAmount).toString(), number: currentInstallment + 1 };
  return { kind: 'none', amount: null, number: null };
}

// ---------------------------------------------------------------- monthly obligations

export interface ObligationInput extends AssociationTerms {
  id: number;
  name: string;
  currentInstallment: number;
}

export interface MonthlyObligation {
  associationId: number;
  name: string;
  installmentNumber: number;
  dueDate: IsoDate;
  /** One whole installment — a single obligation, not split across paydays. */
  amount: MoneyString;
  paid: boolean;
}

export interface MonthlyObligations {
  period: Period;
  label: string;
  items: MonthlyObligation[];
  total: MoneyString;
  paid: MoneyString;
  unpaid: MoneyString;
}

function obligationFor(a: ObligationInput, k: number): MonthlyObligation {
  return {
    associationId: a.id,
    name: a.name,
    installmentNumber: k,
    dueDate: installmentDueDate(a, k),
    amount: Money.of(a.installmentAmount).toString(),
    paid: k <= a.currentInstallment,
  };
}

/** The (first) installment an association owes in a YEAR/MONTH (null when none falls due that month). */
export function monthlyObligation(a: ObligationInput, period: Period): MonthlyObligation | null {
  const k = installmentNumberInPeriod(a, period);
  return k === null ? null : obligationFor(a, k);
}

/** Every installment due in the month (one per period, so weekly associations owe several), with paid/unpaid totals. */
export function monthlyObligations(associations: Iterable<ObligationInput>, period: Period): MonthlyObligations {
  const items = [...associations].flatMap((a) => installmentNumbersInMonth(a, period).map((k) => obligationFor(a, k)));
  const sum = (list: MonthlyObligation[]) => Money.sum(list.map((i) => i.amount)).toString();
  return {
    period,
    label: periodLabel(period),
    items,
    total: sum(items),
    paid: sum(items.filter((i) => i.paid)),
    unpaid: sum(items.filter((i) => !i.paid)),
  };
}
