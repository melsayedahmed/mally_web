/**
 * Salary plan: for every expected salary payment, what is planned against it
 * and what has actually happened.
 *
 * Planning period
 *   Each payment's period runs from its expected date up to (not including)
 *   the next payment's expected date. Everything due in that period is paid
 *   from that payment. Obligations due later belong to later payments.
 *
 * Amounts
 *   per_payment  each payment's own amount (e.g. 15,000 on the 1st and
 *                10,000 on the 16th)
 *   income_plan  the month's expected income (Income Planning) split evenly
 *                over the month's payments, to the piaster; the leftover
 *                piasters go to the first payment, so the payments add up
 *                to the plan exactly
 *   An amount or date set for a single payment replaces the computed one.
 *
 * What is planned against a payment
 *   - Salary deductions ("خصومات القبض"), by timing:
 *       every_payment            each payment, on its date
 *       first_payment_of_month   the month's first payment (whatever the frequency)
 *       second_payment_of_month  the month's second payment (none in months with one)
 *       day_of_month             on that day every N months, from the period containing it
 *       once                     on its start date only
 *     Amount: fixed; percent_gross (of the payment's salary — the amount
 *     received once recorded, otherwise the expected one); percent_net (of
 *     the salary after this payment's other deductions); variable (entered
 *     per payment, otherwise the deduction's estimate).
 *   - Recurring transactions (expense / transfer) due in the period, unless
 *     the user left them out of the plan.
 *   - Association installments (all of a month's from its first payment, by
 *     due date, or not at all).
 *
 * One obligation, never two
 *   A deduction linked to a recurring transaction IS that transaction in the
 *   plan: its occurrences appear once, as the deduction, with the recurring
 *   transaction's amount and status — never again as a recurring obligation.
 *   An unlinked deduction with the same name (or the same amount and
 *   category) as a recurring obligation in the same period is flagged as a
 *   possible duplicate.
 *
 * Planned vs actual
 *   Nothing here records anything. "Received" is the income linked to the
 *   payment; "paid" is a transaction recorded for a deduction, a recurring
 *   occurrence or an installment. Estimates never touch wallet balances.
 */
import { type IsoDate, addDays, addMonths, formatIsoDate, parseIsoDate } from '../dates';
import { FinanceDecimal, Money, type MoneyString } from '../money';
import { type Period, periodLabel } from '../period';
import {
  type SalarySchedule,
  adjustForWeekend,
  dayOfMonthDate,
  isMonthDayFrequency,
  scheduledPayments,
} from './schedule';
import { t as tl } from '../i18n';

export const SALARY_DEDUCTION_KINDS = ['fixed', 'percent_gross', 'percent_net', 'variable'] as const;
export type SalaryDeductionKind = (typeof SALARY_DEDUCTION_KINDS)[number];

export const SALARY_DEDUCTION_TIMINGS = ['every_payment', 'first_payment_of_month', 'second_payment_of_month', 'day_of_month', 'once'] as const;
export type SalaryDeductionTiming = (typeof SALARY_DEDUCTION_TIMINGS)[number];

/** What paying a deduction records: nothing (money set aside), an expense, a transfer, or a debt repayment. */
export const SALARY_DEDUCTION_ACTIONS = ['none', 'expense', 'transfer', 'debt_repayment'] as const;
export type SalaryDeductionAction = (typeof SALARY_DEDUCTION_ACTIONS)[number];

export const SALARY_DEDUCTION_KIND_LABELS: Record<SalaryDeductionKind, string> = {
  fixed: tl('مبلغ ثابت'),
  percent_gross: tl('نسبة من المرتب'),
  percent_net: tl('نسبة من صافي المرتب'),
  variable: tl('مبلغ متغير كل مرة'),
};
export const SALARY_DEDUCTION_TIMING_LABELS: Record<SalaryDeductionTiming, string> = {
  every_payment: tl('من كل قبض'),
  first_payment_of_month: tl('من أول قبض في الشهر'),
  second_payment_of_month: tl('من ثاني قبض في الشهر'),
  day_of_month: tl('في يوم محدد من الشهر'),
  once: tl('مرة واحدة'),
};
export const SALARY_DEDUCTION_ACTION_LABELS: Record<SalaryDeductionAction, string> = {
  none: tl('تخصيص فقط — بدون عملية مالية'),
  expense: tl('مصروف'),
  transfer: tl('تحويل إلى محفظة'),
  debt_repayment: tl('سداد دين'),
};

