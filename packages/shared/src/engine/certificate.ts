/**
 * Bank certificates (شهادات). The principal is an asset; returns are paid on
 * a fixed schedule and become actual income only when received.
 *
 * Return per payout = principal × (annual rate ÷ 100) × (months per payout ÷ 12),
 * rounded half-up to piasters per payout (as banks credit each payout).
 */
import { FinancialRuleError } from '../errors';
import { type IsoDate, addMonths, daysBetween, wholeMonthsBetween } from '../dates';
import { CERTIFICATE_NEAR_MATURITY_DAYS, type CertificateStatus, PAYOUT_FREQUENCY_LABELS, PAYOUT_FREQUENCY_MONTHS, type PayoutFrequency } from '../enums';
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
// Certificates by payout frequency (the model used by the certificates module)
// =====================================================================
//
// A bank certificate pays its return monthly, quarterly, semi-annually,
// annually or once at maturity — the frequency is part of its terms.
//
//   Issue Date          = EDATE(Maturity Date, −Duration × 12)
//   Months per payout   = 1 / 3 / 6 / 12, or the whole term (at maturity)
//   Return per payout   = Principal × Annual Rate × Months per payout ÷ 12   (exact, e.g. 159.375)
//   Payouts             = Duration × 12 ÷ Months per payout
//   Total Return        = Return per payout × Payouts = Principal × Rate × Years (then to piasters)
//   Each scheduled payment is in piasters; rounding is carried forward so the
//   payments add up to the total exactly (159.38, 159.37, 159.38, … = 1,912.50).
//   Maturity Principal  = Principal
//   Total Received      = Total Return + Principal
//   Days Remaining      = Maturity Date − today
//   Status: days ≤ 0 → مستحقة, days ≤ 90 → قريبة الاستحقاق, otherwise نشطة
//   Return dates: counted back from maturity in steps of the payout months,
//   so the last return always falls on the maturity date.
//
// Certificates created before the frequency was chosen are quarterly
// (`payoutFrequency` defaults to 'quarterly'), with the same amounts as before.

export const DEFAULT_PAYOUT_FREQUENCY: PayoutFrequency = 'quarterly';

export interface CertificatePlanTerms {
  principal: MoneyInput;
  /** Annual rate in percent, e.g. "27" for 27%. */
  annualRatePercent: RatePercentString;
  maturityDate: IsoDate;
  durationYears: number;
  /** How often the return is paid; quarterly when not given. */
  payoutFrequency?: PayoutFrequency;
}

function assertPlanTerms(t: CertificatePlanTerms): void {
  if (!Money.of(t.principal).isPositive()) throw new FinancialRuleError('INVALID_INPUT', 'أصل الشهادة يجب أن يكون أكبر من صفر', { field: 'principal' });
  if (!RATE_PATTERN.test(String(t.annualRatePercent)) || new FinanceDecimal(t.annualRatePercent).lte(0)) {
    throw new FinancialRuleError('INVALID_INPUT', 'نسبة العائد غير صالحة', { field: 'annualRatePercent' });
  }
  if (!Number.isInteger(t.durationYears) || t.durationYears < 1 || t.durationYears > 30) {
    throw new FinancialRuleError('INVALID_INPUT', 'مدة الشهادة يجب أن تكون عدداً صحيحاً من السنوات (1 إلى 30)', { field: 'durationYears' });
  }
  if (t.payoutFrequency !== undefined && !(t.payoutFrequency in PAYOUT_FREQUENCY_MONTHS)) {
    throw new FinancialRuleError('INVALID_INPUT', 'دورية صرف العائد غير صالحة', { field: 'payoutFrequency' });
  }
}

/** EDATE(maturity, −years × 12). Month-end dates clamp like Excel. */
export function certificateIssueDate(maturityDate: IsoDate, durationYears: number): IsoDate {
  return addMonths(maturityDate, -12 * durationYears);
}

/** "العائد الشهري" / "العائد الربع سنوي" / "العائد النصف سنوي" / "العائد السنوي" / "العائد في نهاية المدة". */
export function certificateReturnLabel(frequency: PayoutFrequency): string {
  return frequency === 'at_maturity' ? 'العائد في نهاية المدة' : `العائد ال${PAYOUT_FREQUENCY_LABELS[frequency]}`;
}

/** Months between two payouts: 1, 3, 6, 12 — or the whole term when paid at maturity. */
export function payoutStepMonths(frequency: PayoutFrequency, durationYears: number): number {
  return PAYOUT_FREQUENCY_MONTHS[frequency] ?? 12 * durationYears;
}

/** Principal × rate × months ÷ 1200, exact. */
function exactReturnFor(principal: MoneyInput, annualRatePercent: RatePercentString, months: number): Decimal {
  return Money.of(principal).toDecimal().times(new FinanceDecimal(annualRatePercent)).times(months).dividedBy(1200);
}

/** An exact decimal amount as text: at least 2 decimals, more only when needed ("159.375"). */
export function exactAmountString(value: Decimal): string {
  return value.decimalPlaces() <= 2 ? value.toFixed(2) : value.toFixed();
}

