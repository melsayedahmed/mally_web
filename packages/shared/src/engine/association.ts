/**
 * Associations (جمعيات): a fixed installment paid once per period for N periods.
 * A period is a month, two weeks or a week (the association's frequency);
 * nothing below assumes months except the monthly schedule itself.
 *
 *   Installment      = Shares × Contribution per share per period
 *   Total Amount     = Installment × Number of periods   (= what the member collects)
 *   Paid Amount      = Current Installment Number × Installment
 *                      + paid so far towards the next (open) installment
 *   Remaining Amount = Total Amount − Paid Amount
 *
 * Partial payments: an installment may be paid in several payments (each
 * one an expense of the amount actually paid). It counts as paid — in the
 * current installment number, the status, «behind», obligations — only once
 * its payments reach the installment amount; until then it is «مدفوع جزئياً»
 * with its paid and remaining amounts. Installments are paid in order, so at
 * most one (the next one) is partially paid.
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
 * Collection turns (أدوار الاستلام): every period is one collection slot
 * worth one share, so the association has as many shares as periods, and the
 * pot collected in a slot is
 *   Pool per period = Number of periods (= total shares) × contribution per share
 * Each whole share the member owns has its own turn and collects the whole
 * pool once; a half share («نصف حصة», from 0.5 / 1.5 … shares) collects half
 * the pool in a slot shared with another half member. Over the cycle:
 *   Σ turns = shares × pool = installment × periods = everything the member paid.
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
import { t as tl } from '../i18n';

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

/** What was paid towards the open installment: 0 ≤ paid < installment, and only while an installment is still open. */
function assertOpenPaid(t: AssociationTerms, current: number, openPaid: MoneyInput): Money {
  const paid = Money.of(openPaid);
  if (paid.isNegative() || (paid.isPositive() && (current >= t.installmentsCount || !paid.lt(t.installmentAmount)))) {
    throw new RangeError('openPaid must be within 0..installmentAmount (exclusive) for an open installment');
  }
  return paid;
}

// ---------------------------------------------------------------- one installment's payment state

/** unpaid: nothing paid · partial: part of it paid · paid: its payments reach the installment amount. */
export type InstallmentPaymentStatus = 'unpaid' | 'partial' | 'paid';

export interface InstallmentPaymentState {
  /** The installment as agreed. */
  amount: MoneyString;
  paidAmount: MoneyString;
  remainingAmount: MoneyString;
  status: InstallmentPaymentStatus;
}

/** One installment from what its payments add up to. */
export function installmentPaymentState(installmentAmount: MoneyInput, paid: MoneyInput): InstallmentPaymentState {
  const amount = Money.of(installmentAmount);
  const got = Money.min(Money.of(paid), amount);
  const remaining = amount.minus(got);
  return {
    amount: amount.toString(),
    paidAmount: got.toString(),
    remainingAmount: remaining.toString(),
    status: !remaining.isPositive() ? 'paid' : got.isPositive() ? 'partial' : 'unpaid',
  };
}

/** Installment k given the paid count and what was paid towards the open installment (current + 1). */
function stateOf(t: AssociationTerms, k: number, current: number, openPaid: MoneyInput): InstallmentPaymentState {
  return installmentPaymentState(t.installmentAmount, k <= current ? t.installmentAmount : k === current + 1 ? openPaid : '0');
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
  if (!s.times(2).isInteger()) throw new FinancialRuleError('INVALID_INPUT', tl('عدد الحصص يكون بالحصة أو نصف الحصة (مثل 0.5 أو 1 أو 1.5 أو 2)'), { field: 'shares' });
  const exact = Money.of(shareAmount).toDecimal().times(s);
  if (exact.decimalPlaces() > 2) {
    throw new FinancialRuleError('INVALID_INPUT', tl('القسط الناتج (عدد الأفراد × قيمة الفرد) لا يقبل كسور القرش؛ عدّل قيمة الفرد'), { field: 'shareAmount' });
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
      throw new FinancialRuleError('INVALID_INPUT', tl('القسط يجب أن يساوي عدد الأفراد × قيمة الفرد ({0})', [formatMoney(installmentAmount)]), { field: 'installmentAmount' });
    }
    return { shares, shareAmount: Money.of(input.shareAmount).toString(), installmentAmount };
  }
  if (input.installmentAmount !== undefined && input.installmentAmount !== null) {
    const exact = Money.of(input.installmentAmount).toDecimal().dividedBy(shares);
    if (exact.decimalPlaces() > 2) {
      throw new FinancialRuleError('INVALID_INPUT', tl('أدخل قيمة الفرد لكل فترة (القسط لا ينقسم على عدد الأفراد بالقرش)'), { field: 'shareAmount' });
    }
    return { shares, shareAmount: Money.fromDecimal(exact).toString(), installmentAmount: Money.of(input.installmentAmount).toString() };
  }
  throw new FinancialRuleError('INVALID_INPUT', tl('قيمة الفرد لكل فترة مطلوبة'), { field: 'shareAmount' });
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

