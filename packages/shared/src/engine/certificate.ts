/**
 * Bank certificates (شهادات). The principal is an asset; returns are paid on
 * a fixed schedule and become actual income only when received.
 *
 * Return per payout = principal × (annual rate ÷ 100) × (months per payout ÷ 12),
 * rounded half-up to piasters per payout (as banks credit each payout).
 */
import { FinancialRuleError } from '../errors';
import { type IsoDate, addMonths, daysBetween, wholeMonthsBetween } from '../dates';
import { CERTIFICATE_NEAR_MATURITY_DAYS, type CertificateStatus, PAYOUT_FREQUENCY_MONTHS, type PayoutFrequency } from '../enums';
import type Decimal from 'decimal.js';
import { FinanceDecimal, Money, type MoneyInput, type MoneyString } from '../money';

export type RatePercentString = string;
const RATE_PATTERN = /^\d{1,3}(\.\d{1,4})?$/;

export interface CertificateTerms {
  principal: MoneyInput;
  /** Annual rate in percent, e.g. "27.0000" for 27%. */
  annualRatePercent: RatePercentString;
  startDate: IsoDate;
  maturityDate: IsoDate;
  payoutFrequency: PayoutFrequency;
}

export interface CertificateReturnEntry {
  sequence: number;
  dueDate: IsoDate;
  amount: MoneyString;
}

function assertTerms(t: CertificateTerms): number {
  if (!Money.of(t.principal).isPositive()) throw new RangeError('principal must be positive');
  if (!RATE_PATTERN.test(t.annualRatePercent)) throw new RangeError(`Invalid rate "${t.annualRatePercent}"`);
  if (t.maturityDate <= t.startDate) {
    throw new FinancialRuleError('INVALID_INPUT', 'تاريخ الاستحقاق يجب أن يكون بعد تاريخ الشراء');
  }
  const termMonths = wholeMonthsBetween(t.startDate, t.maturityDate);
  if (termMonths < 1 || addMonths(t.startDate, termMonths) !== t.maturityDate) {
    throw new FinancialRuleError('INVALID_INPUT', 'مدة الشهادة يجب أن تكون عدداً صحيحاً من الأشهر');
  }
  return termMonths;
}

export function certificateTermMonths(terms: CertificateTerms): number {
  return assertTerms(terms);
}

function returnFor(terms: CertificateTerms, months: number): Money {
  const factor = new FinanceDecimal(terms.annualRatePercent).dividedBy(100).times(months).dividedBy(12);
  return Money.of(terms.principal).times(factor);
}

/** Expected return for one payout period. */
export function periodicReturn(terms: CertificateTerms): MoneyString {
  const termMonths = assertTerms(terms);
  return returnFor(terms, PAYOUT_FREQUENCY_MONTHS[terms.payoutFrequency] ?? termMonths).toString();
}

/** Full expected payout schedule from purchase to maturity. */
export function generateReturnSchedule(terms: CertificateTerms): CertificateReturnEntry[] {
  const termMonths = assertTerms(terms);
  const step = PAYOUT_FREQUENCY_MONTHS[terms.payoutFrequency];
  if (step === null) {
    return [{ sequence: 1, dueDate: terms.maturityDate, amount: returnFor(terms, termMonths).toString() }];
  }
  if (termMonths % step !== 0) {
    throw new FinancialRuleError('INVALID_INPUT', 'مدة الشهادة لا تتوافق مع دورية صرف العائد');
  }
  const amount = returnFor(terms, step).toString();
  return Array.from({ length: termMonths / step }, (_, i) => ({
    sequence: i + 1,
    dueDate: addMonths(terms.startDate, (i + 1) * step),
    amount,
  }));
}

export interface CertificateSummary {
  termMonths: number;
  totalExpectedReturn: MoneyString;
  totalReceived: MoneyString;
  remainingExpected: MoneyString;
}

export function summarizeCertificate(
  terms: CertificateTerms,
  receivedAmounts: Iterable<MoneyInput>,
): CertificateSummary {
  const schedule = generateReturnSchedule(terms);
  const expected = Money.sum(schedule.map((s) => s.amount));
  const received = Money.sum(receivedAmounts);
  return {
    termMonths: assertTerms(terms),
    totalExpectedReturn: expected.toString(),
    totalReceived: received.toString(),
    remainingExpected: Money.max(expected.minus(received), '0').toString(),
  };
}

