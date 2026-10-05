/**
 * Associations (جمعيات): a fixed monthly installment paid for N months.
 *
 *   Total Amount     = Monthly Installment × Number of Installments
 *   Paid Amount      = Current Installment Number × Monthly Installment
 *   Remaining Amount = Total Amount − Paid Amount
 *   End Date         = EDATE(Start Date, Number of Installments − 1)
 *
 * Installment k falls due on EDATE(Start Date, k − 1). An association is
 * "منتهية" (completed) once every installment is paid, "نشطة" (active) before.
 * Each month the association contributes exactly one installment as a single
 * monthly obligation — it is never split between payday dates.
 */
import { FinancialRuleError } from '../errors';
import { type IsoDate, addMonths, parseIsoDate } from '../dates';
import type { AssociationStatus } from '../enums';
import { formatMoney, Money, type MoneyInput, type MoneyString, toPercentString } from '../money';
import { type Period, periodLabel } from '../period';

export interface AssociationTerms {
  installmentAmount: MoneyInput;
  installmentsCount: number;
  startDate: IsoDate;
}

function assertTerms(t: AssociationTerms): void {
  if (!Number.isInteger(t.installmentsCount) || t.installmentsCount < 1) throw new RangeError('installmentsCount must be a positive integer');
  if (!Money.of(t.installmentAmount).isPositive()) throw new RangeError('installmentAmount must be positive');
}

function assertCurrent(t: AssociationTerms, current: number): void {
  if (!Number.isInteger(current) || current < 0 || current > t.installmentsCount) {
    throw new RangeError(`current installment must be within 0..${t.installmentsCount}`);
  }
}

/** Monthly Installment × Number of Installments */
export function associationTotal(t: AssociationTerms): MoneyString {
  assertTerms(t);
  return Money.of(t.installmentAmount).times(t.installmentsCount).toString();
}

/** Current Installment Number × Monthly Installment */
export function associationPaid(t: AssociationTerms, currentInstallment: number): MoneyString {
  assertTerms(t);
  assertCurrent(t, currentInstallment);
  return Money.of(t.installmentAmount).times(currentInstallment).toString();
}

/** EDATE(start, installments − 1) — month-end dates clamp like Excel's EDATE. */
export function associationEndDate(startDate: IsoDate, installmentsCount: number): IsoDate {
  return addMonths(startDate, installmentsCount - 1);
}

/** Due date of installment k (1-based): EDATE(start, k − 1). */
export function installmentDueDate(t: AssociationTerms, installmentNumber: number): IsoDate {
  assertTerms(t);
  if (!Number.isInteger(installmentNumber) || installmentNumber < 1 || installmentNumber > t.installmentsCount) {
    throw new RangeError(`installmentNumber must be within 1..${t.installmentsCount}`);
  }
  return addMonths(t.startDate, installmentNumber - 1);
}

export function associationStatus(t: AssociationTerms, currentInstallment: number): AssociationStatus {
  return currentInstallment >= t.installmentsCount ? 'completed' : 'active';
}

/** The installment number falling due in a YEAR/MONTH, or null outside the association's months. */
export function installmentNumberInPeriod(t: AssociationTerms, period: Period): number | null {
  assertTerms(t);
  const s = parseIsoDate(t.startDate);
  const k = (period.year - s.year) * 12 + (period.month - s.month) + 1;
  return k >= 1 && k <= t.installmentsCount ? k : null;
}

/** Installments due on or before `today` that are not yet paid. */
export function installmentsBehind(t: AssociationTerms, currentInstallment: number, today: IsoDate): number {
  assertTerms(t);
  let due = 0;
  for (let k = 1; k <= t.installmentsCount && addMonths(t.startDate, k - 1) <= today; k++) due = k;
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
    endDate: associationEndDate(t.startDate, t.installmentsCount),
    status: associationStatus(t, currentInstallment),
    nextInstallment: next === null ? null : { number: next, dueDate: installmentDueDate(t, next) },
  };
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
 * (installment × installments; for a «فرد ونصف» share the installment already
 * carries the 1.5×). Received = Σ payouts; still to receive = total − received.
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
  /** The whole monthly installment — one obligation, not split across paydays. */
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

/** The installment an association owes in a YEAR/MONTH (null when none falls due that month). */
export function monthlyObligation(a: ObligationInput, period: Period): MonthlyObligation | null {
  const k = installmentNumberInPeriod(a, period);
  if (k === null) return null;
  return {
    associationId: a.id,
    name: a.name,
    installmentNumber: k,
    dueDate: installmentDueDate(a, k),
    amount: Money.of(a.installmentAmount).toString(),
    paid: k <= a.currentInstallment,
  };
}

/** Every association's single installment due in the month, with paid/unpaid totals. */
export function monthlyObligations(associations: Iterable<ObligationInput>, period: Period): MonthlyObligations {
  const items = [...associations].flatMap((a) => {
    const o = monthlyObligation(a, period);
    return o ? [o] : [];
  });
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