// ---------------------------------------------------------------- inputs

export interface SalaryDeductionRule {
  id: number;
  name: string;
  kind: SalaryDeductionKind;
  /** Fixed amount, or the estimate of a variable one. */
  amount: MoneyString | null;
  /** Percentage (e.g. "10" for 10%) for the percent kinds. */
  percent: string | null;
  timing: SalaryDeductionTiming;
  dayOfMonth: number | null;
  /** day_of_month: every N months from the start date's month. */
  intervalMonths: number;
  startDate: IsoDate;
  endDate: IsoDate | null;
  active: boolean;
  action: SalaryDeductionAction;
  categoryId: number | null;
  categoryName: string | null;
  walletName: string | null;
  /** Linked recurring transaction: the deduction takes its dates, amounts and status. */
  recurringId: number | null;
}

/** A payment the user changed or acted on (stored); `planned*` is what the plan said at the time. */
export interface SalaryPaymentRecord {
  scheduledDate: IsoDate;
  expectedDate: IsoDate | null;
  expectedAmount: MoneyString | null;
  note: string | null;
  plannedDate: IsoDate;
  plannedAmount: MoneyString | null;
}

export interface SalaryReceipt {
  scheduledDate: IsoDate;
  incomeTransactionId: number;
  date: IsoDate;
  amount: MoneyString;
  walletName: string;
}

export interface SalaryDeductionAmount {
  deductionId: number;
  dueDate: IsoDate;
  amount: MoneyString;
}

export type SalaryTransactionType = 'expense' | 'transfer' | 'debt_repayment' | 'income';

export interface SalaryDeductionPayment {
  deductionId: number;
  dueDate: IsoDate;
  paidDate: IsoDate;
  amount: MoneyString;
  transaction: { type: Exclude<SalaryTransactionType, 'income'>; id: number } | null;
}

export type RecurringOccurrenceState = 'scheduled' | 'paid' | 'awaiting_confirmation' | 'skipped' | 'failed';

export interface SalaryRecurringOccurrence {
  recurringId: number;
  name: string;
  kind: 'expense' | 'transfer';
  date: IsoDate;
  amount: MoneyString;
  state: RecurringOccurrenceState;
  occurrenceId: number | null;
  transactionId: number | null;
  /** Included in the salary plan (the user can leave a recurring transaction out). */
  included: boolean;
  autoCreate: boolean;
  categoryId: number | null;
  categoryName: string | null;
  walletName: string;
  toWalletName: string | null;
}

export interface SalaryAssociationInstallment {
  associationId: number;
  name: string;
  installmentNumber: number;
  dueDate: IsoDate;
  amount: MoneyString;
  /** Fully paid. */
  paid: boolean;
  /** Paid towards it so far (partial payments); absent = all or nothing. */
  paidAmount?: MoneyString;
}

/** A credit card payment (from the cards module): a projection until a repayment is recorded. */
export interface SalaryCardDue {
  cardId: number;
  cardName: string;
  dueDate: IsoDate;
  amount: MoneyString;
  remaining: MoneyString;
  /** A statement not closed yet (its amount can still grow). */
  projected: boolean;
}

/** A debt payment due (from the debts module): an installment of a loan, or a simple debt's due date. */
export interface SalaryDebtDue {
  debtId: number;
  /** The lender. */
  name: string;
  /** The loan installment (null for a simple debt with a due date). */
  installmentId: number | null;
  installmentNumber: number | null;
  installmentCount: number | null;
  dueDate: IsoDate;
  /** The whole payment (installment: principal + interest + fees; simple debt: its principal). */
  amount: MoneyString;
  /** What is still owed of it. */
  remaining: MoneyString;
}

/** A plan item (association installment, debt, card payment) the user moved to a later payday. */
export interface SalaryPostponement {
  key: string;
  /** Its own due date. */
  fromDate: IsoDate;
  /** The date it is planned on now (the later payday). */
  toDate: IsoDate;
}