/** The next installment to pay, with what was already paid towards it (partial payments). */
export interface NextInstallment extends InstallmentPaymentState {
  number: number;
  dueDate: IsoDate;
}

export interface AssociationSummary {
  totalAmount: MoneyString;
  /** Whole installments paid + what was paid towards the open one. */
  paidAmount: MoneyString;
  remainingAmount: MoneyString;
  /** Installments fully paid (a partially paid one is not counted). */
  currentInstallment: number;
  remainingInstallments: number;
  progressPercent: string;
  endDate: IsoDate;
  status: AssociationStatus;
  nextInstallment: NextInstallment | null;
}

export function summarizeAssociation(t: AssociationTerms, currentInstallment: number, openPaid: MoneyInput = '0'): AssociationSummary {
  assertTerms(t);
  assertCurrent(t, currentInstallment);
  const open = assertOpenPaid(t, currentInstallment, openPaid);
  const total = Money.of(associationTotal(t));
  const paid = Money.of(associationPaid(t, currentInstallment)).plus(open);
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
    nextInstallment: next === null ? null : { number: next, dueDate: installmentDueDate(t, next), ...installmentPaymentState(t.installmentAmount, open) },
  };
}

// ---------------------------------------------------------------- collection turns (أدوار الاستلام)

/** «الحصة الأولى», «الحصة الثانية» … */
const ORDINALS = [tl('الأولى'), tl('الثانية'), tl('الثالثة'), tl('الرابعة'), tl('الخامسة'), tl('السادسة'), tl('السابعة'), tl('الثامنة'), tl('التاسعة'), tl('العاشرة')];
export function associationShareName(turnNumber: number, weight: string = '1'): string {
  const name = tl('الحصة {0}', [ORDINALS[turnNumber - 1] ?? tl('رقم {0}', [turnNumber])]);
  return weight === '1' ? name : tl('{0} (نصف حصة)', [name]);
}

/**
 * The turns a member with `shares` has: one whole turn per whole share, plus
 * one half turn for a half share. 2 → ["1", "1"]; 1.5 → ["1", "0.5"]; 0.5 → ["0.5"].
 */
export function collectionTurnWeights(shares: string | number): string[] {
  const s = new FinanceDecimal(shares);
  if (!s.isFinite() || s.lte(0) || !s.times(2).isInteger()) throw new RangeError('shares must be a positive multiple of 0.5');
  const whole = s.floor().toNumber();
  return [...Array.from({ length: whole }, () => '1'), ...(s.isInteger() ? [] : ['0.5'])];
}

/** The pot collected in one slot: total shares (= number of periods) × contribution per share. */
export function associationPoolPerPeriod(shareAmount: MoneyInput, installmentsCount: number): MoneyString {
  return Money.of(shareAmount).times(installmentsCount).toString();
}

/** What one turn collects: the pool for a whole share, half of it for a half share. */
export function collectionTurnAmount(shareAmount: MoneyInput, installmentsCount: number, weight: string): MoneyString {
  return Money.of(associationPoolPerPeriod(shareAmount, installmentsCount)).times(weight).toString();
}

/**
 * The periods chosen for each turn, in turn order (share 1, share 2 …).
 * None chosen yet is allowed; otherwise one per turn, each a period of the
 * association, never two in the same period (one slot per period). Returns
 * the problem, or null.
 */
