/**
 * Bank certificates (شهادات). The principal is an asset; returns are paid on
 * a fixed schedule and become actual income only when received.
 *
 * Return per payout = principal × (annual rate ÷ 100) × (months per payout ÷ 12),
 * rounded half-up to piasters per payout (as banks credit each payout).
 */
import { FinancialRuleError } from '../errors';
import { type IsoDate, addMonths, daysBetween, wholeMonthsBetween } from '../dates';
import {
  CERTIFICATE_NEAR_MATURITY_DAYS,
  CERTIFICATE_RATE_TYPES,
  type CertificateRateType,
  type CertificateStatus,
  PAYOUT_FREQUENCY_LABELS,
  PAYOUT_FREQUENCY_MONTHS,
  type PayoutFrequency,
} from '../enums';
import type Decimal from 'decimal.js';
import { FinanceDecimal, Money, type MoneyInput, type MoneyString } from '../money';
import { t as tl } from '../i18n';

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
    throw new FinancialRuleError('INVALID_INPUT', tl('تاريخ الاستحقاق يجب أن يكون بعد تاريخ الشراء'));
  }
  const termMonths = wholeMonthsBetween(t.startDate, t.maturityDate);
  if (termMonths < 1 || addMonths(t.startDate, termMonths) !== t.maturityDate) {
    throw new FinancialRuleError('INVALID_INPUT', tl('مدة الشهادة يجب أن تكون عدداً صحيحاً من الأشهر'));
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
    throw new FinancialRuleError('INVALID_INPUT', tl('مدة الشهادة لا تتوافق مع دورية صرف العائد'));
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
//
// Rates that change over the term (variable, floating, declining):
//   The term is split into monthly accrual periods counted back from maturity
//   (the first starts on the issue date). Each month earns
//   Principal × (annual rate in effect on the month's first day) ÷ 1200, so a
//   rate change applies from the first month starting on or after its
//   effective date. A payout is the sum of its months; payments are rounded
//   cumulatively to piasters exactly as above. With no rate change this is the
//   fixed-rate calculation, which is used unchanged.
//   Expected returns after the last known change assume that rate continues.

export const DEFAULT_PAYOUT_FREQUENCY: PayoutFrequency = 'quarterly';
export const DEFAULT_RATE_TYPE: CertificateRateType = 'fixed';

export interface CertificateRateChangeTerms {
  /** First day the new rate is in effect (after issue, before maturity). */
  effectiveDate: IsoDate;
  /** Annual rate in percent applied from that date. */
  ratePercent: RatePercentString;
}

export interface CertificatePlanTerms {
  principal: MoneyInput;
  /** Annual rate in percent, e.g. "27" for 27%. */
  annualRatePercent: RatePercentString;
  maturityDate: IsoDate;
  durationYears: number;
  /** How often the return is paid; quarterly when not given. */
  payoutFrequency?: PayoutFrequency;
  /** How the rate behaves over the term; fixed when not given. `annualRatePercent` is the rate at issue. */
  rateType?: CertificateRateType;
  /** Rate changes after issue (none for a fixed certificate). */
  rateChanges?: readonly CertificateRateChangeTerms[];
}

const validRate = (r: string) => RATE_PATTERN.test(String(r)) && new FinanceDecimal(r).gt(0) && new FinanceDecimal(r).lte(100);

function assertPlanTerms(t: CertificatePlanTerms): void {
  if (!Money.of(t.principal).isPositive()) throw new FinancialRuleError('INVALID_INPUT', tl('أصل الشهادة يجب أن يكون أكبر من صفر'), { field: 'principal' });
  if (!RATE_PATTERN.test(String(t.annualRatePercent)) || new FinanceDecimal(t.annualRatePercent).lte(0)) {
    throw new FinancialRuleError('INVALID_INPUT', tl('نسبة العائد غير صالحة'), { field: 'annualRatePercent' });
  }
  if (!Number.isInteger(t.durationYears) || t.durationYears < 1 || t.durationYears > 30) {
    throw new FinancialRuleError('INVALID_INPUT', tl('مدة الشهادة يجب أن تكون عدداً صحيحاً من السنوات (1 إلى 30)'), { field: 'durationYears' });
  }
  if (t.payoutFrequency !== undefined && !(t.payoutFrequency in PAYOUT_FREQUENCY_MONTHS)) {
    throw new FinancialRuleError('INVALID_INPUT', tl('دورية صرف العائد غير صالحة'), { field: 'payoutFrequency' });
  }
  if (t.rateType !== undefined && !CERTIFICATE_RATE_TYPES.includes(t.rateType)) {
    throw new FinancialRuleError('INVALID_INPUT', tl('نوع العائد غير صالح'), { field: 'rateType' });
  }
}

/** The rate changes, checked against the terms and sorted by date. */
function validRateChanges(t: CertificatePlanTerms, issueDate: IsoDate): CertificateRateChangeTerms[] {
  const rateType = t.rateType ?? DEFAULT_RATE_TYPE;
  const changes = [...(t.rateChanges ?? [])].sort((a, b) => (a.effectiveDate < b.effectiveDate ? -1 : a.effectiveDate > b.effectiveDate ? 1 : 0));
  if (rateType === 'fixed' && changes.length) {
    throw new FinancialRuleError('INVALID_INPUT', tl('الشهادة ذات العائد الثابت لا تقبل تغيير النسبة'), { field: 'rateType' });
  }
  if (rateType === 'declining' && !changes.length) {
    throw new FinancialRuleError('INVALID_INPUT', tl('حدد عائد كل سنة للشهادة ذات العائد المتناقص'), { field: 'decliningRates' });
  }
  changes.forEach((c, i) => {
    if (!validRate(c.ratePercent)) throw new FinancialRuleError('INVALID_INPUT', tl('نسبة العائد غير صالحة'), { field: 'ratePercent' });
    if (c.effectiveDate <= issueDate || c.effectiveDate >= t.maturityDate) {
      throw new FinancialRuleError('INVALID_INPUT', tl('تاريخ سريان النسبة يجب أن يكون بعد تاريخ الإصدار وقبل تاريخ الاستحقاق'), { field: 'effectiveDate' });
    }
    if (i > 0 && changes[i - 1]!.effectiveDate === c.effectiveDate) {
      throw new FinancialRuleError('DUPLICATE', tl('يوجد تغيير آخر للنسبة بنفس التاريخ'), { field: 'effectiveDate' });
    }
  });
  if (rateType === 'declining') {
    let previous = new FinanceDecimal(t.annualRatePercent);
    for (const c of changes) {
      if (!new FinanceDecimal(c.ratePercent).lt(previous)) {
        throw new FinancialRuleError('INVALID_INPUT', tl('في العائد المتناقص كل نسبة يجب أن تكون أقل من نسبة السنة السابقة'), { field: 'decliningRates' });
      }
      previous = new FinanceDecimal(c.ratePercent);
    }
  }
  return changes;
}

/** The annual rate in effect on a date: the latest change on or before it, else the rate at issue. */
export function certificateRateOn(t: Pick<CertificatePlanTerms, 'annualRatePercent' | 'rateChanges'>, date: IsoDate): RatePercentString {
  let rate = t.annualRatePercent;
  let latest = '';
  for (const c of t.rateChanges ?? []) {
    if (c.effectiveDate <= date && c.effectiveDate > latest) {
      latest = c.effectiveDate;
      rate = c.ratePercent;
    }
  }
  return rate;
}

/**
 * Rate changes of a declining certificate from the rates of years 2 … N
 * (year 1 is `annualRatePercent`): each applies from the anniversary that
 * starts its year, counted back from maturity like the payout dates.
 */
export function decliningRateChanges(maturityDate: IsoDate, durationYears: number, laterYearRates: readonly RatePercentString[]): CertificateRateChangeTerms[] {
  if (durationYears < 2) {
    throw new FinancialRuleError('INVALID_INPUT', tl('الشهادة ذات العائد المتناقص مدتها سنتان على الأقل'), { field: 'durationYears' });
  }
  if (laterYearRates.length !== durationYears - 1) {
    throw new FinancialRuleError('INVALID_INPUT', tl('أدخل عائد كل سنة من السنة الثانية حتى السنة {0}', [durationYears]), { field: 'decliningRates' });
  }
  return laterYearRates.map((ratePercent, i) => ({ effectiveDate: addMonths(maturityDate, -12 * (durationYears - 1 - i)), ratePercent }));
}

/** Reference rate + margin: the rate of a floating certificate. */
export function floatingRate(referenceRatePercent: RatePercentString, marginPercent: RatePercentString): RatePercentString {
  const rate = new FinanceDecimal(referenceRatePercent).plus(marginPercent);
  if (rate.lte(0) || rate.gt(100)) {
    throw new FinancialRuleError('INVALID_INPUT', tl('السعر المرجعي + الهامش يجب أن يكون أكبر من صفر ولا يتجاوز 100%'), { field: 'rateMarginPercent' });
  }
  return rate.toFixed();
}

/** EDATE(maturity, −years × 12). Month-end dates clamp like Excel. */
export function certificateIssueDate(maturityDate: IsoDate, durationYears: number): IsoDate {
  return addMonths(maturityDate, -12 * durationYears);
}

/** "العائد الشهري" / "العائد الربع سنوي" / "العائد النصف سنوي" / "العائد السنوي" / "العائد في نهاية المدة". */
export function certificateReturnLabel(frequency: PayoutFrequency): string {
  return frequency === 'at_maturity' ? tl('العائد في نهاية المدة') : tl('العائد ال{0}', [PAYOUT_FREQUENCY_LABELS[frequency]]);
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
  rateType: CertificateRateType;
  /** Annual rate in effect on the figures' date (today for a saved certificate). */
  currentRatePercent: RatePercentString;
  /** Average annual rate over the whole term (the rate itself when it never changes). */
  averageRatePercent: RatePercentString;
  /** Months between payouts (the whole term when paid at maturity). */
  payoutMonths: number;
  /** Number of payouts from issue to maturity. */
  payoutsCount: number;
  /** Exact return of one payout at the current rate (may have more than 2 decimals, e.g. "159.375"). */
  periodicReturn: string;
  /** Exact return of one year at the current rate (principal × rate), for comparing frequencies. */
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

interface Accrual {
  issueDate: IsoDate;
  changes: CertificateRateChangeTerms[];
  payoutMonths: number;
  payoutsCount: number;
  /** Exact return from issue to the end of payout k (k = 0 … payoutsCount). */
  cumulative: (k: number) => Decimal;
  /** Σ annual rates over the term's months. */
  rateMonths: Decimal;
  /** Smallest exact payout. */
  minPayout: Decimal;
}

function accrual(t: CertificatePlanTerms): Accrual {
  assertPlanTerms(t);
  const issueDate = certificateIssueDate(t.maturityDate, t.durationYears);
  const changes = validRateChanges(t, issueDate);
  const payoutMonths = payoutStepMonths(t.payoutFrequency ?? DEFAULT_PAYOUT_FREQUENCY, t.durationYears);
  const termMonths = 12 * t.durationYears;
  const payoutsCount = termMonths / payoutMonths;
  if (!changes.length) {
    const p = exactReturnFor(t.principal, t.annualRatePercent, payoutMonths);
    return { issueDate, changes, payoutMonths, payoutsCount, cumulative: (k) => p.times(k), rateMonths: new FinanceDecimal(t.annualRatePercent).times(termMonths), minPayout: p };
  }
  // prefix[j] = Σ annual rates of months 0 … j − 1; month j starts j months after issue, counted back from maturity.
  const rateTerms = { annualRatePercent: t.annualRatePercent, rateChanges: changes };
  const prefix: Decimal[] = [new FinanceDecimal(0)];
  for (let j = 0; j < termMonths; j++) prefix.push(prefix[j]!.plus(certificateRateOn(rateTerms, addMonths(t.maturityDate, j - termMonths))));
  const principal = Money.of(t.principal).toDecimal();
  const cumulative = (k: number) => principal.times(prefix[k * payoutMonths]!).dividedBy(1200);
  let minPayout = cumulative(1);
  for (let k = 1; k < payoutsCount; k++) minPayout = FinanceDecimal.min(minPayout, cumulative(k + 1).minus(cumulative(k)));
  return { issueDate, changes, payoutMonths, payoutsCount, cumulative, rateMonths: prefix[termMonths]!, minPayout };
}

/**
 * The certificate's figures. `asOf` picks the rate the per-payout and
 * one-year returns are shown at (the rate at issue when not given); totals
 * always cover the whole term.
 */
export function certificateFigures(t: CertificatePlanTerms, asOf?: IsoDate): CertificateFigures {
  const a = accrual(t);
  if (a.minPayout.lt('0.01')) throw new FinancialRuleError('INVALID_INPUT', tl('عائد الصرفة الواحدة أقل من قرش واحد'), { field: 'principal' });
  const payoutFrequency = t.payoutFrequency ?? DEFAULT_PAYOUT_FREQUENCY;
  const currentRatePercent = certificateRateOn({ annualRatePercent: t.annualRatePercent, rateChanges: a.changes }, asOf ?? a.issueDate);
  const total = Money.fromDecimal(a.cumulative(a.payoutsCount));
  return {
    issueDate: a.issueDate,
    payoutFrequency,
    rateType: t.rateType ?? DEFAULT_RATE_TYPE,
    currentRatePercent,
    averageRatePercent: a.rateMonths.dividedBy(12 * t.durationYears).toDecimalPlaces(4).toFixed(),
    payoutMonths: a.payoutMonths,
    payoutsCount: a.payoutsCount,
    periodicReturn: exactAmountString(exactReturnFor(t.principal, currentRatePercent, a.payoutMonths)),
    annualReturn: annualReturn(t.principal, currentRatePercent),
    totalReturn: total.toString(),
    maturityPrincipal: Money.of(t.principal).toString(),
    totalReceived: total.plus(t.principal).toString(),
    returnMonths: certificateReturnMonths(a.issueDate, payoutFrequency),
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
  certificateFigures(t); // validates the terms
  const a = accrual(t);
  // Payment k = round(C(k)) − round(C(k − 1)) of the exact cumulative return C:
  // each in piasters, and the payments always add up to the exact total return.
  const cumulative = (k: number) => Money.fromDecimal(a.cumulative(k));
  return Array.from({ length: a.payoutsCount }, (_, i) => ({
    sequence: i + 1,
    dueDate: addMonths(t.maturityDate, -a.payoutMonths * (a.payoutsCount - 1 - i)),
    expectedAmount: cumulative(i + 1).minus(cumulative(i)).toString(),
  }));
}

/** Maturity date − today, in whole days (negative once matured). */
export function certificateDaysRemaining(maturityDate: IsoDate, today: IsoDate): number {
  return daysBetween(today, maturityDate);
}

/** 'redeemed' once the principal came back to a wallet; otherwise from the days remaining (matured = due, principal not yet received). */
export function certificateStatus(daysRemaining: number, redeemed = false): CertificateStatus {
  if (redeemed) return 'redeemed';
  if (daysRemaining <= 0) return 'matured';
  if (daysRemaining <= CERTIFICATE_NEAR_MATURITY_DAYS) return 'near_maturity';
  return 'active';
}

/**
 * A return not yet received that is still owed: every one while the principal is held; once it was redeemed,
 * those due on or before the redemption date (a payout the bank still owes) — the ones after it never come
 * (redeemed early). The same rule everywhere: the certificates page, the dashboard, the calendar, the reminders.
 */
export function certificateReturnOutstanding(r: { status: 'expected' | 'received'; dueDate: IsoDate }, redeemedDate: IsoDate | null): boolean {
  return r.status === 'expected' && (redeemedDate === null || r.dueDate <= redeemedDate);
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
  /** Σ expected amounts of the returns still owed (certificateReturnOutstanding). */
  outstandingReturns?: MoneyInput;
}

export interface CertificatesSummary {
  /** Every certificate, redeemed ones included (history). */
  count: number;
  /** Certificates whose principal is still held (not redeemed): active, near maturity and matured. */
  openCount: number;
  /** Σ principal of every certificate ever recorded, redeemed ones included (history). */
  totalPrincipal: MoneyString;
  /** Σ whole-term returns of every certificate, redeemed ones included (history). */
  totalExpectedReturns: MoneyString;
  /** Σ (whole-term return + principal) of every certificate, redeemed ones included (history). */
  totalMaturityValue: MoneyString;
  /** Principal of certificates not yet redeemed (still an investment, matured-but-unreceived ones included). */
  heldPrincipal: MoneyString;
  /** Σ expected amounts of the returns still owed (certificateReturnOutstanding): what is left to receive. */
  remainingReturns: MoneyString;
  /** Held principal + remaining returns: what is still to come back from the certificates. */
  remainingValue: MoneyString;
  /** Σ exact one-year returns of certificates still earning (not redeemed, not yet matured) — comparable across payout frequencies. */
  totalAnnualReturn: string;
  /** Σ returns actually received and recorded (every certificate, redeemed ones included). */
  totalReceivedReturns: MoneyString;
  activeCount: number;
  nearMaturityCount: number;
  /** Matured, principal not yet received: an outstanding receivable. */
  maturedCount: number;
  /** Principal received back into a wallet. */
  redeemedCount: number;
}

export function summarizeCertificates(items: Iterable<CertificateSummaryInput>): CertificatesSummary {
  const list = [...items];
  const isRedeemed = (c: CertificateSummaryInput) => c.redeemed === true || c.status === 'redeemed';
  const open = list.filter((c) => !isRedeemed(c));
  const held = Money.sum(open.map((c) => c.principal));
  const remaining = Money.sum(list.map((c) => c.outstandingReturns ?? '0'));
  return {
    count: list.length,
    openCount: open.length,
    totalPrincipal: Money.sum(list.map((c) => c.principal)).toString(),
    totalExpectedReturns: Money.sum(list.map((c) => c.totalReturn)).toString(),
    totalMaturityValue: Money.sum(list.map((c) => c.totalReceived)).toString(),
    heldPrincipal: held.toString(),
    remainingReturns: remaining.toString(),
    remainingValue: held.plus(remaining).toString(),
    totalAnnualReturn: exactAmountString(open.filter((c) => c.status !== 'matured').reduce((s, c) => s.plus(c.annualReturn ?? '0'), new FinanceDecimal(0))),
    totalReceivedReturns: Money.sum(list.map((c) => c.receivedTotal ?? '0')).toString(),
    activeCount: open.filter((c) => c.status === 'active').length,
    nearMaturityCount: open.filter((c) => c.status === 'near_maturity').length,
    maturedCount: open.filter((c) => c.status === 'matured').length,
    redeemedCount: list.length - open.length,
  };
}