export interface SalaryPlanInput {
  schedule: SalarySchedule;
  today: IsoDate;
  /** Payments whose expected date falls in [from, to] are returned. */
  from: IsoDate;
  to: IsoDate;
  /** Expected income per month ("YYYY-MM") for income_plan amounts; a missing month has no plan. */
  monthlyIncome: Record<string, MoneyString | null>;
  payments: SalaryPaymentRecord[];
  receipts: SalaryReceipt[];
  deductions: SalaryDeductionRule[];
  deductionAmounts: SalaryDeductionAmount[];
  deductionPayments: SalaryDeductionPayment[];
  recurring: SalaryRecurringOccurrence[];
  associations: SalaryAssociationInstallment[];
  /** Credit card payments due (optional). */
  cardDues?: SalaryCardDue[];
  /** Debt payments due (optional). */
  debtDues?: SalaryDebtDue[];
  /** Items moved to a later payday (optional). */
  postponements?: SalaryPostponement[];
}

/** The window of data a plan for [from, to] needs: the months around it (neighbouring payments, whole months). */
export function salaryPlanWindow(from: IsoDate, to: IsoDate): { start: IsoDate; end: IsoDate } {
  const f = parseIsoDate(addMonths(from, -1));
  const t = parseIsoDate(addMonths(to, 2));
  return {
    start: formatIsoDate({ year: f.year, month: f.month, day: 1 }),
    end: dayOfMonthDate(t.year, t.month, 31),
  };
}

// ---------------------------------------------------------------- outputs

export type SalaryLineStatus = 'planned' | 'paid' | 'awaiting_confirmation' | 'skipped' | 'failed' | 'needs_amount';

export interface SalaryPlanLine {
  key: string;
  source: 'deduction' | 'recurring' | 'association' | 'credit_card' | 'debt';
  name: string;
  /** Secondary text: the linked recurring transaction, the category, the installment… */
  detail: string | null;
  dueDate: IsoDate;
  /** Due on the salary date itself (vs. later in the period). */
  onPaymentDate: boolean;
  /** Planned amount; null when unknown (no salary amount for a percentage, a variable amount not entered). */
  amount: MoneyString | null;
  /** What was actually paid (recorded), when paid. */
  paidAmount: MoneyString | null;
  status: SalaryLineStatus;
  /** Due date passed and not paid / skipped. */
  overdue: boolean;
  deductionId: number | null;
  deductionKind: SalaryDeductionKind | null;
  percent: string | null;
  action: SalaryDeductionAction | null;
  recurringId: number | null;
  recurringKind: 'expense' | 'transfer' | null;
  occurrenceId: number | null;
  autoCreate: boolean | null;
  transaction: { type: Exclude<SalaryTransactionType, 'income'>; id: number } | null;
  associationId: number | null;
  installmentNumber: number | null;
  cardId: number | null;
  debtId: number | null;
  /** An unlinked deduction this recurring obligation may duplicate. */
  duplicateOf: string | null;
  /** Can be moved to the next payday (an unpaid association installment, debt or card payment). */
  postponable: boolean;
  /** Moved here from its own due date (dueDate is then the date it is planned on). */
  postponedFrom: IsoDate | null;
  /** In `postponed`: the later date it was moved to. */
  postponedTo: IsoDate | null;
}

export type SalaryPaymentStatus = 'received' | 'partial' | 'overdue' | 'today' | 'upcoming';

export interface SalaryPaymentTotals {
  deductions: MoneyString;
  obligations: MoneyString;
  /** deductions + obligations (skipped items excluded). */
  planned: MoneyString;
  /** Expected salary − planned; null without an expected amount. An estimate. */
  remainingPlanned: MoneyString | null;
  /** Recorded payments for this period's items. */
  paid: MoneyString;
  /** Received − paid: what is left of the salary actually received. */
  remainingActual: MoneyString;
  /** Some planned amounts are unknown (so the totals are partial). */
  hasUnknown: boolean;
}