export function collectionTurnsProblem(shares: string | number, installmentsCount: number, periods: readonly number[]): string | null {
  const weights = collectionTurnWeights(shares);
  if (weights.length > installmentsCount) return tl('عدد الحصص ({0} دور) أكبر من عدد الفترات ({1}) — كل فترة دور استلام واحد', [weights.length, installmentsCount]);
  if (periods.length === 0) return null;
  if (periods.length !== weights.length) return weights.length === 1 ? tl('حدد دور استلام واحد') : tl('حدد {0} أدوار استلام — دور لكل حصة', [weights.length]);
  if (periods.some((p) => !Number.isInteger(p) || p < 1 || p > installmentsCount)) return tl('دور الاستلام يكون من الفترة 1 إلى {0}', [installmentsCount]);
  if (new Set(periods).size !== periods.length) return tl('لا يمكن أن تستلم حصتان في نفس الفترة؛ اختر فترة مختلفة لكل حصة');
  return null;
}

export interface CollectionTurnInput {
  id: number;
  /** Which share (1, 2, 3 …). */
  turnNumber: number;
  periodNumber: number;
  /** "1" (whole share) or "0.5" (half share). */
  weight: string;
  /** Σ payouts recorded for this turn. */
  linkedReceived: MoneyInput;
}

export type CollectionTurnStatus = 'collected' | 'current' | 'upcoming' | 'missed';
/** How much of a turn has been received: nothing yet, part of it, or all of it. */
export type TurnCollectionState = 'pending' | 'partial' | 'received';

export interface CollectionTurn {
  id: number;
  turnNumber: number;
  /** «الحصة الأولى» / «الحصة الثانية (نصف حصة)» */
  label: string;
  periodNumber: number;
  /** «الشهر 3» / «الفترة 3» / «الأسبوع 3» */
  periodLabel: string;
  /** First day of the turn's period. */
  date: IsoDate;
  weight: string;
  /** What this turn collects (one share's pool, or half). */
  amount: MoneyString;
  receivedAmount: MoneyString;
  remainingAmount: MoneyString;
  /** collected · current (today is its period) · upcoming · missed (its period passed without a recorded collection). */
  status: CollectionTurnStatus;
  /** pending (nothing received) · partial (some received, some remaining) · received (all of it). */
  collection: TurnCollectionState;
}

/**
 * Each turn with its amount and state. Payouts recorded for a turn count for
 * that turn; payouts recorded without one (before turns existed) fill the
 * open turns in period order.
 */
export function associationCollectionTurns(
  t: AssociationTerms & { shareAmount: MoneyInput },
  turns: readonly CollectionTurnInput[],
  { receivedAmount, today }: { receivedAmount: MoneyInput; today: IsoDate },
): CollectionTurn[] {
  assertTerms(t);
  const now = associationCurrentPeriod(t, today);
  const sorted = [...turns].sort((a, b) => a.periodNumber - b.periodNumber);
  let unlinked = Money.of(receivedAmount).minus(Money.sum(turns.map((x) => x.linkedReceived)));
  const received = new Map<number, Money>();
  for (const x of sorted) {
    const amount = Money.of(collectionTurnAmount(t.shareAmount, t.installmentsCount, x.weight));
    let got = Money.min(Money.of(x.linkedReceived), amount);
    if (got.lt(amount) && unlinked.isPositive()) {
      const fill = Money.min(unlinked, amount.minus(got));
      got = got.plus(fill);
      unlinked = unlinked.minus(fill);
    }
    received.set(x.id, got);
  }
  return [...turns]
    .sort((a, b) => a.turnNumber - b.turnNumber)
    .map((x) => {
      const amount = Money.of(collectionTurnAmount(t.shareAmount, t.installmentsCount, x.weight));
      const got = received.get(x.id)!;
      const remaining = amount.minus(got);
      const status: CollectionTurnStatus = !remaining.isPositive()
        ? 'collected'
        : now.number === x.periodNumber
          ? 'current'
          : now.state === 'ended' || (now.number !== null && x.periodNumber < now.number)
            ? 'missed'
            : 'upcoming';
      return {
        id: x.id,
        turnNumber: x.turnNumber,
        label: associationShareName(x.turnNumber, x.weight),
        periodNumber: x.periodNumber,
        periodLabel: associationPeriodName(t.frequency, x.periodNumber),
        date: periodStartDate(t, x.periodNumber),
        weight: x.weight,
        amount: amount.toString(),
        receivedAmount: got.toString(),
        remainingAmount: remaining.isNegative() ? '0.00' : remaining.toString(),
        status,
        collection: !remaining.isPositive() ? 'received' : got.isPositive() ? 'partial' : 'pending',
      };
    });
}

