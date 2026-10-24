/**
 * Credit-card installment plans — pure calculations (no database).
 *
 * A plan converts one card purchase into a schedule. Amounts are exact
 * (decimal, 2 places) and every schedule reconciles: the lines always sum to
 * the financed principal + interest + fees, to the piastre.
 *
 * Methods (the user enters their own agreement's terms; nothing is assumed):
 * - interest_free: principal ÷ N, no interest.
 * - fixed_charge: a known total financing charge, spread evenly over N.
 * - flat_rate: interest on the ORIGINAL financed principal for the whole
 *   term: principal × monthly rate × N (the "flat" method some banks use).
 * - reducing_balance: a standard fixed-payment amortizing schedule. Each
 *   month's interest = remaining principal × monthly rate; payment =
 *   P·i / (1 − (1 + i)^−N), rounded to the piastre; the last installment
 *   clears what is left.
 *
 * Rate bases (monthly payments only):
 * - monthly: the rate per month as entered (1.5 → 1.5% a month).
 * - annual_nominal: APR ÷ 12 (18 → 1.5% a month). Never used as a monthly rate.
 * - annual_effective: (1 + EAR)^(1/12) − 1 (reducing_balance only).
 *
 * Rounding: an amount spread over N lines gives each line the amount ÷ N
 * rounded down to the piastre; the piastres left over go one each to the
 * LAST lines, so the sum is exact and early lines are never larger.
 *
 * Administrative fees are kept apart from interest on every line: either all
 * on the first installment or spread evenly (same rounding rule).
 */
import { type IsoDate, addDays, addMonths } from '../dates';
import { FinanceDecimal, Money, type MoneyInput, type MoneyString } from '../money';
import { type CreditCardDueRule, type CreditCardRepaymentMode, purchaseDueDate, statementCycleFor, statementDueDate } from './engine';
import { t } from '../i18n';

export const INSTALLMENT_METHODS = ['interest_free', 'fixed_charge', 'flat_rate', 'reducing_balance'] as const;
export type InstallmentMethod = (typeof INSTALLMENT_METHODS)[number];
export const INSTALLMENT_RATE_BASES = ['monthly', 'annual_nominal', 'annual_effective'] as const;
export type InstallmentRateBasis = (typeof INSTALLMENT_RATE_BASES)[number];
export const INSTALLMENT_FEES_TIMINGS = ['first', 'spread'] as const;
export type InstallmentFeesTiming = (typeof INSTALLMENT_FEES_TIMINGS)[number];
/**
 * How a plan uses the card's limit (this app's model: the limit is used by the
 * purchase's principal — interest and administrative fees are owed, but never
 * use the limit):
 * - full: the remaining principal uses the limit from the purchase date
 *   (e.g. limit 10,000, purchase 4,000 repaid as 9,000: used 4,000, available
 *   6,000, owed 9,000); paying principal frees it.
 * - billed: only the principal of installments already billed uses it (some issuers).
 * Either way the obligation (what is still owed) includes every interest and fee.
 */
export const INSTALLMENT_LIMIT_IMPACTS = ['full', 'billed'] as const;
export type InstallmentLimitImpact = (typeof INSTALLMENT_LIMIT_IMPACTS)[number];

/**
 * The part of a plan line still owed that does NOT use the card's limit: its
 * interest and fees still unpaid (payments on a line cover its interest and
 * fees first, so its principal is what is left last) — and, for a "billed"
 * plan, also the principal of an installment not billed yet.
 */
export function planLineLimitRelease(line: { principal: MoneyInput; interest: MoneyInput; fees: MoneyInput }, remaining: MoneyInput, impact: InstallmentLimitImpact, billed: boolean): Money {
  const left = Money.max(Money.of(remaining), Money.zero());
  if (impact === 'billed' && !billed) return left;
  const costs = Money.of(line.interest).plus(line.fees);
  return Money.min(costs, Money.max(left.minus(line.principal), Money.zero()));
}