export interface SalaryPaymentPlan {
  scheduledDate: IsoDate;
  expectedDate: IsoDate;
  /** Exclusive end of its period: the next payment's expected date. */
  periodEnd: IsoDate | null;
  slot: number;
  /** 1 = the month's first payment… 0 for a payment no longer in the schedule. */
  ordinalInMonth: number;
  expectedAmount: MoneyString | null;
  amountOverridden: boolean;
  dateOverridden: boolean;
  /** Recorded under an earlier schedule (kept as history). */
  fromEarlierSchedule: boolean;
  note: string | null;
  status: SalaryPaymentStatus;
  received: MoneyString;
  receipts: SalaryReceipt[];
  deductions: SalaryPlanLine[];
  obligations: SalaryPlanLine[];
  /** Recurring transactions due in the period that the user left out of the plan. */
  excluded: SalaryPlanLine[];
  /** Items of this period moved to a later payday (not counted here). */
  postponed: SalaryPlanLine[];
  totals: SalaryPaymentTotals;
}

// ---------------------------------------------------------------- building

const monthKey = (d: IsoDate) => d.slice(0, 7);
const norm = (v: MoneyString | null | undefined): MoneyString | null => (v === null || v === undefined ? null : Money.of(v).toString());
const sum = (values: (MoneyString | null)[]) => Money.sum(values.filter((v): v is MoneyString => v !== null)).toString();
const normalize = (s: string) => s.replace(/\s+/g, ' ').trim().toLowerCase();

/** Split an amount over n payments: each gets amount ÷ n rounded down to the piaster, the first also gets the leftover. */
export function splitEvenly(amount: MoneyString, n: number): MoneyString[] {
  if (n <= 0) return [];
  const share = Money.of(amount).toDecimal().dividedBy(n).toDecimalPlaces(2, FinanceDecimal.ROUND_DOWN);
  const first = Money.of(amount).minus(Money.fromDecimal(share.times(n - 1)));
  return [first.toString(), ...Array.from({ length: n - 1 }, () => Money.fromDecimal(share).toString())];
}

/** Percentage of an amount, to the piaster (half-up). */
export function percentOf(base: MoneyString, percent: string): MoneyString {
  return Money.of(base).times(new FinanceDecimal(percent).dividedBy(100)).toString();
}

interface Draft {
  scheduledDate: IsoDate;
  expectedDate: IsoDate;
  slot: number;
  ordinalInMonth: number;
  expectedAmount: MoneyString | null;
  amountOverridden: boolean;
  dateOverridden: boolean;
  fromEarlierSchedule: boolean;
  note: string | null;
}

/** Every payment in the window, with expected dates and amounts (overrides applied), sorted by expected date. */
function draftPayments(input: SalaryPlanInput, start: IsoDate, end: IsoDate): Draft[] {
  const { schedule } = input;
  const generated = scheduledPayments(schedule, start, end);
  const records = new Map(input.payments.map((p) => [p.scheduledDate, p]));
  const receiptDates = new Set(input.receipts.map((r) => r.scheduledDate));

  // Ordinal within the scheduled month, and income-plan shares.
  const byMonth = new Map<string, typeof generated>();
  for (const g of generated) byMonth.set(monthKey(g.scheduledDate), [...(byMonth.get(monthKey(g.scheduledDate)) ?? []), g]);
  const drafts: Draft[] = [];
  for (const [month, list] of byMonth) {
    const plan = input.monthlyIncome[month] ?? null;
    // The month's expected income is split over the payments it has (in the first month of a schedule, those after its first date).
    const shares = schedule.amountSource === 'income_plan' && plan !== null ? splitEvenly(plan, list.length) : null;
    list.forEach((g, i) => {
      const computed =
        schedule.amountSource === 'income_plan'
          ? (shares?.[i] ?? null)
          : norm(schedule.slots[isMonthDayFrequency(schedule.frequency) ? g.slot : 0]?.amount);
      const record = records.get(g.scheduledDate);
      drafts.push({
        scheduledDate: g.scheduledDate,
        expectedDate: record?.expectedDate ?? adjustForWeekend(g.scheduledDate, schedule.weekendRule, schedule.weekendDays),
        slot: g.slot,
        ordinalInMonth: i + 1,
        expectedAmount: norm(record?.expectedAmount) ?? computed,
        amountOverridden: record !== undefined && record.expectedAmount !== null,
        dateOverridden: record !== undefined && record.expectedDate !== null,
        fromEarlierSchedule: false,
        note: record?.note ?? null,
      });
    });
  }
  // Received payments the current schedule no longer produces stay, as history.
  const generatedDates = new Set(generated.map((g) => g.scheduledDate));
  for (const r of input.payments) {
    if (generatedDates.has(r.scheduledDate) || !receiptDates.has(r.scheduledDate)) continue;
    const expectedDate = r.expectedDate ?? r.plannedDate;
    if (expectedDate < start || expectedDate > end) continue;
    drafts.push({
      scheduledDate: r.scheduledDate,
      expectedDate,
      slot: 0,
      ordinalInMonth: 0,
      expectedAmount: norm(r.expectedAmount ?? r.plannedAmount),
      amountOverridden: r.expectedAmount !== null,
      dateOverridden: r.expectedDate !== null,
      fromEarlierSchedule: true,
      note: r.note,
    });
  }
  return drafts.sort((a, b) => (a.expectedDate === b.expectedDate ? (a.scheduledDate < b.scheduledDate ? -1 : 1) : a.expectedDate < b.expectedDate ? -1 : 1));
}