// ---------------------------------------------------------------- timeline

export interface AssociationTimelineItem {
  number: number;
  /** «الشهر 3» / «الفترة 3» / «الأسبوع 3» */
  label: string;
  start: IsoDate;
  end: IsoDate;
  /** The installment for this period is fully paid. */
  paid: boolean;
  /** unpaid / partial / paid, with what was paid towards it. */
  paymentStatus: InstallmentPaymentStatus;
  paidAmount: MoneyString;
  remainingAmount: MoneyString;
  /** One of the member's collection turns falls in this period. */
  isTurn: boolean;
  /** That turn: which share, how much, collected or not. */
  turn: Pick<CollectionTurn, 'id' | 'turnNumber' | 'label' | 'amount' | 'status'> | null;
  /** Today falls in this period. */
  isCurrent: boolean;
}

/** Every period with its dates: paid ones, today's period and each of the member's turns. */
export function associationTimeline(
  t: AssociationTerms,
  { currentInstallment, turns, today, openPaid = '0' }: { currentInstallment: number; turns: readonly CollectionTurn[]; today: IsoDate; openPaid?: MoneyInput },
): AssociationTimelineItem[] {
  assertTerms(t);
  assertOpenPaid(t, currentInstallment, openPaid);
  const now = associationCurrentPeriod(t, today).number;
  const byPeriod = new Map(turns.map((x) => [x.periodNumber, x]));
  return Array.from({ length: t.installmentsCount }, (_, i) => {
    const k = i + 1;
    const turn = byPeriod.get(k);
    const state = stateOf(t, k, currentInstallment, openPaid);
    return {
      number: k,
      label: associationPeriodName(t.frequency, k),
      start: periodStartDate(t, k),
      end: periodEndDate(t, k),
      paid: k <= currentInstallment,
      paymentStatus: state.status,
      paidAmount: state.paidAmount,
      remainingAmount: state.remainingAmount,
      isTurn: turn !== undefined,
      turn: turn ? { id: turn.id, turnNumber: turn.turnNumber, label: turn.label, amount: turn.amount, status: turn.status } : null,
      isCurrent: k === now,
    };
  });
}

/**
 * Recording a payment towards the next installment: never past the last
 * installment; any amount above zero up to what is left of the installment
 * (the whole installment, or part of it — the rest is paid later).
 */