/** What a new plan takes from the available credit on `today` (its lines are all unpaid). */
export function planLimitTakenNow(lines: readonly { kind: string; billingDate: IsoDate; principal: MoneyInput; interest: MoneyInput; fees: MoneyInput; amount: MoneyInput }[], impact: InstallmentLimitImpact, today: IsoDate): Money {
  return Money.sum(lines.map((l) => Money.of(l.amount).minus(planLineLimitRelease(l, l.amount, impact, !(l.kind === 'installment' && l.billingDate > today)))));
}
/** Early settlement: interest of installments not billed yet stays payable, or is waived — per the agreement. */
export const INSTALLMENT_EARLY_POLICIES = ['charge_all', 'waive_unbilled'] as const;
export type InstallmentEarlyPolicy = (typeof INSTALLMENT_EARLY_POLICIES)[number];
export const INSTALLMENT_PLAN_STATUSES = ['active', 'settled', 'cancelled'] as const;
export type InstallmentPlanStatus = (typeof INSTALLMENT_PLAN_STATUSES)[number];
export const INSTALLMENT_LINE_KINDS = ['down_payment', 'installment', 'settlement'] as const;
export type InstallmentLineKind = (typeof INSTALLMENT_LINE_KINDS)[number];
export const INSTALLMENT_STATUSES = ['upcoming', 'due', 'partial', 'paid', 'overdue', 'cancelled'] as const;
export type InstallmentStatus = (typeof INSTALLMENT_STATUSES)[number];
/** Common durations offered as shortcuts; any count from 1 to 120 is accepted. */
export const INSTALLMENT_COUNT_PRESETS = [3, 6, 9, 12, 18, 24, 36] as const;
export const MAX_INSTALLMENTS = 120;
/** System expense category of installment interest and administrative fees (created on first use). */
export const INSTALLMENT_COSTS_CATEGORY_NAME = t('فوائد ورسوم التقسيط');

export const INSTALLMENT_METHOD_LABELS: Record<InstallmentMethod, string> = {
  interest_free: t('بدون فوائد'),
  fixed_charge: t('تكلفة تمويل إجمالية معروفة'),
  flat_rate: t('فائدة ثابتة (Flat) على أصل المبلغ'),
  reducing_balance: t('فائدة متناقصة (قسط ثابت)'),
};
export const INSTALLMENT_RATE_BASIS_LABELS: Record<InstallmentRateBasis, string> = {
  monthly: t('نسبة شهرية'),
  annual_nominal: t('نسبة سنوية اسمية (÷ 12)'),
  annual_effective: t('نسبة سنوية فعلية'),
};
export const INSTALLMENT_STATUS_LABELS: Record<InstallmentStatus, string> = {
  upcoming: t('قادم'),
  due: t('مستحق'),
  partial: t('مدفوع جزئياً'),
  paid: t('مدفوع'),
  overdue: t('متأخر'),
  cancelled: t('ملغى'),
};
export const INSTALLMENT_PLAN_STATUS_LABELS: Record<InstallmentPlanStatus | 'completed', string> = {
  active: t('نشطة'),
  completed: t('مكتملة'),
  settled: t('سُددت مبكراً'),
  cancelled: t('ملغاة'),
};
export const INSTALLMENT_LINE_KIND_LABELS: Record<InstallmentLineKind, string> = {
  down_payment: t('الدفعة المقدمة'),
  installment: t('قسط'),
  settlement: t('سداد مبكر'),
};

// ---------------------------------------------------------------- amounts

const cents = (m: MoneyInput) => new FinanceDecimal(Money.of(m).toString()).times(100);
const fromCents = (c: FinanceDecimal) => Money.of(c.dividedBy(100).toFixed(2));

/** Split `total` into `n` parts that sum to it exactly; leftover piastres go one each to the last parts. */
export function spreadEvenly(total: MoneyInput, n: number): Money[] {
  if (!Number.isInteger(n) || n < 1) throw new RangeError('n must be a positive integer');
  const all = cents(total);
  if (all.isNegative()) throw new RangeError('total must not be negative');
  const base = all.dividedToIntegerBy(n);
  const extra = all.minus(base.times(n)).toNumber();
  return Array.from({ length: n }, (_, i) => fromCents(i >= n - extra ? base.plus(1) : base));
}

/** The monthly rate (a fraction, e.g. 0.015) for a rate entered in percent on the given basis. */
export function monthlyRate(ratePercent: MoneyInput | string, basis: InstallmentRateBasis): FinanceDecimal {
  const r = new FinanceDecimal(String(ratePercent)).dividedBy(100);
  if (r.isNegative()) throw new RangeError('rate must not be negative');
  if (basis === 'monthly') return r;
  if (basis === 'annual_nominal') return r.dividedBy(12);
  return r.plus(1).pow(new FinanceDecimal(1).dividedBy(12)).minus(1);
}