/** The dates a deduction falls due in [start, endExclusive) for a payment. */
function deductionDueDates(d: SalaryDeductionRule, p: Draft, endExclusive: IsoDate): IsoDate[] {
  let dates: IsoDate[] = [];
  switch (d.timing) {
    case 'every_payment':
      dates = [p.expectedDate];
      break;
    case 'first_payment_of_month':
      dates = p.ordinalInMonth === 1 ? [p.expectedDate] : [];
      break;
    case 'second_payment_of_month':
      dates = p.ordinalInMonth === 2 ? [p.expectedDate] : [];
      break;
    case 'once':
      dates = d.startDate >= p.expectedDate && d.startDate < endExclusive ? [d.startDate] : [];
      break;
    case 'day_of_month': {
      if (d.dayOfMonth === null) break;
      const s = parseIsoDate(d.startDate);
      const from = parseIsoDate(p.expectedDate);
      const until = parseIsoDate(endExclusive);
      const interval = Math.max(1, d.intervalMonths);
      for (let y = from.year, m = from.month; y < until.year || (y === until.year && m <= until.month); m === 12 ? ((m = 1), y++) : m++) {
        const offset = (y - s.year) * 12 + (m - s.month);
        if (offset < 0 || offset % interval !== 0) continue;
        const due = dayOfMonthDate(y, m, d.dayOfMonth);
        if (due >= p.expectedDate && due < endExclusive) dates.push(due);
      }
      break;
    }
  }
  return dates.filter((date) => date >= d.startDate && (d.endDate === null || date <= d.endDate));
}

const blankLine = (key: string, source: SalaryPlanLine['source'], name: string, dueDate: IsoDate, p: Draft): SalaryPlanLine => ({
  key,
  source,
  name,
  detail: null,
  dueDate,
  onPaymentDate: dueDate === p.expectedDate,
  amount: null,
  paidAmount: null,
  status: 'planned',
  overdue: false,
  deductionId: null,
  deductionKind: null,
  percent: null,
  action: null,
  recurringId: null,
  recurringKind: null,
  occurrenceId: null,
  autoCreate: null,
  transaction: null,
  associationId: null,
  installmentNumber: null,
  cardId: null,
  debtId: null,
  duplicateOf: null,
  postponable: false,
  postponedFrom: null,
  postponedTo: null,
});

function recurringLine(o: SalaryRecurringOccurrence, p: Draft, deduction: SalaryDeductionRule | null): SalaryPlanLine {
  const line = blankLine(`r:${o.recurringId}:${o.date}`, deduction ? 'deduction' : 'recurring', deduction?.name ?? o.name, o.date, p);
  const status: SalaryLineStatus = o.state === 'scheduled' ? 'planned' : o.state;
  return {
    ...line,
    detail: deduction ? o.name : (o.categoryName ?? (o.toWalletName ? tl('إلى {0}', [o.toWalletName]) : null)),
    amount: o.amount,
    paidAmount: o.state === 'paid' ? o.amount : null,
    status,
    deductionId: deduction?.id ?? null,
    deductionKind: deduction ? 'fixed' : null,
    recurringId: o.recurringId,
    recurringKind: o.kind,
    occurrenceId: o.occurrenceId,
    autoCreate: o.autoCreate,
    transaction: o.transactionId === null ? null : { type: o.kind, id: o.transactionId },
  };
}