export function assertAssociationPaymentAllowed(t: AssociationTerms, currentInstallment: number, amount: MoneyInput, openPaid: MoneyInput = '0'): void {
  assertTerms(t);
  if (currentInstallment >= t.installmentsCount) {
    throw new FinancialRuleError('INVALID_STATE', tl('تم دفع كل أقساط هذه الجمعية بالفعل'));
  }
  const left = Money.of(t.installmentAmount).minus(assertOpenPaid(t, currentInstallment, openPaid));
  if (!Money.of(amount).isPositive()) {
    throw new FinancialRuleError('INVALID_INPUT', tl('مبلغ الدفعة يجب أن يكون أكبر من صفر'), { field: 'amount' });
  }
  if (Money.of(amount).gt(left)) {
    throw new FinancialRuleError(
      'INVALID_INPUT',
      tl('المبلغ أكبر من المتبقي من القسط {0} ({1}) — قيمة القسط {2}', [currentInstallment + 1, formatMoney(left), formatMoney(t.installmentAmount)]),
      { field: 'amount', remaining: left.toString() },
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

/** Collecting one turn: it must still have something to collect. */
export function assertTurnCollectable(turn: CollectionTurn): void {
  if (!Money.of(turn.remainingAmount).isPositive()) throw new FinancialRuleError('INVALID_STATE', tl('تم استلام {0} بالفعل', [turn.label]));
}

export function assertAssociationPayoutAllowed(t: AssociationTerms, alreadyReceived: MoneyInput, amount: MoneyInput): void {
  assertTerms(t);
  if (!Money.of(amount).isPositive()) throw new FinancialRuleError('INVALID_INPUT', tl('المبلغ المستلم يجب أن يكون أكبر من صفر'), { field: 'amount' });
  const total = Money.of(associationTotal(t));
  const left = total.minus(alreadyReceived);
  if (Money.of(amount).gt(left)) {
    throw new FinancialRuleError(
      'INVALID_INPUT',
      tl('المبلغ المستلم أكبر من المتبقي للاستلام من الجمعية ({0}) — إجمالي الجمعية {1}', [formatMoney(left.isNegative() ? '0' : left), formatMoney(total)]),
      { field: 'amount' },
    );
  }
}

// ---------------------------------------------------------------- what to do now

export interface AssociationAction {
  /** collect: today's period is one of the member's turns, not yet collected · pay: the next installment · none: nothing to do. */
  kind: 'collect' | 'pay' | 'none';
  /** collect: what that ONE turn collects (never the total of all turns) · pay: what is left of the next installment. */
  amount: MoneyString | null;
  /** The installment to pay (pay) or the period being collected (collect). */
  number: number | null;
  /** The turn to collect (collect only). */
  turnId: number | null;
}

/**
 * The main button: «استلام الجمعية» for the turn whose period is today (one
 * share's amount), otherwise «دفع القسط» for the next unpaid installment.
 * The same rule for every frequency and any number of shares.
 */
export function associationAction(
  t: AssociationTerms,
  { currentInstallment, turns, openPaid = '0' }: { currentInstallment: number; turns: readonly CollectionTurn[]; openPaid?: MoneyInput },
): AssociationAction {
  const due = turns.find((x) => x.status === 'current');
  if (due) return { kind: 'collect', amount: due.remainingAmount, number: due.periodNumber, turnId: due.id };
  if (currentInstallment < t.installmentsCount) {
    return { kind: 'pay', amount: Money.of(t.installmentAmount).minus(openPaid).toString(), number: currentInstallment + 1, turnId: null };
  }
  return { kind: 'none', amount: null, number: null, turnId: null };
}

// ---------------------------------------------------------------- monthly obligations

export interface ObligationInput extends AssociationTerms {
  id: number;
  name: string;
  currentInstallment: number;
  /** Paid towards the open installment (currentInstallment + 1); absent = nothing. */
  openPaid?: MoneyInput;
}

export interface MonthlyObligation {
  associationId: number;
  name: string;
  installmentNumber: number;
  dueDate: IsoDate;
  /** One whole installment — a single obligation, not split across paydays. */
  amount: MoneyString;
  /** Fully paid. */
  paid: boolean;
  /** unpaid / partial / paid, with what was paid towards it and what is left. */
  status: InstallmentPaymentStatus;
  paidAmount: MoneyString;
  remainingAmount: MoneyString;
}

export interface MonthlyObligations {
  period: Period;
  label: string;
  items: MonthlyObligation[];
  total: MoneyString;
  /** Σ paid towards the month's installments (partial payments included). */
  paid: MoneyString;
  /** Σ still to pay (total − paid). */
  unpaid: MoneyString;
}

function obligationFor(a: ObligationInput, k: number): MonthlyObligation {
  const state = stateOf(a, k, a.currentInstallment, a.openPaid ?? '0');
  return {
    associationId: a.id,
    name: a.name,
    installmentNumber: k,
    dueDate: installmentDueDate(a, k),
    amount: state.amount,
    paid: state.status === 'paid',
    status: state.status,
    paidAmount: state.paidAmount,
    remainingAmount: state.remainingAmount,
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
  return {
    period,
    label: periodLabel(period),
    items,
    total: Money.sum(items.map((i) => i.amount)).toString(),
    paid: Money.sum(items.map((i) => i.paidAmount)).toString(),
    unpaid: Money.sum(items.map((i) => i.remainingAmount)).toString(),
  };
}