// =====================================================================
// Quarterly certificates (the model used by the certificates module)
// =====================================================================
//
//   Issue Date          = EDATE(Maturity Date, −Duration × 12)
//   Quarterly Return    = Principal × Annual Rate ÷ 4            (exact, e.g. 159.375 — as in the workbook)
//   Total Return        = Quarterly Return × 4 × Duration In Years (from the exact quarterly, then to piasters)
//   Each scheduled payment is in piasters; rounding is carried forward so the
//   payments add up to the total exactly (159.38, 159.37, 159.38, … = 1,912.50).
//   Maturity Principal  = Principal
//   Total Received      = Total Return + Principal
//   Days Remaining      = Maturity Date − today
//   Status: days ≤ 0 → مستحقة, days ≤ 90 → قريبة الاستحقاق, otherwise نشطة
//   Return dates: EDATE(Issue, 3k) for k = 1 … 4 × Duration — always in the
//   issue month, +3, +6 and +9 of each year.

export interface QuarterlyCertificateTerms {
  principal: MoneyInput;
  /** Annual rate in percent, e.g. "27" for 27%. */
  annualRatePercent: RatePercentString;
  maturityDate: IsoDate;
  durationYears: number;
}

function assertQuarterlyTerms(t: QuarterlyCertificateTerms): void {
  if (!Money.of(t.principal).isPositive()) throw new FinancialRuleError('INVALID_INPUT', 'أصل الشهادة يجب أن يكون أكبر من صفر', { field: 'principal' });
  if (!RATE_PATTERN.test(String(t.annualRatePercent)) || new FinanceDecimal(t.annualRatePercent).lte(0)) {
    throw new FinancialRuleError('INVALID_INPUT', 'نسبة العائد غير صالحة', { field: 'annualRatePercent' });
  }
  if (!Number.isInteger(t.durationYears) || t.durationYears < 1 || t.durationYears > 30) {
    throw new FinancialRuleError('INVALID_INPUT', 'مدة الشهادة يجب أن تكون عدداً صحيحاً من السنوات (1 إلى 30)', { field: 'durationYears' });
  }
}

/** EDATE(maturity, −years × 12). Month-end dates clamp like Excel. */
export function certificateIssueDate(maturityDate: IsoDate, durationYears: number): IsoDate {
  return addMonths(maturityDate, -12 * durationYears);
}

function exactQuarterly(principal: MoneyInput, annualRatePercent: RatePercentString): Decimal {
  return Money.of(principal).toDecimal().times(new FinanceDecimal(annualRatePercent)).dividedBy(400);
}

/** An exact decimal amount as text: at least 2 decimals, more only when needed ("159.375"). */
export function exactAmountString(value: Decimal): string {
  return value.decimalPlaces() <= 2 ? value.toFixed(2) : value.toFixed();
}

/** Principal × annual rate ÷ 4, exact (not rounded): 3,000 × 21.25% ÷ 4 = "159.375". */
export function quarterlyReturn(principal: MoneyInput, annualRatePercent: RatePercentString): string {
  return exactAmountString(exactQuarterly(principal, annualRatePercent));
}

export interface QuarterlyCertificateFigures {
  issueDate: IsoDate;
  /** Exact quarterly return (may have more than 2 decimals, e.g. "159.375"). */
  quarterlyReturn: string;
  /** Quarterly return × 4 × years. */
  totalReturn: MoneyString;
  /** The original principal, returned at maturity. */
  maturityPrincipal: MoneyString;
  /** Total return + principal. */
  totalReceived: MoneyString;
  /** Calendar months (1-12) in which returns are paid each year. */
  returnMonths: [number, number, number, number];
}

export function certificateFigures(t: QuarterlyCertificateTerms): QuarterlyCertificateFigures {
  assertQuarterlyTerms(t);
  const q = exactQuarterly(t.principal, t.annualRatePercent);
  if (q.lt('0.01')) throw new FinancialRuleError('INVALID_INPUT', 'العائد الربع سنوي أقل من قرش واحد', { field: 'principal' });
  const total = Money.fromDecimal(q.times(4 * t.durationYears));
  const issueDate = certificateIssueDate(t.maturityDate, t.durationYears);
  return {
    issueDate,
    quarterlyReturn: exactAmountString(q),
    totalReturn: total.toString(),
    maturityPrincipal: Money.of(t.principal).toString(),
    totalReceived: total.plus(t.principal).toString(),
    returnMonths: certificateReturnMonths(issueDate),
  };
}