/** Fixed monthly payment of a reducing-balance loan (rounded half-up to the piastre). */
export function amortizedPayment(principal: MoneyInput, i: FinanceDecimal, n: number): Money {
  const p = new FinanceDecimal(Money.of(principal).toString());
  if (i.isZero()) return Money.fromDecimal(p.dividedBy(n));
  const factor = i.plus(1).pow(-n);
  return Money.fromDecimal(p.times(i).dividedBy(new FinanceDecimal(1).minus(factor)));
}

export interface ScheduleTerms {
  /** Financed principal (purchase − down payment). */
  principal: MoneyInput;
  count: number;
  method: InstallmentMethod;
  /** Percent; flat_rate and reducing_balance. */
  rate?: MoneyInput | string | null;
  rateBasis?: InstallmentRateBasis | null;
  /** fixed_charge: the agreement's total financing charge. */
  financeCharge?: MoneyInput | null;
  /** Administrative / processing fees financed with the plan (kept apart from interest). */
  fees?: MoneyInput | null;
  feesTiming?: InstallmentFeesTiming;
}

export interface ScheduleAmounts {
  principal: MoneyString;
  interest: MoneyString;
  fees: MoneyString;
  amount: MoneyString;
}

export interface ScheduleResult {
  lines: ScheduleAmounts[];
  totalPrincipal: MoneyString;
  totalInterest: MoneyString;
  totalFees: MoneyString;
  total: MoneyString;
  /** The installment most lines have (first line can differ by fees, the last by rounding). */
  regularAmount: MoneyString;
  /** reducing_balance: the monthly rate used (fraction, 8 places) — shown so the basis is never ambiguous. */
  monthlyRate: string | null;
}

/** Build the amounts of N monthly installments (no dates). */
export function buildSchedule(terms: ScheduleTerms): ScheduleResult {
  const n = terms.count;
  if (!Number.isInteger(n) || n < 1 || n > MAX_INSTALLMENTS) throw new RangeError(`count must be 1–${MAX_INSTALLMENTS}`);
  const principal = Money.of(terms.principal);
  if (!principal.isPositive()) throw new RangeError('principal must be positive');
  const fees = Money.of(terms.fees ?? '0');
  const feeParts = (terms.feesTiming ?? 'first') === 'spread' ? spreadEvenly(fees, n) : Array.from({ length: n }, (_, k) => (k === 0 ? fees : Money.zero()));

  let principalParts: Money[];
  let interestParts: Money[];
  let rateUsed: FinanceDecimal | null = null;
  switch (terms.method) {
    case 'interest_free':
      principalParts = spreadEvenly(principal, n);
      interestParts = principalParts.map(() => Money.zero());
      break;
    case 'fixed_charge':
      principalParts = spreadEvenly(principal, n);
      interestParts = spreadEvenly(terms.financeCharge ?? '0', n);
      break;
    case 'flat_rate': {
      const i = monthlyRate(terms.rate ?? '0', terms.rateBasis ?? 'annual_nominal');
      rateUsed = i;
      principalParts = spreadEvenly(principal, n);
      interestParts = spreadEvenly(Money.fromDecimal(new FinanceDecimal(principal.toString()).times(i).times(n)), n);
      break;
    }
    case 'reducing_balance': {
      const i = monthlyRate(terms.rate ?? '0', terms.rateBasis ?? 'annual_nominal');
      rateUsed = i;
      const payment = amortizedPayment(principal, i, n);
      principalParts = [];
      interestParts = [];
      let balance = principal;
      for (let k = 0; k < n; k++) {
        const interest = Money.fromDecimal(new FinanceDecimal(balance.toString()).times(i));
        // The last installment clears the balance exactly (absorbs every rounding difference).
        const part = k === n - 1 ? balance : Money.min(Money.max(payment.minus(interest), '0'), balance);
        principalParts.push(part);
        interestParts.push(interest);
        balance = balance.minus(part);
      }
      break;
    }
  }
  const lines = principalParts.map((p, k) => {
    const amount = p.plus(interestParts[k]!).plus(feeParts[k]!);
    return { principal: p.toString(), interest: interestParts[k]!.toString(), fees: feeParts[k]!.toString(), amount: amount.toString() };
  });
  const totalInterest = Money.sum(interestParts);
  const regular = lines[Math.min(1, n - 1)]!.amount;
  return {
    lines,
    totalPrincipal: principal.toString(),
    totalInterest: totalInterest.toString(),
    totalFees: fees.toString(),
    total: principal.plus(totalInterest).plus(fees).toString(),
    regularAmount: n === 1 ? lines[0]!.amount : regular,
    monthlyRate: rateUsed === null ? null : rateUsed.toDecimalPlaces(8).toString(),
  };
}