/** Principal × annual rate ÷ 4, exact (not rounded): 3,000 × 21.25% ÷ 4 = "159.375". */
export function quarterlyReturn(principal: MoneyInput, annualRatePercent: RatePercentString): string {
  return exactAmountString(exactReturnFor(principal, annualRatePercent, 3));
}

/** Principal × annual rate, exact: one year of return whatever the payout frequency. */
export function annualReturn(principal: MoneyInput, annualRatePercent: RatePercentString): string {
  return exactAmountString(exactReturnFor(principal, annualRatePercent, 12));
}

export interface CertificateFigures {
  issueDate: IsoDate;
  payoutFrequency: PayoutFrequency;
  /** Months between payouts (the whole term when paid at maturity). */
  payoutMonths: number;
  /** Number of payouts from issue to maturity. */
  payoutsCount: number;
  /** Exact return of one payout (may have more than 2 decimals, e.g. "159.375"). */
  periodicReturn: string;
  /** Exact return of one year (principal × rate), for comparing frequencies. */
  annualReturn: string;
  /** Return per payout × payouts. */
  totalReturn: MoneyString;
  /** The original principal, returned at maturity. */
  maturityPrincipal: MoneyString;
  /** Total return + principal. */
  totalReceived: MoneyString;
  /** Calendar months (1-12) in which returns are paid each year, starting from the issue month. */
  returnMonths: number[];
}

export function certificateFigures(t: CertificatePlanTerms): CertificateFigures {
  assertPlanTerms(t);
  const payoutFrequency = t.payoutFrequency ?? DEFAULT_PAYOUT_FREQUENCY;
  const payoutMonths = payoutStepMonths(payoutFrequency, t.durationYears);
  const p = exactReturnFor(t.principal, t.annualRatePercent, payoutMonths);
  if (p.lt('0.01')) throw new FinancialRuleError('INVALID_INPUT', 'عائد الصرفة الواحدة أقل من قرش واحد', { field: 'principal' });
  const payoutsCount = (12 * t.durationYears) / payoutMonths;
  const total = Money.fromDecimal(p.times(payoutsCount));
  const issueDate = certificateIssueDate(t.maturityDate, t.durationYears);
  return {
    issueDate,
    payoutFrequency,
    payoutMonths,
    payoutsCount,
    periodicReturn: exactAmountString(p),
    annualReturn: annualReturn(t.principal, t.annualRatePercent),
    totalReturn: total.toString(),
    maturityPrincipal: Money.of(t.principal).toString(),
    totalReceived: total.plus(t.principal).toString(),
    returnMonths: certificateReturnMonths(issueDate, payoutFrequency),
  };
}

/**
 * The calendar months of every year in which a return is paid, from the
 * issue month: quarterly → issue month, +3, +6, +9; monthly → all twelve;
 * annual or at maturity → the issue month (= the maturity month).
 */
export function certificateReturnMonths(issueDate: IsoDate, frequency: PayoutFrequency = DEFAULT_PAYOUT_FREQUENCY): number[] {
  const m = Number(issueDate.slice(5, 7));
  const step = PAYOUT_FREQUENCY_MONTHS[frequency] ?? 12;
  return Array.from({ length: 12 / step }, (_, k) => ((m - 1 + k * step) % 12) + 1);
}

export interface CertificateReturnPlanEntry {
  sequence: number;
  dueDate: IsoDate;
  expectedAmount: MoneyString;
}

/**
 * Every payout from the first to maturity (calendar month arithmetic).
 * Dates are counted back from the maturity date so the last return always
 * falls on maturity: a 2028-02-29 maturity has issue date 2026-02-28
 * (clamped), and counting forward from it would end on 02-28.
 */
export function certificateReturnSchedule(t: CertificatePlanTerms): CertificateReturnPlanEntry[] {
  const f = certificateFigures(t); // validates the terms
  const p = exactReturnFor(t.principal, t.annualRatePercent, f.payoutMonths);
  // Payment k = round(p × k) − round(p × (k − 1)): each in piasters, and the
  // payments always add up to the exact total return.
  const cumulative = (k: number) => Money.fromDecimal(p.times(k));
  return Array.from({ length: f.payoutsCount }, (_, i) => ({
    sequence: i + 1,
    dueDate: addMonths(t.maturityDate, -f.payoutMonths * (f.payoutsCount - 1 - i)),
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
  /** Exact one-year return of the certificate (principal × rate). */
  annualReturn?: string;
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
  /** Σ exact one-year returns of certificates not yet redeemed — comparable across payout frequencies. */
  totalAnnualReturn: string;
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
    totalAnnualReturn: exactAmountString(list.filter((c) => !c.redeemed).reduce((s, c) => s.plus(c.annualReturn ?? '0'), new FinanceDecimal(0))),
    totalReceivedReturns: Money.sum(list.map((c) => c.receivedTotal ?? '0')).toString(),
    activeCount: list.filter((c) => c.status === 'active').length,
    nearMaturityCount: list.filter((c) => c.status === 'near_maturity').length,
    maturedCount: list.filter((c) => c.status === 'matured').length,
  };
}