/** Build the plan of every payment whose expected date falls in [input.from, input.to]. */
export function buildSalaryPlan(input: SalaryPlanInput): SalaryPaymentPlan[] {
  const window = salaryPlanWindow(input.from, input.to);
  const drafts = draftPayments(input, window.start, window.end);
  const deductionsById = new Map(input.deductions.map((d) => [d.id, d]));
  const linked = new Map(input.deductions.filter((d) => d.recurringId !== null && d.active).map((d) => [d.recurringId!, d]));
  const amounts = new Map(input.deductionAmounts.map((a) => [`${a.deductionId}|${a.dueDate}`, a.amount]));
  const paid = new Map(input.deductionPayments.map((a) => [`${a.deductionId}|${a.dueDate}`, a]));
  const moved = new Map((input.postponements ?? []).map((m) => [m.key, m]));

  const out: SalaryPaymentPlan[] = [];
  drafts.forEach((p, i) => {
    if (p.expectedDate < input.from || p.expectedDate > input.to) return;
    const next = drafts[i + 1];
    const periodEnd = next?.expectedDate ?? null;
    const end = periodEnd ?? addDays(p.expectedDate, 31);
    const inPeriod = (date: IsoDate) => date >= p.expectedDate && date < end;

    const receipts = input.receipts.filter((r) => r.scheduledDate === p.scheduledDate);
    const received = sum(receipts.map((r) => r.amount));
    const base = receipts.length ? received : p.expectedAmount;

    // ---- deductions (own schedule; linked ones come from their recurring transaction below)
    const deductionLines: SalaryPlanLine[] = [];
    const seen = new Set<string>();
    for (const d of input.deductions) {
      if (d.recurringId !== null) continue;
      for (const due of deductionDueDates(d, p, end)) {
        const k = `${d.id}|${due}`;
        const payment = paid.get(k);
        if (!d.active && !payment) continue;
        seen.add(k);
        const line = blankLine(`d:${k}`, 'deduction', d.name, due, p);
        let amount: MoneyString | null = null;
        if (d.kind === 'fixed') amount = norm(d.amount);
        else if (d.kind === 'variable') amount = norm(amounts.get(k) ?? d.amount);
        else if (d.kind === 'percent_gross') amount = base === null || d.percent === null ? null : percentOf(base, d.percent);
        deductionLines.push({
          ...line,
          detail: d.action === 'expense' ? d.categoryName : null,
          amount,
          paidAmount: norm(payment?.amount),
          status: payment ? 'paid' : amount === null && d.kind !== 'percent_net' ? 'needs_amount' : 'planned',
          deductionId: d.id,
          deductionKind: d.kind,
          percent: d.percent,
          action: d.action,
          transaction: payment?.transaction ?? null,
        });
      }
    }
    // Payments recorded for a due date the deduction no longer has (its timing changed) stay as paid.
    for (const pay of input.deductionPayments) {
      const k = `${pay.deductionId}|${pay.dueDate}`;
      if (seen.has(k) || !inPeriod(pay.dueDate)) continue;
      const d = deductionsById.get(pay.deductionId);
      if (!d || d.recurringId !== null) continue;
      deductionLines.push({
        ...blankLine(`d:${k}`, 'deduction', d.name, pay.dueDate, p),
        amount: norm(pay.amount),
        paidAmount: norm(pay.amount),
        status: 'paid',
        deductionId: d.id,
        deductionKind: d.kind,
        percent: d.percent,
        action: d.action,
        transaction: pay.transaction,
      });
    }

    // ---- recurring transactions due in the period
    const obligationLines: SalaryPlanLine[] = [];
    const excluded: SalaryPlanLine[] = [];
    for (const o of input.recurring) {
      if (!inPeriod(o.date)) continue;
      const d = linked.get(o.recurringId) ?? null;
      if (d) deductionLines.push(recurringLine(o, p, d));
      else (o.included ? obligationLines : excluded).push(recurringLine(o, p, null));
    }

    // ---- obligations the user can move to a later payday (associations, debts, cards)
    const postponed: SalaryPlanLine[] = [];
    const place = (line: SalaryPlanLine, appliesHere: boolean) => {
      const postponable = line.status !== 'paid';
      const m = moved.get(line.key);
      if (!m) {
        if (appliesHere) obligationLines.push({ ...line, postponable });
      } else if (inPeriod(m.toDate)) {
        obligationLines.push({ ...line, dueDate: m.toDate, onPaymentDate: m.toDate === p.expectedDate, postponedFrom: line.dueDate, postponable });
      } else if (appliesHere) {
        postponed.push({ ...line, postponedTo: m.toDate });
      }
    };

    // ---- association installments
    const timing = input.schedule.associationTiming;
    for (const a of input.associations) {
      const applies =
        timing === 'first_payment' ? p.ordinalInMonth === 1 && monthKey(a.dueDate) === monthKey(p.scheduledDate) : timing === 'due_date' ? inPeriod(a.dueDate) : false;
      // Partly paid: what is left is still planned (like a card's remaining due).
      const part = !a.paid && a.paidAmount !== undefined && Money.of(a.paidAmount).isPositive();
      place({
        ...blankLine(`a:${a.associationId}:${a.installmentNumber}`, 'association', a.name, a.dueDate, p),
        detail: part ? tl('القسط {0} — متبقٍ من {1}', [a.installmentNumber, Money.of(a.amount).toString()]) : tl('القسط {0}', [a.installmentNumber]),
        amount: part ? Money.of(a.amount).minus(a.paidAmount!).toString() : a.amount,
        paidAmount: a.paid ? a.amount : null,
        status: a.paid ? 'paid' : 'planned',
        associationId: a.associationId,
        installmentNumber: a.installmentNumber,
      }, applies);
    }

    // ---- credit card payments due in the period (projections: nothing is paid until a repayment is recorded)
    for (const d of input.cardDues ?? []) {
      const paidInFull = !Money.of(d.remaining).isPositive();
      place({
        ...blankLine(`c:${d.cardId}:${d.dueDate}`, 'credit_card', tl('بطاقة {0}', [d.cardName]), d.dueDate, p),
        detail: d.projected ? tl('كشف لم يُغلق بعد — المبلغ تقديري') : Money.of(d.remaining).lt(d.amount) && !paidInFull ? tl('متبقٍ من {0}', [Money.of(d.amount).toString()]) : tl('سداد البطاقة'),
        amount: paidInFull ? Money.of(d.amount).toString() : Money.of(d.remaining).toString(),
        paidAmount: paidInFull ? Money.of(d.amount).toString() : null,
        status: paidInFull ? 'paid' : 'planned',
        cardId: d.cardId,
      }, inPeriod(d.dueDate));
    }

    // ---- debt payments due in the period: loan installments and simple debts' due dates
    for (const d of input.debtDues ?? []) {
      const paidInFull = !Money.of(d.remaining).isPositive();
      const part = !paidInFull && Money.of(d.remaining).lt(d.amount);
      const whole = Money.of(d.amount).toString();
      const detail =
        d.installmentNumber !== null
          ? part
            ? tl('القسط {0} من {1} — متبقٍ من {2}', [d.installmentNumber, d.installmentCount ?? d.installmentNumber, whole])
            : tl('القسط {0} من {1}', [d.installmentNumber, d.installmentCount ?? d.installmentNumber])
          : part
            ? tl('سداد الدين — متبقٍ من {0}', [whole])
            : tl('سداد الدين');
      place({
        ...blankLine(d.installmentId !== null ? `l:${d.installmentId}` : `s:${d.debtId}`, 'debt', tl('دين {0}', [d.name]), d.dueDate, p),
        detail,
        amount: paidInFull ? whole : Money.of(d.remaining).toString(),
        paidAmount: paidInFull ? whole : null,
        status: paidInFull ? 'paid' : 'planned',
        debtId: d.debtId,
        installmentNumber: d.installmentNumber,
      }, inPeriod(d.dueDate));
    }

    // ---- percent of net: after this payment's other deductions
    for (const line of deductionLines) {
      if (line.deductionKind !== 'percent_net' || line.status === 'paid' || line.percent === null) continue;
      if (base === null) {
        line.status = 'needs_amount';
        continue;
      }
      const others = deductionLines.filter((l) => l !== line && l.deductionKind !== 'percent_net' && l.status !== 'skipped');
      const net = Money.of(base).minus(sum(others.map((l) => l.paidAmount ?? l.amount)));
      line.amount = percentOf(net.isNegative() ? '0' : net.toString(), line.percent);
    }

    // ---- flags
    const unlinked = deductionLines.filter((l) => l.recurringId === null);
    for (const o of obligationLines) {
      if (o.source !== 'recurring') continue;
      const twin = unlinked.find(
        (d) =>
          normalize(d.name) === normalize(o.name) ||
          (o.amount !== null && d.amount !== null && Money.of(o.amount).eq(d.amount) && d.action === o.recurringKind && (o.recurringKind !== 'expense' || d.detail === o.detail)),
      );
      o.duplicateOf = twin?.name ?? null;
    }
    for (const line of [...deductionLines, ...obligationLines]) {
      line.overdue = line.dueDate < input.today && (line.status === 'planned' || line.status === 'awaiting_confirmation' || line.status === 'needs_amount' || line.status === 'failed');
    }
    const byDate = (a: SalaryPlanLine, b: SalaryPlanLine) => (a.dueDate === b.dueDate ? a.name.localeCompare(b.name, 'ar') : a.dueDate < b.dueDate ? -1 : 1);
    deductionLines.sort(byDate);
    obligationLines.sort(byDate);
    excluded.sort(byDate);
    postponed.sort(byDate);

    // ---- totals
    const counted = (l: SalaryPlanLine) => l.status !== 'skipped';
    const plannedOf = (lines: SalaryPlanLine[]) => sum(lines.filter(counted).map((l) => l.paidAmount ?? l.amount));
    const deductionsTotal = plannedOf(deductionLines);
    const obligationsTotal = plannedOf(obligationLines);
    const planned = Money.of(deductionsTotal).plus(obligationsTotal).toString();
    const paidTotal = sum([...deductionLines, ...obligationLines].map((l) => (l.status === 'paid' ? l.paidAmount : null)));

    const fullyReceived = receipts.length > 0 && (p.expectedAmount === null || Money.of(received).gte(p.expectedAmount));
    const status: SalaryPaymentStatus = fullyReceived
      ? 'received'
      : receipts.length
        ? 'partial'
        : p.expectedDate < input.today
          ? 'overdue'
          : p.expectedDate === input.today
            ? 'today'
            : 'upcoming';

    out.push({
      ...p,
      periodEnd,
      status,
      received,
      receipts,
      deductions: deductionLines,
      obligations: obligationLines,
      excluded,
      postponed,
      totals: {
        deductions: deductionsTotal,
        obligations: obligationsTotal,
        planned,
        remainingPlanned: p.expectedAmount === null ? null : Money.of(p.expectedAmount).minus(planned).toString(),
        paid: paidTotal,
        remainingActual: Money.of(received).minus(paidTotal).toString(),
        hasUnknown: [...deductionLines, ...obligationLines].some((l) => counted(l) && l.amount === null && l.paidAmount === null),
      },
    });
  });
  return out;
}