// ---------------------------------------------------------------- dates (the card's own rules)

export interface CardBillingRules {
  repaymentMode: CreditCardRepaymentMode;
  repaymentDays: number | null;
  purchaseDayCounts: boolean;
  statementClosingDay: number | null;
  dueRule: CreditCardDueRule | null;
  paymentDueDays: number | null;
  paymentDueDay: number | null;
}

export interface LineDates {
  /** When the line becomes part of what is owed now (posted on a statement / its month starts). */
  billingDate: IsoDate;
  dueDate: IsoDate;
}

const statementDue = (closing: IsoDate, r: CardBillingRules) => statementDueDate(closing, r.dueRule!, r.paymentDueDays, r.paymentDueDay);

/** Billing and due date of an amount charged on `date` under the card's normal rules (the down payment). */
export function regularChargeDates(date: IsoDate, rules: CardBillingRules): LineDates {
  if (rules.repaymentMode === 'statement') return { billingDate: date, dueDate: statementDue(statementCycleFor(date, rules.statementClosingDay!).end, rules) };
  return { billingDate: date, dueDate: purchaseDueDate(date, rules.repaymentDays ?? 0, rules.purchaseDayCounts) };
}

/**
 * Billing and due dates of N monthly installments.
 * - purchase_days cards: installment k is due on firstDue + (k−1) months and
 *   becomes owed one month before (never before the purchase).
 * - statement cards: installment k is posted on the last statement closing
 *   BEFORE firstDue + (k−1) months (each on its own, later statement) and is
 *   due on that statement's due date — the card's real billing cycle, so the
 *   stored due date can differ from the date entered when they don't align.
 */
export function installmentDates(purchaseDate: IsoDate, firstDue: IsoDate, count: number, rules: CardBillingRules): LineDates[] {
  const out: LineDates[] = [];
  if (rules.repaymentMode === 'statement') {
    const closingDay = rules.statementClosingDay!;
    let previous: IsoDate | null = null;
    for (let k = 0; k < count; k++) {
      const target = addMonths(firstDue, k);
      let closing = addDays(statementCycleFor(target, closingDay).start, -1);
      if (closing < purchaseDate) closing = statementCycleFor(purchaseDate, closingDay).end;
      if (previous !== null && closing <= previous) closing = statementCycleFor(addDays(previous, 1), closingDay).end;
      previous = closing;
      out.push({ billingDate: closing, dueDate: statementDue(closing, rules) });
    }
    return out;
  }
  for (let k = 0; k < count; k++) {
    const due = addMonths(firstDue, k);
    const billing = addMonths(due, -1);
    out.push({ billingDate: billing < purchaseDate ? (purchaseDate > due ? due : purchaseDate) : billing, dueDate: due });
  }
  return out;
}

// ---------------------------------------------------------------- whole plan preview

export interface PlanTerms extends Omit<ScheduleTerms, 'principal'> {
  purchaseAmount: MoneyInput;
  downPayment?: MoneyInput | null;
  purchaseDate: IsoDate;
  firstDueDate: IsoDate;
}

export interface PlanPreviewLine extends ScheduleAmounts, LineDates {
  number: number;
  kind: InstallmentLineKind;
}

export interface PlanPreview {
  purchaseAmount: MoneyString;
  downPayment: MoneyString;
  financed: MoneyString;
  totalInterest: MoneyString;
  totalFees: MoneyString;
  /** Financed + interest + fees (what the installments add up to). */
  installmentsTotal: MoneyString;
  /** Everything the purchase costs: down payment + installments. */
  totalPayable: MoneyString;
  count: number;
  regularAmount: MoneyString;
  firstDueDate: IsoDate;
  finalDueDate: IsoDate;
  monthlyRate: string | null;
  lines: PlanPreviewLine[];
}