/** The four return months of every year: issue month, +3, +6, +9. */
export function certificateReturnMonths(issueDate: IsoDate): [number, number, number, number] {
  const m = Number(issueDate.slice(5, 7));
  const at = (k: number) => ((m - 1 + k) % 12) + 1;
  return [at(0), at(3), at(6), at(9)];
}

export interface QuarterlyReturnEntry {
  sequence: number;
  dueDate: IsoDate;
  expectedAmount: MoneyString;
}

/**
 * Every quarterly payout from issue + 3 months to maturity (calendar month
 * arithmetic). Dates are counted back from the maturity date so the last
 * return always falls on maturity: a 2028-02-29 maturity has issue date
 * 2026-02-28 (clamped), and counting forward from it would end on 02-28.
 */
export function quarterlyReturnSchedule(t: QuarterlyCertificateTerms): QuarterlyReturnEntry[] {
  certificateFigures(t); // validates the terms
  const q = exactQuarterly(t.principal, t.annualRatePercent);
  const count = 4 * t.durationYears;
  // Payment k = round(q × k) − round(q × (k − 1)): each in piasters, and the
  // payments always add up to the exact total return.
  const cumulative = (k: number) => Money.fromDecimal(q.times(k));
  return Array.from({ length: count }, (_, i) => ({
    sequence: i + 1,
    dueDate: addMonths(t.maturityDate, -3 * (count - 1 - i)),
    expectedAmount: cumulative(i + 1).minus(cumulative(i)).toString(),
  }));
}

/** Maturity date − today, in whole days (negative once matured). */
export function certificateDaysRemaining(maturityDate: IsoDate, today: IsoDate): number {
  return daysBetween(today, maturityDate);
}

export function certificateStatus(daysRemaining: number): CertificateStatus {
  if (daysRemaining <= 0) return 'matured';
  if (daysRemaining <= CERTIFICATE_NEAR_MATURITY_DAYS) return 'near_maturity';
  return 'active';
}

/** Actual − expected for a received return; null until received. */
export function returnDifference(expected: MoneyInput, actual: MoneyInput | null): MoneyString | null {
  return actual === null ? null : Money.of(actual).minus(expected).toString();
}

export interface CertificateSummaryInput {
  principal: MoneyInput;
  totalReturn: MoneyInput;
  totalReceived: MoneyInput;
  status: CertificateStatus;
  /** True once the principal was returned to a wallet. */
  redeemed?: boolean;
  /** Exact quarterly return of the certificate. */
  quarterlyReturn?: string;
  /** Returns actually received so far (Σ actual amounts). */
  receivedTotal?: MoneyInput;
}

export interface CertificatesSummary {
  count: number;
  totalPrincipal: MoneyString;
  totalExpectedReturns: MoneyString;
  /** Σ (total return + principal). */
  totalMaturityValue: MoneyString;
  /** Principal of certificates not yet redeemed (still an investment). */
  heldPrincipal: MoneyString;
  /** Σ exact quarterly returns (e.g. "2893.75"). */
  totalQuarterlyReturn: string;
  /** Σ returns actually received and recorded. */
  totalReceivedReturns: MoneyString;
  activeCount: number;
  nearMaturityCount: number;
  maturedCount: number;
}

export function summarizeCertificates(items: Iterable<CertificateSummaryInput>): CertificatesSummary {
  const list = [...items];
  return {
    count: list.length,
    totalPrincipal: Money.sum(list.map((c) => c.principal)).toString(),
    totalExpectedReturns: Money.sum(list.map((c) => c.totalReturn)).toString(),
    totalMaturityValue: Money.sum(list.map((c) => c.totalReceived)).toString(),
    heldPrincipal: Money.sum(list.filter((c) => !c.redeemed).map((c) => c.principal)).toString(),
    totalQuarterlyReturn: exactAmountString(list.reduce((s, c) => s.plus(c.quarterlyReturn ?? '0'), new FinanceDecimal(0))),
    totalReceivedReturns: Money.sum(list.map((c) => c.receivedTotal ?? '0')).toString(),
    activeCount: list.filter((c) => c.status === 'active').length,
    nearMaturityCount: list.filter((c) => c.status === 'near_maturity').length,
    maturedCount: list.filter((c) => c.status === 'matured').length,
  };
}