export interface SalaryMonthTotals {
  period: Period;
  label: string;
  payments: number;
  /** Total expected salary; null when no payment has an expected amount. */
  expected: MoneyString | null;
  /** Some payments have no expected amount. */
  expectedPartial: boolean;
  received: MoneyString;
  deductions: MoneyString;
  obligations: MoneyString;
  planned: MoneyString;
  remainingPlanned: MoneyString | null;
  paid: MoneyString;
}

export function salaryMonthTotals(period: Period, payments: SalaryPaymentPlan[]): SalaryMonthTotals {
  const known = payments.filter((p) => p.expectedAmount !== null).map((p) => p.expectedAmount);
  const expected = known.length ? sum(known) : null;
  const planned = sum(payments.map((p) => p.totals.planned));
  return {
    period,
    label: periodLabel(period),
    payments: payments.length,
    expected,
    expectedPartial: known.length > 0 && known.length < payments.length,
    received: sum(payments.map((p) => p.received)),
    deductions: sum(payments.map((p) => p.totals.deductions)),
    obligations: sum(payments.map((p) => p.totals.obligations)),
    planned,
    remainingPlanned: expected === null ? null : Money.of(expected).minus(planned).toString(),
    paid: sum(payments.map((p) => p.totals.paid)),
  };
}