/** The whole plan as it will be saved: down payment line (if any) + N dated installments. */
export function planPreview(terms: PlanTerms, rules: CardBillingRules): PlanPreview {
  const purchase = Money.of(terms.purchaseAmount);
  const down = Money.of(terms.downPayment ?? '0');
  if (down.isNegative() || !down.lt(purchase)) throw new RangeError('down payment must be below the purchase amount');
  const financed = purchase.minus(down);
  const s = buildSchedule({ ...terms, principal: financed });
  const dates = installmentDates(terms.purchaseDate, terms.firstDueDate, terms.count, rules);
  const lines: PlanPreviewLine[] = [];
  if (down.isPositive()) {
    lines.push({ number: 0, kind: 'down_payment', principal: down.toString(), interest: '0.00', fees: '0.00', amount: down.toString(), ...regularChargeDates(terms.purchaseDate, rules) });
  }
  s.lines.forEach((l, k) => lines.push({ number: k + 1, kind: 'installment', ...l, ...dates[k]! }));
  const installments = lines.filter((l) => l.kind === 'installment');
  return {
    purchaseAmount: purchase.toString(),
    downPayment: down.toString(),
    financed: financed.toString(),
    totalInterest: s.totalInterest,
    totalFees: s.totalFees,
    installmentsTotal: s.total,
    totalPayable: Money.of(s.total).plus(down).toString(),
    count: terms.count,
    regularAmount: s.regularAmount,
    firstDueDate: installments[0]!.dueDate,
    finalDueDate: installments.at(-1)!.dueDate,
    monthlyRate: s.monthlyRate,
    lines,
  };
}

// ---------------------------------------------------------------- status and early settlement

/** A line's status. Never "paid" because a date passed: only payments allocated to it pay it. */
export function installmentStatus(
  line: { cancelled: boolean; billed: boolean; dueDate: IsoDate; paid: MoneyInput; remaining: MoneyInput },
  today: IsoDate,
): InstallmentStatus {
  if (line.cancelled) return 'cancelled';
  if (!Money.of(line.remaining).isPositive()) return 'paid';
  if (line.dueDate < today) return 'overdue';
  if (Money.of(line.paid).isPositive()) return 'partial';
  return line.billed || line.dueDate === today ? 'due' : 'upcoming';
}

export interface SettlementQuote {
  /** Lines folded into the settlement (not billed yet). */
  lines: number;
  remainingPrincipal: MoneyString;
  /** Interest of those lines kept payable under the agreement. */
  interestKept: MoneyString;
  /** Interest of those lines waived (removed from the debt). */
  interestWaived: MoneyString;
  feesKept: MoneyString;
  accruedInterest: MoneyString;
  settlementFee: MoneyString;
  /** What the settlement line adds up to. */
  total: MoneyString;
  /** Change to the plan's financing cost (negative = less interest). */
  interestChange: MoneyString;
}

/** Early settlement of the lines not billed yet, under the agreement's interest policy. */
export function settlementQuote(
  openLines: readonly { principal: MoneyInput; interest: MoneyInput; fees: MoneyInput }[],
  policy: InstallmentEarlyPolicy,
  accruedInterest: MoneyInput = '0',
  settlementFee: MoneyInput = '0',
): SettlementQuote {
  const principal = Money.sum(openLines.map((l) => l.principal));
  const interest = Money.sum(openLines.map((l) => l.interest));
  const fees = Money.sum(openLines.map((l) => l.fees));
  const kept = policy === 'charge_all' ? interest : Money.zero();
  const waived = interest.minus(kept);
  const accrued = Money.of(accruedInterest);
  const fee = Money.of(settlementFee);
  return {
    lines: openLines.length,
    remainingPrincipal: principal.toString(),
    interestKept: kept.toString(),
    interestWaived: waived.toString(),
    feesKept: fees.toString(),
    accruedInterest: accrued.toString(),
    settlementFee: fee.toString(),
    total: principal.plus(kept).plus(fees).plus(accrued).plus(fee).toString(),
    interestChange: accrued.minus(waived).toString(),
  };
}
